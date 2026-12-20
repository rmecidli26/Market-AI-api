/** Browser-only demo data. Never sends uploads to the server; survives navigation in the same tab. */
import { parseCsv, normalizeImportColumns, toIsoDate, TEMPLATES, type Row } from './demo-csv';
import { forecast, estimateElasticity } from '../../../api/src/ai/forecast';
import { DEFAULT_CONFIG, infer } from '../../../api/src/ai/fuzzy';
import { evaluatePrices, provisionalPrice } from '../../../api/src/ai/optimizer';
import { holidayOn } from '../../../api/src/ai/holidays';
import { campaignPolicy } from '../../../api/src/workflows/campaign-policy';
type Data=Record<string,any>;
type State={products:any[]; batches:any[]; sales:any[]; offers:any[]; jobs:any[]};
const KEY='market-ai.demo-import.v4';
const empty=():State=>({products:[],batches:[],sales:[],offers:[],jobs:[]});
let state:State|null=null;
const pending=new Map<string,{kind:string;fileName:string;rows:any[];invalid:number}>();
const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Baku',year:'numeric',month:'2-digit',day:'2-digit'});
let minute=-1, currentDay='';
const today=()=>{const m=Math.floor(Date.now()/60000);if(m!==minute){minute=m;currentDay=dateFormat.format(new Date());}return currentDay;};
const dayDiff=(d:string)=>Math.round((Date.parse(d)-Date.parse(today()))/86400000);
const band=(d:number)=>d<=0?'expired':d<=2?'critical':d<=5?'high':d<=10?'medium':'low';
const sum=(a:any[],key:string)=>a.reduce((n,r)=>n+Number(r[key]??0),0);
const groupBy=(rows:any[],key:string)=>{const index=new Map<any,any[]>();for(const row of rows){const k=row[key];const group=index.get(k)??[];group.push(row);index.set(k,group);}return index;};
const eligible=(p:any)=>dayDiff(p.expires_on)>0&&p.quantity_on_hand>0&&Number(p.cost_price)>0&&p.proposed_price>=p.cost_price&&p.proposed_price<p.current_price;
const refreshOffer=(p:any)=>({...p,days_left:dayDiff(p.expires_on),status:['approved','proposed'].includes(p.status)&&!eligible(p)?'expired':p.status});
const retainDecided=(offers:any[])=>offers.map(refreshOffer).filter(p=>p.status!=='proposed');

function get(){if(!state){try{const v=sessionStorage.getItem(KEY);if(v)state=JSON.parse(v);else {const fresh=empty();let found=false;for(const k of Object.keys(fresh) as (keyof State)[]){const part=sessionStorage.getItem(KEY+'.'+k);if(part!==null){fresh[k]=JSON.parse(part);found=true;}}if(found)state=fresh;}}catch{/* storage disabled */}}return state;}
// Store only changed slices, so approving an offer never serializes the imported CSV again.
function save(s:State){const old=state;state=s;try{for(const k of Object.keys(s) as (keyof State)[]){if(!old||old[k]!==s[k])sessionStorage.setItem(KEY+'.'+k,JSON.stringify(s[k]));}sessionStorage.removeItem(KEY);}catch{/* RAM remains usable even when storage is full/disabled. */}}

const id=()=>crypto.randomUUID();
const money=(v:unknown)=>{const s=String(v??'').trim().replace(',','.');if(!/^\d+(\.\d{1,2})?$/.test(s))throw Error('Qiymət düzgün deyil');const n=Math.round(Number(s)*100);if(!Number.isSafeInteger(n))throw Error('Qiymət çox böyükdür');return n;};
const date=(v:any)=>{const d=toIsoDate(v);if(!d||!Number.isFinite(Date.parse(d))||new Date(Date.parse(d)).toISOString().slice(0,10)!==d)throw Error('Tarix düzgün deyil');return d;};
const qty=(v:any)=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<0)throw Error('Miqdar düzgün deyil');return n;};
function preview(d:Data,b:any){
  if(b.format!=='csv'||!['combined','sales'].includes(b.kind))throw Error('Demo: yalnız məhsul + stok və satış CSV faylları.');
  const text=typeof b.text==='string'?b.text:new TextDecoder().decode(Uint8Array.from(atob(b.content),c=>c.charCodeAt(0)));
  if(new TextEncoder().encode(text).length>2_000_000)throw Error('Demo CSV maksimum 2 MB');
  const input=parseCsv(text);if(input.length>5000)throw Error('Demo CSV maksimum 5000 sətir');
  const s=get()??empty(), rows:any[]=[],errors:any[]=[],seen=new Set<string>();
  const products=new Map(s.products.map(p=>[p.sku,p]));
  const branchList=d['/branches']??[];
  const batchKey=(x:any)=>[x.branch_id,x.sku,x.lot_number,x.expires_on].join('|');
  const oldBatches=new Map(s.batches.map(x=>[batchKey(x),x]));
  for(const [i,raw] of input.entries())try{
    const r=normalizeImportColumns(raw,b.kind);const missing=TEMPLATES[b.kind as 'combined'|'sales'].required.filter(k=>!(k==='branch_code'&&b.branchId)&&!String(r[k]??'').trim());if(missing.length)throw Error('Çatışmır: '+missing.join(', '));
    const br=branchList.find((x:any)=>b.branchId?x.id===b.branchId:x.code===String(r.branch_code).toUpperCase());if(!br||b.branchId&&r.branch_code&&br.code!==String(r.branch_code).toUpperCase())throw Error('Filial kodu uyğun deyil');
    const sku=String(r.sku??'').trim();if(!sku)throw Error('SKU tələb olunur');
    if(b.kind==='combined'){
      const expiry=date(r.expires_on),q=qty(r.quantity),cost=money(r.cost_price??r.purchase_price),price=money(r.selling_price),lot=String(r.lot_number);
      if(dayDiff(expiry)<=0||q<=0||cost<=0||price<=cost)throw Error('Gələcək son istifadə tarixi, müsbət stok və maya dəyərindən yüksək qiymət tələb olunur');
      const key=[br.id,sku,lot,expiry].join('|');if(seen.has(key))throw Error('Təkrar partiya');seen.add(key);
      const p={id:products.get(sku)?.id??id(),sku,full_name:String(r.full_name??r.product_name),barcode:r.barcode,group_id:String(r.group_code),group_code:String(r.group_code),group_name:String(r.group_name??r.group_code),category:String(r.category??r.group_code),brand:r.brand,variant:r.variant,image_url:r.image_url,stock:0,batches:0,nearest_expiry:expiry,cost_price:cost,purchase_price:money(r.purchase_price??r.cost_price),selling_price:price,status:'active'};
      products.set(sku,p);
      rows.push({p,batch:{id:oldBatches.get(key)?.id??id(),variant_id:p.id,sku,full_name:p.full_name,group_name:p.group_name,category:p.category,barcode:p.barcode,branch_id:br.id,branch_name:br.name,branch_code:br.code,lot_number:lot,expires_on:expiry,manufactured_on:r.manufactured_on?date(r.manufactured_on):null,quantity_on_hand:q,quantity_received:q,cost_price:cost,purchase_price:p.purchase_price,selling_price:price,status:'active',days_left:dayDiff(expiry),urgency:band(dayDiff(expiry))}});
    }else{
      const p=products.get(sku);if(!p)throw Error('Əvvəlcə məhsul + stok CSV yükləyin');const sold=date(r.sold_on);if(dayDiff(sold)>0)throw Error('Satış tarixi gələcəkdədir');const key=[br.id,sku,sold].join('|');if(seen.has(key))throw Error('Təkrar satış günü');seen.add(key);const quantity=qty(r.quantity),unitPrice=money(r.unit_price),cost=money(r.unit_cost??(p.cost_price/100).toFixed(2));rows.push({key,branch_id:br.id,variant_id:p.id,sku,day:sold,quantity,unitPrice,cost,revenue:quantity*unitPrice,discount:money(r.discount??'0'),profit:quantity*(unitPrice-cost)});
    }
  }catch(e){errors.push({line:i+2,message:(e as Error).message});}
  const jobId=id();pending.set(jobId,{kind:b.kind,fileName:b.fileName,rows,invalid:errors.length});
  return {jobId,kind:b.kind,total:input.length,valid:rows.length,invalid:errors.length,actions:{insert:rows.length},summary:b.kind==='sales'&&rows.length?{from:rows.map(x=>x.day).sort()[0],to:rows.map(x=>x.day).sort().at(-1),units:sum(rows,'quantity'),revenue:sum(rows,'revenue'),products:new Set(rows.map(x=>x.sku)).size,branches:new Set(rows.map(x=>x.branch_id)).size}:null,sample:rows.slice(0,20).map((r,i)=>({line:i+2,action:'insert',data:r})),errors:errors.slice(0,200)};
}
function commit(jobId:string){const job=pending.get(jobId);if(!job||job.invalid||!job.rows.length)throw Error('Etibarlı CSV seçin');const s={...(get()??empty())};
  if(job.kind==='combined'){const products=new Map(s.products.map(x=>[x.sku,x]));const batches=new Map(s.batches.map(x=>[x.id,x]));for(const {p,batch} of job.rows){products.set(p.sku,p);batches.set(batch.id,batch);}s.products=[...products.values()];s.batches=[...batches.values()];
    s.offers=retainDecided(s.offers).map(p=>{const b=batches.get(p.batch_id);if(p.status!=='approved'||!b)return p;
      if(Number(b.selling_price)!==Number(p.current_price)||Number(b.cost_price)!==Number(p.cost_price))return {...p,status:'expired'};
      return refreshOffer({...p,quantity_on_hand:b.quantity_on_hand,full_name:b.full_name,barcode:b.barcode,group_name:b.group_name});});}
  else{const map=new Map(s.sales.map(x=>[x.key,x]));for(const row of job.rows)map.set(row.key,row);s.sales=[...map.values()];s.offers=retainDecided(s.offers);}
  const result={applied:job.rows.length,held:0,unchanged:0,failed:[]};s.jobs=[{id:jobId,file_name:job.fileName,format:'csv',status:'committed',created_at:new Date().toISOString(),committed_at:new Date().toISOString(),summary:{kind:job.kind,total:job.rows.length,valid:job.rows.length,result:{...result,failed:0}},error_count:0},...s.jobs];save(s);pending.delete(jobId);return result;}
function analyse(s:State,branch?:string){
  let analysed=0,proposed=0,noHistory=0,provisional=0;
  const next={...s}, date=today(), cutoff=new Date(Date.parse(date)-90*86400000).toISOString().slice(0,10);
  const keep=next.offers.map(refreshOffer).filter(p=>p.status!=='proposed'||(branch&&p.branch_id!==branch));
  const kept=new Set(keep.filter(p=>p.status==='approved').map(p=>p.batch_id));
  const key=(r:any)=>r.branch_id+'|'+r.variant_id;
  const salesIndex=new Map<string,any[]>();
  for(const x of next.sales){if(x.day<cutoff||x.day>=date)continue;const k=key(x);const a=salesIndex.get(k)??[];a.push(x);salesIndex.set(k,a);}
  // FEFO is calculated once, not by scanning the other lots for every batch.
  const sorted=next.batches.filter(b=>dayDiff(b.expires_on)>0&&b.quantity_on_hand>0).sort((a,b)=>a.expires_on.localeCompare(b.expires_on)||a.id.localeCompare(b.id));
  const stockAhead=new Map<string,number>();
  for(const b of sorted){
    const k=key(b),ahead=stockAhead.get(k)??0;
    stockAhead.set(k,ahead+b.quantity_on_hand);
    const days=dayDiff(b.expires_on);
    if(days>30||(branch&&b.branch_id!==branch)||kept.has(b.id))continue;
    analysed++;
    const sales=salesIndex.get(k)??[],fc=forecast(sales,date,days);
    if(!fc.historyDays)noHistory++;
    const demand=Math.max(0,fc.unitsBeforeExpiry-ahead),price=Number(b.selling_price),cost=Number(b.cost_price);
    const fz=infer(DEFAULT_CONFIG,{urgency:days,pressure:b.quantity_on_hand/Math.max(.5,demand),velocity:fc.velocityRatio,demand:1,margin:(price-cost)/price,holiday:holidayOn(date)?.score??0});
    const target=fz.intensity<.1?0:5+fz.intensity*45;
    if(!target)continue;
    const lo=Math.max(5,target-10),hi=Math.max(lo,Math.min(50,target+10));
    const fallback=!fc.historyDays?provisionalPrice({price,cost,stock:b.quantity_on_hand,days,maxPct:50,targetPct:target}):null;
    const opt=fallback??evaluatePrices({price,cost,stock:b.quantity_on_hand,demandUnits:demand,elasticity:estimateElasticity(sales)??-2,minPct:lo,maxPct:hi});
    if(!opt.best.discountPct)continue;
    proposed++;if(fallback)provisional++;
    const p=opt.best;
    keep.push({...b,id:id(),batch_id:b.id,days_left:days,current_price:price,proposed_price:p.price,discount_pct:p.discountPct,intensity:fz.intensity,confidence:'low',expected_units:p.expectedUnits,expected_unsold:p.expectedUnsold,expected_revenue:p.revenue,expected_profit:p.profit,baseline_profit:opt.baseline.profit,expected_waste:p.wasteLoss,below_cost:false,explanation:{provisional:!!fallback,reasons:[fallback?'Satış tarixçəsi yoxdur: ilkin stok endirimi, mənfəət proqnozu deyil.':'Demo · yerli analiz'],inputs:{},forecast:fc},status:'proposed',campaign_id:null,created_at:new Date().toISOString()});
  }
  next.offers=keep;save(next);return {analysed,proposed,monitored:analysed-proposed,failed:0,noHistory,provisional};
}

/** Only bundled sample dates move with today's date; user-uploaded data is never modified. */
export async function initialiseDemoSamples(d:Data,branch?:string){
  if(get())return analyse(get()!,branch);
  const delta=Date.parse(today())-Date.parse('2026-12-20');
  const files=[['combined','MarketAI_Test_Mehsul_Stok.csv'],['sales','MarketAI_Test_Satis_Tarixcesi.csv']] as const;
  const contents=await Promise.all(files.map(async ([kind,fileName])=>{
    const r=await fetch('/demo-samples/'+fileName);if(!r.ok)throw Error('Sınaq CSV faylı tapılmadı.');
    const text=(await r.text()).replace(/\b\d{4}-\d{2}-\d{2}\b/g,v=>new Date(Date.parse(v)+delta).toISOString().slice(0,10));
    return {kind,fileName,format:'csv',text};
  }));
  if(get())return analyse(get()!,branch);
  for(const content of contents){const p=preview(d,content);if(p.invalid||!p.valid)throw Error('Sınaq məlumatı: '+(p.errors[0]?.message??'boş fayl'));commit(p.jobId);}
  return {...analyse(get()!,branch), sampleLoaded:true};
}
function productRows(s:State){const index=new Map<string,any[]>();for(const x of s.batches){const a=index.get(x.variant_id);if(a)a.push(x);else index.set(x.variant_id,[x]);}return s.products.map(p=>{const b=index.get(p.id)??[];return {...p,stock:sum(b,'quantity_on_hand'),batches:b.length,nearest_expiry:b.map(x=>x.expires_on).sort()[0]??null};});}
export function demoImportAnswer(d:Data,url:URL,method:string,body:any):Response|undefined{
  const path=url.pathname.replace(/^\/api\/v1/,'');const json=(v:any,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});const s=get();const q=url.searchParams;
  try{
    if(path==='/import/fast'&&method==='POST'){const p=preview(d,body);if(p.invalid||!p.valid)return json({preview:p});return json({result:commit(p.jobId)});}
    if(path==='/import/preview'&&method==='POST')return json(preview(d,body));
    const job=/^\/import\/jobs\/([^/]+)\/commit$/.exec(path);if(job&&method==='POST')return json(commit(job[1]!));
    if(path==='/import/clear-data'&&method==='POST'){if(String(body?.confirm??'').trim().toLocaleUpperCase('az').replace(/İ/g,'I')!=='SIL')return json({message:'SIL yazın'},400);pending.clear();if(body?.scope==='sales'&&s){save({...s,sales:[],offers:retainDecided(s.offers)});}else save(empty());return json({scope:body?.scope,counts:{}});}
    if(path==='/analytics/period'&&method==='GET'){const a=(s?.sales??[]).filter(x=>x.day>=(q.get('from')??'')&&x.day<=(q.get('to')??''));return json({from:q.get('from'),to:q.get('to'),units:sum(a,'quantity'),revenue:sum(a,'revenue'),profit:sum(a,'profit'),discount:sum(a,'discount'),rows:a.length,products:new Set(a.map(x=>x.sku)).size,days:new Set(a.map(x=>x.day)).size,top:[]});}
    if(path==='/import/jobs'&&method==='GET')return json(s?.jobs??[]);
    if(!s&&path==='/ai/proposals'&&method==='GET')return json([]);
    if(!s)return;
    if(path==='/campaigns'&&method==='GET')return json([]);
    if(path==='/campaigns'&&method==='POST')return json({message:'Kampaniyanın təsdiqi üçün real sistemə qoşulun.'},409);
    if(path==='/workflows/journal-cover'&&method==='GET')return json(null);
    if(path==='/workflows/journal-cover'&&method!=='GET')return json({message:'AI üzlüyü üçün real API serverinə qoşulun.'},409);
    if(path==='/ai/events'&&method==='GET')return json([]);
    const journalAdd=/^\/ai\/journal\/([^/]+)\/add$/.exec(path);
    if(journalAdd&&method==='POST'){const p=s.offers.find(x=>x.id===journalAdd[1]);if(!p||p.status!=='approved'||!eligible(p))return json({message:'Aktiv təsdiqli endirim tələb olunur.'},400);if(!p.journal_at)save({...s,offers:s.offers.map(x=>x.id===p.id?{...x,journal_at:new Date().toISOString()}:x)});return json({ok:true});}
    if(path==='/ai/journal/export'&&method==='POST')return json({ok:true});
    if(path==='/workflows/design'&&method==='POST')return json({message:'AI dizaynı üçün real API serverinə qoşulun.'},409);
    if(path==='/inventory/movements'&&method==='GET')return json([]);
    if(path==='/ai/run'&&method==='POST')return json(analyse(s,body?.branchId));
    const decision=/^\/ai\/proposals\/([^/]+)\/decision$/.exec(path);if(decision&&method==='POST'){const p=s.offers.find(x=>x.id===decision[1]);if(!p||p.status!=='proposed'||!['approved','rejected'].includes(body?.decision)||(body.decision==='approved'&&!eligible(p)))return json({message:'Təklif tapılmadı və ya artıq uyğun deyil'},400);const row={...p,status:body.decision,...(body.decision==='approved'?{journal_at:new Date().toISOString()}: {})};save({...s,offers:s.offers.map(x=>x.id===p.id?row:x)});return json({status:row.status});}
    if(path==='/ai/proposals/bulk-decision'&&method==='POST'){if(!Array.isArray(body?.ids)||!['approved','rejected'].includes(body?.decision))return json({message:'Yanlış seçim'},400);const ids=new Set(body.ids);let count=0;const offers=s.offers.map(p=>{if(!ids.has(p.id)||p.status!=='proposed'||p.campaign_id||(body.decision==='approved'&&!eligible(p)))return p;count++;return {...p,status:body.decision,...(body.decision==='approved'?{journal_at:new Date().toISOString()}: {})};});save({...s,offers});return json({count});}
    if(method!=='GET'){if(/^\/(catalog|inventory|ai|campaigns|workflows|import)\b/.test(path))return json({message:'Bu əməliyyat üçün real sistemə qoşulun.'},409);return;}
    const branch=q.get('branchId');const offers=s.offers.filter(x=>!branch||x.branch_id===branch).map(refreshOffer);
    if(path==='/ai/proposals')return json(offers.filter(x=>!q.get('status')||x.status===q.get('status')));
    const products=productRows(branch?{...s,batches:s.batches.filter(b=>b.branch_id===branch)}:s).filter(p=>!branch||p.batches>0);const batches=s.batches.filter(x=>!branch||x.branch_id===branch).map(x=>({...x,days_left:dayDiff(x.expires_on),urgency:band(dayDiff(x.expires_on))}));
    if(path==='/catalog/variants')return json(products.filter(p=>(!q.get('q')||`${p.full_name} ${p.sku} ${p.barcode}`.toLowerCase().includes(q.get('q')!.toLowerCase()))&&(!q.get('groupId')||p.group_id===q.get('groupId'))));
    if(path==='/catalog/meta')return json({...d[path],groups:[...groupBy(products,'group_id')].map(([id,list])=>({id,name:list[0].group_name,variants:list.length}))});
    const detail=/^\/catalog\/variants\/([^/]+)$/.exec(path);if(detail){const p=products.find(x=>x.id===detail[1]);return p?json({variant:p,barcodes:p.barcode?[{id:p.id,barcode:p.barcode}]:[],batches:batches.filter(x=>x.variant_id===p.id),priceHistory:[],sales30d:s.sales.filter(x=>x.variant_id===p.id).map(x=>({sold_on:x.day,quantity:x.quantity})),movements:[],proposals:offers.filter(x=>x.variant_id===p.id)}):json({message:'Məhsul tapılmadı'},404);}
    if(path==='/inventory/batches')return json(batches.filter(x=>(!q.get('variantId')||x.variant_id===q.get('variantId'))&&(!q.get('within')||x.days_left<=Number(q.get('within')))&&(!q.get('status')||q.get('status')===(x.days_left<=0?'expired':x.status))&&(!q.get('q')||`${x.full_name} ${x.sku} ${x.lot_number}`.toLowerCase().includes(q.get('q')!.toLowerCase()))));
    if(path==='/inventory/warehouse')return json(batches.map(x=>({branch:x.branch_name,sku:x.sku,full_name:x.full_name,total:x.quantity_on_hand,available:x.days_left>0?x.quantity_on_hand:0,expired:x.days_left<=0?x.quantity_on_hand:0})));
    if(path==='/inventory/expired')return json(batches.filter(x=>x.days_left<=0).map(x=>({...x,value:x.quantity_on_hand*x.cost_price})));
    if(path==='/branches')return json((d[path]??[]).map((b:any)=>({...b,units:sum(s.batches.filter(x=>x.branch_id===b.id),'quantity_on_hand'),near_expiry:s.batches.filter(x=>x.branch_id===b.id&&dayDiff(x.expires_on)>0&&dayDiff(x.expires_on)<=5).length,revenue_30d:sum(s.sales.filter(x=>x.branch_id===b.id&&dayDiff(x.day)>=-30&&dayDiff(x.day)<0),'revenue')})));
    if(path==='/companies')return json((d[path]??[]).map((c:any)=>({...c,products:products.length,revenue_30d:sum(s.sales.filter(x=>dayDiff(x.day)>=-30&&dayDiff(x.day)<0),'revenue')})));
    if(path==='/catalog/deleted')return json([]);
    if(path==='/pricing/markup'||path==='/pricing/limits'||path==='/ai/preview'||path.startsWith('/ai/simulate/'))return json({message:'Bu bölmə üçün real sistemə qoşulun.'},409);
    if(path==='/ai/holiday')return json({holiday:holidayOn(today())});
    if(path==='/ai/journal'){const all=offers.filter(x=>x.status==='approved'&&eligible(x)&&!!x.journal_at&&(!q.get('campaignId')||x.campaign_id===q.get('campaignId'))).map(x=>({...x,band:band(dayDiff(x.expires_on)),source:'ai'}));const items=q.get('size')&&q.get('size')!=='all'?all.slice(0,Number(q.get('size'))):all;const counts=(list:any[])=>Object.fromEntries(['critical','high','medium','low'].map(k=>[k,list.filter(x=>x.band===k).length]));return json({items,summary:{target:items.length,total:items.length,picked:counts(items),available:counts(all),fromAi:items.length,fromDefault:0}});}
    if(path==='/campaigns/suggestions'){const crit=batches.filter(x=>x.days_left>0&&x.days_left<=2),high=batches.filter(x=>x.days_left>2&&x.days_left<=5);return json(campaignPolicy(today(),new Set(crit.map(x=>x.category)).size,new Set(crit.map(x=>x.sku)).size,new Set(high.map(x=>x.sku)).size));}
    if(path==='/dashboard/summary'||path==='/analytics/products'){
      const days=Math.max(1,Math.min(366,Math.trunc(Number(q.get('days')??30))||30)),sales=s.sales.filter(x=>(!branch||x.branch_id===branch)&&dayDiff(x.day)<0&&dayDiff(x.day)>=-days),byDay=groupBy(sales,'day'),byProduct=groupBy(sales,'variant_id'),byBranch=groupBy(sales,'branch_id'),branchBatches=groupBy(batches,'branch_id'),daily=Array.from({length:days},(_,i)=>{const day=new Date(Date.parse(today())-(days-i)*86400000).toISOString().slice(0,10);const a=byDay.get(day)??[];return {day,dow:new Date(day).getUTCDay(),units:sum(a,'quantity'),revenue:sum(a,'revenue'),discount:sum(a,'discount'),profit:sum(a,'profit'),waste:0};});const zero=daily.map(x=>({...x,day:new Date(Date.parse(x.day)-days*86400000).toISOString().slice(0,10),units:0,revenue:0,discount:0,profit:0}));const totals={units:sum(sales,'quantity'),revenue:sum(sales,'revenue'),discount:sum(sales,'discount'),profit:sum(sales,'profit'),activeDays:new Set(sales.map(x=>x.day)).size,stock:sum(batches,'quantity_on_hand')};const variants=products.map(p=>{const a=byProduct.get(p.id)??[];return {...p,units:sum(a,'quantity'),revenue:sum(a,'revenue'),discount:sum(a,'discount'),profit:sum(a,'profit'),price_then:p.selling_price,min_price:p.selling_price,max_price:p.selling_price,price_changes:0};});const br=(d['/branches']??[]).map((b:any)=>{const a=byBranch.get(b.id)??[];return {id:b.id,name:b.name,code:b.code,units:sum(a,'quantity'),revenue:sum(a,'revenue'),profit:sum(a,'profit'),revenue_prev:0,near_expiry:(branchBatches.get(b.id)??[]).filter(x=>x.days_left<=5&&x.days_left>0).length};});
      if(path==='/analytics/products')return json({term:q.get('q'),days,variants:variants.filter(p=>!q.get('q')||p.full_name.toLowerCase().includes(q.get('q')!.toLowerCase())),daily,totals,prev:{units:0,revenue:0,profit:0},byBranch:br,byWeekday:[],offers:{count:offers.length,units:sum(offers,'quantity_on_hand'),revenue:sum(offers,'expected_revenue'),profit:sum(offers,'expected_profit'),items:offers},prices:[]});
      const categories=[...groupBy(variants,'category')].map(([name,list])=>({name,revenue:sum(list,'revenue')}));const urgent=batches.filter(x=>x.days_left>0&&x.days_left<=5);return json({days,kpi:{...totals,discount_given:totals.discount,revenue_prev:0,has_demo:true},series:daily,seriesPrev:zero,daily:[...zero,...daily],stock:{units:totals.stock,batches:batches.length,change:0},proposalsTrend:{now:offers.length,prev:0,protected_prev:0,open:offers.filter(x=>x.status==='proposed').length},expiry:{critical:urgent.filter(x=>x.days_left<=2).length,high:urgent.filter(x=>x.days_left>2).length,medium:batches.filter(x=>x.days_left>5&&x.days_left<=10).length,low:batches.filter(x=>x.days_left>10&&x.days_left<=21).length,value_at_risk:urgent.reduce((a,x)=>a+x.quantity_on_hand*x.cost_price,0)},expiredStock:{batches:batches.filter(x=>x.days_left<=0).length,units:sum(batches.filter(x=>x.days_left<=0),'quantity_on_hand')},discounts:{proposed:offers.filter(x=>x.status==='proposed').length,active:offers.filter(x=>x.status==='approved').length,protected_profit:0,avg_pct:0},categories,branches:br,top:variants.sort((a,b)=>b.revenue-a.revenue).slice(0,10),urgent,nearExpiry:urgent,recommendations:offers.filter(x=>x.status==='proposed'),security:{logins:0,logins_prev:0,failed:0,suspicious:0,suspicious_prev:0},pending:{removals:0,transfers:0,campaigns:0,total:0},alerts:{open:0},protectedProfitIsEstimate:true});
    }
  }catch(e){return json({message:(e as Error).message},400);}
}
