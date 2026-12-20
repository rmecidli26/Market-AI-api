import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, RequirePermissions, type AuthUser } from '../common/auth-user';
import { Db, one, rows } from '../common/db.service';
import { parse } from '../common/http';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../notify/mail.service';
import { NotifyService } from '../notify/notify.service';
import { registerVote, requireCompanyAdmin } from './votes';
import { ArchiveSync } from './archive-sync';
import { requestDesign } from './openai';
import { generateCoverImage } from './cover-image';

const VoteInput = z.object({ decision: z.enum(['approved', 'rejected']) });
@Controller('workflows')
export class WorkflowsController {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly notify: NotifyService,
  ) {}

  @Get('reminders')
  reminders(@CurrentUser() u: AuthUser) {
    if (!u.companyId) return [];
    return this.db.tx(u, (c) =>
      rows(
        c,
        `SELECT id,title,due_at,dismissed_at,due_at<=now() AND dismissed_at IS NULL AS due
   FROM company_reminders WHERE user_id=$1 ORDER BY dismissed_at NULLS FIRST,due_at LIMIT 200`,
        [u.id],
      ),
    );
  }
  @Post('reminders')
  async reminder(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    if (!u.companyId) throw new ForbiddenException();
    const b = parse(
      z.object({
        title: z.string().trim().min(1).max(500),
        dueAt: z.string().datetime({ offset: true }),
      }),
      body,
    );
    if (Date.parse(b.dueAt) <= Date.now()) throw new BadRequestException('Gələcək tarix seçin');
    return this.db.tx(u, (c) =>
      one(
        c,
        `INSERT INTO company_reminders(company_id,user_id,title,due_at) VALUES($1,$2,$3,$4) RETURNING id`,
        [u.companyId, u.id, b.title, b.dueAt],
      ),
    );
  }
  @Post('reminders/:id/dismiss')
  @HttpCode(200)
  dismiss(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    if (!u.companyId) throw new ForbiddenException();
    return this.db.tx(u, async (c) => {
      const r = await c.query(
        'UPDATE company_reminders SET dismissed_at=COALESCE(dismissed_at,now()) WHERE id=$1 AND user_id=$2',
        [id, u.id],
      );
      if (!r.rowCount) throw new NotFoundException();
      return { ok: true };
    });
  }

  @Get('messages')
  messages(@CurrentUser() u: AuthUser) {
    requireCompanyAdmin(u);
    return this.db.tx(u, (c) =>
      rows(
        c,
        `SELECT m.id,m.body,m.created_at,us.full_name FROM company_messages m JOIN users us ON us.id=m.user_id ORDER BY m.created_at DESC LIMIT 100`,
      ),
    );
  }
  @Post('messages')
  message(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    requireCompanyAdmin(u);
    const b = parse(z.object({ body: z.string().trim().min(1).max(3000) }), body);
    return this.db.tx(u, (c) =>
      one(
        c,
        `INSERT INTO company_messages(company_id,user_id,body) VALUES($1,$2,$3) RETURNING id`,
        [u.companyId, u.id, b.body],
      ),
    );
  }
  @Get('decisions')
  decisions(@CurrentUser() u: AuthUser) {
    requireCompanyAdmin(u);
    return this.db.tx(u, (c) =>
      rows(
        c,
        `SELECT d.*,us.full_name,
   (SELECT count(*)::int FROM users a JOIN roles r ON r.id=a.role_id WHERE a.company_id=d.company_id AND r.code='company_admin' AND a.status IN ('active','locked') AND a.deleted_at IS NULL) AS required,
   (SELECT count(*)::int FROM company_decision_votes v JOIN users a ON a.id=v.user_id JOIN roles r ON r.id=a.role_id
    WHERE v.kind='decision' AND v.subject_id=d.id AND v.vote='approved' AND r.code='company_admin' AND a.status IN ('active','locked') AND a.deleted_at IS NULL) AS approved,
   (SELECT vote FROM company_decision_votes v WHERE v.kind='decision' AND v.subject_id=d.id AND v.user_id=$1) AS my_vote
   FROM company_decisions d JOIN users us ON us.id=d.created_by ORDER BY d.created_at DESC LIMIT 100`,
        [u.id],
      ),
    );
  }
  @Post('decisions')
  decision(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    requireCompanyAdmin(u);
    const b = parse(
      z.object({
        title: z.string().trim().min(1).max(120),
        body: z.string().trim().min(1).max(5000),
        action: z
          .object({
            kind: z.literal('branch_status'),
            branchId: z.string().uuid(),
            status: z.enum(['active', 'inactive']),
          })
          .optional(),
      }),
      body,
    );
    return this.db.tx(u, async (c) => {
      if (b.action) {
        const branch = await one(c, 'SELECT id FROM branches WHERE id=$1 AND deleted_at IS NULL', [
          b.action.branchId,
        ]);
        if (!branch) throw new NotFoundException('Filial tapılmadı');
      }
      const d = await one(
        c,
        `INSERT INTO company_decisions(company_id,created_by,title,body,action) VALUES($1,$2,$3,$4,$5) RETURNING id`,
        [u.companyId, u.id, b.title, b.body, b.action ? JSON.stringify(b.action) : null],
      );
      await this.notify.toPermission(c, u.companyId, 'user.manage', {
        kind: 'new_decision',
        title: b.title,
        link: '/workflows',
      });
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'decision.created',
        entityType: 'company_decision',
        entityId: d.id,
      });
      return d;
    });
  }
  @Post('decisions/:id/vote')
  @HttpCode(200)
  vote(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    requireCompanyAdmin(u);
    const { decision } = parse(VoteInput, body);
    return this.db.tx(u, async (c) => {
      const d = await one(c, 'SELECT * FROM company_decisions WHERE id=$1 FOR UPDATE', [id]);
      if (!d) throw new NotFoundException();
      if (d.status !== 'pending') throw new BadRequestException('Qərar tamamlanıb');
      const result = await registerVote(c, u, 'decision', id, decision);
      if (result.status === 'approved' && d.action?.kind === 'branch_status') {
        const changed = await c.query(
          'UPDATE branches SET status=$2 WHERE id=$1 AND deleted_at IS NULL',
          [d.action.branchId, d.action.status],
        );
        if (!changed.rowCount) throw new BadRequestException('Filial artıq mövcud deyil');
        await this.audit.record(c, {
          companyId: u.companyId,
          actorUserId: u.id,
          action: 'decision.branch_status',
          entityType: 'branch',
          entityId: d.action.branchId,
          after: { status: d.action.status },
        });
      }
      if (result.status !== 'pending')
        await c.query('UPDATE company_decisions SET status=$2,decided_at=now() WHERE id=$1', [
          id,
          result.status,
        ]);
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'decision.vote',
        entityType: 'company_decision',
        entityId: id,
        metadata: { decision, ...result },
      });
      return result;
    });
  }
  @Get('access')
  access(@CurrentUser() u: AuthUser) {
    if (u.scope !== 'platform') requireCompanyAdmin(u);
    return this.db.tx(u, (c) =>
      rows(
        c,
        `SELECT p.*,co.name AS company_name, (p.status='approved' AND ((p.access_mode='permanent' AND p.expires_at IS NULL) OR (p.access_mode='timed' AND p.expires_at>now()))) AS allowed
    FROM platform_access_requests p JOIN companies co ON co.id=p.company_id
    WHERE ($1::boolean AND p.requester_id=$2) OR (NOT $1::boolean AND p.company_id=$3) ORDER BY created_at DESC LIMIT 200`,
        [u.scope === 'platform', u.id, u.companyId],
      ),
    );
  }
  @Post('access')
  requestAccess(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    if (u.scope !== 'platform' || u.role !== 'super_admin') throw new ForbiddenException();
    const b = parse(
      z.object({ companyId: z.string().uuid(), reason: z.string().trim().min(3).max(500) }),
      body,
    );
    return this.db.tx(u, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        b.companyId + ':' + u.id + ':access',
      ]);
      const admins = await rows(
        c,
        `SELECT us.id,us.email FROM users us JOIN roles r ON r.id=us.role_id WHERE us.company_id=$1 AND r.code='company_admin' AND us.status='active' AND us.deleted_at IS NULL`,
        [b.companyId],
      );
      if (!admins.length) throw new BadRequestException('Aktiv şirkət admini yoxdur');
      const duplicate = await one(
        c,
        `SELECT id FROM platform_access_requests WHERE company_id=$1 AND requester_id=$2 AND (status='pending' OR (status='approved' AND ((access_mode='permanent' AND expires_at IS NULL) OR (access_mode='timed' AND expires_at>now()))))`,
        [b.companyId, u.id],
      );
      if (duplicate) throw new BadRequestException('Mövcud sorğu var');
      const a = await one(
        c,
        `INSERT INTO platform_access_requests(company_id,requester_id,reason) VALUES($1,$2,$3) RETURNING id`,
        [b.companyId, u.id, b.reason],
      );
      const deliveries = [];
      for (const admin of admins) {
        deliveries.push(
          await this.mail.send(
            c,
            b.companyId,
            admin.email,
            'Market AI — giriş icazəsi sorğusu',
            `Super Admin şirkətinizin məlumatlarına baxmaq istəyir. Səbəb: ${b.reason}\nMarket AI > Qərarlar və icazələr bölməsində sorğunu təsdiq/rədd edin. Şirkət admini müddətli və ya müddətsiz oxuma icazəsi seçə bilər və istənilən vaxt ləğv edə bilər.`,
          ),
        );
        await this.notify.toUser(c, b.companyId, admin.id, {
          kind: 'platform_access',
          title: 'Super Admin giriş icazəsi istəyir',
          link: '/workflows',
        });
      }
      await this.audit.record(c, {
        companyId: b.companyId,
        actorUserId: u.id,
        action: 'platform_access.requested',
        entityType: 'platform_access_request',
        entityId: a.id,
      });
      return { id: a.id, deliveries };
    });
  }
  @Post('access/:id/decision')
  @HttpCode(200)
  decideAccess(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    requireCompanyAdmin(u);
    const b = parse(
      z
        .object({
          decision: z.enum(['approved', 'rejected', 'revoked']),
          mode: z.enum(['timed', 'permanent']).optional(),
          durationHours: z.number().int().min(1).max(8760).optional(),
        })
        .refine(
          (v) =>
            v.decision === 'approved'
              ? v.mode !== 'permanent' || v.durationHours === undefined
              : v.mode === undefined && v.durationHours === undefined,
          'Invalid access duration',
        ),
      body,
    );
    const mode = b.mode ?? 'timed';
    const durationHours = b.durationHours ?? 24;
    return this.db.tx(u, async (c) => {
      const a = await one(c, 'SELECT * FROM platform_access_requests WHERE id=$1 FOR UPDATE', [id]);
      if (!a) throw new NotFoundException();
      if (b.decision === 'revoked' ? a.status !== 'approved' : a.status !== 'pending')
        throw new BadRequestException('Sorğu artıq qərara alınıb');
      await c.query(
        `UPDATE platform_access_requests SET status=$2,decided_by=$3,access_mode=CASE WHEN $2='approved' THEN $4 ELSE access_mode END,
        expires_at=CASE WHEN $2='approved' THEN CASE WHEN $4='timed' THEN now()+make_interval(hours => $5::int) ELSE NULL END ELSE expires_at END WHERE id=$1`,
        [id, b.decision, u.id, mode, durationHours],
      );
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'platform_access.' + b.decision,
        entityType: 'platform_access_request',
        entityId: id,
        metadata:
          b.decision === 'approved'
            ? { mode, durationHours: mode === 'timed' ? durationHours : null }
            : undefined,
      });
      return { ok: true };
    });
  }
  @Get('access/:id/overview')
  overview(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    if (u.scope !== 'platform' || u.role !== 'super_admin') throw new ForbiddenException();
    return this.db.tx(u, async (c) => {
      const a = await one(
        c,
        `SELECT company_id FROM platform_access_requests WHERE id=$1 AND requester_id=$2 AND status='approved' AND ((access_mode='permanent' AND expires_at IS NULL) OR (access_mode='timed' AND expires_at>now())) FOR SHARE`,
        [id, u.id],
      );
      if (!a) throw new ForbiddenException('Şirkət icazəsi tələb olunur');
      const branches = await rows(
        c,
        'SELECT id,name,code FROM branches WHERE company_id=$1 AND deleted_at IS NULL ORDER BY name',
        [a.company_id],
      );
      const products = await rows(
        c,
        `SELECT v.id,v.full_name,v.sku,v.selling_price,v.cost_price,
    (SELECT barcode FROM product_barcodes b WHERE b.variant_id=v.id ORDER BY is_primary DESC LIMIT 1) AS barcode
    FROM product_variants v WHERE company_id=$1 AND deleted_at IS NULL ORDER BY full_name LIMIT 500`,
        [a.company_id],
      );
      const stats = await one(
        c,
        `SELECT COALESCE(sum(revenue),0)::bigint AS revenue,COALESCE(sum(quantity),0)::bigint AS units FROM sales_history WHERE company_id=$1 AND sold_on >= (now() AT TIME ZONE 'Asia/Baku')::date-30 AND sold_on < (now() AT TIME ZONE 'Asia/Baku')::date`,
        [a.company_id],
      );
      await this.audit.record(c, {
        companyId: a.company_id,
        actorUserId: u.id,
        action: 'platform_access.viewed',
        entityType: 'platform_access_request',
        entityId: id,
      });
      return { branches, products, stats };
    });
  }
  @Get('viewer')
  viewer(@CurrentUser() u: AuthUser) {
    if (u.role !== 'viewer' || !u.companyId) throw new ForbiddenException();
    return this.db.tx(u, (c) =>
      rows(
        c,
        `SELECT v.id,v.full_name,v.sku,
   (SELECT barcode FROM product_barcodes b WHERE b.variant_id=v.id ORDER BY is_primary DESC LIMIT 1) AS barcode
   FROM product_variants v WHERE v.company_id=$1 AND v.deleted_at IS NULL ORDER BY v.full_name LIMIT 500`,
        [u.companyId],
      ),
    );
  }
  /** Read-only, explicitly projected company data. Never return prices, counts, private messages or audit data. */
  @Get('viewer-panel')
  viewerPanel(@CurrentUser() u: AuthUser, @Query('section') section: string) {
    if (u.role !== 'viewer' || !u.companyId) throw new ForbiddenException();
    return this.db.tx(u, async (c) => {
      const company = [u.companyId];
      switch (section) {
        case 'companies':
          return rows(c, 'SELECT id,code,name,status FROM companies WHERE id=$1 AND deleted_at IS NULL', company);
        case 'branches':
          return rows(c, 'SELECT id,code,name,city,address,status FROM branches WHERE company_id=$1 AND deleted_at IS NULL ORDER BY name', company);
        case 'products':
        case 'dashboard':
          return rows(c, `SELECT v.id,v.full_name,v.sku,v.variant,v.size_value,v.size_unit,g.name AS group_name,cat.name AS category,
            (SELECT barcode FROM product_barcodes b WHERE b.variant_id=v.id AND b.company_id=$1 ORDER BY is_primary DESC LIMIT 1) AS barcode
            FROM product_variants v JOIN products p ON p.id=v.product_id JOIN product_groups g ON g.id=p.group_id
            LEFT JOIN categories cat ON cat.id=p.category_id
            WHERE v.company_id=$1 AND v.deleted_at IS NULL ORDER BY v.full_name LIMIT 1000`, company);
        case 'campaigns':
          return rows(c, 'SELECT id,name,status,starts_at,ends_at FROM discount_campaigns WHERE company_id=$1 ORDER BY starts_at DESC LIMIT 200', company);
        case 'discounts':
        case 'approved':
        case 'journal':
          return rows(c, `SELECT d.id,v.full_name,v.sku,b.name AS branch_name,d.status
            FROM discount_proposals d JOIN product_variants v ON v.id=d.variant_id JOIN branches b ON b.id=d.branch_id
            WHERE d.company_id=$1 AND v.deleted_at IS NULL AND d.status=ANY($2::text[])
            AND ($3::boolean=false OR d.journal_at IS NOT NULL) ORDER BY v.full_name LIMIT 500`,
            [u.companyId, section==='discounts'?['proposed','rejected','expired']:['approved'],section==='journal']);
        case 'warehouse':
        case 'inventory':
        case 'expiry':
        case 'expired':
          return rows(c, `SELECT pb.id,v.full_name,v.sku,b.name AS branch_name,pb.lot_number,pb.expires_on,pb.status
            FROM product_batches pb JOIN product_variants v ON v.id=pb.variant_id JOIN branches b ON b.id=pb.branch_id
            WHERE pb.company_id=$1 AND v.deleted_at IS NULL
            AND ($2::text!='expired' OR pb.expires_on <= (now() AT TIME ZONE 'Asia/Baku')::date)
            AND ($2::text!='expiry' OR pb.expires_on BETWEEN (now() AT TIME ZONE 'Asia/Baku')::date AND (now() AT TIME ZONE 'Asia/Baku')::date+30)
            ORDER BY pb.expires_on LIMIT 500`, [u.companyId,section]);
        default: return [];
      }
    });
  }
  @Post('insights')
  @HttpCode(200)
  async insights(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    requireCompanyAdmin(u);
    const b = parse(
      z.object({ days: z.number().int().min(7).max(90), branchId: z.string().uuid().optional() }),
      body,
    );
    const stats = await this.db.tx(u, (c) =>
      rows(
        c,
        `SELECT sold_on::text AS day,COALESCE(sum(quantity),0)::bigint AS units,COALESCE(sum(revenue),0)::bigint AS revenue_qapik
       FROM sales_history WHERE sold_on >= (now() AT TIME ZONE 'Asia/Baku')::date-$1::int
       AND sold_on < (now() AT TIME ZONE 'Asia/Baku')::date AND ($2::uuid IS NULL OR branch_id=$2)
       GROUP BY sold_on ORDER BY sold_on`,
        [b.days, b.branchId ?? null],
      ),
    );
    const generated = await requestDesign(
      {
        purpose:
          'Summarize the supplied daily sales trend in insight; do not make numerical claims.',
        days: b.days,
        stats,
      },
      u.companyId,
    );
    return { insight: generated.insight };
  }

  @Get('journal-cover')
  @RequirePermissions('discount.view')
  async journalCover(@CurrentUser() u: AuthUser, @Query('campaignId') raw?: string) {
    if (!u.companyId) throw new ForbiddenException();
    const campaignId = parse(z.string().uuid().optional(), raw);
    return this.db.tx(u, async (c) => {
      const row = await one(
        c,
        'SELECT prompt,image_jpeg,updated_at FROM journal_cover_designs WHERE company_id=$1 AND scope_key=$2',
        [u.companyId, campaignId ?? 'general'],
      );
      return row
        ? {
            scopeKey: campaignId ?? 'general',
            prompt: row.prompt,
            image: 'data:image/jpeg;base64,' + row.image_jpeg.toString('base64'),
            updatedAt: row.updated_at,
          }
        : null;
    });
  }

  @Post('journal-cover')
  @RequirePermissions('discount.view')
  @HttpCode(200)
  async createJournalCover(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    requireCompanyAdmin(u);
    const b = parse(
      z.object({
        prompt: z.string().trim().min(1).max(2000),
        campaignId: z.string().uuid().optional(),
      }),
      body,
    );
    const campaign = await this.db.tx(u, async (c) => {
      if (!b.campaignId) return null;
      const row = await one(
        c,
        "SELECT name, theme FROM discount_campaigns WHERE id=$1 AND company_id=$2 AND status='active'",
        [b.campaignId, u.companyId],
      );
      if (!row) throw new NotFoundException('Təsdiqli kampaniya yoxdur');
      return row;
    });
    const image = await generateCoverImage(b.prompt, u.companyId, campaign?.name);
    return this.db.tx(u, async (c) => {
      const r = await one(
        c,
        `INSERT INTO journal_cover_designs (company_id,scope_key,campaign_id,prompt,image_jpeg,created_by)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(company_id,scope_key) DO UPDATE SET prompt=excluded.prompt,image_jpeg=excluded.image_jpeg,created_by=excluded.created_by,updated_at=now() RETURNING updated_at`,
        [u.companyId, b.campaignId ?? 'general', b.campaignId ?? null, b.prompt, image, u.id],
      );
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'journal.cover_generated',
        entityType: 'journal_cover',
        metadata: { campaignId: b.campaignId ?? null },
      });
      return {
        scopeKey: b.campaignId ?? 'general',
        prompt: b.prompt,
        image: 'data:image/jpeg;base64,' + image.toString('base64'),
        updatedAt: r.updated_at,
      };
    });
  }

  @Delete('journal-cover')
  @RequirePermissions('discount.view')
  async deleteJournalCover(@CurrentUser() u: AuthUser, @Query('campaignId') raw?: string) {
    requireCompanyAdmin(u);
    const campaignId = parse(z.string().uuid().optional(), raw);
    return this.db.tx(u, async (c) => {
      await c.query('DELETE FROM journal_cover_designs WHERE company_id=$1 AND scope_key=$2', [
        u.companyId,
        campaignId ?? 'general',
      ]);
      await this.audit.record(c, {
        companyId: u.companyId,
        actorUserId: u.id,
        action: 'journal.cover_removed',
        entityType: 'journal_cover',
        metadata: { campaignId: campaignId ?? null },
      });
      return { ok: true };
    });
  }

  @Post('design')
  @HttpCode(200)
  async design(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    requireCompanyAdmin(u);
    const b = parse(z.object({ campaignId: z.string().uuid().optional() }), body ?? {});
    const data = await this.db.tx(u, async (c) => {
      const campaign = b.campaignId
        ? await one(
            c,
            `SELECT name,reason,theme,starts_at,ends_at FROM discount_campaigns WHERE id=$1 AND status='active'`,
            [b.campaignId],
          )
        : null;
      if (b.campaignId && !campaign) throw new NotFoundException('Təsdiqli kampaniya yoxdur');
      const products = await rows(
        c,
        `SELECT v.full_name,dp.discount_pct::float AS discount_pct FROM discount_proposals dp
    JOIN sellable_batches sb ON sb.id=dp.batch_id JOIN product_variants v ON v.id=dp.variant_id
    WHERE dp.status='approved' AND dp.journal_at IS NOT NULL AND ($1::uuid IS NOT NULL OR now()>=dp.valid_from) AND now()<dp.valid_to
    AND ($1::uuid IS NULL OR dp.campaign_id=$1) ORDER BY dp.discount_pct DESC LIMIT 90`,
        [b.campaignId ?? null],
      );
      const stats = await one(
        c,
        `SELECT count(*)::int AS sale_rows,COALESCE(sum(quantity),0)::bigint AS units,COALESCE(sum(revenue),0)::bigint AS revenue_qapik
    FROM sales_history WHERE sold_on >= (now() AT TIME ZONE 'Asia/Baku')::date-30 AND sold_on < (now() AT TIME ZONE 'Asia/Baku')::date`,
      );
      return { campaign, products, stats };
    });
    return requestDesign(data, u.companyId);
  }
}
@Module({ controllers: [WorkflowsController], providers: [ArchiveSync] })
export class WorkflowsModule {}
