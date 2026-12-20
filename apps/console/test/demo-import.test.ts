import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { demoImportAnswer, initialiseDemoSamples } from '../src/lib/demo-import';

describe('database-free CSV demo',()=>{
  it('imports both datasets, calculates suggestions, and publishes only approved items',async()=>{
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    const storage=new Map<string,string>();
    vi.stubGlobal('sessionStorage',{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)});
    try {
      const snapshot=JSON.parse(readFileSync(new URL('../public/demo-data.json',import.meta.url),'utf8'));
      const call=async(path:string,method='GET',body?:unknown)=>{
        const r=demoImportAnswer(snapshot,new URL('http://localhost/api/v1'+path),method,body);
        expect(r).toBeDefined();expect(r!.ok).toBe(true);return r!.json();
      };
      vi.stubGlobal('fetch',async (path:string)=>new Response(readFileSync(new URL('../public'+path,import.meta.url))));
      const builtIn=await initialiseDemoSamples(snapshot);
      expect(builtIn).toMatchObject({sampleLoaded:true});
      expect(builtIn.proposed).toBeGreaterThan(0);
      await call('/import/clear-data','POST',{confirm:'SIL',scope:'all'});
      for(const [kind,name,count] of [['combined','MarketAI_Test_Mehsul_Stok.csv',64],['sales','MarketAI_Test_Satis_Tarixcesi.csv',896]] as const){
        const text=readFileSync(new URL('../public/demo-samples/'+name,import.meta.url),'utf8');
        const p=await call('/import/fast','POST',{kind,fileName:name,format:'csv',text});
        expect(p.result.applied).toBe(count);
        if(kind==='combined'){
          const r=await call('/ai/run','POST',{});
          expect(r.provisional).toBeGreaterThan(0);
          const offers=await call('/ai/proposals?status=proposed');
          expect(offers.every((p:any)=>p.explanation.provisional && p.expected_units===0 && p.proposed_price>=p.cost_price)).toBe(true);
        }
      }
      expect((await call('/catalog/variants')).length).toBe(64);
      expect(await call('/campaigns/suggestions')).toMatchObject({eligible:true,criticalCategories:16,criticalProducts:32});
      expect((await call('/ai/run','POST',{})).proposed).toBeGreaterThan(0);
      const offers=await call('/ai/proposals?status=proposed');
      expect(offers.every((p:any)=>p.proposed_price>=p.cost_price)).toBe(true);
      expect((await call('/ai/journal?size=all')).items).toEqual([]);
      await call('/ai/proposals/'+offers[0].id+'/decision','POST',{decision:'approved'});
      expect((await call('/ai/journal?size=all')).items.length).toBe(1);
      expect((await call('/ai/proposals/bulk-decision','POST',{ids:offers.slice(1).map((p:any)=>p.id),decision:'approved'})).count).toBe(offers.length-1);
      expect((await call('/ai/journal?size=all')).items.length).toBe(offers.length);
      expect((await call('/dashboard/summary?days=30')).stock.units).toBe(3947);
    } finally {vi.useRealTimers();vi.unstubAllGlobals();}
  });
});

describe('demo approval continuity',()=>{
  it('keeps approved journal rows on sales upload and invalidates outdated prices or expired lots',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    const storage=new Map<string,string>();
    vi.stubGlobal('sessionStorage',{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)});
    try{
      const snapshot=JSON.parse(readFileSync(new URL('../public/demo-data.json',import.meta.url),'utf8'));
      const call=async(path:string,method='GET',body?:unknown,status=200)=>{
        const r=demoImportAnswer(snapshot,new URL('http://localhost/api/v1'+path),method,body)!;
        expect(r.status).toBe(status);
        return r.json();
      };
      await call('/import/clear-data','POST',{confirm:'SIL',scope:'all'});
      const importStock=async(price='2.50',cost='1.00')=>call('/import/fast','POST',{kind:'combined',fileName:'stock.csv',format:'csv',text:
        'group_code,product_name,sku,cost_price,selling_price,branch_code,lot_number,expiry_date,stock\nTEST,Test milk,TEST-APPROVAL,'+cost+','+price+',NRM,LOT-1,2026-12-22,50'});
      expect((await importStock()).result.applied).toBe(1);
      expect((await call('/ai/run','POST',{})).proposed).toBe(1);
      const [offer]=await call('/ai/proposals?status=proposed');
      await call('/ai/journal/'+offer.id+'/add','POST',{},400);
      await call('/ai/proposals/'+offer.id+'/decision','POST',{decision:'approved'});
      await call('/ai/proposals/'+offer.id+'/decision','POST',{decision:'approved'},400);
      const sale='branch_code,sku,sold_on,quantity,unit_price\nNRM,TEST-APPROVAL,2026-12-19,10,2.50';
      expect((await call('/import/fast','POST',{kind:'sales',fileName:'sales.csv',format:'csv',text:sale})).result.applied).toBe(1);
      expect((await call('/ai/journal?size=all')).items.map((p:any)=>p.id)).toEqual([offer.id]);
      expect((await call('/ai/run','POST',{})).proposed).toBe(0);
      await importStock();
      expect((await call('/ai/journal?size=all')).items.map((p:any)=>p.id)).toEqual([offer.id]);
      await importStock('3.00','1.00');
      expect((await call('/ai/journal?size=all')).items).toEqual([]);
      expect((await call('/ai/proposals?status=expired')).some((p:any)=>p.id===offer.id)).toBe(true);
      await call('/import/clear-data','POST',{confirm:'SIL',scope:'sales'});
      expect((await call('/ai/run','POST',{})).proposed).toBe(1);
      const [fresh]=await call('/ai/proposals?status=proposed');
      vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
      expect(await call('/ai/proposals?status=proposed')).toEqual([]);
      expect((await call('/ai/proposals?status=expired')).some((p:any)=>p.id===fresh.id)).toBe(true);
      await call('/ai/proposals/'+fresh.id+'/decision','POST',{decision:'approved'},400);
    }finally{vi.useRealTimers();vi.unstubAllGlobals();}
  });
});
