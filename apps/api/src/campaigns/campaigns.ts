import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { AiModule } from '../ai/ai.controller';
import { AiService } from '../ai/ai.service';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermissions, type AuthUser } from '../common/auth-user';
import { Db, one, rows, type Tx } from '../common/db.service';
import { parse, todayBaku } from '../common/http';
import { campaignPolicy } from '../workflows/campaign-policy';
import { registerVote, requireCompanyAdmin } from '../workflows/votes';
import { NotifyService } from '../notify/notify.service';

const CreateSchema = z.object({
  groupId: z.string().uuid().optional(),
  reason: z.string().trim().min(2).max(500).optional(),
  automatic: z.boolean().optional(),
  name: z.string().trim().min(2).max(120),
  startsAt: z
    .string()
    .datetime({ offset: true })
    .or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  endsAt: z
    .string()
    .datetime({ offset: true })
    .or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  branchIds: z.array(z.string().uuid()).optional(),
});

@Injectable()
export class CampaignsService {
  constructor(
    private readonly db: Db,
    private readonly ai: AiService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}

  list(u: AuthUser) {
    return this.db.tx(u, (c) =>
      rows(
        c,
        `SELECT dc.*, CASE WHEN dc.status='active' AND dc.ends_at<=now() THEN 'ended' ELSE dc.status END AS status, g.name AS group_name, g.code AS group_code, cu.full_name AS created_name, au.full_name AS approved_name,
                (SELECT count(*)::int FROM campaign_items ci WHERE ci.campaign_id = dc.id) AS items,
                (SELECT count(*)::int FROM company_decision_votes v WHERE v.kind='campaign' AND v.subject_id=dc.id AND v.vote='approved') AS votes,
                (SELECT COALESCE(avg(dp.discount_pct), 0)::float FROM campaign_items ci JOIN discount_proposals dp ON dp.id = ci.proposal_id WHERE ci.campaign_id = dc.id) AS avg_pct,
                (SELECT COALESCE(sum(dp.expected_profit - dp.baseline_profit), 0)::bigint FROM campaign_items ci JOIN discount_proposals dp ON dp.id = ci.proposal_id WHERE ci.campaign_id = dc.id) AS expected_gain
           FROM discount_campaigns dc LEFT JOIN product_groups g ON g.id = dc.group_id
           LEFT JOIN users cu ON cu.id = dc.created_by LEFT JOIN users au ON au.id = dc.approved_by
          ORDER BY dc.created_at DESC LIMIT 200`,
      ),
    );
  }

  detail(u: AuthUser, id: string) {
    return this.db.tx(u, async (c) => {
      const camp = await one(
        c,
        `SELECT dc.*, CASE WHEN dc.status='active' AND dc.ends_at<=now() THEN 'ended' ELSE dc.status END AS status, g.name AS group_name, (SELECT vote FROM company_decision_votes WHERE kind='campaign' AND subject_id=dc.id AND user_id=$2) AS my_vote FROM discount_campaigns dc LEFT JOIN product_groups g ON g.id = dc.group_id WHERE dc.id = $1`,
        [id, u.id],
      );
      if (!camp) throw new NotFoundException();
      const items = await rows(
        c,
        `SELECT ci.id, ci.status, ci.price, ci.ends_at, pb.id AS batch_id, pb.lot_number, pb.expires_on, pb.quantity_on_hand, br.name AS branch_name,
                v.full_name, v.sku, dp.id AS proposal_id, dp.current_price, dp.discount_pct::float, dp.confidence, dp.below_cost, dp.expected_units::float,
                dp.expected_profit, dp.baseline_profit, dp.explanation->'reasons' AS reasons,
                (pb.expires_on - (now() AT TIME ZONE 'Asia/Baku')::date) AS days_left,
                (SELECT COALESCE(sum(sh.quantity), 0)::int FROM sales_history sh WHERE sh.batch_id = pb.id AND sh.sold_on >= $2::date) AS sold_since_start
           FROM campaign_items ci JOIN product_batches pb ON pb.id = ci.batch_id JOIN branches br ON br.id = pb.branch_id
           JOIN product_variants v ON v.id = pb.variant_id JOIN discount_proposals dp ON dp.id = ci.proposal_id
          WHERE ci.campaign_id = $1 ORDER BY pb.expires_on`,
        [id, camp.starts_at],
      );
      return { ...camp, items };
    });
  }

  private async suggest(c: Tx, u: AuthUser) {
    const today = todayBaku();
    const counts = await one(
      c,
      `SELECT count(DISTINCT p.category_id) FILTER(WHERE sb.expires_on-$1::date<=2)::int AS critical_categories,
      count(DISTINCT sb.variant_id) FILTER(WHERE sb.expires_on-$1::date<=2)::int AS critical_products,
      count(DISTINCT sb.variant_id) FILTER(WHERE sb.expires_on-$1::date BETWEEN 3 AND 5)::int AS high_products
      FROM sellable_batches sb JOIN product_variants v ON v.id=sb.variant_id JOIN products p ON p.id=v.product_id
      WHERE sb.company_id=$2 AND sb.expires_on-$1::date BETWEEN 1 AND 5
      AND NOT EXISTS (SELECT 1 FROM discount_proposals d WHERE d.batch_id=sb.id AND ((d.status='approved' AND d.valid_to>now()) OR (d.status='proposed' AND d.campaign_id IS NOT NULL)))`,
      [today, u.companyId],
    );
    const event = await one(
      c,
      `SELECT name,event_date::text AS date,theme FROM journal_events WHERE company_id=$1 AND event_date BETWEEN $2::date AND $2::date+10 ORDER BY event_date LIMIT 1`,
      [u.companyId, today],
    );
    const plan = campaignPolicy(
      today,
      counts.critical_categories,
      counts.critical_products,
      counts.high_products,
      event,
    );
    const recent = await one(
      c,
      `SELECT id, created_at + make_interval(days => suggestion_interval_days) AS next_at
      FROM discount_campaigns WHERE company_id=$1 AND automatic AND
      (created_at + make_interval(days => suggestion_interval_days)>now() OR status='pending_approval')
      ORDER BY next_at DESC LIMIT 1`,
      [u.companyId],
    );
    return {
      ...plan,
      eligible: plan.eligible && !recent,
      cooldown: !!recent,
      nextSuggestionAt: recent?.next_at ?? null,
    };
  }

  suggestions(u: AuthUser) {
    requireCompanyAdmin(u);
    return this.db.tx(u, (c) => this.suggest(c, u));
  }

  /** One campaign for a product group; each batch gets its own discount from the engine (never one flat rate). */
  create(u: AuthUser, body: z.infer<typeof CreateSchema>) {
    const startsAt = new Date(
      body.startsAt.length === 10 ? `${body.startsAt}T00:00:00+04:00` : body.startsAt,
    );
    const endsAt = new Date(
      body.endsAt.length === 10 ? `${body.endsAt}T23:59:59+04:00` : body.endsAt,
    );
    if (
      !Number.isFinite(+startsAt) ||
      !Number.isFinite(+endsAt) ||
      endsAt <= startsAt ||
      endsAt <= new Date()
    )
      throw new BadRequestException('Kampaniya tarixləri düzgün deyil');
    requireCompanyAdmin(u);
    if (body.automatic && (body.groupId || body.branchIds?.length))
      throw new BadRequestException('Avtomatik kampaniya bütün şirkət üçündür');
    return this.db.tx(u, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        u.companyId + ':campaign',
      ]);
      const plan = body.automatic ? await this.suggest(c, u) : null;
      if (plan && !plan.eligible)
        throw new BadRequestException('Hazırda yeni kampaniya üçün şərtlər ödənilmir');
      if (!body.automatic && !body.groupId) throw new BadRequestException('Məhsul qrupu seçin');
      const g = body.groupId
        ? await one(c, `SELECT id, name FROM product_groups WHERE id = $1 AND deleted_at IS NULL`, [
            body.groupId,
          ])
        : null;
      if (body.groupId && !g) throw new NotFoundException('Group not found');
      const camp = await one(
        c,
        `INSERT INTO discount_campaigns (company_id, group_id, name, status, starts_at, ends_at, created_by,reason,theme,automatic,suggestion_interval_days)
      VALUES ($1, $2, $3, 'pending_approval', $4, $5, $6,$7,$8,$9,$10) RETURNING id`,
        [
          u.companyId,
          g?.id ?? null,
          body.name,
          startsAt,
          endsAt,
          u.id,
          plan?.reason ?? body.reason ?? 'Əl ilə planlaşdırılmış kampaniya',
          plan?.theme ?? 'classic',
          !!plan,
          plan?.suggestionIntervalDays ?? 7,
        ],
      );
      const batches = await rows(
        c,
        `SELECT sb.id, sb.expires_on FROM sellable_batches sb JOIN product_variants v ON v.id = sb.variant_id JOIN products p ON p.id = v.product_id
          WHERE ($1::uuid IS NULL OR p.group_id = $1) AND ($2::uuid[] IS NULL OR sb.branch_id = ANY ($2))
            AND sb.expires_on > ($3::timestamptz AT TIME ZONE 'Asia/Baku')::date
            AND (NOT $4::boolean OR sb.expires_on - (now() AT TIME ZONE 'Asia/Baku')::date BETWEEN 1 AND 5)
            AND NOT EXISTS (SELECT 1 FROM discount_proposals dp WHERE dp.batch_id = sb.id AND ((dp.status = 'approved' AND dp.valid_to>now()) OR (dp.status='proposed' AND dp.campaign_id IS NOT NULL)))
            ORDER BY CASE WHEN sb.expires_on-(now() AT TIME ZONE 'Asia/Baku')::date BETWEEN 3 AND 5 THEN 0 ELSE 1 END,sb.expires_on`,
        [g?.id ?? null, body.branchIds?.length ? body.branchIds : null, startsAt, !!plan],
      );
      const cfg = await this.ai.activeConfig(c, u.companyId!);
      let included = 0;
      let skipped = 0;
      for (const b of batches) {
        const a = await this.ai.analyse(c, u.companyId!, b.id, cfg);
        if (!a || a.discountPct === 0) {
          skipped++;
          continue;
        }
        const pid = await this.ai.store(c, u.companyId!, a, camp.id);
        const batchEnd = new Date(
          `${String(b.expires_on instanceof Date ? b.expires_on.toISOString().slice(0, 10) : b.expires_on)}T00:00:00+04:00`,
        );
        await c.query(
          `INSERT INTO campaign_items (company_id, campaign_id, proposal_id, batch_id, price, ends_at) VALUES ($1, $2, $3, $4, $5, $6)`,
          [u.companyId, camp.id, pid, b.id, a.proposedPrice, batchEnd < endsAt ? batchEnd : endsAt],
        );
        included++;
      }
      if (!included) throw new BadRequestException('Uyğun endirimli məhsul tapılmadı');
      await c.query(
        `INSERT INTO approval_requests (company_id, kind, subject_id, payload, requested_by) VALUES ($1, 'campaign', $2, $3, $4)`,
        [
          u.companyId,
          camp.id,
          JSON.stringify({
            product: `${g?.name ?? 'Məhsullar'}: ${body.name}`,
            campaignId: camp.id,
            items: included,
          }),
          u.id,
        ],
      );
      await this.notify.toPermission(c, u.companyId!, 'campaign.approve', {
        kind: 'campaign_pending',
        title: `Kampaniya təsdiq gözləyir / Campaign awaits approval: ${body.name}`,
        link: `/campaigns`,
      });
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'campaign.created',
        entityType: 'discount_campaign',
        entityId: camp.id,
        after: { group: g?.name ?? null, included, skipped },
      });
      return { id: camp.id, included, skipped };
    });
  }

  decide(u: AuthUser, id: string, decision: 'approved' | 'rejected', note: string | null) {
    return this.db.tx(u, async (c) => {
      const camp = await one(c, `SELECT * FROM discount_campaigns WHERE id = $1 FOR UPDATE`, [id]);
      if (!camp) throw new NotFoundException();
      if (camp.status !== 'pending_approval')
        throw new BadRequestException(`Campaign is ${camp.status}`);
      const vote = await registerVote(c, u, 'campaign', id, decision);
      if (vote.status === 'pending') return { ok: true, ...vote };
      decision = vote.status;
      const items = await rows(
        c,
        `SELECT ci.id AS item_id, dp.* FROM campaign_items ci JOIN discount_proposals dp ON dp.id = ci.proposal_id JOIN product_batches pb ON pb.id = ci.batch_id
                                    WHERE ci.campaign_id = $1 AND dp.status = 'proposed' AND ci.ends_at>GREATEST(now(),$2::timestamptz) AND pb.expires_on > (now() AT TIME ZONE 'Asia/Baku')::date`,
        [id, camp.starts_at],
      );
      if (decision === 'approved') {
        if (!items.length || new Date(camp.ends_at) <= new Date())
          throw new BadRequestException('Kampaniyada uyğun məhsul qalmayıb');
        for (const it of items) await this.ai.applyApproval(c, u, it, 'campaign');
        await c.query(
          `UPDATE campaign_items SET status=CASE WHEN proposal_id IN (SELECT id FROM discount_proposals WHERE campaign_id=$1 AND status='approved') THEN 'active' ELSE 'removed' END WHERE campaign_id=$1 AND status='pending'`,
          [id],
        );
        await c.query(
          `UPDATE discount_campaigns SET status = 'active', approved_by = $2, approved_at = now() WHERE id = $1`,
          [id, u.id],
        );
      } else {
        await c.query(
          `UPDATE discount_proposals SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3 WHERE campaign_id = $1 AND status = 'proposed'`,
          [id, u.id, note],
        );
        await c.query(`UPDATE campaign_items SET status = 'removed' WHERE campaign_id = $1`, [id]);
        await c.query(
          `UPDATE discount_campaigns SET status = 'rejected', approved_by = $2, approved_at = now() WHERE id = $1`,
          [id, u.id],
        );
      }
      await c.query(
        `UPDATE approval_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE kind = 'campaign' AND subject_id = $1 AND status = 'pending'`,
        [id, decision, u.id, note],
      );
      if (camp.created_by)
        await this.notify.toUser(c, camp.company_id, camp.created_by, {
          kind: 'campaign_result',
          title: `${camp.name}: ${decision === 'approved' ? 'təsdiqləndi / approved' : 'rədd edildi / rejected'}`,
          link: '/campaigns',
        });
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: `campaign.${decision}`,
        entityType: 'discount_campaign',
        entityId: id,
        metadata: { items: items.length, note },
      });
      return { ok: true, status: decision };
    });
  }

  end(u: AuthUser, id: string) {
    return this.db.tx(u, async (c) => {
      const camp = await one(c, `SELECT * FROM discount_campaigns WHERE id = $1 FOR UPDATE`, [id]);
      if (!camp) throw new NotFoundException();
      if (camp.status !== 'active')
        throw new BadRequestException('Only an active campaign can be ended');
      const live = await rows(
        c,
        `SELECT dp.* FROM campaign_items ci JOIN discount_proposals dp ON dp.id = ci.proposal_id WHERE ci.campaign_id = $1 AND ci.status = 'active'`,
        [id],
      );
      for (const p of live) {
        await c.query(
          `UPDATE discount_proposals SET status = 'expired', valid_to = now() WHERE id = $1`,
          [p.id],
        );
        await c.query(
          `UPDATE product_batches SET status = 'active' WHERE id = $1 AND status = 'discounted'`,
          [p.batch_id],
        );
        await c.query(
          `INSERT INTO price_history (company_id, branch_id, variant_id, price, source, campaign_id, changed_by) VALUES ($1, $2, $3, $4, 'campaign', $5, $6)`,
          [p.company_id, p.branch_id, p.variant_id, p.current_price, id, u.id],
        );
      }
      await c.query(
        `UPDATE campaign_items SET status = 'ended' WHERE campaign_id = $1 AND status IN ('pending','active')`,
        [id],
      );
      await c.query(
        `UPDATE discount_campaigns SET status = 'ended', ends_at = LEAST(ends_at, now()) WHERE id = $1`,
        [id],
      );
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'campaign.ended',
        entityType: 'discount_campaign',
        entityId: id,
      });
      return { ok: true };
    });
  }
}

const Decision = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().max(500).optional().nullable(),
});

@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly svc: CampaignsService) {}

  @Get()
  @RequirePermissions('campaign.view')
  list(@CurrentUser() u: AuthUser) {
    return this.svc.list(u);
  }

  @Get('suggestions')
  @RequirePermissions('campaign.manage')
  suggestions(@CurrentUser() u: AuthUser) {
    return this.svc.suggestions(u);
  }

  @Get(':id')
  @RequirePermissions('campaign.view')
  detail(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.detail(u, id);
  }

  @Post()
  @RequirePermissions('campaign.manage')
  create(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.svc.create(u, parse(CreateSchema, body));
  }

  @Post(':id/decision')
  @HttpCode(200)
  @RequirePermissions('campaign.approve')
  decide(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const b = parse(Decision, body);
    return this.svc.decide(u, id, b.decision, b.note ?? null);
  }

  @Post(':id/end')
  @HttpCode(200)
  @RequirePermissions('campaign.manage')
  end(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.end(u, id);
  }
}

@Module({ imports: [AiModule], controllers: [CampaignsController], providers: [CampaignsService] })
export class CampaignsModule {}
