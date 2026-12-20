'use client';
import { useEffect, useState } from 'react';
import { useData, useSession } from './session';
import { Card, PageHead, ErrorBox, Loading, Empty, StatusBadge, Kpi } from './ui';
import { type TKey, formatDate } from '@/lib/i18n';
import { Barcode } from './barcode';

const titles: Record<string,TKey> = {
  dashboard:'nav.dashboard', companies:'nav.companies', branches:'nav.branches',
  'staff-import':'nav.uploadStaff', products:'nav.catalog', sales:'nav.sales', import:'nav.import',
  deleted:'nav.deleted', warehouse:'nav.warehouse', inventory:'p.batches', expiry:'nav.expiry', expired:'nav.expired',
  discounts:'nav.discounts', simulator:'nav.simulator', campaigns:'nav.campaigns', approved:'nav.approved',
  journal:'nav.journal', 'discount-limits':'nav.limits', markup:'nav.markup', transfers:'nav.transfers',
  approvals:'nav.approvals', access:'nav.access', security:'nav.security', analytics:'nav.analytics',
  workflows:'wf.title', employees:'nav.employees',
};
const dataSections = new Set(['dashboard','companies','branches','products','campaigns','discounts','approved','journal','warehouse','inventory','expiry','expired']);
function Hidden() {
  const {t}=useSession();
  return <span aria-label={t('wf.hidden')} className="viewer-hidden">••••••</span>;
}
export function ViewerHome({path}:{path:string}) {
  const {me,t,href,locale}=useSession();
  const section=path.split('/')[2] || 'dashboard';
  const detail=section==='products'?path.split('/')[3]:undefined;
  const [query,setQuery]=useState('');
  useEffect(()=>setQuery(new URLSearchParams(window.location.search).get('q')??''),[path]);
  const products=useData<any[]>(dataSections.has(section)?`/workflows/viewer-panel?section=${section}`:null);
  const rows=(products.data??[]).filter(p=>`${p.full_name??p.name??''} ${p.sku??p.code??''} ${p.barcode??''}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const isProduct=section==='products'||section==='dashboard';
  const isOrg=section==='branches'||section==='companies';
  const isCampaign=section==='campaigns';
  const isStock=['warehouse','inventory','expiry','expired'].includes(section);
  const locked=locale==='az'?'Bu bölmə yalnız baxış üçündür. Məxfi məlumatlar və idarəetmə əməliyyatları bağlıdır.':'Read-only section. Confidential data and management actions are unavailable.';
  const item=detail?products.data?.find(p=>p.id===detail):undefined;
  return <>
    <PageHead title={item?.full_name??t(titles[section]??'nav.dashboard')} sub={me.companyName??undefined}/>
    <div className="notice">{t('wf.viewer')} · {locked}</div>
    {section==='dashboard'&&<>
      <div className="grid g4" style={{margin:'16px 0'}}>
        {(['dash.totalSales','dash.stock','dash.offers','dash.protected'] as TKey[]).map((k,i)=><Kpi key={k} icon={['cart','cube','discount','shield'][i]!} label={t(k)} value={<Hidden/>}/>)}
      </div>
      <div className="grid g2" style={{marginBottom:16}}>
        {(['dash.salesTrend','dash.byGroup','dash.nearExpiry','dash.branchPerf'] as TKey[]).map(k=><Card key={k} title={t(k)}><div className="viewer-chart-placeholder" aria-label={t('wf.hidden')}><Hidden/></div></Card>)}
      </div>
    </>}
    {section==='analytics'&&<div className="grid g2" style={{marginTop:16}}>{(['dash.totalSales','dash.stock','dash.salesTrend','dash.byGroup'] as TKey[]).map(k=><Card key={k} title={t(k)}><div className="viewer-chart-placeholder"><Hidden/></div></Card>)}</div>}
    {products.error&&<ErrorBox error={products.error} onRetry={products.reload}/>}
    {dataSections.has(section)&&products.loading&&!products.data&&<Loading/>}
    {detail&&products.data&&!item&&<Card><Empty/></Card>}
    {detail&&item&&<Card title={item.full_name}>
      <a href={href('/products')}>← {t('nav.catalog')}</a>
      <p>{item.sku} · {item.group_name} · {item.category}</p>
      {item.barcode&&<Barcode value={item.barcode} height={46}/>}
      <div className="grid g3">{(['p.selling','p.cost','p.stock'] as TKey[]).map(k=><div key={k}>{t(k)} <Hidden/></div>)}</div>
    </Card>}
    {dataSections.has(section)&&!detail&&products.data&&<Card title={section==='dashboard'?t('nav.catalog'):t(titles[section]!)}>
      <input placeholder={t('p.searchHint')} value={query} onChange={e=>setQuery(e.target.value)} style={{marginBottom:12}}/>
      {!rows.length?<Empty/>:isOrg||isCampaign?<div className="grid g3">{rows.map(p=><Card key={p.id} title={p.name} sub={p.code??(p.starts_at?`${formatDate(p.starts_at)} – ${formatDate(p.ends_at)}`:'')}><StatusBadge value={p.status}/><p>{p.city} {p.address}</p><div>{t('co.revenue')} <Hidden/></div><div>{t('p.stock')} <Hidden/></div></Card>)}</div>:<div className="table-wrap"><table><thead><tr>
        <th>{t('c.product')}</th><th>{t('p.sku')}</th><th>{isProduct?t('p.barcode'):t('nav.branches')}</th>
        {isStock&&<th>{t('nav.expiry')}</th>}<th>{t('p.cost')}</th><th>{t('p.selling')}</th><th>{t('p.stock')}</th>{!isProduct&&<th>{t('c.status')}</th>}
      </tr></thead><tbody>{rows.map(p=><tr key={p.id}>
        <td>{isProduct?<a href={href(`/products/${p.id}`)}>{p.full_name}</a>:p.full_name}</td><td className="mono">{p.sku}</td><td>{(isProduct?p.barcode:p.branch_name)??'—'}</td>
        {isStock&&<td>{formatDate(p.expires_on)}</td>}<td><Hidden/></td><td><Hidden/></td><td><Hidden/></td>{!isProduct&&<td><StatusBadge value={p.status}/></td>}
      </tr>)}</tbody></table></div>}
    </Card>}
    {!dataSections.has(section)&&section!=='analytics'&&<Card title={t(titles[section]??'nav.dashboard')}><div className="viewer-chart-placeholder"><Hidden/></div><p className="muted">{locked}</p></Card>}
  </>;
}
