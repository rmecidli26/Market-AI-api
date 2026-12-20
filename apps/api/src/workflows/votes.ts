import { ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../common/auth-user';
import { one, rows, type Tx } from '../common/db.service';

export type VoteKind = 'decision' | 'campaign' | 'discount';
export type Vote = 'approved' | 'rejected';

export function requireCompanyAdmin(u: AuthUser): asserts u is AuthUser & { companyId: string } {
  if (u.role !== 'company_admin' || !u.companyId)
    throw new ForbiddenException('Şirkət admini tələb olunur');
}

/** Caller locks the subject row first. Votes are immutable; the current active company admins must ALL approve. */
export async function registerVote(c: Tx, u: AuthUser, kind: VoteKind, id: string, vote: Vote) {
  requireCompanyAdmin(u);
  const admins = await rows<{ id: string }>(
    c,
    `SELECT us.id FROM users us JOIN roles r ON r.id=us.role_id
    WHERE us.company_id=$1 AND r.code='company_admin' AND us.status IN ('active','locked') AND us.deleted_at IS NULL ORDER BY us.id FOR SHARE OF us`,
    [u.companyId],
  );
  if (!admins.some((a) => a.id === u.id)) throw new ForbiddenException();
  await c.query(
    `INSERT INTO company_decision_votes(company_id,kind,subject_id,user_id,vote)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(kind,subject_id,user_id) DO NOTHING`,
    [u.companyId, kind, id, u.id, vote],
  );
  const recorded = await one(
    c,
    'SELECT vote FROM company_decision_votes WHERE kind=$1 AND subject_id=$2 AND user_id=$3',
    [kind, id, u.id],
  );
  if (recorded?.vote !== vote) throw new ForbiddenException('Səs artıq verilib');
  const votes = await rows<{ user_id: string; vote: Vote }>(
    c,
    `SELECT user_id,vote FROM company_decision_votes WHERE kind=$1 AND subject_id=$2`,
    [kind, id],
  );
  const current = votes.filter((v) => admins.some((a) => a.id === v.user_id));
  const approved = current.filter((v) => v.vote === 'approved').length;
  return {
    status: current.some((v) => v.vote === 'rejected')
      ? ('rejected' as const)
      : approved === admins.length && admins.length > 0
        ? ('approved' as const)
        : ('pending' as const),
    approved,
    required: admins.length,
  };
}
