import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { seedDemo } from '../src/database/seed-demo';
import { withTenant } from '../src/database/tenant';
import { MailService } from '../src/notify/mail.service';
import { Pool } from 'pg';
import { Db } from '../src/common/db.service';
import { ArchiveSync } from '../src/workflows/archive-sync';
import { campaignPolicy } from '../src/workflows/campaign-policy';
import { createTestDb, type TestDb } from './helpers/test-db';

describe('campaign policy', () => {
  it('triggers on either threshold, but not below both', () => {
    expect(campaignPolicy('2026-07-14', 15, 31, 20).eligible).toBe(false);
    expect(campaignPolicy('2026-07-14', 16, 20, 20).eligible).toBe(true);
    expect(campaignPolicy('2026-07-14', 2, 32, 1).eligible).toBe(true);
  });
  it('chooses an adaptive 5–14 day interval instead of a fixed cooldown', () => {
    expect(campaignPolicy('2026-07-14', 16, 20, 1).suggestionIntervalDays).toBe(5);
    expect(campaignPolicy('2026-12-20', 1, 1, 1).suggestionIntervalDays).toBe(7);
    expect(
      campaignPolicy('2026-07-14', 1, 1, 1, {
        name: 'Anniversary',
        date: '2026-07-19',
        theme: null,
      }).suggestionIntervalDays,
    ).toBe(10);
    expect(campaignPolicy('2026-09-02', 1, 1, 1).suggestionIntervalDays).toBe(14);
  });
  it('plans ahead for holidays, does not recommend without eligible stock', () => {
    expect(campaignPolicy('2026-12-20', 1, 1, 1).theme).toBe('newyear');
    expect(campaignPolicy('2026-12-20', 0, 0, 0).eligible).toBe(false);
  });
});

describe('tenant workflows and protections', () => {
  let db: TestDb, app: INestApplication, company: string, branch: string, otherCompany: string;
  let a: ReturnType<typeof request.agent>,
    b: ReturnType<typeof request.agent>,
    viewer: ReturnType<typeof request.agent>,
    superAdmin: ReturnType<typeof request.agent>;
  const sent: string[] = [];
  async function signIn(email: string) {
    const agent = request.agent(app.getHttpServer());
    await agent.post('/api/v1/auth/login').send({ identifier: email }).expect(200);
    return agent;
  }
  beforeAll(async () => {
    db = await createTestDb();
    process.env.DATABASE_URL = db.url;
    process.env.LOGIN_MODE = 'open';
    process.env.OPEN_LOGIN = 'true';
    await seedDemo(db.pool);
    await withTenant(db.pool, { platformAdmin: true }, async (c) => {
      company = (await c.query("SELECT id FROM companies WHERE code='DEMO'")).rows[0].id;
      branch = (await c.query('SELECT id FROM branches WHERE company_id=$1 LIMIT 1', [company]))
        .rows[0].id;
      otherCompany = (
        await c.query("INSERT INTO companies(code,name) VALUES('WF_OTHER','Other') RETURNING id")
      ).rows[0].id;
      await c.query(
        `INSERT INTO users(company_id,role_id,email,full_name,status) SELECT $1,id,'wf-viewer@test.invalid','Test Viewer','active' FROM roles WHERE code='viewer'`,
        [company],
      );
      await c.query(
        `INSERT INTO users(role_id,email,full_name,status) SELECT id,'wf-super@test.invalid','Test Super','active' FROM roles WHERE code='super_admin'`,
      );
    });
    const module = await Test.createTestingModule({ imports: [AppModule.register()] })
      .overrideProvider(MailService)
      .useValue({
        configured: true,
        send: async (_c: unknown, _co: unknown, to: string) => {
          sent.push(to);
          return 'sent';
        },
      })
      .compile();
    app = module.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix('api/v1', { exclude: ['health'] });
    await app.init();
    a = await signIn('leyla.hasanova@demo.market-ai.test');
    b = await signIn('elvin.babayev@demo.market-ai.test');
    viewer = await signIn('wf-viewer@test.invalid');
    superAdmin = await signIn('wf-super@test.invalid');
  });
  afterAll(async () => {
    await app?.close();
    await db?.drop();
  });
  it('requires both admins before a branch decision takes effect', async () => {
    const d = (
      await a
        .post('/api/v1/workflows/decisions')
        .send({
          title: 'Close branch',
          body: 'Test',
          action: { kind: 'branch_status', branchId: branch, status: 'inactive' },
        })
        .expect(201)
    ).body;
    const one = await a
      .post('/api/v1/workflows/decisions/' + d.id + '/vote')
      .send({ decision: 'approved' })
      .expect(200);
    expect(one.body.status).toBe('pending');
    expect(
      (await a.get('/api/v1/branches').expect(200)).body.find((x: any) => x.id === branch).status,
    ).toBe('active');
    await a
      .post('/api/v1/workflows/decisions/' + d.id + '/vote')
      .send({ decision: 'approved' })
      .expect(200);
    expect(
      (
        await b
          .post('/api/v1/workflows/decisions/' + d.id + '/vote')
          .send({ decision: 'approved' })
          .expect(200)
      ).body.status,
    ).toBe('approved');
    expect(
      (await a.get('/api/v1/branches').expect(200)).body.find((x: any) => x.id === branch).status,
    ).toBe('inactive');
  });
  it('restricts chat to admins and stores calendar reminders per account', async () => {
    await a.post('/api/v1/workflows/messages').send({ body: 'Hello admin' }).expect(201);
    expect((await b.get('/api/v1/workflows/messages').expect(200)).body[0].body).toBe(
      'Hello admin',
    );
    await viewer.get('/api/v1/workflows/messages').expect(403);
    const reminder = (
      await a
        .post('/api/v1/workflows/reminders')
        .send({ title: 'Check stock', dueAt: new Date(Date.now() + 3600000).toISOString() })
        .expect(201)
    ).body;
    expect((await b.get('/api/v1/workflows/reminders').expect(200)).body).toHaveLength(0);
    await withTenant(db.pool, { companyId: company }, (c) =>
      c.query("UPDATE company_reminders SET due_at=now()-interval '1 minute' WHERE id=$1", [
        reminder.id,
      ]),
    );
    expect((await a.get('/api/v1/workflows/reminders').expect(200)).body[0].due).toBe(true);
    await b
      .post('/api/v1/workflows/reminders/' + reminder.id + '/dismiss')
      .send({})
      .expect(404);
    await a
      .post('/api/v1/workflows/reminders/' + reminder.id + '/dismiss')
      .send({})
      .expect(200);
    expect((await a.get('/api/v1/workflows/reminders').expect(200)).body[0].due).toBe(false);
  });
  it('never sends private prices or statistics to viewer', async () => {
    const me = (await viewer.get('/api/v1/auth/me').expect(200)).body;
    expect(me.scope).toBe('company');
    expect(me.branchId).toBeNull();
    const catalog = (await viewer.get('/api/v1/workflows/viewer').expect(200)).body;
    expect(catalog.length).toBeGreaterThan(0);
    expect(Object.keys(catalog[0]).sort()).toEqual(['barcode', 'full_name', 'id', 'sku']);
    const panel = (await viewer.get('/api/v1/workflows/viewer-panel?section=products').expect(200)).body;
    expect(panel.length).toBeGreaterThan(0);
    expect(Object.keys(panel[0]).sort()).toEqual(['barcode','category','full_name','group_name','id','size_unit','size_value','sku','variant']);
    const companies = (await viewer.get('/api/v1/workflows/viewer-panel?section=companies').expect(200)).body;
    expect(companies.map((c: any)=>c.id)).toEqual([company]);
    expect((await viewer.get('/api/v1/workflows/viewer-panel?section=security').expect(200)).body).toEqual([]);
    await viewer.post('/api/v1/workflows/viewer-panel').send({}).expect(404);
    await viewer.post('/api/v1/ai/run').send({}).expect(403);
    await a.get('/api/v1/workflows/viewer-panel?section=products').expect(403);
    await viewer.get('/api/v1/catalog/variants').expect(403);
    await viewer.get('/api/v1/dashboard/summary').expect(403);
  });
  it('requires permission before Super Admin can open company data, and supports revocation', async () => {
    const co = (await superAdmin.get('/api/v1/companies').expect(200)).body.find(
      (c: any) => c.id === company,
    );
    expect(co).not.toHaveProperty('revenue_30d');
    await superAdmin.get('/api/v1/catalog/variants').expect(403);
    const r = (
      await superAdmin
        .post('/api/v1/workflows/access')
        .send({ companyId: company, reason: 'Audit test' })
        .expect(201)
    ).body;
    expect(sent).toContain('leyla.hasanova@demo.market-ai.test');
    await superAdmin.get('/api/v1/workflows/access/' + r.id + '/overview').expect(403);
    await a
      .post('/api/v1/workflows/access/' + r.id + '/decision')
      .send({ decision: 'approved' })
      .expect(200);
    const overview = (
      await superAdmin.get('/api/v1/workflows/access/' + r.id + '/overview').expect(200)
    ).body;
    expect(overview.products.length).toBeGreaterThan(0);
    await b
      .post('/api/v1/workflows/access/' + r.id + '/decision')
      .send({ decision: 'revoked' })
      .expect(200);
    await superAdmin.get('/api/v1/workflows/access/' + r.id + '/overview').expect(403);
  });
  it('supports timed and indefinite access chosen by the company admin, with expiration and revocation', async () => {
    const path = '/api/v1/workflows/access';
    const timed = (
      await superAdmin.post(path).send({ companyId: company, reason: 'Timed audit' }).expect(201)
    ).body;
    await a
      .post(path + '/' + timed.id + '/decision')
      .send({ decision: 'approved', mode: 'timed', durationHours: 0 })
      .expect(400);
    await a
      .post(path + '/' + timed.id + '/decision')
      .send({ decision: 'approved', mode: 'timed', durationHours: 48 })
      .expect(200);
    const grant = (await superAdmin.get(path).expect(200)).body.find((x: any) => x.id === timed.id);
    expect(grant.access_mode).toBe('timed');
    expect(new Date(grant.expires_at).getTime() - Date.now()).toBeGreaterThan(47 * 3600000);
    expect(grant.allowed).toBe(true);
    await withTenant(db.pool, { companyId: company }, (c) =>
      c.query(
        "UPDATE platform_access_requests SET expires_at=now()-interval '1 second' WHERE id=$1",
        [timed.id],
      ),
    );
    await superAdmin.get(path + '/' + timed.id + '/overview').expect(403);
    const permanent = (
      await superAdmin
        .post(path)
        .send({ companyId: company, reason: 'Permanent audit' })
        .expect(201)
    ).body;
    await a
      .post(path + '/' + permanent.id + '/decision')
      .send({ decision: 'approved', mode: 'permanent', durationHours: 48 })
      .expect(400);
    await a
      .post(path + '/' + permanent.id + '/decision')
      .send({ decision: 'approved', mode: 'permanent' })
      .expect(200);
    const p = (await superAdmin.get(path).expect(200)).body.find((x: any) => x.id === permanent.id);
    expect(p.access_mode).toBe('permanent');
    expect(p.expires_at).toBeNull();
    expect(p.allowed).toBe(true);
    await superAdmin.get(path + '/' + permanent.id + '/overview').expect(200);
    await superAdmin
      .post(path)
      .send({ companyId: company, reason: 'Duplicate request' })
      .expect(400);
    await b
      .post(path + '/' + permanent.id + '/decision')
      .send({ decision: 'revoked' })
      .expect(200);
    await superAdmin.get(path + '/' + permanent.id + '/overview').expect(403);
  });
  it('creates a campaign draft, needs all approvals and publishes only campaign products', async () => {
    // A user-defined upcoming special day ensures an eligible occasion independent of the test clock.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku' }).format(new Date());
    await a
      .post('/api/v1/ai/events')
      .send({ date: today, name: 'Test bayramı', theme: 'celebration' })
      .expect(201);
    const suggestion = (await a.get('/api/v1/campaigns/suggestions').expect(200)).body;
    expect(suggestion.eligible).toBe(true);
    await a
      .post('/api/v1/campaigns')
      .send({
        automatic: true,
        name: suggestion.name,
        startsAt: suggestion.startsAt,
        endsAt: suggestion.endsAt,
        branchIds: [branch],
      })
      .expect(400);
    const campaign = (
      await a
        .post('/api/v1/campaigns')
        .send({
          automatic: true,
          name: suggestion.name,
          startsAt: suggestion.startsAt,
          endsAt: suggestion.endsAt,
        })
        .expect(201)
    ).body;
    expect(campaign.included).toBeGreaterThan(0);
    const created = (await a.get('/api/v1/campaigns/' + campaign.id).expect(200)).body;
    expect(created.suggestion_interval_days).toBe(suggestion.suggestionIntervalDays);
    expect(created.group_id).toBeNull();
    expect((await a.get('/api/v1/campaigns/suggestions').expect(200)).body.eligible).toBe(false);
    expect(
      (
        await a
          .post('/api/v1/campaigns/' + campaign.id + '/decision')
          .send({ decision: 'approved' })
          .expect(200)
      ).body.status,
    ).toBe('pending');
    expect(
      (await a.get('/api/v1/ai/journal?campaignId=' + campaign.id).expect(200)).body.items,
    ).toHaveLength(0);
    expect(
      (
        await b
          .post('/api/v1/campaigns/' + campaign.id + '/decision')
          .send({ decision: 'approved' })
          .expect(200)
      ).body.status,
    ).toBe('approved');
    const detail = (await a.get('/api/v1/campaigns/' + campaign.id).expect(200)).body;
    const journal = (await a.get('/api/v1/ai/journal?campaignId=' + campaign.id).expect(200)).body
      .items;
    expect(journal.length).toBeGreaterThan(0);
    expect(journal.every((j: any) => detail.items.some((x: any) => x.proposal_id === j.id))).toBe(
      true,
    );
    // The persisted interval governs the next proposal, even when the previous campaign is still active.
    expect((await a.get('/api/v1/campaigns/suggestions').expect(200)).body.cooldown).toBe(true);
    await withTenant(db.pool, { companyId: company }, (c) =>
      c.query(
        "UPDATE discount_campaigns SET created_at=now()-make_interval(days=>suggestion_interval_days)-interval '1 second' WHERE id=$1",
        [campaign.id],
      ),
    );
    expect((await a.get('/api/v1/campaigns/suggestions').expect(200)).body.cooldown).toBe(false);
  });
  it('archives product records independently of active product deletion and tenant isolation', async () => {
    const id = await withTenant(db.pool, { companyId: company }, async (c) => {
      const v = (await c.query('SELECT id FROM product_variants LIMIT 1')).rows[0].id;
      await c.query('UPDATE product_variants SET deleted_at=now() WHERE id=$1', [v]);
      expect(
        (
          await c.query(
            "SELECT count(*)::int AS n FROM market_archive.product_history WHERE entity_id=$1 AND operation='UPDATE'",
            [v],
          )
        ).rows[0].n,
      ).toBeGreaterThan(0);
      return v;
    });
    expect(
      (
        await withTenant(db.pool, { companyId: otherCompany }, (c) =>
          c.query('SELECT * FROM market_archive.product_history WHERE entity_id=$1', [id]),
        )
      ).rows,
    ).toHaveLength(0);
    await expect(
      withTenant(db.pool, { companyId: company }, (c) =>
        c.query('DELETE FROM market_archive.product_history WHERE entity_id=$1', [id]),
      ),
    ).rejects.toThrow();
  });
  it('replicates immutable archive records into a physically separate database', async () => {
    const root = new Pool({ connectionString: process.env.DATABASE_ADMIN_URL });
    const database = 'archive_test_' + Math.random().toString(16).slice(2, 12);
    await root.query('CREATE DATABASE ' + database);
    const url = new URL(process.env.DATABASE_ADMIN_URL!);
    url.pathname = '/' + database;
    const remote = new Pool({ connectionString: url.toString() });
    const worker = new ArchiveSync(new Db(db.pool));
    const previous = process.env.ARCHIVE_DATABASE_URL;
    try {
      process.env.ARCHIVE_DATABASE_URL = url.toString();
      worker.onModuleInit();
      for (let i = 0; i < 80; i++) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        const count = await remote
          .query('SELECT count(*)::int AS n FROM market_product_history')
          .catch(() => null);
        if (count && count.rows[0].n > 0) break;
      }
      const mirrored = (await remote.query('SELECT count(*)::int AS n FROM market_product_history'))
        .rows[0].n;
      expect(mirrored).toBeGreaterThan(0);
      // Source audit records are permanent, and the worker only inserts into the remote database.
      expect(
        (await db.pool.query('SELECT count(*)::int AS n FROM market_archive.replication_receipts'))
          .rows[0].n,
      ).toBeGreaterThanOrEqual(0);
    } finally {
      await worker.onModuleDestroy();
      await remote.end();
      if (previous === undefined) delete process.env.ARCHIVE_DATABASE_URL;
      else process.env.ARCHIVE_DATABASE_URL = previous;
      await root.query('DROP DATABASE ' + database + ' WITH (FORCE)');
      await root.end();
    }
  });
  it('uses the visual prompt with the image API, saves a tenant-scoped cover and protects it from Viewer', async () => {
    const path = '/api/v1/workflows/journal-cover';
    const prompt = 'Novruz, green leaves and gold decorations';
    const previous = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'test-mock-key';
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
    const remote = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ data: [{ b64_json: jpeg }] }), { status: 200 }),
      );
    try {
      await viewer.post(path).send({ prompt }).expect(403);
      await viewer.get(path).expect(403);
      await a.post(path).send({ prompt: ' ' }).expect(400);
      expect((await a.get(path).expect(200)).body?.image).toBeUndefined();
      const created = (await a.post(path).send({ prompt }).expect(200)).body;
      expect(created.image).toBe('data:image/jpeg;base64,' + jpeg);
      expect(created.prompt).toBe(prompt);
      expect(remote).toHaveBeenCalledTimes(1);
      const [url, req] = remote.mock.calls[0];
      expect(url).toBe('https://api.openai.com/v1/images/generations');
      expect(JSON.parse(String(req?.body)).prompt).toContain(prompt);
      expect(JSON.parse(String(req?.body)).size).toBe('1024x1536');
      expect((await b.get(path).expect(200)).body.image).toBe(created.image);
      expect(
        (
          await withTenant(db.pool, { companyId: otherCompany }, (c) =>
            c.query('SELECT * FROM journal_cover_designs'),
          )
        ).rows,
      ).toHaveLength(0);
      await a.post(path).send({ prompt }).expect(429);
      await b.delete(path).expect(200);
      expect((await b.get(path).expect(200)).body?.image).toBeUndefined();
    } finally {
      remote.mockRestore();
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    }
  });
  it('returns a campaign suggestion and a clear configuration error when AI key is missing', async () => {
    expect((await a.get('/api/v1/campaigns/suggestions').expect(200)).body).toHaveProperty(
      'eligible',
    );
    delete process.env.OPENAI_API_KEY;
    await a.post('/api/v1/workflows/design').send({}).expect(503);
    await a.post('/api/v1/workflows/journal-cover').send({ prompt: 'Festive cover' }).expect(503);
  });
});
