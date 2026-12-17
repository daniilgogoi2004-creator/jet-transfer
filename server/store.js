'use strict';
const Database = require('better-sqlite3');
const crypto = require('node:crypto');
const db = new Database(process.env.DB_PATH || '/var/lib/jet-transfer/data.db');
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS docs(col TEXT,id TEXT,data TEXT,rev INTEGER NOT NULL,PRIMARY KEY(col,id));
CREATE TABLE IF NOT EXISTS package_photos(id TEXT PRIMARY KEY, jpeg BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS changes ON docs(rev);
CREATE TABLE IF NOT EXISTS meta_rev(id INTEGER PRIMARY KEY CHECK(id=1),rev INTEGER NOT NULL);
INSERT OR IGNORE INTO meta_rev VALUES(1,0);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,login TEXT UNIQUE NOT NULL,pass_hash TEXT NOT NULL,full_name TEXT NOT NULL,position TEXT NOT NULL,role TEXT CHECK(role IN ('chief','dev','staff')),active INTEGER DEFAULT 1,tg_chat_id TEXT UNIQUE,created INTEGER,updated INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER REFERENCES users(id),created INTEGER,expires INTEGER);
CREATE TABLE IF NOT EXISTS attempts(k TEXT,t INTEGER);
CREATE INDEX IF NOT EXISTS failures ON attempts(k,t);
CREATE TABLE IF NOT EXISTS links(code TEXT PRIMARY KEY,user_id INTEGER UNIQUE,expires INTEGER);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY,created INTEGER,kind TEXT,text TEXT,kit_id TEXT,user_id_from INTEGER,recipient INTEGER,delivery TEXT,UNIQUE(kind,kit_id,recipient));
CREATE TABLE IF NOT EXISTS notification_reads(user_id INTEGER,notification_id INTEGER,PRIMARY KEY(user_id,notification_id));
`);
// Additive migration: preserve existing users and sessions.
db.transaction(()=>{
  const columns=new Set(db.prepare('PRAGMA table_info(users)').all().map(c=>c.name));
  if(!columns.has('specialization')) db.exec("ALTER TABLE users ADD COLUMN specialization TEXT NOT NULL DEFAULT ''");
  if(!columns.has('experience_years')) db.exec('ALTER TABLE users ADD COLUMN experience_years INTEGER');
})();
const now = () => new Date().toISOString();
const actor = ({login, full_name, position}) => ({login, full_name, position});
function fail(status, message){throw Object.assign(new Error(message), {status});}
const current = () => db.prepare('SELECT rev FROM meta_rev').pluck().get();
const doc = (col,id) => db.prepare('SELECT data,rev FROM docs WHERE col=? AND id=?').get(col,id);
const value = (col,id) => JSON.parse(doc(col,id)?.data || 'null');
const norm = v => String(v || '').toUpperCase().replace(/[\s\-–—_./]/g,'');
const round = v => Math.round(v*1000)/1000;
function shortage(rows){
  const stock = db.prepare("SELECT data FROM docs WHERE col='items' AND data IS NOT NULL").all().map(row=>JSON.parse(row.data));
  const missing=[];
  for(const row of rows){
    let left=Number(row.n);
    if(!(left>0)) fail(400,'Некорректное количество');
    const pn=norm(row.pn);
    for(const bag of stock){
      const match=pn ? [bag.pn,bag.code,bag.ext].some(v=>norm(v)===pn) : String(bag.name||'').toLowerCase()===String(row.name||'').toLowerCase();
      if(!match || !(bag.qty>0)) continue;
      const take=Math.min(left,bag.qty);
      bag.qty=round(bag.qty-take); left=round(left-take);
      if(!left) break;
    }
    if(left) missing.push('• '+[row.pn,row.name].filter(Boolean).join(' ')+' — надо '+row.n+', '+(left===row.n?'нет на складе':'на складе '+round(row.n-left))+', докупить '+left+' '+(row.unit||'шт'));
  }
  return missing.length?'не хватает:\n'+missing.join('\n')+'\nВсё остальное ('+(rows.length-missing.length)+' позиций) есть на складе.':'всё есть на складе.';
}
function notify(kind,kit,user,message){
  const add=db.prepare('INSERT OR IGNORE INTO notifications(created,kind,text,kit_id,user_id_from,recipient,delivery) VALUES(?,?,?,?,?,?,?)');
  for(const dest of db.prepare("SELECT * FROM users WHERE active=1 AND role IN ('dev','chief')").all()){
    add.run(Date.now(),kind,typeof message==='function'?message(dest):message,kit.id,user.id,dest.id,dest.tg_chat_id?'pending':null);
  }
}
function save(col,id,data){
  const rev=db.prepare('UPDATE meta_rev SET rev=rev+1 RETURNING rev').pluck().get();
  db.prepare('INSERT OR REPLACE INTO docs VALUES(?,?,?,?)').run(col,id,data===null?null:JSON.stringify(data),rev);
}
const ranks=['new','assembling','in_work','returning','closed'];
function writeKit(id,data,user,old,quiet=false){
  if(!Array.isArray(data.lines)||!ranks.includes(data.status)) fail(400,'Некорректная заявка');
  if(old && ranks.indexOf(data.status)<ranks.indexOf(old.status)) fail(409,'Статус заявки уже изменился');
  if(old?.cancelled&&!quiet&&(data.status!==old.status||!data.cancelled&&data.version!==(old.version||0)+1))fail(409,'Заявка отменена');
  if(old&&!quiet&&!!old.cancelled!==!!data.cancelled){
    if(old.status==='closed'||old.status!==data.status||data.version!==(old.version||0)+1)fail(409,'Заявка изменилась');
    data={...old,cancelled:!!data.cancelled,version:data.version,cancellationHistory:[...(old.cancellationHistory||[]),{t:now(),by:actor(user),cancelled:!!data.cancelled}]};
  }
  const k={...data,id,name:String(data.name||'Без названия'),created_by:old?.created_by||actor(user),t_created:old?.t_created||now(),t_updated:now(),total:data.lines.length,done:data.lines.filter(l=>l.done).length,assembler:old?.assembler||null,assignment_history:old?.assignment_history||[],participants:old?.participants||[]};
  if(k.status==='assembling'&&!k.assembler&&old?.status!=='assembling') k.assembler=actor(user);
  save('kits',id,k);
  if(quiet) return;
  if(!old) notify('new',k,user,'Новая заявка: '+k.name+' — '+user.full_name);
  if(k.rows && !old?.rows){
    const summary=shortage(k.rows);
    notify('shortage',k,user,d=>d.full_name.trim().split(/\s/)[0]+', по заявке «'+k.name+'» (загрузил '+user.full_name+', '+user.position+') '+summary);
  }
  if(k.status===old?.status) return;
  if(k.status==='assembling') notify('assembling',k,user,user.full_name+' ('+user.position+') начал сборку: '+k.name);
  if(k.status==='in_work'){
    const missing=k.lines.filter(l=>!l.done).map(l=>(l.pn||l.name||l.id)+' — '+l.n+' '+(l.unit||'шт'));
    notify('in_work',k,user,'Заявка собрана и взята в работу: '+k.name+' — '+k.done+' позиций. '+(missing.length?'Не добрали, докупить: '+missing.join(', '):'Всё собрано.'));
  }
  if(k.status==='closed') notify('closed',k,user,'Заявка закрыта: '+k.name+'. '+(k.summary||'Израсходовано: 0'));
}
// Assignment changes are serialized with warehouse writes.
const assignKit=db.transaction((id,action,user,targetLogin)=>{
  const fresh=db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(user.id);
  if(!fresh) fail(403,'Профиль недоступен');
  const k=value('kits',id);
  if(!k) fail(404,'Заявка не найдена');
  if(k.cancelled)fail(409,'Заявка отменена');
  if(!['new','assembling'].includes(k.status)) fail(409,'Сборка уже завершена');
  const manager=['chief','dev'].includes(fresh.role);
  const owner=k.assembler?.login;
  if(action==='join'||action==='leave'){
    if(action==='join'&&!owner) fail(409,'Сначала назначьте ответственного');
    const participants=(k.participants||[]).filter(p=>p.login!==fresh.login);
    const was=(k.participants||[]).some(p=>p.login===fresh.login);
    if(action==='join'&&owner===fresh.login) return k;
    if(was===(action==='join')) return k;
    if(action==='join') participants.push(actor(fresh));
    const updated={...k,participants,t_updated:now(),assignment_history:[...(k.assignment_history||[]),{t:now(),by:actor(fresh),from:k.assembler||null,to:k.assembler||null,action}]};
    save('kits',id,updated);
    return updated;
  }
  let next;
  if(action==='take'){
    if(owner&&owner!==fresh.login) fail(409,'Уже назначен исполнитель');
    next=actor(fresh);
  }else if(action==='release'){
    if(!manager&&owner!==fresh.login) fail(403,'Недостаточно прав');
    next=null;
  }else if(action==='assign'){
    if(!manager&&owner!==fresh.login) fail(403,'Недостаточно прав');
    const target=db.prepare('SELECT * FROM users WHERE login=? AND active=1').get(targetLogin);
    if(!target) fail(404,'Сотрудник не найден');
    next=actor(target);
  }else fail(400,'Неизвестное действие');
  if((next?.login||null)===(owner||null)) return k;
  const updated={...k,assembler:next,t_updated:now(),assignment_history:[...(k.assignment_history||[]),{t:now(),by:actor(fresh),from:k.assembler||null,to:next,action}]};
  save('kits',id,updated);
  if(next&&next.login!==owner){
    const dest=db.prepare('SELECT id,tg_chat_id FROM users WHERE login=? AND active=1').get(next.login);
    if(dest) db.prepare('INSERT INTO notifications(created,kind,text,kit_id,user_id_from,recipient,delivery) VALUES(?,?,?,?,?,?,?)').run(Date.now(),'assignment:'+crypto.randomUUID(),'Вам назначена заявка: '+k.name,id,fresh.id,dest.id,dest.tg_chat_id?'pending':null);
  }
  return updated;
});
const cols=new Set(['items','bins','log','kits','purchaseRules','meta']);
function check({col,id}){
  if(!cols.has(col)||typeof id!=='string'||!id||id.length>1000||id.includes('/')||id in Object.prototype) fail(400,'Некорректный адрес документа');
}
function reserveInfo(e){
  const legacy=/^(?:Взял|Списано)\s+(\d+(?:[.,]\d+)?)\s+(шт|уп|м|кг|л), осталось/.exec(e.note||'');
  const unit=e.unit||legacy?.[2],issued=e.issued??(legacy?Number(legacy[1].replace(',','.')):0),returned=e.returned??0,consumed=e.consumed??0;
  const valid=n=>Number.isFinite(n)&&n>=0&&Number.isSafeInteger(Math.round(n*1000))&&(['м','кг','л'].includes(unit)?Number(n.toFixed(3))===n:Number.isInteger(n));
  if(!unit||!issued||![issued,returned,consumed].every(valid)||Math.round(returned*1000)+Math.round(consumed*1000)>Math.round(issued*1000))fail(409,'Некорректный баланс резерва');
  return {issued,returned,consumed,remaining:round(issued-returned-consumed)};
}
function assertKitAllocated(id){
  const rows=db.prepare("SELECT data FROM docs WHERE col='log' AND data IS NOT NULL").all();
  for(const row of rows){const e=JSON.parse(row.data);if(e.act==='out'&&e.kit===id&&reserveInfo(e).remaining!==0)fail(409,'В заявке остался резерв');}
}
const transact=db.transaction(({reads=[],writes=[],adds=[],restore=false},user)=>{
  if(![reads,writes,adds].every(Array.isArray)) fail(400,'Некорректная транзакция');
  if(restore && (user.role==='staff'||current()!==0)) fail(403,'Восстановление доступно руководству только в пустой склад');
  for(const r of reads){check(r);if((doc(r.col,r.id)?.rev||0)!==r.rev) fail(409,'Документ изменился');}
  const ids=adds.map(()=>crypto.randomUUID());
  for(const {col,id,data} of [...writes,...adds.map((a,i)=>({...a,id:ids[i]}))]){
    check({col,id});
    if(data!==null && (!data || typeof data!=='object'||Array.isArray(data))) fail(400,'Некорректный документ');
    const old=value(col,id);
    if(col==='kits'&&!data&&old&&!restore)fail(409,'Используй отмену заявки');
    if(col==='kits' && data){if(!restore&&data.status==='closed'&&old?.status!=='closed')assertKitAllocated(id);writeKit(id,data,user,old,restore);continue;}
    if(!restore&&col==='log'&&old?.act==='out'&&old.kit&&(!data||data.act!=='out'||data.kit!==old.kit))fail(409,'Нельзя удалить или переназначить выдачу по заявке');
    if(col==='log' && data){
      if(!restore&&data.act==='out'&&data.kit){
        const next=reserveInfo(data);
        if(value('kits',data.kit)?.cancelled&&(!old||next.consumed!==reserveInfo(old).consumed))fail(409,'Заявка отменена. Доступен только возврат');
        if(value('kits',data.kit)?.status==='closed'||value('log','kit-close-'+data.kit))fail(409,'Заявка закрыта');
        if(old){const prev=reserveInfo(old);if(next.issued!==prev.issued||next.returned<prev.returned||next.consumed<prev.consumed||data.kit!==old.kit)fail(409,'Нельзя изменить подтверждённую выдачу');}
      }
      if(!restore&&!old&&data.act==='kit'&&data.kitId)assertKitAllocated(data.kitId);
      data.by=old?.by||actor(user);data.t ||= now();
      if(!old && !restore){
        const kitId=data.kitId || (data.act==='return' && value('log',data.issueId)?.kit);
        const kit=kitId && value('kits',kitId);
        if(kit && data.act==='kit') writeKit(kitId,{...kit,status:'closed',summary:data.note},user,kit);
        if(kit && !kit.cancelled && data.act==='return' && kit.status==='in_work') writeKit(kitId,{...kit,status:'returning'},user,kit);
      }
    }
    if(col==='items'){
      if(!data) db.prepare('DELETE FROM package_photos WHERE id=?').run(id);
      else if(old?.photoVersion) data.photoVersion=old.photoVersion;
      else delete data.photoVersion;
    }
    save(col,id,data);
  }
  return {rev:current(),ids};
});
const setPhoto=db.transaction((id,jpeg,expected)=>{
  const item=value('items',id);
  if(!item) fail(404,'Пакет не найден');
  if((item.photoVersion||0)!==expected) fail(409,'Фото уже изменилось. Открой карточку снова');
  db.prepare('INSERT OR REPLACE INTO package_photos VALUES(?,?)').run(id,jpeg);
  save('items',id,{...item,photoVersion:current()+1});
});
module.exports={db,current,transact,fail,actor,setPhoto,assignKit};
