'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Explain } from '@/components/explain';
import { Icon } from '@/components/icons';
import { OffersTable, profitIfSold } from '@/components/offers-table';
import { useData, useSession } from '@/components/session';
import {
  Badge,
  BranchSelect,
  Card,
  Empty,
  ErrorBox,
  Loading,
  Modal,
  PageHead,
  toast,
} from '@/components/ui';
import { api, errorText } from '@/lib/api';
import { OFFLINE_DEMO } from '@/lib/offline-demo';
import { confirmDialog } from '@/lib/confirm';
import { azn, type TKey } from '@/lib/i18n';

export default function Discounts() {
  const { t, can, me, href } = useSession();
  const [status, setStatus] = useState('proposed');
  const [branch, setBranch] = useState('');
  const [open, setOpen] = useState<any>(null);
  const [running, setRunning] = useState(false);
  const [runMessage,setRunMessage]=useState<{text:string;error?:boolean}|null>(null);
  const [cfg, setCfg] = useState(false);
  const [page,setPage]=useState(0);
  useEffect(()=>setPage(0),[branch,status]);
  const branches = useData<any[]>('/branches');
  const { data, error, loading, reload, setData } = useData<any[]>(
    `/ai/proposals?${new URLSearchParams({ ...(status && { status }), ...(branch && { branchId: branch }) })}`,
    [status, branch],
  );
  const run = async () => {
    setRunning(true);
    setRunMessage(null);
    try {
      const r = await api('/ai/run', { body: branch ? { branchId: branch } : {} });
      setStatus('proposed');
      const message = (r.sampleLoaded ? 'Sınaq CSV məlumatları avtomatik yükləndi. ' : '') +
        (!r.analysed ? '30 gün ərzində vaxtı bitəcək uyğun partiya yoxdur. Məhsul və stok məlumatlarını yoxlayın.'
          : t('a.ran', { a: r.analysed, p: r.proposed, m: r.monitored }) +
          (r.provisional ? ` · ${r.provisional} tarixçəsiz ilkin endirim (proqnoz deyil)` : '') +
          (!r.proposed ? ' · Təhlükəsiz və sərfəli endirim tapılmadı; maya dəyərini, son istifadə tarixini və satış tarixçəsini yoxlayın.' : '') +
          (r.failed ? ` · ${r.failed} ⚠` : ''));
      setRunMessage({text:message,error:!!r.failed});
      toast(message,!!r.failed);
      reload();
    } catch (e) {
      setRunMessage({text:errorText(e),error:true});
      toast(errorText(e), true);
    } finally {
      setRunning(false);
    }
  };
  const quick = async (p: any, decision: 'approved' | 'rejected') => {
    try {
      const r = await api(`/ai/proposals/${p.id}/decision`, { body: { decision } });
      toast(r.status === 'approved' ? t('c.approve') + ' · ' + t('nav.journal') : t('c.done'));
      if (OFFLINE_DEMO) setData(prev => (prev ?? []).filter(x=>x.id!==p.id)); else reload();
    } catch (e) {
      toast(errorText(e), true);
    }
  };
  const [bulkBusy,setBulkBusy]=useState(false);
  const bulk = async () => {
    const ids=(data??[]).filter(p=>p.status==='proposed'&&!p.campaign_id).map(p=>p.id);
    if(loading||running||!ids.length||!(await confirmDialog({title:`${ids.length} məhsulun endirimini təsdiqlə?`})))return;
    setBulkBusy(true);try{const r=await api('/ai/proposals/bulk-decision',{body:{ids,decision:'approved'}});await reload();toast(`${r.count} məhsul jurnala əlavə edildi.`);}catch(e){toast(errorText(e),true);}finally{setBulkBusy(false);}
  };
  const pageSize=80, lastPage=Math.max(0,Math.ceil((data?.length??0)/pageSize)-1), currentPage=Math.min(page,lastPage);
  const gain = (data ?? []).reduce((a, p) => a + profitIfSold(p), 0);
  return (
    <>
      <PageHead title={t('a.title')} sub={t('a.engineNote')}>
        <Link className="btn" href={href('/approved')}>
          {t('nav.approved')}
        </Link>
        <Link className="btn" href={href('/journal')}>
          {t('nav.journal')}
        </Link>

        <button className="btn primary" onClick={run} disabled={running}>
          {running ? <span className="spin" /> : <Icon name="brain" size={16} />}{' '}
          {running?'Analiz işləyir…':t('wf.runAnalysis')}
        </button>
      </PageHead>
      <div className="notice small">{t('wf.discountSingle')}</div>
      {running && <div className="notice" role="status">Məhsullar və satışlar analiz edilir. Nəticələr burada görünəcək.</div>}
      {runMessage && <div role="status" className={`notice ${runMessage.error?'bad':''}`}>{runMessage.text}</div>}
      {OFFLINE_DEMO && !runMessage && <div className="notice small">Bazasız demo: öz CSV faylınızı <Link href={href('/import')}>idxal edin</Link> və ya analizi başladaraq hazır sınaq məlumatlarını yoxlayın.</div>}
      <Card>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div className="tabs">
            {['proposed', 'rejected', 'expired'].map((s) => (
              <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>
                {s ? t(`s.${s}` as TKey) : t('c.all')}
              </button>
            ))}
          </div>
          <div className="row">
            {OFFLINE_DEMO && status==='proposed' && me.role==='company_admin' && can('discount.approve') && !!data?.length && <button className="btn ok" disabled={bulkBusy||running||loading} onClick={bulk}>Hamısını təsdiqlə ({data.length})</button>}
            {data && data.length > 0 && (
              <span className="muted small">
                {t('a2.profitIfSold')}: <b className={gain >= 0 ? 'up' : 'down'}>{azn(gain)}</b>
              </span>
            )}
            <BranchSelect value={branch} onChange={setBranch} branches={branches.data ?? []} />
          </div>
        </div>
        {error && <ErrorBox error={error} onRetry={reload} />}
        {loading && !data && <Loading />}
        {data && data.length === 0 && <Empty />}
        {!OFFLINE_DEMO && data?.length===500 && <div className="notice small">İlk 500 təklif göstərilir. Filial filtri ilə siyahını daraldın; təsdiq/rədd edildikcə növbəti təkliflər görünəcək.</div>}
        {data && data.length > 0 && (
          <><OffersTable rows={data.slice(currentPage*pageSize,(currentPage+1)*pageSize)} onOpen={setOpen} onQuick={loading||running||bulkBusy ? undefined : quick} showStatus={!status} />
          {lastPage>0 && <div className="row" style={{justifyContent:'flex-end',marginTop:12}}><button className="btn" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)}>‹</button><span>{currentPage+1} / {lastPage+1} · {data.length} təklif</span><button className="btn" disabled={currentPage===lastPage} onClick={()=>setPage(currentPage+1)}>›</button></div>}</>
        )}
      </Card>
      {open && <Explain p={open} onClose={() => setOpen(null)} onChanged={reload} />}
      {cfg && <ConfigModal onClose={() => setCfg(false)} />}
    </>
  );
}

function ConfigModal({ onClose }: { onClose: () => void }) {
  const { t, can } = useSession();
  const { data, reload } = useData<any>('/ai/config');
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      setErr(null);
      const r = await api('/ai/config', {
        method: 'PUT',
        body: { config: JSON.parse(text ?? '') },
      });
      toast(`${t('c.saved')} · v${r.version}`);
      setText(null);
      reload();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title={t('a.config')} onClose={onClose} wide>
      {!data ? (
        <Loading />
      ) : (
        <div className="stack">
          <div className="row">
            <Badge kind="accent">
              {t('a.version')}: {data.version === 0 ? 'default' : `v${data.version}`}
            </Badge>
            <Badge>
              {t('a.range')}: {data.config.discountRange[0]}–{data.config.discountRange[1]}%
            </Badge>
          </div>
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>IF</th>
                <th>THEN</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.config.rules.map((r: any) => (
                <tr key={r.id}>
                  <td>
                    <Badge kind="accent">{r.id}</Badge>
                  </td>
                  <td className="small">
                    {Object.entries(r.if)
                      .map(([k, v]) => `${k} ∈ {${(v as string[]).join(', ')}}`)
                      .join(' AND ')}
                  </td>
                  <td>
                    <b>{r.then}</b>
                  </td>
                  <td className="small muted">{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {can('ai.configure') && (
            <details
              onToggle={(e) =>
                (e.currentTarget as HTMLDetailsElement).open &&
                text === null &&
                setText(JSON.stringify(data.config, null, 2))
              }
            >
              <summary>JSON ({t('c.edit')})</summary>
              {err && (
                <div className="notice bad" style={{ marginTop: 8 }}>
                  {err}
                </div>
              )}
              <textarea
                className="mono"
                rows={18}
                value={text ?? ''}
                onChange={(e) => setText(e.target.value)}
                style={{ marginTop: 8 }}
              />
              <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
                <button
                  className="btn"
                  onClick={() => setText(JSON.stringify(data.defaults, null, 2))}
                >
                  default
                </button>
                <button className="btn primary" onClick={save}>
                  {t('c.save')}
                </button>
              </div>
            </details>
          )}
          {data.history.length > 0 && (
            <div className="small faint">
              {data.history.map((h: any) => `v${h.version} · ${h.created_by ?? ''}`).join(' | ')}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
