import 'reflect-metadata';
import ExcelJS from 'exceljs';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { DEFAULT_DEMO_PASSWORD, seedDemo } from '../src/database/seed-demo';
import { withTenant } from '../src/database/tenant';
import { MailService } from '../src/notify/mail.service';
import { createTestDb, type TestDb } from './helpers/test-db';

let db: TestDb;
let app: INestApplication;
const outbox: { to: string; subject: string; body: string }[] = [];
const fakeMail = {
  configured: true,
  send: async (_c: unknown, _co: unknown, to: string, subject: string, body: string) => {
    outbox.push({ to, subject, body });
    return 'sent';
  },
};

type Agent = ReturnType<typeof request.agent>;

const agents = new Map<string, Agent>();
async function signIn(email: string): Promise<Agent> {
  if (agents.has(email)) return agents.get(email)!;
  const agent = request.agent(app.getHttpServer());
  await agent
    .post('/api/v1/auth/login')
    .send({ identifier: email, password: DEFAULT_DEMO_PASSWORD })
    .expect(200);
  const mail = [...outbox].reverse().find((m) => m.to === email)!;
  const code = /(\d{6})/.exec(mail.subject)![1];
  await agent.post('/api/v1/auth/otp/verify').send({ code }).expect(200);
  agents.set(email, agent);
  return agent;
}

beforeAll(async () => {
  db = await createTestDb();
  process.env.DATABASE_URL = db.url;
  process.env.OPEN_LOGIN = 'false'; // these tests cover the password + OTP flow
  process.env.LOGIN_MODE = 'password_otp';
  await seedDemo(db.pool);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.register()] })
    .overrideProvider(MailService)
    .useValue(fakeMail)
    .compile();
  app = moduleRef.createNestApplication();
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  await app.init();
}, 60_000);

afterAll(async () => {
  await app?.close();
  await db?.drop();
});

describe('sign-in with email OTP', () => {
  it('needs the password and then the emailed code; the pending session cannot use the API', async () => {
    const agent = request.agent(app.getHttpServer());
    await agent
      .post('/api/v1/auth/login')
      .send({ identifier: 'tural.mammadov@demo.market-ai.test', password: 'wrong-password-1' })
      .expect(401);
    const r = await agent
      .post('/api/v1/auth/login')
      .send({ identifier: 'tural.mammadov@demo.market-ai.test', password: DEFAULT_DEMO_PASSWORD })
      .expect(200);
    expect(r.body.otpRequired).toBe(true);
    await agent.get('/api/v1/auth/me').expect(401);
    await agent
      .post('/api/v1/auth/otp/verify')
      .send({ code: '000000' })
      .expect((res) => expect([400, 401]).toContain(res.status));
    const code = /(\d{6})/.exec(outbox.at(-1)!.subject)![1];
    await agent.post('/api/v1/auth/otp/verify').send({ code }).expect(200);
    const me = await agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.role).toBe('branch_manager');
    // the code is single use
    await agent
      .post('/api/v1/auth/otp/verify')
      .send({ code })
      .expect((res) => expect(res.status).toBeGreaterThanOrEqual(400));
  });

  it('accepts the account code as identifier', async () => {
    const agent = request.agent(app.getHttpServer());
    await agent
      .post('/api/v1/auth/login')
      .send({ identifier: 'MA-100005', password: DEFAULT_DEMO_PASSWORD })
      .expect(200);
  });
});

describe('roles are enforced on the server', () => {
  it('an employee cannot see employees, settings or the audit log, and only sees their branch', async () => {
    const emp = await signIn('nigar.aliyeva@demo.market-ai.test');
    await emp.get('/api/v1/users').expect(403);
    await emp.get('/api/v1/settings').expect(403);
    await emp.get('/api/v1/security/audit').expect(403);
    const batches = (await emp.get('/api/v1/inventory/batches').expect(200)).body;
    expect(new Set(batches.map((b: any) => b.branch_code))).toEqual(new Set(['NRM']));
  });
});

describe('suspicious stock removal', () => {
  it('holds a large removal for HQ, alerts, and nobody approves their own request', async () => {
    const emp = await signIn('nigar.aliyeva@demo.market-ai.test');
    const batch = (await emp.get('/api/v1/inventory/batches').expect(200)).body.sort(
      (a: any, b: any) => b.quantity_on_hand - a.quantity_on_hand,
    )[0];
    const r = await emp
      .post('/api/v1/inventory/movements')
      .send({
        batchId: batch.id,
        type: 'removal',
        quantity: Math.ceil(batch.quantity_on_hand * 0.8),
      })
      .expect(201);
    expect(r.body.status).toBe('held');
    const after = (
      await emp
        .get(`/api/v1/inventory/batches?q=${encodeURIComponent(batch.lot_number)}`)
        .expect(200)
    ).body[0];
    expect(after.quantity_on_hand).toBe(batch.quantity_on_hand);

    const hq = await signIn('leyla.hasanova@demo.market-ai.test');
    const alerts = (await hq.get('/api/v1/security/alerts?state=open').expect(200)).body;
    expect(alerts.some((a: any) => a.kind === 'suspicious_stock_removal')).toBe(true);
    await emp
      .post(`/api/v1/approvals/${r.body.approvalId}/decision`)
      .send({ decision: 'approved' })
      .expect(403);
    await hq
      .post(`/api/v1/approvals/${r.body.approvalId}/decision`)
      .send({ decision: 'approved' })
      .expect(200);
    const applied = (
      await emp
        .get(`/api/v1/inventory/batches?q=${encodeURIComponent(batch.lot_number)}`)
        .expect(200)
    ).body[0];
    expect(applied.quantity_on_hand).toBe(
      batch.quantity_on_hand - Math.ceil(batch.quantity_on_hand * 0.8),
    );
    const chain = (await hq.get('/api/v1/security/audit/verify').expect(200)).body;
    expect(chain.ok).toBe(true);
  });
});

describe('expired stock is never sold', () => {
  it('a batch past its expiry date leaves the sellable stock', async () => {
    const hq = await signIn('leyla.hasanova@demo.market-ai.test');
    const analysis = await hq.post('/api/v1/ai/run').send({}).expect(200);
    expect(analysis.body.failed).toBe(0);
    expect(analysis.body.proposed).toBeGreaterThan(0);
    expect(analysis.body.analysed).toBe(analysis.body.proposed + analysis.body.monitored);
    const proposals = (await hq.get('/api/v1/ai/proposals?status=proposed').expect(200)).body;
    expect(proposals.length).toBeGreaterThan(0);
    for (const p of proposals.slice(0, 3)) {
      expect(
        (
          await hq
            .post(`/api/v1/ai/proposals/${p.id}/decision`)
            .send({ decision: 'approved' })
            .expect(200)
        ).body.status,
      ).toBe('approved');
    }
    const unsafe = proposals[3];
    if (unsafe) {
      await withTenant(db.pool, { platformAdmin: true }, async (c) => {
        await c.query(
          'UPDATE discount_proposals SET proposed_price=1,below_cost=false WHERE id=$1',
          [unsafe.id],
        );
      });
      await hq
        .post('/api/v1/ai/proposals/' + unsafe.id + '/decision')
        .send({ decision: 'approved' })
        .expect(400);
    }
    const journal = async () => (await hq.get('/api/v1/ai/journal').expect(200)).body.items;
    expect(await journal()).toHaveLength(3);
    const all = (await hq.get('/api/v1/ai/journal?size=all').expect(200)).body;
    expect(all.items).toHaveLength(3);
    expect(all.summary.target).toBe(3);
    const add = '/api/v1/ai/journal/' + proposals[0].id + '/add';
    await hq.post(add).send({}).expect(201);
    await hq.post(add).send({}).expect(201);
    expect((await journal()).map((p: any) => p.id)).toContain(proposals[0].id);
    const target = proposals[0].batch_id;
    const sellable = (id: string) =>
      withTenant(
        db.pool,
        { platformAdmin: true },
        async (c) =>
          (await c.query(`SELECT count(*)::int AS n FROM sellable_batches WHERE id = $1`, [id]))
            .rows[0].n,
      );
    expect(await sellable(target)).toBe(1);
    // Move the batch past its expiry date, as if days went by.
    await withTenant(db.pool, { platformAdmin: true }, (c) =>
      c.query(
        `UPDATE product_batches SET expires_on = (now() AT TIME ZONE 'Asia/Baku')::date - 1, manufactured_on = NULL WHERE id = $1`,
        [target],
      ),
    );
    expect(await sellable(target)).toBe(0);
    expect((await journal()).map((p: any) => p.id)).not.toContain(proposals[0].id);
  });
});

describe('deleted products (recycle bin)', () => {
  it('vanish from every read, are listed with who removed them, and return when restored', async () => {
    const hq = await signIn('leyla.hasanova@demo.market-ai.test');
    const victim = (
      (await hq.get('/api/v1/catalog/variants').expect(200)).body as { id: string; sku: string }[]
    )[0]!;
    // A product can only be removed when no stock is left anywhere.
    await withTenant(db.pool, { platformAdmin: true }, (c) =>
      c.query(
        `UPDATE product_batches SET quantity_on_hand = 0, status = 'written_off' WHERE variant_id = $1`,
        [victim.id],
      ),
    );
    // What a GET request sees: the same context the API gives read requests (the product-hiding policies apply).
    const salesSeenByReads = (hide: boolean) =>
      withTenant(db.pool, { platformAdmin: true }, async () => 0).then(async () => {
        const company = await withTenant(
          db.pool,
          { platformAdmin: true },
          async (c) =>
            (
              await c.query<{ company_id: string }>(
                `SELECT company_id FROM product_variants WHERE id = $1`,
                [victim.id],
              )
            ).rows[0]!.company_id,
        );
        return withTenant(
          db.pool,
          { companyId: company, hideBoycott: hide },
          async (c) =>
            (
              await c.query<{ n: number }>(
                `SELECT count(*)::int AS n FROM sales_history WHERE variant_id = $1`,
                [victim.id],
              )
            ).rows[0]!.n,
        );
      });
    const before = await salesSeenByReads(true);
    expect(before).toBeGreaterThan(0);

    await hq.delete(`/api/v1/catalog/variants/${victim.id}`).expect(200);

    // gone from the card, the list and the sales figures that every GET reads
    await hq.get(`/api/v1/catalog/variants/${victim.id}`).expect(404);
    const list = (await hq.get('/api/v1/catalog/variants').expect(200)).body as { id: string }[];
    expect(list.some((v) => v.id === victim.id)).toBe(false);
    expect(await salesSeenByReads(true)).toBe(0);
    expect(await salesSeenByReads(false)).toBe(before); // still in the database, a write request sees it

    // the bin lists it with who removed it
    const bin = (await hq.get('/api/v1/catalog/deleted').expect(200)).body as {
      items: { id: string; sku: string; deleted_by_name: string; sales_rows: number }[];
      total: number;
    };
    const row = bin.items.find((i) => i.id === victim.id);
    expect(row?.sku).toBe(victim.sku);
    expect(row?.deleted_by_name).toBe('Leyla Həsənova');
    expect(row?.sales_rows).toBe(before);
    expect(bin.total).toBeGreaterThan(0);
    expect(
      (
        (await hq.get(`/api/v1/catalog/deleted?q=${encodeURIComponent(victim.sku)}`).expect(200))
          .body as { items: unknown[] }
      ).items.length,
    ).toBeGreaterThan(0);

    // restore: back on every screen
    const r = await hq
      .post('/api/v1/catalog/deleted/restore')
      .send({ ids: [victim.id] })
      .expect(200);
    expect(r.body.restored).toBe(1);
    await hq.get(`/api/v1/catalog/variants/${victim.id}`).expect(200);
    expect(await salesSeenByReads(true)).toBe(before);
    expect(
      (
        (await hq.get('/api/v1/catalog/deleted').expect(200)).body as { items: { id: string }[] }
      ).items.some((i) => i.id === victim.id),
    ).toBe(false);
  });

  it('is open only to people who may delete products', async () => {
    const emp = await signIn('nigar.aliyeva@demo.market-ai.test');
    await emp.get('/api/v1/catalog/deleted').expect(403);
    await emp
      .post('/api/v1/catalog/deleted/restore')
      .send({ ids: ['00000000-0000-4000-8000-000000000000'] })
      .expect(403);
  });
});

describe('tenant isolation', () => {
  it('a second company sees none of the demo data', async () => {
    const other = await withTenant(
      db.pool,
      { platformAdmin: true },
      async (c) =>
        (await c.query(`INSERT INTO companies (code, name) VALUES ('OTHER', 'Other') RETURNING id`))
          .rows[0].id,
    );
    const n = await withTenant(
      db.pool,
      { companyId: other },
      async (c) => (await c.query(`SELECT count(*)::int AS n FROM product_batches`)).rows[0].n,
    );
    expect(n).toBe(0);
  });
});

describe('Market workflows', () => {
  it('reconciles daily sales and branch totals and reads warehouse stock', async () => {
    const hq = await signIn('leyla.hasanova@demo.market-ai.test');
    const data = (await hq.get('/api/v1/analytics/products?days=30').expect(200)).body;
    expect(data.daily).toHaveLength(30);
    expect(data.byBranch.reduce((s: number, r: any) => s + Number(r.revenue), 0)).toBe(
      data.totals.revenue,
    );
    await hq.get('/api/v1/dashboard/summary?days=30').expect(200);
    await hq.get('/api/v1/inventory/warehouse').expect(200);
    await hq.get('/api/v1/inventory/batches?status=approved').expect(200);
  });
  it('keeps Viewer imports read-only even with a privileged role in Excel', async () => {
    const hq = await signIn('leyla.hasanova@demo.market-ai.test');
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Staff').addRows([
      ['Email', 'Vəzifə', 'Filial'],
      ['test.viewer@example.org', 'company_admin', 'NRM'],
    ]);
    const content = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
    const r = await hq
      .post('/api/v1/users/import/viewers')
      .send({ content, confirm: true })
      .expect(201);
    expect(r.body[0]).toMatchObject({ role: 'viewer', fullName: 'Test Viewer' });
    const perms = await withTenant(
      db.pool,
      { platformAdmin: true },
      async (c) =>
        (
          await c.query(
            `SELECT p.code FROM permissions p JOIN role_permissions rp ON p.id=rp.permission_id JOIN users u ON rp.role_id=u.role_id WHERE u.email='test.viewer@example.org'`,
          )
        ).rows,
    );
    expect(perms.length).toBe(0);
    expect(perms.every((p) => p.code.endsWith('.view'))).toBe(true);
  });
  it('deletes only an owned product and has no brand-based boycott', async () => {
    const hq = await signIn('leyla.hasanova@demo.market-ai.test');
    const content = Buffer.from(
      'group_code,group_name,product_name,sku,cost_price,selling_price\nTESTGR,Test,Coca-Cola,TEST-ZZ,1.75,2.17',
    ).toString('base64');
    const job = (
      await hq
        .post('/api/v1/import/preview')
        .send({ content, fileName: 'test.csv', kind: 'products', format: 'csv' })
        .expect(200)
    ).body;
    const commit = await hq
      .post('/api/v1/import/jobs/' + job.jobId + '/commit')
      .send({})
      .expect(200);
    expect(commit.body.applied).toBe(1);
    const find = () =>
      withTenant(
        db.pool,
        { platformAdmin: true },
        async (c) =>
          (
            await c.query(
              "SELECT app.discount_allowed(id) AS allowed FROM product_variants WHERE sku='TEST-ZZ'",
            )
          ).rows,
      );
    expect(await find()).toEqual([{ allowed: true }]);
    await hq.delete('/api/v1/import/jobs/' + job.jobId).expect(200);
    expect(await find()).toEqual([]);
  });
});

it('previews and applies 24% markup identically and reverses a new batch import', async () => {
  const hq = await signIn('leyla.hasanova@demo.market-ai.test');
  async function upload(kind: string, csv: string) {
    const content = Buffer.from(csv).toString('base64');
    const job = (
      await hq
        .post('/api/v1/import/preview')
        .send({ content, fileName: kind + '.csv', kind, format: 'csv' })
        .expect(200)
    ).body;
    expect(job.valid).toBe(1);
    const res = await hq
      .post('/api/v1/import/jobs/' + job.jobId + '/commit')
      .send({})
      .expect(200);
    expect(res.body.applied).toBe(1);
    return job.jobId;
  }
  await upload(
    'products',
    'group_code,group_name,product_name,sku,cost_price,selling_price\nMKGR,Test,Milk,TEST-PRICE,1.75,1.90',
  );
  const expiry = new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10);
  const batch = await upload(
    'batches',
    'branch_code,sku,lot_number,expires_on,quantity,purchase_price\nNRM,TEST-PRICE,L-PRICE,' +
      expiry +
      ',4,1.75',
  );
  const rows = (await hq.get('/api/v1/inventory/batches?q=TEST-PRICE').expect(200)).body;
  expect(rows[0].source_file).toBe('batches.csv');
  const id = rows[0].variant_id;
  const preview = (await hq.get('/api/v1/pricing/markup?pct=24').expect(200)).body;
  expect(preview.items.find((x: any) => x.id === id).new_price).toBe(217);
  await hq
    .post('/api/v1/pricing/markup/apply')
    .send({ pct: 24, variantIds: [id] })
    .expect(200);
  const actual = await withTenant(
    db.pool,
    { platformAdmin: true },
    async (c) =>
      (await c.query('SELECT selling_price FROM product_variants WHERE id=$1', [id])).rows[0],
  );
  expect(Number(actual.selling_price)).toBe(217);
  const sales = await upload(
    'sales',
    'branch_code,sku,sold_on,quantity,unit_price\nNRM,TEST-PRICE,2026-01-01,2,2.17',
  );
  await hq.delete('/api/v1/import/jobs/' + sales).expect(200);
  const prices = await upload(
    'prices',
    'branch_code,sku,valid_from,price\nNRM,TEST-PRICE,2026-01-01,2.17',
  );
  await hq.delete('/api/v1/import/jobs/' + prices).expect(200);
  await hq.delete('/api/v1/import/jobs/' + batch).expect(200);
  expect((await hq.get('/api/v1/inventory/batches?q=TEST-PRICE')).body).toHaveLength(0);
});

it('imports products and stock from one CSV, preserves quantities on repeat, and rejects reductions', async () => {
  const hq = await signIn('leyla.hasanova@demo.market-ai.test');
  const expiry = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);
  const csv = (qty: number) =>
    `group_code,product_name,sku,cost_price,selling_price,branch_code,lot_number,expiry_date,stock\nCOMBO,CSV Milk,CSV-COMB-1,1.00,2.50,NRM,COMB-01,${expiry},${qty}`;
  async function preview(qty: number) {
    return (
      await hq
        .post('/api/v1/import/preview')
        .send({
          content: Buffer.from(csv(qty)).toString('base64'),
          fileName: 'combined.csv',
          kind: 'combined',
          format: 'csv',
        })
        .expect(200)
    ).body;
  }
  for (const qty of [50, 50, 53]) {
    const job = await preview(qty);
    expect(job.invalid).toBe(0);
    const commit = (
      await hq
        .post('/api/v1/import/jobs/' + job.jobId + '/commit')
        .send({})
        .expect(200)
    ).body;
    expect(commit.failed).toEqual([]);
    expect(commit.applied).toBe(1);
    const found = await withTenant(
      db.pool,
      { platformAdmin: true },
      async (c) =>
        (
          await c.query(
            "SELECT pb.quantity_on_hand FROM product_batches pb JOIN product_variants v ON v.id=pb.variant_id WHERE v.sku='CSV-COMB-1'",
          )
        ).rows,
    );
    expect(found).toEqual([{ quantity_on_hand: qty }]);
  }
  const rejected = await preview(40);
  expect(rejected.valid).toBe(0);
  expect(rejected.invalid).toBe(1);
  const analysed = await hq.post('/api/v1/ai/run').send({}).expect(200);
  expect(analysed.body.failed).toBe(0);
  const offers = (await hq.get('/api/v1/ai/proposals?status=proposed').expect(200)).body;
  const clearance = offers.find((p: any) => p.sku === 'CSV-COMB-1');
  expect(clearance?.explanation.provisional).toBe(true);
  expect(Number(clearance.proposed_price)).toBeGreaterThanOrEqual(100);
  await hq.post('/api/v1/ai/proposals/' + clearance.id + '/decision').send({decision:'approved'}).expect(200);
  expect((await hq.get('/api/v1/ai/journal?size=all').expect(200)).body.items.some((p:any)=>p.id===clearance.id)).toBe(true);

});

it('limits new companies to the platform administrator and stores the logo', async () => {
  const payload = {
    name: 'Example Foods',
    code: 'EXAMPLE-TEST',
    logo: 'https://example.org/logo.svg',
  };
  const hq = await signIn('leyla.hasanova@demo.market-ai.test');
  await hq.post('/api/v1/companies').send(payload).expect(403);
  const email = 'platform-admin@example.org';
  await withTenant(db.pool, { platformAdmin: true }, async (c) => {
    await c.query(
      `INSERT INTO users (role_id,full_name,email,password_hash,status)
      SELECT r.id,'Example Admin',$1,u.password_hash,'active' FROM roles r CROSS JOIN users u
      WHERE r.code='super_admin' AND u.email='leyla.hasanova@demo.market-ai.test'`,
      [email],
    );
  });
  const platform = await signIn(email);
  await platform.post('/api/v1/companies').send(payload).expect(201);
  const list = (await platform.get('/api/v1/companies').expect(200)).body;
  expect(list.find((x: any) => x.code === payload.code).logo_url).toBe(payload.logo);
});
