import { Pool } from 'pg';
import { loadEnv, loginMode } from '../config/env';
import { withTenant } from './tenant';

async function main() {
  const env = loadEnv();
  if (loginMode(env) === 'open') throw new Error('Set LOGIN_MODE=password_otp or email_otp before provisioning admins.');
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  try {
    await withTenant(pool, { platformAdmin: true }, async c => {
      const code = process.argv[2];
      const companies = (await c.query('SELECT id, code FROM companies WHERE deleted_at IS NULL AND status = $1 ORDER BY code', ['active'])).rows;
      const company = code ? companies.find(x => x.code === code) : companies.length === 1 ? companies[0] : undefined;
      if (!company) throw new Error('Select an existing company code: ' + companies.map(x => x.code).join(', '));
      for (const [email, role, companyId] of [
        ['rmecidli26@gmail.com', 'company_admin', company.id],
        ['rmecidli@std.beu.edu.az', 'super_admin', null],
      ]) {
        const r = (await c.query('SELECT id FROM roles WHERE company_id IS NULL AND code = $1', [role])).rows[0];
        if (!r) throw new Error('Missing role: ' + role);
        const u = (await c.query(`INSERT INTO users (email, full_name, role_id, company_id, branch_id, status)
          VALUES ($1, 'Rəşad Məcidli', $2, $3, NULL, 'active')
          ON CONFLICT (email) DO UPDATE SET role_id = EXCLUDED.role_id, company_id = EXCLUDED.company_id, branch_id = NULL
          WHERE users.deleted_at IS NULL AND users.status = 'active' RETURNING id`, [email, r.id, companyId])).rows[0];
        if (!u) throw new Error('Account disabled, deleted or not active: ' + email);
        await c.query(`UPDATE user_sessions SET state = 'revoked', revoked_at = now() WHERE user_id = $1 AND state IN ('active','otp_pending')`, [u.id]);
      }
    });
    console.log('Admin accounts configured. Sign in again using OTP.');
  } finally { await pool.end(); }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
