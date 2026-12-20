import { requireCompanyAdmin } from '../workflows/votes';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../common/auth-user';
import { assertBranchAccess, Db, one, rows, scopedBranch, type Tx } from '../common/db.service';
import { imageExpr } from '../catalog/catalog.service';
import { todayBaku } from '../common/http';
import { NotifyService } from '../notify/notify.service';
import { estimateElasticity, forecast, type DailySale } from './forecast';
import { DEFAULT_CONFIG, infer, type FuzzyConfig } from './fuzzy';
import { holidayOn } from './holidays';
import { evaluatePrices, provisionalPrice } from './optimizer';

export const DEFAULT_ELASTICITY = -2;
/** Batches further than this from expiry are not analysed (urgency "very low" never discounts). */
/** Batches with this many days (or fewer) left are analysed: about a month, so early offers can start. */
export const ANALYSE_WITHIN_DAYS = 30;

export interface Analysis {
  batchId: string;
  branchId: string;
  variantId: string;
  product: string;
  imageUrl?: string | null;
  lot: string;
  daysLeft: number;
  stock: number;
  price: number;
  cost: number;
  discountPct: number;
  proposedPrice: number;
  intensity: number;
  confidence: 'high' | 'medium' | 'low';
  belowCost: boolean;
  expected: {
    units: number;
    unsold: number;
    revenue: number;
    profit: number;
    baselineProfit: number;
    waste: number;
  };
  explanation: Record<string, unknown>;
}

@Injectable()
export class AiService {
  private readonly log = new Logger(AiService.name);
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}

  async activeConfig(c: Tx, companyId: string): Promise<{ version: number; config: FuzzyConfig }> {
    const r = await one(
      c,
      `SELECT version, config FROM ai_engine_configs WHERE company_id = $1 AND category_id IS NULL AND is_active ORDER BY version DESC LIMIT 1`,
      [companyId],
    );
    return r
      ? { version: r.version, config: { ...DEFAULT_CONFIG, ...r.config } }
      : { version: 0, config: DEFAULT_CONFIG };
  }

  getConfig(u: AuthUser) {
    return this.db.tx(u, async (c) => {
      const active = await this.activeConfig(c, u.companyId!);
      const history = await rows(
        c,
        `SELECT a.version, a.created_at, a.is_active, usr.full_name AS created_by FROM ai_engine_configs a LEFT JOIN users usr ON usr.id = a.created_by
                                      WHERE a.company_id = $1 AND a.category_id IS NULL ORDER BY a.version DESC LIMIT 20`,
        [u.companyId],
      );
      return { ...active, defaults: DEFAULT_CONFIG, history };
    });
  }

  saveConfig(u: AuthUser, cfg: FuzzyConfig) {
    validateConfig(cfg);
    return this.db.tx(u, async (c) => {
      const prev = await one(
        c,
        `SELECT COALESCE(max(version), 0) AS v FROM ai_engine_configs WHERE company_id = $1 AND category_id IS NULL`,
        [u.companyId],
      );
      const version = Number(prev.v) + 1;
      await c.query(
        `UPDATE ai_engine_configs SET is_active = false WHERE company_id = $1 AND category_id IS NULL`,
        [u.companyId],
      );
      await c.query(
        `INSERT INTO ai_engine_configs (company_id, version, config, created_by) VALUES ($1, $2, $3, $4)`,
        [u.companyId, version, JSON.stringify({ ...cfg, version: `v${version}` }), u.id],
      );
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'ai.config_saved',
        entityType: 'ai_engine_config',
        entityId: String(version),
        after: cfg,
      });
      return { version };
    });
  }

  /** Analyses one batch: forecast, fuzzy intensity, then the most profitable price inside the fuzzy window. */
  async analyse(
    c: Tx,
    companyId: string,
    batchId: string,
    cfgIn?: { version: number; config: FuzzyConfig },
    /** Forecast mode: judge the batch as it will be on this future day (YYYY-MM-DD), nothing is stored. */
    asOf?: string,
    loaded?: { batch: any; sales: DailySale[]; ahead: number; median: number; transfers: any[] },
  ): Promise<Analysis | null> {
    const b0 = loaded ? loaded.batch : await one(
      c,
      `SELECT pb.id, pb.branch_id, pb.variant_id, pb.lot_number, pb.expires_on::text, pb.quantity_on_hand, pb.purchase_price, pb.status,
              v.full_name, ${imageExpr('v')} AS image_url, v.selling_price, v.cost_price, COALESCE(bi.local_price, v.selling_price) AS price,
              COALESCE(cat.max_discount_pct, 50)::float AS max_pct, cat.name AS category,
              (pb.expires_on - (now() AT TIME ZONE 'Asia/Baku')::date) AS days_left
         FROM product_batches pb JOIN product_variants v ON v.id = pb.variant_id JOIN products p ON p.id = v.product_id
         LEFT JOIN categories cat ON cat.id = p.category_id
         LEFT JOIN branch_inventory bi ON bi.branch_id = pb.branch_id AND bi.variant_id = pb.variant_id
        WHERE pb.id = $1 AND pb.company_id = $2 AND v.deleted_at IS NULL AND app.discount_allowed(v.id)`,
      [batchId, companyId],
    );
    if (
      !b0 ||
      b0.days_left <= 0 ||
      b0.quantity_on_hand <= 0 ||
      !['active', 'discounted'].includes(b0.status)
    )
      return null;
    const { version, config } = cfgIn ?? (await this.activeConfig(c, companyId));
    const today = todayBaku();
    const shift = asOf
      ? Math.max(0, Math.round((Date.parse(asOf) - Date.parse(today)) / 86_400_000))
      : 0;
    if (b0.days_left - shift <= 0) return null; // expires before that day
    const sales: DailySale[] = loaded ? loaded.sales : (
      await rows(
        c,
        `SELECT sold_on::text AS day, sum(quantity)::int AS quantity, (sum(revenue) / NULLIF(sum(quantity), 0))::bigint AS unit_price
                       FROM sales_history WHERE branch_id = $1 AND variant_id = $2 AND sold_on >= (now() AT TIME ZONE 'Asia/Baku')::date - 90 AND sold_on < (now() AT TIME ZONE 'Asia/Baku')::date
                      GROUP BY sold_on ORDER BY sold_on`,
        [b0.branch_id, b0.variant_id],
      )
    ).map((r) => ({ day: r.day, quantity: r.quantity, unitPrice: Number(r.unit_price ?? 0) }));
    // FEFO: earlier-expiring stock of the same product sells first and eats into the forecast.
    const ahead = loaded ? { q: loaded.ahead } : await one(
      c,
      `SELECT COALESCE(sum(quantity_on_hand), 0)::int AS q FROM sellable_batches WHERE branch_id = $1 AND variant_id = $2 AND (expires_on,id) < ($3::date,$4::uuid)`,
      [b0.branch_id, b0.variant_id, b0.expires_on, b0.id],
    );
    let fc = forecast(sales, today, b0.days_left);
    let aheadQ = ahead.q;
    let b = b0;
    if (shift > 0) {
      // Until that day the shelf sells down (earlier batches first); what is left then is what must still sell.
      const daysLeft = b0.days_left - shift;
      const sold = forecast(sales, today, shift).unitsBeforeExpiry;
      const all = forecast(sales, today, shift + daysLeft);
      const left = Math.round(b0.quantity_on_hand - Math.max(0, sold - ahead.q));
      if (left <= 0) return null; // sold out before that day
      aheadQ = Math.max(0, Math.round(ahead.q - sold));
      fc = { ...all, unitsBeforeExpiry: Math.max(0, all.unitsBeforeExpiry - sold) };
      b = { ...b0, days_left: daysLeft, quantity_on_hand: left };
    }
    const demandForBatch = Math.max(0, fc.unitsBeforeExpiry - aheadQ);
    const pressure = b.quantity_on_hand / Math.max(0.5, demandForBatch);
    const peers = loaded ? { med: loaded.median } : await one(
      c,
      `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY d) AS med FROM (
                                 SELECT branch_id, sum(quantity)::float / 28 AS d FROM sales_history WHERE variant_id = $1 AND sold_on >= (now() AT TIME ZONE 'Asia/Baku')::date - 28 GROUP BY branch_id) t`,
      [b.variant_id],
    );
    const demand = peers?.med > 0 ? fc.perDay / peers.med : 1;
    const hol = holidayOn(asOf ?? today);
    const price = Number(b.price);
    const cost = Number(b.cost_price) || Number(b.purchase_price) || 0;
    const margin = price > 0 ? (price - cost) / price : 0;
    const inputs = {
      urgency: b.days_left,
      pressure: r3(pressure),
      velocity: fc.velocityRatio,
      demand: r3(demand),
      margin: r3(margin),
      holiday: hol?.score ?? 0,
    };
    const fz = infer(config, inputs);
    const elasticity = estimateElasticity(sales);
    const e = elasticity ?? DEFAULT_ELASTICITY;
    const maxPct = Math.min(Number(b.max_pct), config.discountRange[1]);
    const [lo, hi] = config.discountRange;
    const target = fz.intensity < 0.1 ? 0 : Math.min(maxPct, lo + fz.intensity * (hi - lo));
    let discountPct = 0;
    let opt = evaluatePrices({
      price,
      cost,
      stock: b.quantity_on_hand,
      demandUnits: demandForBatch,
      elasticity: e,
      minPct: 0,
      maxPct: 0,
    });
    if (target > 0 && maxPct >= lo && cost > 0 && price > cost) {
      const windowLo = Math.max(lo, target - 10);
      const windowHi = Math.max(windowLo, Math.min(maxPct, target + 10));
      opt = evaluatePrices({
        price,
        cost,
        stock: b.quantity_on_hand,
        demandUnits: demandForBatch,
        elasticity: e,
        minPct: windowLo,
        maxPct: windowHi,
      });
      // Guardrail: a discount is only proposed when it beats keeping the full price (sales + avoided waste).
      discountPct = opt.best.discountPct;
    }
    const provisional = fc.historyDays === 0 && shift === 0
      ? provisionalPrice({price, cost, stock: b.quantity_on_hand, days: b.days_left, maxPct, targetPct: target, minPct: lo})
      : null;
    if (provisional) {
      opt = provisional;
      discountPct = opt.best.discountPct;
    }
    const chosen =
      discountPct === 0
        ? opt.baseline
        : (opt.candidates.find((x) => x.discountPct === discountPct) ?? opt.baseline);
    const confidence: Analysis['confidence'] =
      fc.historyDays >= 56 && elasticity !== null
        ? 'high'
        : fc.historyDays >= 21
          ? 'medium'
          : 'low';
    const belowCost = chosen.price < cost;
    const transfer = await this.transferCheck(
      c,
      b,
      Math.max(0, Math.round(b.quantity_on_hand - demandForBatch)),
      loaded?.transfers,
    );
    const reasons: string[] = fz.fired.slice(0, 3).map((f) => `${f.id}: ${f.note ?? f.then}`);
    if (provisional) reasons.unshift('Satış tarixçəsi yoxdur: yalnız stok və son istifadə tarixinə əsaslanan ilkin endirim. Mənfəət proqnozu deyil.');
    if (hol && fz.fired.some((f) => f.id.startsWith('H')))
      reasons.unshift(
        `Bayram / Holiday: ${hol.name} (${hol.phase === 'during' ? 'davam edir / on now' : `${hol.daysTo} gün qalıb / in ${hol.daysTo} days`})`,
      );
    if (target > 0 && discountPct === 0)
      reasons.push(
        'The discount model suggests a discount, but no price in the window beats the full price: monitor',
      );
    if (elasticity === null)
      reasons.push(
        `Elasticity assumed ${DEFAULT_ELASTICITY} (not enough price variation in history)`,
      );
    if (belowCost) reasons.push('Selling price below cost. No discount available.');
    if (transfer)
      reasons.push(
        `Transfer option: ${transfer.branchName} could sell about ${transfer.quantity} units`,
      );
    return {
      batchId: b.id,
      branchId: b.branch_id,
      variantId: b.variant_id,
      product: b.full_name,
      imageUrl: b.image_url ?? null,
      lot: b.lot_number,
      daysLeft: b.days_left,
      stock: b.quantity_on_hand,
      price,
      cost,
      discountPct,
      proposedPrice: chosen.price,
      intensity: fz.intensity,
      confidence,
      belowCost,
      expected: {
        units: chosen.expectedUnits,
        unsold: chosen.expectedUnsold,
        revenue: chosen.revenue,
        profit: chosen.profit,
        baselineProfit: opt.baseline.profit,
        waste: chosen.wasteLoss,
      },
      explanation: {
        provisional: !!provisional,
        engine: config.version ?? `v${version}`,
        inputs,
        forecast: { ...fc, demandForBatch: r3(demandForBatch), stockAhead: aheadQ },
        holiday: hol,
        memberships: fz.memberships,
        firedRules: fz.fired,
        elasticity: { value: e, estimated: elasticity !== null },
        fuzzyTargetPct: r3(target),
        categoryMaxPct: Number(b.max_pct),
        category: b.category,
        optimiser: { baseline: opt.baseline, candidates: opt.candidates, chosen },
        transfer,
        reasons,
      },
    };
  }

  /** Another branch with spare demand for this product, after its own stock, net of an assumed transport cost. */
  private async transferCheck(c: Tx, b: any, surplus: number, loaded?: any[]) {
    if (surplus < 5 || b.days_left < 3) return null;
    const cands = loaded ?? await rows(
      c,
      `SELECT br.id, br.name, COALESCE(s.per_day, 0) AS per_day, COALESCE(st.q, 0) AS stock
         FROM branches br
         LEFT JOIN (SELECT branch_id, sum(quantity)::float / 28 AS per_day FROM sales_history WHERE variant_id = $2 AND sold_on >= (now() AT TIME ZONE 'Asia/Baku')::date - 28 GROUP BY branch_id) s ON s.branch_id = br.id
         LEFT JOIN (SELECT branch_id, sum(quantity_on_hand)::int AS q FROM sellable_batches WHERE variant_id = $2 GROUP BY branch_id) st ON st.branch_id = br.id
        WHERE br.id <> $1 AND br.status = 'active' AND br.deleted_at IS NULL`,
      [b.branch_id, b.variant_id],
    );
    let best: any = null;
    for (const x of cands) {
      const room = Math.floor(x.per_day * (b.days_left - 1) - x.stock);
      const qty = Math.min(surplus, room);
      if (qty >= 5 && (!best || qty > best.quantity))
        best = { branchId: x.id, branchName: x.name, quantity: qty, perDay: r3(x.per_day) };
    }
    if (!best) return null;
    const transportCost = 500; // 5 AZN assumed per transfer until the company configures a value
    const gain = Math.round(
      best.quantity * (Number(b.cost_price) || Number(b.purchase_price) || 0) - transportCost,
    );
    return gain > 0 ? { ...best, transportCostAssumed: transportCost, expectedGain: gain } : null;
  }

  async store(
    c: Tx,
    companyId: string,
    a: Analysis,
    campaignId: string | null = null,
  ): Promise<string> {
    await c.query(
      `UPDATE discount_proposals SET status = 'superseded' WHERE batch_id = $1 AND status = 'proposed' AND campaign_id IS NULL`,
      [a.batchId],
    );
    const r = await one(
      c,
      `INSERT INTO discount_proposals (company_id, branch_id, batch_id, variant_id, campaign_id, current_price, proposed_price, discount_pct, intensity, confidence, below_cost,
                                       expected_units, expected_unsold, expected_revenue, expected_profit, baseline_profit, expected_waste, explanation, engine_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
      [
        companyId,
        a.branchId,
        a.batchId,
        a.variantId,
        campaignId,
        a.price,
        a.proposedPrice,
        a.discountPct,
        a.intensity,
        a.confidence,
        a.belowCost,
        a.expected.units,
        a.expected.unsold,
        a.expected.revenue,
        a.expected.profit,
        a.expected.baselineProfit,
        a.expected.waste,
        JSON.stringify(a.explanation),
        String(a.explanation.engine),
      ],
    );
    return r.id;
  }

  /** Analyses every sellable batch near expiry in scope and stores a proposal where a discount is advised. */
  run(u: AuthUser, q: { branchId?: string; groupId?: string }) {
    const branch = scopedBranch(u, q.branchId);
    return this.db.tx(u, async (c) => {
      const lock = await one(c, `SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked`, [u.companyId + ':ai-run']);
      if (!lock?.locked) throw new BadRequestException('Bu şirkət üçün analiz artıq işləyir. Bir az sonra yeniləyin.');
      await c.query(
        `UPDATE discount_proposals SET status='expired' WHERE status='approved' AND valid_to<=now()`,
      );
      const cfg = await this.activeConfig(c, u.companyId!);
      const batches = await rows(
        c,
        `SELECT sb.*, sb.expires_on::text AS expires_on, v.full_name, ${imageExpr('v')} AS image_url,
          v.selling_price, v.cost_price, COALESCE(bi.local_price, v.selling_price) AS price,
          COALESCE(cat.max_discount_pct,50)::float AS max_pct, cat.name AS category,
          (sb.expires_on - (now() AT TIME ZONE 'Asia/Baku')::date) AS days_left
          FROM sellable_batches sb JOIN product_variants v ON v.id = sb.variant_id JOIN products p ON p.id = v.product_id
          LEFT JOIN categories cat ON cat.id = p.category_id
          LEFT JOIN branch_inventory bi ON bi.branch_id = sb.branch_id AND bi.variant_id = sb.variant_id
          WHERE sb.company_id = $4 AND app.discount_allowed(v.id) AND ($1::uuid IS NULL OR sb.branch_id = $1) AND ($2::uuid IS NULL OR p.group_id = $2)
            AND sb.expires_on - (now() AT TIME ZONE 'Asia/Baku')::date <= $3
            AND NOT EXISTS (SELECT 1 FROM discount_proposals dp WHERE dp.batch_id = sb.id AND (dp.status = 'approved' OR (dp.status='proposed' AND dp.campaign_id IS NOT NULL)))
          ORDER BY sb.expires_on`,
        [branch, q.groupId || null, ANALYSE_WITHIN_DAYS, u.companyId],
      );
      let proposed = 0;
      let monitored = 0;
      let failed = 0;
      let noHistory = 0;
      let provisional = 0;
      const variantIds = [...new Set(batches.map(b => b.variant_id))];
      // Fixed number of DB round trips, even for thousands of lots. RLS stays in this transaction.
      const histories = variantIds.length ? await rows(c, `SELECT branch_id,variant_id,sold_on::text AS day,
        sum(quantity)::int AS quantity,(sum(revenue)/NULLIF(sum(quantity),0))::bigint AS unit_price,
        sold_on >= (now() AT TIME ZONE 'Asia/Baku')::date - 28 AS recent,
        sold_on < (now() AT TIME ZONE 'Asia/Baku')::date AS past
        FROM sales_history WHERE variant_id=ANY($1::uuid[]) AND sold_on >= (now() AT TIME ZONE 'Asia/Baku')::date - 90
        GROUP BY branch_id,variant_id,sold_on ORDER BY sold_on`, [variantIds]) : [];
      const inventory = variantIds.length ? await rows(c, `SELECT id,variant_id,branch_id,quantity_on_hand,
        COALESCE(sum(quantity_on_hand) OVER(PARTITION BY branch_id,variant_id ORDER BY expires_on,id
          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::int AS ahead
        FROM sellable_batches WHERE variant_id=ANY($1::uuid[])`, [variantIds]) : [];
      const branches = variantIds.length ? await rows(c, `SELECT id,name FROM branches WHERE status='active' AND deleted_at IS NULL`) : [];
      const key = (branchId:string, variantId:string) => branchId + '|' + variantId;
      const sales = new Map<string,DailySale[]>();
      const recent = new Map<string,number>();
      const recentBranches = new Map<string,Set<string>>();
      const ahead = new Map<string,number>();
      const stock = new Map<string,number>();
      for (const h of histories) {
        const k = key(h.branch_id,h.variant_id);
        if(h.past) {
          const a = sales.get(k) ?? [];
          a.push({day:h.day,quantity:h.quantity,unitPrice:Number(h.unit_price??0)});
          sales.set(k,a);
        }
        if(h.recent) {
          recent.set(k,(recent.get(k)??0)+h.quantity/28);
          const ids = recentBranches.get(h.variant_id) ?? new Set<string>();
          ids.add(h.branch_id); recentBranches.set(h.variant_id,ids);
        }
      }
      for(const inv of inventory) {
        ahead.set(inv.id,inv.ahead);
        const k = key(inv.branch_id,inv.variant_id);
        stock.set(k,(stock.get(k)??0)+inv.quantity_on_hand);
      }
      const median = new Map<string,number>();
      const transfers = new Map<string,any[]>();
      for(const vid of variantIds) {
        const d = [...(recentBranches.get(vid)??[])].map(b=>recent.get(key(b,vid))??0).sort((a,b)=>a-b);
        median.set(vid,d.length ? (d[Math.floor((d.length-1)/2)]!+d[Math.floor(d.length/2)]!)/2 : 0);
        transfers.set(vid,branches.map(br=>({ ...br, per_day:recent.get(key(br.id,vid))??0, stock:stock.get(key(br.id,vid))??0 })));
      }
      const processed: Analysis[] = [];
      for (const batch of batches) {
        try {
          const k = key(batch.branch_id,batch.variant_id);
          const a = await this.analyse(c,u.companyId!,batch.id,cfg,undefined,{
            batch, sales:sales.get(k)??[], ahead:ahead.get(batch.id)??0, median:median.get(batch.variant_id)??0,
            transfers:(transfers.get(batch.variant_id)??[]).filter(br=>br.id!==batch.branch_id),
          });
          if(!a) continue;
          if ((a.explanation.forecast as {historyDays:number}).historyDays===0) noHistory++;
          processed.push(a);
        } catch(e:any) {
          failed++;
          this.log.error(`AI analysis failed for batch ${batch.id}: ${e?.message??e}`);
        }
      }
      // Bulk persist: two SQL statements per 250 lots, preserving original proposal/audit semantics.
      for(let offset=0;offset<processed.length;offset+=250) {
        const chunk=processed.slice(offset,offset+250);
        await c.query(`UPDATE discount_proposals SET status='superseded'
          WHERE batch_id=ANY($1::uuid[]) AND status='proposed' AND campaign_id IS NULL`,[chunk.map(a=>a.batchId)]);
        const offers=chunk.filter(a=>a.discountPct>0);
        monitored+=chunk.length-offers.length;
        if(!offers.length) continue;
        const result=await c.query(`INSERT INTO discount_proposals
          (company_id,branch_id,batch_id,variant_id,current_price,proposed_price,discount_pct,intensity,confidence,below_cost,
           expected_units,expected_unsold,expected_revenue,expected_profit,baseline_profit,expected_waste,explanation,engine_version)
          SELECT $1,x."branchId",x."batchId",x."variantId",x.price,x."proposedPrice",x."discountPct",x.intensity,x.confidence,x."belowCost",
           (x.expected->>'units')::numeric,(x.expected->>'unsold')::numeric,(x.expected->>'revenue')::bigint,
           (x.expected->>'profit')::bigint,(x.expected->>'baselineProfit')::bigint,(x.expected->>'waste')::bigint,x.explanation,x.explanation->>'engine'
          FROM jsonb_to_recordset($2::jsonb) AS x("branchId" uuid,"batchId" uuid,"variantId" uuid,price bigint,"proposedPrice" bigint,
           "discountPct" numeric,intensity numeric,confidence text,"belowCost" boolean,expected jsonb,explanation jsonb)
          WHERE EXISTS(SELECT 1 FROM sellable_batches sb WHERE sb.id=x."batchId" AND sb.company_id=$1 AND app.discount_allowed(sb.variant_id))
            AND NOT EXISTS(SELECT 1 FROM discount_proposals dp WHERE dp.batch_id=x."batchId" AND
              (dp.status='approved' OR (dp.status='proposed' AND dp.campaign_id IS NOT NULL)))
          RETURNING explanation->>'provisional' AS provisional`,[u.companyId,JSON.stringify(offers)]);
        proposed+=result.rowCount??0;
        provisional+=result.rows.filter(r=>r.provisional==='true').length;
        monitored+=offers.length-(result.rowCount??0);
      }
      if (failed && failed === batches.length)
        throw new BadRequestException('AI analizi alınmadı. Server jurnalını yoxlayın.');
      if (proposed > 0) {
        // A notification problem must not lose the proposals that were just stored.
        await c.query('SAVEPOINT ai_notify');
        try {
          await this.notify.toPermission(
            c,
            u.companyId!,
            'discount.approve',
            {
              kind: 'ai_proposals',
              title: `AI: ${proposed} yeni endirim təklifi / new discount proposals`,
              link: '/discounts',
            },
            branch,
          );
          await c.query('RELEASE SAVEPOINT ai_notify');
        } catch (e: any) {
          await c.query('ROLLBACK TO SAVEPOINT ai_notify');
          this.log.error(`AI notification failed: ${e?.message ?? e}`);
        }
      }
      await this.audit.record(c, {
        companyId: u.companyId,
        branchId: branch,
        actorUserId: u.id,
        action: 'ai.run',
        entityType: 'discount_proposal',
        metadata: { analysed: batches.length, proposed, monitored, failed, noHistory, provisional },
      });
      return { analysed: proposed + monitored + failed, proposed, monitored, failed, noHistory, provisional };
    });
  }

  /** Read-only simulation for one batch (nothing stored). */
  simulate(u: AuthUser, batchId: string) {
    return this.db.tx(u, async (c) => {
      const b = await one(c, `SELECT branch_id FROM product_batches WHERE id = $1`, [batchId]);
      if (!b) throw new NotFoundException();
      assertBranchAccess(u, b.branch_id);
      const a = await this.analyse(c, u.companyId!, batchId);
      if (!a)
        throw new BadRequestException('This batch is not sellable (expired, empty or blocked)');
      return a;
    });
  }

  proposals(u: AuthUser, q: { status?: string; branchId?: string }) {
    const branch = scopedBranch(u, q.branchId);
    return this.db.tx(u, (c) =>
      rows(
        c,
        `SELECT dp.id, dp.journal_at, dp.batch_id, dp.branch_id, br.name AS branch_name, dp.variant_id, v.full_name, v.sku, pb.lot_number, pb.expires_on, pb.quantity_on_hand,
                (pb.expires_on - (now() AT TIME ZONE 'Asia/Baku')::date) AS days_left, g.name AS group_name,
                dp.current_price, dp.proposed_price, dp.discount_pct::float, dp.intensity::float, dp.confidence, dp.below_cost,
                COALESCE(NULLIF(v.cost_price, 0), pb.purchase_price, 0) AS cost_price, ${imageExpr('v')} AS image_url,
                dp.expected_units::float, dp.expected_unsold::float, dp.expected_revenue, dp.expected_profit, dp.baseline_profit, dp.expected_waste,
                dp.explanation, dp.status, dp.campaign_id, dp.created_at, dp.decided_at, d.full_name AS decided_name, dp.decision_note
           FROM discount_proposals dp JOIN product_batches pb ON pb.id = dp.batch_id JOIN branches br ON br.id = dp.branch_id
           JOIN product_variants v ON v.id = dp.variant_id JOIN products p ON p.id = v.product_id JOIN product_groups g ON g.id = p.group_id
           LEFT JOIN users d ON d.id = dp.decided_by
          WHERE v.deleted_at IS NULL AND (dp.status NOT IN ('approved','proposed') OR
            (app.discount_allowed(v.id) AND COALESCE(NULLIF(v.cost_price,0),pb.purchase_price,0) BETWEEN 1 AND dp.proposed_price
            AND pb.expires_on > (now() AT TIME ZONE 'Asia/Baku')::date AND pb.quantity_on_hand>0 AND pb.status IN ('active','discounted')))
            AND ($1::text IS NULL OR dp.status = $1) AND ($2::uuid IS NULL OR dp.branch_id = $2)
          ORDER BY (dp.status = 'proposed') DESC, pb.expires_on, dp.created_at DESC LIMIT 500`,
        [q.status || null, branch],
      ),
    );
  }

  addToJournal(u: AuthUser, id: string) {
    return this.db.tx(u, async (c) => {
      const row = await one(
        c,
        `UPDATE discount_proposals d SET journal_at=COALESCE(journal_at,now())
        FROM sellable_batches sb JOIN product_variants v ON v.id=sb.variant_id
        WHERE d.id=$1 AND d.batch_id=sb.id AND d.company_id=$2 AND ($3::uuid IS NULL OR d.branch_id=$3)
          AND d.status='approved' AND d.valid_from<=now() AND d.valid_to>now()
          AND app.discount_allowed(v.id) AND COALESCE(NULLIF(v.cost_price,0),sb.purchase_price,0) BETWEEN 1 AND d.proposed_price
        RETURNING d.id`,
        [id, u.companyId, scopedBranch(u, undefined)],
      );
      if (!row) throw new BadRequestException('Aktiv və təsdiq olunmuş endirim tələb olunur.');
      return row;
    });
  }

  journal(u: AuthUser, q: { branchId?: string; size?: string; campaignId?: string }) {
    const branch = scopedBranch(u, q.branchId);
    const requestedSize =
      q.size === 'all' ? null : Math.min(90, Math.max(9, Math.round(Number(q.size) || 36)));
    return this.db.tx(u, async (c) => {
      const list = await rows(
        c,
        `WITH cand AS (
           SELECT sb.id AS batch_id, sb.branch_id, sb.variant_id, sb.quantity_on_hand, sb.purchase_price,
                  (sb.expires_on - (now() AT TIME ZONE 'Asia/Baku')::date)::int AS days_left
             FROM sellable_batches sb
            WHERE ($1::uuid IS NULL OR sb.branch_id = $1) AND app.discount_allowed(sb.variant_id)
            ORDER BY sb.variant_id, sb.expires_on, sb.quantity_on_hand DESC
         )
         SELECT c.batch_id, c.branch_id, br.name AS branch_name, c.variant_id, c.days_left, c.quantity_on_hand,
                v.full_name, v.sku, g.name AS group_name, ${imageExpr('v')} AS image_url,
                COALESCE(bi.local_price, v.selling_price)::bigint AS price,
                COALESCE(NULLIF(v.cost_price, 0), c.purchase_price, 0)::bigint AS cost,
                COALESCE(cat.max_discount_pct, 50)::float AS max_pct,
                dp.id AS proposal_id, dp.discount_pct::float AS dp_pct, dp.proposed_price AS dp_price, dp.current_price AS dp_current, dp.status AS dp_status
           FROM cand c
           JOIN product_variants v ON v.id = c.variant_id JOIN products p ON p.id = v.product_id JOIN product_groups g ON g.id = p.group_id
           JOIN branches br ON br.id = c.branch_id
           LEFT JOIN categories cat ON cat.id = p.category_id
           LEFT JOIN branch_inventory bi ON bi.branch_id = c.branch_id AND bi.variant_id = c.variant_id
           JOIN LATERAL (
             SELECT d.id, d.discount_pct, d.proposed_price, d.current_price, d.status FROM discount_proposals d
              WHERE d.batch_id = c.batch_id AND d.status = 'approved' AND ($2::uuid IS NULL OR d.campaign_id=$2) AND d.journal_at IS NOT NULL AND ($2::uuid IS NOT NULL OR now() >= d.valid_from) AND now() < d.valid_to
              ORDER BY (d.status = 'approved') DESC, d.discount_pct DESC LIMIT 1) dp ON true`,
        [branch, q.campaignId ?? null],
      );
      const defaultPct = { critical: 15, high: 10, medium: 10, low: 5 } as const;
      type Band = keyof typeof defaultPct;
      const bandOf = (d: number): Band =>
        d <= 2 ? 'critical' : d <= 5 ? 'high' : d <= 10 ? 'medium' : 'low';
      const items = [] as any[];
      for (const r of list as any[]) {
        const band = bandOf(r.days_left);
        const pct = Number(r.dp_pct);
        const proposed = Number(r.dp_price);
        const current = Number(r.dp_current);
        const source = 'ai';
        if (!(Number(r.cost) > 0) || proposed < Number(r.cost) || proposed >= current) continue;
        if (!(pct > 0) || r.days_left <= 0) continue;
        items.push({
          id: r.proposal_id ?? r.batch_id,
          batch_id: r.batch_id,
          variant_id: r.variant_id,
          full_name: r.full_name,
          sku: r.sku,
          group_name: r.group_name,
          image_url: r.image_url,
          branch_id: r.branch_id,
          branch_name: r.branch_name,
          current_price: current,
          proposed_price: proposed,
          discount_pct: pct,
          days_left: r.days_left,
          quantity_on_hand: r.quantity_on_hand,
          status: r.proposal_id ? r.dp_status : 'suggested',
          band,
          source,
        });
      }
      const byBand = (b: Band) =>
        items
          .filter((i) => i.band === b)
          .sort(
            (a, b2) =>
              Number(b2.source === 'ai') - Number(a.source === 'ai') ||
              b2.discount_pct - a.discount_pct ||
              a.days_left - b2.days_left,
          );
      const pools: Record<Band, any[]> = {
        critical: byBand('critical'),
        high: byBand('high'),
        medium: byBand('medium'),
        low: byBand('low'),
      };
      const available = {
        critical: pools.critical.length,
        high: pools.high.length,
        medium: pools.medium.length,
        low: pools.low.length,
      };
      const size = requestedSize ?? items.length;
      const quota = { critical: Math.round(size * 0.8), high: Math.round(size * 0.15), rest: 0 };
      quota.rest = Math.max(0, size - quota.critical - quota.high);
      const chosen: any[] = [];
      const take = (arr: any[], n: number) => {
        for (const item of arr.splice(0, n)) chosen.push(item);
      };
      take(pools.critical, quota.critical);
      take(pools.high, quota.high);
      // The last 5% alternate between the medium and the low group.
      for (let i = 0; i < quota.rest && (pools.medium.length || pools.low.length); i++)
        take(
          i % 2 === 0 && pools.medium.length
            ? pools.medium
            : pools.low.length
              ? pools.low
              : pools.medium,
          1,
        );
      // Gaps are filled from what is left, most urgent group first.
      for (const b of ['critical', 'high', 'medium', 'low'] as Band[])
        if (chosen.length < size) take(pools[b], size - chosen.length);
      chosen.sort(
        (a, b) =>
          String(a.group_name ?? '').localeCompare(String(b.group_name ?? '')) ||
          b.discount_pct - a.discount_pct,
      );
      const picked = { critical: 0, high: 0, medium: 0, low: 0 };
      for (const i of chosen) picked[i.band as Band]++;
      return {
        items: chosen,
        summary: {
          target: size,
          total: chosen.length,
          picked,
          available,
          fromAi: chosen.filter((i) => i.source === 'ai').length,
          fromDefault: chosen.filter((i) => i.source === 'default').length,
        },
      };
    });
  }

  /** Records that the journal was printed or downloaded (the permission is checked by the controller). */
  journalExported(
    u: AuthUser,
    b: { branchId?: string | null; count: number; kind: 'print' | 'pdf' },
  ) {
    return this.db.tx(u, async (c) => {
      await this.audit.record(c, {
        companyId: u.companyId,
        branchId: b.branchId ?? u.branchId ?? null,
        actorUserId: u.id,
        action: 'journal.exported',
        entityType: 'journal',
        metadata: { count: b.count, kind: b.kind },
      });
      return { ok: true };
    });
  }

  /**
   * Journal for a chosen day (for example Valentine's Day): the stock that will still be sellable that day but close to
   * expiry, with the discount the AI would advise then. A forecast only: nothing is stored or approved.
   */
  preview(u: AuthUser, q: { date?: string; branchId?: string }) {
    const date = String(q.date ?? '');
    const today = todayBaku();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)))
      throw new BadRequestException('date must be YYYY-MM-DD');
    const ahead = Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);
    if (ahead < 0 || ahead > 400)
      throw new BadRequestException('date must be between today and 400 days ahead');
    const branch = scopedBranch(u, q.branchId);
    return this.db.tx(u, async (c) => {
      const cfg = await this.activeConfig(c, u.companyId!);
      const batches = await rows(
        c,
        `SELECT sb.id, g.name AS group_name FROM sellable_batches sb
           JOIN product_variants v ON v.id = sb.variant_id JOIN products p ON p.id = v.product_id JOIN product_groups g ON g.id = p.group_id
          WHERE sb.company_id = $1 AND ($2::uuid IS NULL OR sb.branch_id = $2)
            AND sb.expires_on > $3::date AND sb.expires_on <= $3::date + $4::int
          ORDER BY sb.expires_on LIMIT 800`,
        [u.companyId, branch, date, ANALYSE_WITHIN_DAYS],
      );
      const items: any[] = [];
      let failed = 0;
      for (const b of batches) {
        await c.query('SAVEPOINT ai_preview');
        try {
          const a = await this.analyse(c, u.companyId!, b.id, cfg, date);
          if (a && a.discountPct > 0)
            items.push({
              id: a.batchId,
              variant_id: a.variantId,
              full_name: a.product,
              group_name: b.group_name,
              image_url: a.imageUrl,
              current_price: a.price,
              proposed_price: a.proposedPrice,
              discount_pct: a.discountPct,
              days_left: a.daysLeft,
              status: 'forecast',
            });
          await c.query('RELEASE SAVEPOINT ai_preview');
        } catch (e: any) {
          await c.query('ROLLBACK TO SAVEPOINT ai_preview');
          failed++;
          this.log.error(`Forecast failed for batch ${b.id}: ${e?.message ?? e}`);
        }
      }
      return { date, analysed: batches.length, failed, items };
    });
  }

  events(u: AuthUser) {
    return this.db.tx(u, (c) =>
      rows(
        c,
        `SELECT id, event_date::text AS date, name, theme FROM journal_events ORDER BY event_date, created_at`,
      ),
    );
  }

  addEvent(u: AuthUser, b: { date: string; name: string; theme?: string | null }) {
    return this.db.tx(u, async (c) => {
      const r = await one(
        c,
        `INSERT INTO journal_events (company_id, event_date, name, theme, created_by) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, event_date::text AS date, name, theme`,
        [u.companyId, b.date, b.name, b.theme ?? null, u.id],
      );
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'journal.event_added',
        entityType: 'journal_event',
        entityId: r.id,
        after: { date: b.date, name: b.name },
      });
      return r;
    });
  }

  removeEvent(u: AuthUser, id: string) {
    return this.db.tx(u, async (c) => {
      const r = await one(c, `DELETE FROM journal_events WHERE id = $1 RETURNING id, name`, [id]);
      if (!r) throw new NotFoundException();
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'journal.event_removed',
        entityType: 'journal_event',
        entityId: id,
        before: { name: r.name },
      });
      return { ok: true };
    });
  }

  /** Approving puts the discounted price live for this batch only, until it expires. */
  private async ensureApprovalEligible(c: Tx, p: any) {
    const eligible = await one(
      c,
      `SELECT pb.id FROM sellable_batches sb
      JOIN product_batches pb ON pb.id=sb.id JOIN product_variants v ON v.id=pb.variant_id
      JOIN products pr ON pr.id=v.product_id LEFT JOIN categories cat ON cat.id=pr.category_id
      LEFT JOIN branch_inventory bi ON bi.variant_id=v.id AND bi.branch_id=pb.branch_id
      WHERE pb.id=$1 AND v.id=$2 AND app.discount_allowed(v.id)
        AND COALESCE(NULLIF(v.cost_price,0),pb.purchase_price,0) BETWEEN 1 AND $3::bigint
        AND $3::bigint < COALESCE(bi.local_price,v.selling_price)
        AND $4::numeric <= COALESCE(cat.max_discount_pct,50)
        AND NOT EXISTS(SELECT 1 FROM discount_proposals other WHERE other.batch_id=pb.id AND other.status='approved' AND other.valid_to>now()) FOR UPDATE OF pb,v`,
      [p.batch_id, p.variant_id, p.proposed_price, p.discount_pct],
    );
    if (!eligible) throw new BadRequestException('Endirim uyğun deyil. Analizi yeniləyin.');
  }

  async applyApproval(c: Tx, u: AuthUser, p: any, source: 'manual' | 'campaign') {
    await this.ensureApprovalEligible(c, p);
    await c.query(
      `UPDATE discount_proposals SET status = 'approved', decided_by = $2, decided_at = now(), journal_at=now(),
              valid_from = GREATEST(now(),COALESCE((SELECT starts_at FROM discount_campaigns WHERE id=campaign_id),now())),
              valid_to = LEAST(((SELECT expires_on FROM product_batches WHERE id = batch_id)::timestamp AT TIME ZONE 'Asia/Baku'), COALESCE((SELECT ends_at FROM discount_campaigns WHERE id=campaign_id),'infinity'::timestamptz)) WHERE id = $1`,
      [p.id, u.id],
    );
    await c.query(
      `UPDATE product_batches SET status = 'discounted' WHERE id = $1 AND status = 'active' AND EXISTS (SELECT 1 FROM discount_proposals WHERE id=$2 AND valid_from<=now())`,
      [p.batch_id, p.id],
    );
    await c.query(
      `INSERT INTO price_history (company_id, branch_id, variant_id, price, source, campaign_id, changed_by,valid_from,valid_to) SELECT $1,$2,$3,$4,$5,$6,$7,valid_from,valid_to FROM discount_proposals WHERE id=$8`,
      [
        p.company_id,
        p.branch_id,
        p.variant_id,
        p.proposed_price,
        source,
        p.campaign_id,
        u.id,
        p.id,
      ],
    );
  }

  decide(u: AuthUser, id: string, decision: 'approved' | 'rejected', note: string | null) {
    requireCompanyAdmin(u);
    return this.db.tx(u, async (c) => {
      const p = await one(
        c,
        `SELECT dp.*, (pb.expires_on - (now() AT TIME ZONE 'Asia/Baku')::date) AS days_left FROM discount_proposals dp JOIN product_batches pb ON pb.id = dp.batch_id WHERE dp.id = $1 FOR UPDATE OF dp`,
        [id],
      );
      if (!p) throw new NotFoundException();
      assertBranchAccess(u, p.branch_id);
      if (p.status !== 'proposed') throw new BadRequestException(`Already ${p.status}`);
      if (p.campaign_id)
        throw new BadRequestException('Kampaniyanı Kampaniyalar bölməsində təsdiqləyin');
      if (decision === 'approved') {
        if (p.days_left <= 0) throw new BadRequestException('Batch has expired');
        await this.applyApproval(c, u, p, 'manual');
      } else {
        await c.query(
          `UPDATE discount_proposals SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`,
          [id, u.id, note],
        );
      }
      if (note && decision === 'approved')
        await c.query(`UPDATE discount_proposals SET decision_note = $2 WHERE id = $1`, [id, note]);
      await this.audit.record(c, {
        companyId: u.companyId,
        branchId: p.branch_id,
        actorUserId: u.id,
        action: `discount.${decision}`,
        entityType: 'discount_proposal',
        entityId: id,
        after: { pct: Number(p.discount_pct), price: Number(p.proposed_price) },
        metadata: { note },
      });
      return { ok: true, status: decision };
    });
  }

  /** Ends an approved discount early: the batch goes back to its normal price. */
  endDiscount(u: AuthUser, id: string) {
    return this.db.tx(u, async (c) => {
      const p = await one(c, `SELECT * FROM discount_proposals WHERE id = $1 FOR UPDATE`, [id]);
      if (!p) throw new NotFoundException();
      assertBranchAccess(u, p.branch_id);
      if (p.status !== 'approved')
        throw new BadRequestException('Only an approved discount can be ended');
      await c.query(
        `UPDATE discount_proposals SET valid_to = now(), status = 'expired' WHERE id = $1`,
        [id],
      );
      await c.query(
        `UPDATE product_batches SET status = 'active' WHERE id = $1 AND status = 'discounted'`,
        [p.batch_id],
      );
      await c.query(`UPDATE campaign_items SET status = 'removed' WHERE proposal_id = $1`, [id]);
      await c.query(
        `INSERT INTO price_history (company_id, branch_id, variant_id, price, source, changed_by) VALUES ($1, $2, $3, $4, 'manual', $5)`,
        [p.company_id, p.branch_id, p.variant_id, p.current_price, u.id],
      );
      await this.audit.record(c, {
        companyId: u.companyId,
        branchId: p.branch_id,
        actorUserId: u.id,
        action: 'discount.ended',
        entityType: 'discount_proposal',
        entityId: id,
      });
      return { ok: true };
    });
  }
}

function validateConfig(cfg: FuzzyConfig) {
  if (!cfg?.inputs || !cfg.output || !Array.isArray(cfg.rules))
    throw new BadRequestException('Config needs inputs, output and rules');
  const [lo, hi] = cfg.discountRange ?? [];
  if (!(lo >= 0 && hi <= 90 && lo < hi))
    throw new BadRequestException('discountRange must be within 0..90 with min < max');
  for (const r of cfg.rules) {
    if (!(r.then in cfg.output))
      throw new BadRequestException(`Rule ${r.id}: unknown output ${r.then}`);
    for (const [input, cats] of Object.entries(r.if)) {
      const sets = (cfg.inputs as any)[input];
      if (!sets) throw new BadRequestException(`Rule ${r.id}: unknown input ${input}`);
      for (const cat of cats as string[])
        if (!(cat in sets))
          throw new BadRequestException(`Rule ${r.id}: unknown set ${input}.${cat}`);
    }
  }
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
