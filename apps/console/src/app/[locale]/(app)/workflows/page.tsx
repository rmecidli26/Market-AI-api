'use client';
import { useEffect, useState } from 'react';
import { useData, useSession } from '@/components/session';
import { Card, Field, Loading, ErrorBox, PageHead, toast } from '@/components/ui';
import { api, errorText } from '@/lib/api';
import { formatDateTime } from '@/lib/i18n';

export default function Workflows() {
  const { me, t } = useSession();
  const admin = me.role === 'company_admin';
  const reminders = useData<any[]>('/workflows/reminders');
  const decisions = useData<any[]>(admin ? '/workflows/decisions' : null);
  const messages = useData<any[]>(admin ? '/workflows/messages' : null);
  const access = useData<any[]>(admin ? '/workflows/access' : null);
  const branches = useData<any[]>(admin ? '/branches' : null);
  const [actionBranch, setActionBranch] = useState(''),
    [branchStatus, setBranchStatus] = useState('active');
  const [date, setDate] = useState(''),
    [time, setTime] = useState('09:00'),
    [title, setTitle] = useState('');
  const [decisionTitle, setDecisionTitle] = useState(''),
    [decisionBody, setDecisionBody] = useState(''),
    [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (path: string, body: unknown, done: () => void) => {
    setBusy(true);
    try {
      const r = await api(path, { body });
      done();
      toast(r?.status === 'pending' ? t('wf.pending') : t('c.saved'));
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!admin) return;
    const id = setInterval(() => {
      void messages.reload();
      void decisions.reload();
      void access.reload();
    }, 15000);
    return () => clearInterval(id);
  }, [admin, messages.reload, decisions.reload, access.reload]);
  return (
    <>
      <PageHead title={t('wf.title')} />
      <Card title={t('wf.reminders')}>
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void act('/workflows/reminders', { title, dueAt: `${date}T${time}:00+04:00` }, () => {
              setTitle('');
              reminders.reload();
            });
          }}
        >
          <Field label={t('wf.date')}>
            <input required type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={t('wf.time')}>
            <input required type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
          <Field label={t('wf.message')} full>
            <input
              required
              maxLength={500}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          <button className="btn primary" disabled={busy}>
            {t('c.save')}
          </button>
        </form>
        {reminders.error && <ErrorBox error={reminders.error} onRetry={reminders.reload} />}
        {reminders.loading && !reminders.data && <Loading />}
        <div className="stack" style={{ marginTop: 16 }}>
          {reminders.data?.map((r) => (
            <div key={r.id} className="row" style={{ justifyContent: 'space-between' }}>
              <div>
                <b>{r.title}</b>
                <div className="small muted">
                  {formatDateTime(r.due_at)} ·{' '}
                  {r.dismissed_at ? t('wf.closed') : r.due ? t('wf.due') : t('wf.pending')}
                </div>
              </div>
              {!r.dismissed_at && (
                <button
                  disabled={busy}
                  className="btn sm"
                  onClick={() => act(`/workflows/reminders/${r.id}/dismiss`, {}, reminders.reload)}
                >
                  {t('wf.close')}
                </button>
              )}
            </div>
          ))}
        </div>
      </Card>
      {admin && (
        <>
          <div className="grid g2">
            <Card title={t('wf.decisions')}>
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(
                    '/workflows/decisions',
                    {
                      title: decisionTitle,
                      body: decisionBody,
                      ...(actionBranch && {
                        action: {
                          kind: 'branch_status',
                          branchId: actionBranch,
                          status: branchStatus,
                        },
                      }),
                    },
                    () => {
                      setDecisionTitle('');
                      setDecisionBody('');
                      setActionBranch('');
                      decisions.reload();
                    },
                  );
                }}
              >
                <input
                  required
                  maxLength={120}
                  placeholder={t('c.name')}
                  value={decisionTitle}
                  onChange={(e) => setDecisionTitle(e.target.value)}
                />
                <textarea
                  required
                  maxLength={5000}
                  rows={4}
                  placeholder={t('wf.message')}
                  value={decisionBody}
                  onChange={(e) => setDecisionBody(e.target.value)}
                />
                <Field label={t('c.branch')}>
                  <select value={actionBranch} onChange={(e) => setActionBranch(e.target.value)}>
                    <option value="">—</option>
                    {branches.data?.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </Field>
                {actionBranch && (
                  <Field label={t('c.status')}>
                    <select value={branchStatus} onChange={(e) => setBranchStatus(e.target.value)}>
                      <option value="active">{t('s.active')}</option>
                      <option value="inactive">{t('s.inactive')}</option>
                    </select>
                  </Field>
                )}
                <button className="btn primary" disabled={busy}>
                  {t('wf.newDecision')}
                </button>
              </form>
              {decisions.error && <ErrorBox error={decisions.error} />}
              <div className="stack" style={{ marginTop: 16 }}>
                {decisions.data?.map((d) => (
                  <div key={d.id} className="card">
                    <b>{d.title}</b>
                    <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{d.body}</p>
                    {d.action && (
                      <div className="notice">
                        {branches.data?.find((b) => b.id === d.action.branchId)?.name ??
                          d.action.branchId}{' '}
                        → {d.action.status}
                      </div>
                    )}
                    <small>
                      {d.full_name} · {d.approved}/{d.required} ·{' '}
                      {t(
                        d.status === 'approved'
                          ? 's.approved'
                          : d.status === 'rejected'
                            ? 's.rejected'
                            : 'wf.pending',
                      )}
                    </small>
                    {d.status === 'pending' && !d.my_vote && (
                      <div className="row" style={{ marginTop: 8 }}>
                        <button
                          className="btn ok"
                          disabled={busy}
                          onClick={() =>
                            act(
                              `/workflows/decisions/${d.id}/vote`,
                              { decision: 'approved' },
                              decisions.reload,
                            )
                          }
                        >
                          {t('c.approve')}
                        </button>
                        <button
                          className="btn danger"
                          disabled={busy}
                          onClick={() =>
                            act(
                              `/workflows/decisions/${d.id}/vote`,
                              { decision: 'rejected' },
                              decisions.reload,
                            )
                          }
                        >
                          {t('c.reject')}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </Card>
            <Card title={t('wf.chat')}>
              {messages.error && <ErrorBox error={messages.error} />}
              <div
                className="stack"
                style={{ maxHeight: 490, overflowY: 'auto', marginBottom: 12 }}
              >
                {[...(messages.data ?? [])].reverse().map((m) => (
                  <div key={m.id} className="card">
                    <small>
                      {m.full_name} · {formatDateTime(m.created_at)}
                    </small>
                    <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.body}</p>
                  </div>
                ))}
              </div>
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act('/workflows/messages', { body: message }, () => {
                    setMessage('');
                    messages.reload();
                  });
                }}
              >
                <textarea
                  required
                  maxLength={3000}
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder={t('wf.message')}
                />
                <button className="btn primary" disabled={busy}>
                  {t('wf.send')}
                </button>
              </form>
            </Card>
          </div>
          <Card title={t('wf.access')}>
            {access.error && <ErrorBox error={access.error} />}
            {!access.data?.length && <p className="muted">{t('n.none')}</p>}
            {access.data?.map((a) => (
              <div key={a.id} className="card">
                <b>{a.company_name}</b>
                <p>{a.reason}</p>
                <small>
                  {a.status}
                  {a.access_mode === 'permanent'
                    ? ' · ' + t('wf.permanent')
                    : a.expires_at
                      ? ' · ' + t('wf.timed') + ' · ' + formatDateTime(a.expires_at)
                      : ''}
                </small>
                <div className="row" style={{ marginTop: 8 }}>
                  {a.status === 'pending' && (
                    <>
                      <AccessChoice
                        busy={busy}
                        onApprove={(body) =>
                          act(`/workflows/access/${a.id}/decision`, body, access.reload)
                        }
                      />
                      <button
                        className="btn danger"
                        disabled={busy}
                        onClick={() =>
                          act(
                            `/workflows/access/${a.id}/decision`,
                            { decision: 'rejected' },
                            access.reload,
                          )
                        }
                      >
                        {t('c.reject')}
                      </button>
                    </>
                  )}
                  {a.allowed && (
                    <button
                      className="btn danger"
                      disabled={busy}
                      onClick={() =>
                        act(
                          `/workflows/access/${a.id}/decision`,
                          { decision: 'revoked' },
                          access.reload,
                        )
                      }
                    >
                      {t('wf.revoke')}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </Card>
        </>
      )}
    </>
  );
}

function AccessChoice({
  busy,
  onApprove,
}: {
  busy: boolean;
  onApprove: (body: {
    decision: 'approved';
    mode: 'timed' | 'permanent';
    durationHours?: number;
  }) => void;
}) {
  const { t } = useSession();
  const [mode, setMode] = useState<'timed' | 'permanent'>('timed');
  const [hours, setHours] = useState('24');
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        onApprove({
          decision: 'approved',
          mode,
          ...(mode === 'timed' ? { durationHours: Number(hours) } : {}),
        });
      }}
    >
      <Field label={t('wf.accessMode')}>
        <select value={mode} onChange={(e) => setMode(e.target.value as 'timed' | 'permanent')}>
          <option value="timed">{t('wf.timed')}</option>
          <option value="permanent">{t('wf.permanent')}</option>
        </select>
      </Field>
      {mode === 'timed' && (
        <Field label={t('wf.durationHours')}>
          <input
            type="number"
            required
            min={1}
            max={8760}
            step={1}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
          />
        </Field>
      )}
      <button className="btn ok" disabled={busy}>
        {t('c.approve')}
      </button>
    </form>
  );
}
