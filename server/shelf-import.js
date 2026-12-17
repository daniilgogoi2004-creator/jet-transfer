'use strict';
const {db,transact,fail}=require('./store');
const read=(col,id)=>JSON.parse(db.prepare('SELECT data FROM docs WHERE col=? AND id=?').pluck().get(col,id)||'null');
const all=col=>db.prepare('SELECT id,data FROM docs WHERE col=? AND data IS NOT NULL').all(col).map(d=>({...JSON.parse(d.data),id:d.id}));
const norm=x=>String(x||'').trim().toUpperCase().replace(/\s+/g,' ');
const same=(a,b)=>a.pn&&b.pn?norm(a.pn)===norm(b.pn):norm(a.name)===norm(b.name);
// Append only. Never renumber, replace, merge quantities, or reassign existing packages.
module.exports=db.transaction(({rows,batch},operator)=>{
  if(!/^[a-f0-9]{32}$/.test(batch)||!Array.isArray(rows)||!rows.length||rows.length>200)fail(400,'Некорректная опись');
  const marker='shelf-import-'+batch;
  const done=read('meta',marker);
  if(done)return {...done,repeated:true};
  const bins=all('bins'),stock=all('items'),writes=[],adds=[],stamp=new Date().toISOString();
  const layout=read('meta','binLayout')||{},entries={...layout.entries};
  for(const b of bins)entries[b.id]=b;
  const meta=read('meta','racks')||{},racks={...meta.racks};
  const seq=read('meta','packageSequence')||{};
  let last=Number(seq.last||0);
  if(!Number.isSafeInteger(last)||last<0||last>1e10)fail(409,'Проверь счётчик пакетов');
  for(const i of stock){
    const m=/^B-N(\d{1,10})$/.exec(i.id);
    if(m)last=Math.max(last,Number(m[1]));
  }
  const result={inserted:0,skipped:0,pending:0,hold:0,byRack:{}};
  for(const row of rows){
    const {rack:r,shelf:p,name,pn,qty,unit,note,hold}=row;
    if(![2,3,4].includes(r)||!Number.isSafeInteger(p)||p<1||p>12||
       ![name,pn,note].every(s=>typeof s==='string'&&s.length<=500)||!name.trim()||
       !['шт','уп'].includes(unit)||typeof hold!=='boolean'||(hold&&qty!==null)||
       !(qty===null||(Number.isSafeInteger(qty)&&qty>0&&qty<=100000)))fail(400,'Проверь строку описи');
    const onShelf=b=>b.rack===r&&b.shelf===p;
    if(stock.some(i=>entries[i.loc]&&onShelf(entries[i.loc])&&same(i,row))){result.skipped++;continue}
    const key='SHELF-'+r+'-'+p,code='C'+r+'-P'+p;
    let loc=Object.values(entries).find(b=>b.openShelf&&onShelf(b))?.key;
    if(!loc){
      if(entries[key]||Object.values(entries).some(b=>b.code===code)||db.prepare("SELECT 1 FROM docs WHERE col='bins' AND id=?").get(key))fail(409,'Адрес полки занят');
      const b={key,code,rack:r,shelf:p,slot:0,openShelf:true};
      entries[key]=b;loc=key;writes.push({col:'bins',id:key,data:b});
    }
    racks[r]={...racks[r],p:Math.max(Number(racks[r]?.p)||0,p)};
    let id;
    do{id='B-N'+String(++last).padStart(4,'0')}
    while(db.prepare("SELECT 1 FROM docs WHERE col='items' AND id=?").get(id)||stock.some(i=>i.code===id));
    const stockCheck=hold?'hold':qty===null?'count':'';
    const item={id,code:id,name,pn,qty:qty??0,unit,min:0,sn:'',ext:'',loc,updated:stamp,printed:false,
      shelfNote:note,stockCheck,importBatch:batch};
    const place='Стеллаж '+r+' · Полка '+p;
    const detail=hold?'не выдавать':qty===null?'уточнить количество':qty+' '+unit;
    stock.push(item);writes.push({col:'items',id,data:item});
    adds.push({col:'log',data:{act:'new',code:id,name,pn,loc,place,t:stamp,note:'По описи · '+detail,importBatch:batch}});
    result.inserted++;result.byRack[r]=(result.byRack[r]||0)+1;
    if(stockCheck==='count')result.pending++;
    if(stockCheck==='hold')result.hold++;
  }
  if(result.inserted){
    writes.push({col:'meta',id:'binLayout',data:{...layout,entries}},
      {col:'meta',id:'racks',data:{...meta,racks}},{col:'meta',id:'packageSequence',data:{...seq,last}});
  }
  writes.push({col:'meta',id:marker,data:result});
  transact({writes,adds},operator);
  for(const w of writes.filter(x=>x.col==='items')){
    const i=read(w.col,w.id),b=read('bins',i.loc);
    if(!b?.openShelf||b.rack<2||b.rack>4||i.importBatch!==batch||i.qty!==w.data.qty||i.pn!==w.data.pn)fail(409,'Проверка описи не пройдена');
  }
  return result;
});
