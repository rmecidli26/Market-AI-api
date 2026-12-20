'use client';
import { useEffect, useState } from 'react';
import { api, errorText } from '@/lib/api';
import { toast } from '@/components/ui';
import { Icon, Logo } from '@/components/icons';
import { useData, useSession } from '@/components/session';
import { Badge, Card, Empty, ErrorBox, Loading, PageHead, Modal } from '@/components/ui';
import { azn, formatDate } from '@/lib/i18n';

export default function Companies() {
  const { t, href, me, can } = useSession();
  const [open, setOpen] = useState(false);
  const grants = useData<any[]>(me.scope === 'platform' ? '/workflows/access' : null);
  const [request, setRequest] = useState<any>(null),
    [reason, setReason] = useState('');
  const [overview, setOverview] = useState<any>(null);

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [logo, setLogo] = useState('');
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (manual || !open || name.trim().length < 2) return;
    let valid = true;
    const timer = setTimeout(async () => {
      try {
        const res = await api('/companies/logo?name=' + encodeURIComponent(name.trim()));
        if (valid) setLogo(res.logo || '');
      } catch {
        if (valid) setLogo('');
      }
    }, 650);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [name, manual, open]);
  const { data, error, loading, reload } = useData<any[]>('/companies');
  return (
    <>
      <PageHead title={t('co.title')} sub={t('co.sub')}>
        {me.scope === 'platform' && can('company.manage') && (
          <button className="btn primary" onClick={() => setOpen(!open)}>
            Yeni şirkət əlavə et
          </button>
        )}
      </PageHead>
      {open && (
        <Card>
          <form
            className="row"
            style={{ flexWrap: 'wrap' }}
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await api('/companies', { body: { name, code, logo: logo || null } });
                setOpen(false);
                setName('');
                setCode('');
                setLogo('');
                setManual(false);
                reload();
              } catch (e) {
                toast(errorText(e), true);
              } finally {
                setBusy(false);
              }
            }}
          >
            <input
              required
              placeholder="Şirkətin adı"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setManual(false);
                setLogo('');
              }}
            />
            <input
              required
              placeholder="Kod"
              minLength={2}
              maxLength={32}
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
            <input
              type="url"
              placeholder="Loqo URL (https)"
              value={logo}
              onChange={(e) => {
                setManual(true);
                setLogo(e.target.value);
              }}
            />
            {logo.startsWith('https://') && (
              <img src={logo} alt="Loqo" width={52} height={52} style={{ objectFit: 'contain' }} />
            )}
            <button className="btn primary" disabled={busy}>
              Yadda saxla
            </button>
            <small>Ad Wikidata-da axtarılır. Loqonu yoxlayın və ya öz linkinizi daxil edin.</small>
          </form>
        </Card>
      )}
      {error && <ErrorBox error={error} onRetry={reload} />}
      {loading && !data && <Loading />}
      {data && data.length === 0 && <Empty />}
      <div className="grid g2">
        {data?.map((c) => (
          <Card key={c.id}>
            <div className="row" style={{ flexWrap: 'nowrap', gap: 16, marginBottom: 14 }}>
              <div
                className="kico"
                style={{
                  width: 60,
                  height: 60,
                  borderRadius: '50%',
                  display: 'grid',
                  placeItems: 'center',
                  background: 'var(--kpi-dark)',
                  color: 'var(--gold)',
                  flex: 'none',
                }}
              >
                {!c.logo_url && /^market[ -]?ai$/i.test(c.name) ? (
                  <Logo size={50} />
                ) : (
                  <CompanyLogo url={c.logo_url} />
                )}
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <h2 style={{ fontSize: 19 }}>{c.name}</h2>
                <div className="row small muted" style={{ gap: 8 }}>
                  <span className="mono">{c.code}</span>
                  <Badge kind={c.status === 'active' ? 'ok' : 'bad'}>{c.status}</Badge>
                </div>
              </div>
            </div>
            {me.scope === 'platform' ? (
              <div className="row" style={{ marginBottom: 14 }}>
                {grants.data?.some((a) => a.company_id === c.id && a.allowed) ? (
                  <button
                    className="btn primary"
                    onClick={async () => {
                      try {
                        const a = grants.data?.find((a) => a.company_id === c.id && a.allowed);
                        setOverview({
                          name: c.name,
                          ...(await api('/workflows/access/' + a.id + '/overview')),
                        });
                      } catch (e) {
                        toast(errorText(e), true);
                        grants.reload();
                      }
                    }}
                  >
                    {t('wf.viewCompany')}
                  </button>
                ) : (
                  <button
                    className="btn"
                    disabled={grants.data?.some(
                      (a) => a.company_id === c.id && a.status === 'pending',
                    )}
                    onClick={() => {
                      setRequest(c);
                      setReason('');
                    }}
                  >
                    {t('wf.requestAccess')}
                  </button>
                )}
              </div>
            ) : (
              <div className="grid g4" style={{ gap: 10, marginBottom: 14 }}>
                {[
                  ['bank', t('co.branches'), c.branches, '/branches'],
                  ['users', t('co.users'), c.users, '/employees'],
                  ['cube', t('co.products'), c.products, '/products'],
                  ['cart', t('co.revenue'), azn(c.revenue_30d, { compact: true }), '/analytics'],
                ].map(([icon, label, value, path]) => (
                  <a
                    key={label as string}
                    href={href(path as string)}
                    className="card"
                    style={{
                      padding: 12,
                      boxShadow: 'none',
                      color: 'inherit',
                      textDecoration: 'none',
                    }}
                  >
                    <Icon name={icon as string} size={18} />
                    <div style={{ fontSize: 20, fontWeight: 750 }}>{value as any}</div>
                    <div className="small muted">{label as string}</div>
                  </a>
                ))}
              </div>
            )}
            <dl className="kv">
              <dt>{t('co.currency')}</dt>
              <dd>{c.default_currency}</dd>
              <dt>{t('co.locale')}</dt>
              <dd>{String(c.default_locale).toUpperCase()}</dd>
              <dt>{t('co.tz')}</dt>
              <dd>{c.timezone}</dd>
              <dt>{t('co.created')}</dt>
              <dd>{formatDate(c.created_at)}</dd>
            </dl>
          </Card>
        ))}
      </div>
      {request && (
        <Modal
          title={t('wf.requestAccess') + ' · ' + request.name}
          onClose={() => setRequest(null)}
        >
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const r = await api('/workflows/access', {
                  body: { companyId: request.id, reason },
                });
                toast(
                  r.deliveries.every((d: string) => d === 'sent')
                    ? t('c.saved')
                    : 'Sorğu yaradıldı; SMTP e-poçt göndərişini yoxlayın.',
                  !r.deliveries.every((d: string) => d === 'sent'),
                );
                setRequest(null);
                grants.reload();
              } catch (e) {
                toast(errorText(e), true);
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              {t('wf.reason')}
              <textarea
                required
                minLength={3}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <button className="btn primary" disabled={busy}>
              {t('wf.send')}
            </button>
          </form>
        </Modal>
      )}
      {overview && (
        <Modal title={overview.name} wide onClose={() => setOverview(null)}>
          <div className="grid g2">
            <Card title={t('co.revenue')}>{azn(overview.stats.revenue)}</Card>
            <Card title={t('co.branches')}>
              {overview.branches.map((b: any) => (
                <p key={b.id}>{b.name}</p>
              ))}
            </Card>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('c.product')}</th>
                  <th>{t('p.barcode')}</th>
                  <th>{t('p.cost')}</th>
                  <th>{t('p.selling')}</th>
                </tr>
              </thead>
              <tbody>
                {overview.products.map((p: any) => (
                  <tr key={p.id}>
                    <td>{p.full_name}</td>
                    <td>{p.barcode ?? '—'}</td>
                    <td>{azn(p.cost_price)}</td>
                    <td>{azn(p.selling_price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Modal>
      )}
    </>
  );
}

function CompanyLogo({ url }: { url?: string }) {
  const [failed, setFailed] = useState(false);
  return url && !failed ? (
    <img
      alt=""
      width={46}
      height={46}
      style={{ objectFit: 'contain' }}
      src={url}
      onError={() => setFailed(true)}
    />
  ) : (
    <Icon name="building" size={28} />
  );
}
