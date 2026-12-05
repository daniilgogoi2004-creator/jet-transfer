'use strict';
const express=require('express');
const bcrypt=require('bcrypt');
const crypto=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const {db,current,transact,fail,actor,setPhoto,assignKit}=require('./store');
const {startBot}=require('./telegram');
const app=express(), root=path.resolve(__dirname,'..');
const token=()=>crypto.randomBytes(32).toString('base64url');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const cookie={httpOnly:true,secure:true,sameSite:'lax',path:'/'};
const sessionAge=30*86400000;
const profileColumns=['experience','department','responsibilities'];
for(const col of profileColumns){
  if(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name===col)) db.exec("ALTER TABLE users ADD COLUMN "+col+" TEXT NOT NULL DEFAULT ''");
}
function profileValues(b,u={}){
  return profileColumns.map(col=>{const val=b[col]??u[col]??'';if(typeof val!=='string'||val.length>2000)fail(400,'Проверь данные профиля');return val.trim()});
}
const fields='id,login,full_name,position,role,active,experience,department,responsibilities,(tg_chat_id IS NOT NULL) AS telegram_linked';
const roleOK=r=>['chief','dev','staff'].includes(r);
const normalize=s=>String(s||'').trim().toLowerCase();
function password(p){
  if(typeof p!=='string'||p.length<8||Buffer.byteLength(p)>72) fail(400,'Пароль: минимум 8 символов, максимум 72 байта');
  return bcrypt.hash(p,12);
}
app.disable('x-powered-by');
app.set('trust proxy','loopback');
app.use('/api',(req,res,next)=>{
  res.set('Cache-Control','no-store');
  if(req.method!=='GET' && (!req.is('application/json')||req.get('sec-fetch-site')==='cross-site')) return res.sendStatus(403);
  next();
},express.json({limit:'32mb'}));
function session(req){
  const raw=(req.headers.cookie||'').match(/(?:^|;\s*)jt=([\w-]+)/)?.[1];
  return raw && db.prepare('SELECT u.* FROM users u JOIN sessions s ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>? AND u.active=1').get(hash(raw),Date.now());
}
app.post('/api/login',async(req,res)=>{
  const login=normalize(req.body.login), keys=['ip:'+req.ip,'login:'+login], t=Date.now();
  db.prepare('DELETE FROM attempts WHERE t<=?').run(t-900000);
  if(keys.some(k=>db.prepare('SELECT count(*) FROM attempts WHERE k=?').pluck().get(k)>=10)) fail(429,'Слишком много попыток. Попробуй через 15 минут');
  const reserve=db.prepare('INSERT INTO attempts VALUES(?,?)');
  const reservations=keys.map(k=>reserve.run(k,t).lastInsertRowid);
  const u=db.prepare('SELECT * FROM users WHERE login=? AND active=1').get(login);
  if(!u||typeof req.body.password!=='string'||!await bcrypt.compare(req.body.password,u.pass_hash)) fail(401,'Неверный логин или пароль');
  if(!db.prepare('SELECT id FROM users WHERE id=? AND active=1 AND pass_hash=?').get(u.id,u.pass_hash)) fail(401,'Вход недоступен');
  for(const id of reservations) db.prepare('DELETE FROM attempts WHERE rowid=? AND t=?').run(id,t);
  const raw=token();
  db.prepare('DELETE FROM sessions WHERE expires<?').run(t);
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(raw),u.id,t,t+sessionAge);
  res.cookie('jt',raw,{...cookie,maxAge:sessionAge}).json({ok:true});
});
app.post('/api/telegram/login',(req,res)=>{
  const id=require('./telegram-auth').verifyInitData(req.body?.initData,process.env.BOT_TOKEN);
  if(!id) fail(401,'Недействительная авторизация Telegram');
  const u=db.prepare('SELECT id FROM users WHERE tg_chat_id=? AND active=1').get(id);
  if(!u) fail(403,'Сначала привяжи Telegram в профиле склада');
  const t=Date.now(), raw=token();
  db.prepare('DELETE FROM sessions WHERE expires<?').run(t);
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(raw),u.id,t,t+sessionAge);
  res.cookie('jt',raw,{...cookie,maxAge:sessionAge}).json({ok:true});
});
app.use('/api',(req,res,next)=>{req.user=session(req);if(!req.user) return res.status(401).json({error:'Войди в профиль'});next();});
app.get('/api/me',(req,res)=>res.json({...actor(req.user),role:req.user.role,telegram_linked:!!req.user.tg_chat_id}));
app.post('/api/logout',(req,res)=>{
  db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(req.headers.cookie.match(/(?:^|;\s*)jt=([\w-]+)/)[1]));
  res.clearCookie('jt',cookie).json({ok:true});
});
const waiting=new Set();
app.get('/api/packages/:id/photo',(req,res)=>{
  const photo=db.prepare('SELECT jpeg FROM package_photos WHERE id=?').get(req.params.id);
  if(!photo) fail(404,'Фото не найдено');
  res.set('X-Content-Type-Options','nosniff').type('image/jpeg').send(photo.jpeg);
});
app.put('/api/packages/:id/photo',(req,res)=>{
  const {image,expected}=req.body;
  if(typeof image!=='string'||image.length>409600||!Number.isSafeInteger(expected)) fail(400,'Некорректное фото');
  const jpeg=Buffer.from(image,'base64');
  if(jpeg.length<4||jpeg.readUInt16BE(0)!==0xffd8||jpeg.readUInt16BE(jpeg.length-2)!==0xffd9) fail(400,'Нужен снимок JPEG');
  setPhoto.immediate(req.params.id,jpeg,expected);
  for(const send of waiting) send();
  res.json({ok:true});
});
app.get('/api/sync',(req,res)=>{
  const since=Number(req.query.since||0);
  if(!Number.isSafeInteger(since)||since<0) fail(400,'Некорректная ревизия');
  function send(){
    waiting.delete(send);clearTimeout(timer);
    if(!session(req)) return res.status(401).json({error:'Войди в профиль'});
    const rev=current(), reset=since>rev;
    const changes=db.prepare('SELECT * FROM docs WHERE rev>? ORDER BY rev').all(reset?0:since).map(r=>({...r,data:JSON.parse(r.data)}));
    res.json({rev,changes,reset});
  }
  let timer;
  if(since===0||since!==current()||req.query.wait==='0') return send();
  waiting.add(send);timer=setTimeout(send,25000);
  res.on('close',()=>{clearTimeout(timer);waiting.delete(send);});
});
app.post('/api/tx',(req,res)=>{
  const result=transact.immediate(req.body,req.user);
  for(const send of waiting) send();
  res.json(result);
});
app.post('/api/kits/:id/assignment',(req,res)=>{
  const {action,targetLogin}=req.body;
  const kit=assignKit.immediate(req.params.id,action,req.user,targetLogin);
  for(const send of waiting) send();
  res.json({ok:true,kit});
});
app.get('/api/assignees',(req,res)=>res.json(db.prepare('SELECT login,full_name,position FROM users WHERE active=1 ORDER BY full_name').all()));
const admin=(req,res,next)=>req.user.role==='staff'?res.sendStatus(403):next();

db.exec("CREATE TABLE IF NOT EXISTS staff_tasks(id TEXT PRIMARY KEY,title TEXT NOT NULL,board TEXT NOT NULL,due TEXT NOT NULL,assignee INTEGER NOT NULL REFERENCES users(id),creator INTEGER NOT NULL REFERENCES users(id),status TEXT NOT NULL CHECK(status IN ('assigned','working','review','done')),created INTEGER NOT NULL,updated INTEGER NOT NULL)");
const taskManager=u=>['chief','dev'].includes(u.role);
function taskNotice(task,user,recipient,kind,message){
  db.prepare("INSERT OR IGNORE INTO notifications(created,kind,text,kit_id,user_id_from,recipient,delivery) VALUES(?,?,?,?,?,?,?)").run(Date.now(),'assignment:task:'+kind,message,'task:'+task.id,user.id,recipient,'pending');
}
app.get('/api/tasks',(req,res)=>{
  const sql='SELECT t.*,u.full_name AS assignee_name,u.login AS assignee_login,c.full_name AS creator_name FROM staff_tasks t JOIN users u ON u.id=t.assignee JOIN users c ON c.id=t.creator';
  res.json(taskManager(req.user)?db.prepare(sql+' ORDER BY t.created DESC').all():db.prepare(sql+' WHERE t.assignee=? ORDER BY t.created DESC').all(req.user.id));
});
app.post('/api/tasks',(req,res)=>{
  if(!taskManager(req.user))fail(403,'Недостаточно прав');
  const {title,board='',due='',login}=req.body||{};
  if(typeof title!=='string'||!title.trim()||title.length>1000||typeof board!=='string'||board.length>40||typeof due!=='string'||(due&&!/^\d{4}-\d{2}-\d{2}$/.test(due)))fail(400,'Проверь поля задачи');
  const dest=db.prepare('SELECT id FROM users WHERE login=? AND active=1').get(normalize(login));
  if(!dest)fail(400,'Сотрудник не найден');
  const task={id:crypto.randomUUID(),title:title.trim(),board:board.trim(),due,assignee:dest.id,creator:req.user.id,status:'assigned',created:Date.now()};
  db.transaction(()=>{
    db.prepare('INSERT INTO staff_tasks VALUES(?,?,?,?,?,?,?,?,?)').run(task.id,task.title,task.board,task.due,task.assignee,task.creator,task.status,task.created,task.created);
    taskNotice(task,req.user,dest.id,'new','Новая задача: '+task.title+(task.board?'\nБорт: '+task.board:'')+(due?'\nСрок: '+due:'')+'\nНазначил: '+req.user.full_name);
  })();
  res.status(201).json({ok:true,id:task.id});
});
app.post('/api/tasks/:id/status',(req,res)=>{
  const status=req.body?.status;
  db.transaction(()=>{
    const t=db.prepare('SELECT * FROM staff_tasks WHERE id=?').get(req.params.id);
    if(!t)fail(404,'Задача не найдена');
    const employee=t.assignee===req.user.id,manager=taskManager(req.user);
    if(!employee&&!manager)fail(403,'Недостаточно прав');
    if(!((employee&&t.status==='assigned'&&status==='working')||(employee&&t.status==='working'&&status==='review')||(manager&&t.status==='review'&&['done','working'].includes(status))))fail(409,'Недопустимый переход статуса');
    db.prepare('UPDATE staff_tasks SET status=?,updated=? WHERE id=?').run(status,Date.now(),t.id);
    const recipient=status==='review'?t.creator:t.assignee;
    taskNotice(t,req.user,recipient,status+':'+crypto.randomUUID(),(status==='review'?'Задача на проверке: ':status==='done'?'Задача принята: ':t.status==='review'?'Задача возвращена на доработку: ':'Задача в работе: ')+t.title);
  })();
  res.json({ok:true});
});
app.use('/api/users',admin);
app.get('/api/users',(req,res)=>res.json(db.prepare('SELECT '+fields+' FROM users ORDER BY full_name').all()));
app.post('/api/users',async(req,res)=>{
  const {full_name,position,role}=req.body, login=normalize(req.body.login);
  if(!login||!full_name?.trim()||typeof position!=='string'||!roleOK(role)) fail(400,'Проверь поля пользователя');
  if(role!=='staff'&&req.user.role!=='dev') fail(403,'Недостаточно прав');
  const digest=await password(req.body.password);
  if(session(req)?.role!==req.user.role) fail(403,'Права изменились');
  db.prepare('INSERT INTO users(login,full_name,position,role,pass_hash,created,updated,experience,department,responsibilities) VALUES(?,?,?,?,?,?,?,?,?,?)').run(login,full_name.trim(),position,role,digest,Date.now(),Date.now(),...profileValues(req.body));
  res.status(201).json({ok:true});
});
app.patch('/api/users/:id',async(req,res)=>{
  const b=req.body,digest=b.password===undefined?null:await password(b.password), login=b.login===undefined?null:normalize(b.login);
  if(login!==null&&!/^[a-zA-Z0-9._-]{3,40}$/.test(login)) fail(400,'Логин: 3–40 латинских букв, цифр, точек, дефисов или подчёркиваний');
  const u=db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if(!u) fail(404,'Пользователь не найден');
  if(session(req)?.role!==req.user.role || (req.user.role!=='dev'&&(u.role!=='staff'||(b.role!==undefined&&b.role!=='staff')))) fail(403,'Недостаточно прав');
  const role=b.role??u.role, active=b.active??u.active, name=b.full_name??u.full_name,pos=b.position??u.position,nextLogin=login??u.login;
  if(!roleOK(role)||![0,1,true,false].includes(active)||typeof name!=='string'||!name.trim()||typeof pos!=='string') fail(400,'Проверь поля');
  if(nextLogin!==u.login&&db.prepare('SELECT 1 FROM users WHERE login=? AND id<>?').get(nextLogin,u.id)) fail(409,'Логин уже занят');
  db.transaction(()=>{
    db.prepare('UPDATE users SET login=?,role=?,active=?,full_name=?,position=?,pass_hash=?,updated=?,experience=?,department=?,responsibilities=? WHERE id=?').run(nextLogin,role,+active,name,pos,digest||u.pass_hash,Date.now(),...profileValues(b,u),u.id);
    if(digest||!active||role!==u.role||nextLogin!==u.login) db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  })();
  res.json({ok:true});
});
// Notification queries below are scoped to the authenticated recipient.
app.get('/api/notifications',(req,res)=>res.json(db.prepare('SELECT n.id,n.created,n.text,r.notification_id IS NOT NULL AS seen FROM notifications n LEFT JOIN notification_reads r ON n.id=r.notification_id AND r.user_id=n.recipient WHERE n.recipient=? ORDER BY n.id DESC').all(req.user.id)));
app.post('/api/notifications/read',(req,res)=>{
  db.prepare('INSERT OR IGNORE INTO notification_reads SELECT recipient,id FROM notifications WHERE recipient=? AND id<=?').run(req.user.id,Number(req.body.through)||0);
  res.json({ok:true});
});
app.post('/api/telegram/link',(req,res)=>{
  if(!process.env.BOT_NAME||!process.env.BOT_TOKEN) fail(503,'Telegram ещё не настроен');
  const code=token();
  db.prepare('INSERT OR REPLACE INTO links VALUES(?,?,?)').run(hash(code),req.user.id,Date.now()+600000);
  res.json({url:'https://t.me/'+encodeURIComponent(process.env.BOT_NAME)+'?start='+code});
});
// Aircraft allocation metadata is independent of warehouse balances.
db.exec(`CREATE TABLE IF NOT EXISTS aircraft_allocations (
 issue_id TEXT PRIMARY KEY, allocation TEXT NOT NULL, updated_by INTEGER NOT NULL,
 updated_at INTEGER NOT NULL, version INTEGER NOT NULL
)`);
function confirmedIssue(id){
 const row=db.prepare("SELECT data FROM docs WHERE col='log' AND id=?").get(id);
 const e=JSON.parse(row?.data||'null');
 if(!e||e.act!=='out'||!e.kit) fail(409,'Выдача не подтверждена');
 const closed=db.prepare("SELECT 1 FROM docs WHERE col='log' AND json_extract(data,'$.act')='kit' AND json_extract(data,'$.kitId')=? LIMIT 1").get(e.kit);
 if(!closed) fail(409,'Набор не закрыт');
 const legacy=/^(?:Взял|Списано)\s+(\d+(?:[.,]\d+)?)\s+(шт|уп|м|кг|л), осталось/.exec(e.note||'');
 const unit=e.unit||legacy?.[2], issued=e.issued??(legacy?Number(legacy[1].replace(',','.')):0), returned=e.returned??0;
 const milli=n=>typeof n==='number'&&Number.isSafeInteger(Math.round(n*1000))&&Math.abs(n*1000-Math.round(n*1000))<1e-6&&n>=0&&(!['шт','уп'].includes(unit)||Number.isInteger(n));
 if(!['шт','уп','м','кг','л'].includes(unit)||!milli(issued)||!milli(returned)||returned>issued) fail(409,'Некорректная история выдачи');
 return {unit,limit:Math.round(issued*1000)-Math.round(returned*1000),milli};
}
app.get('/api/aircraft/allocations',(req,res)=>{
 const rows=db.prepare('SELECT * FROM aircraft_allocations').all().map(row=>({...row,allocation:JSON.parse(row.allocation)}));
 res.json(rows);
});
const allocateAircraft=db.transaction((id,body,user)=>{
 if(!['chief','dev'].includes(user.role)) fail(403,'Недостаточно прав');
 const {unit,limit,milli}=confirmedIssue(id);
 const old=db.prepare('SELECT version FROM aircraft_allocations WHERE issue_id=?').get(id);
 if(body.version!==(old?.version||0)) fail(409,'Распределение изменилось, обновите историю');
 if(!Array.isArray(body.allocation)||body.allocation.length>100) fail(400,'Некорректное распределение');
 const seen=new Set();let sum=0;
 const allocation=body.allocation.map(a=>{
   if(!a||typeof a.board!=='string'||!/^RA-\d{5}$/.test(a.board)||seen.has(a.board)||!milli(a.qty)||a.qty<=0) fail(400,'Проверьте борт и количество');
   seen.add(a.board);sum+=Math.round(a.qty*1000);return {board:a.board,qty:a.qty};
 });
 if(sum>limit) fail(409,'Распределение превышает подтверждённый расход');
 const version=(old?.version||0)+1;
 db.prepare('INSERT INTO aircraft_allocations VALUES(?,?,?,?,?) ON CONFLICT(issue_id) DO UPDATE SET allocation=excluded.allocation,updated_by=excluded.updated_by,updated_at=excluded.updated_at,version=excluded.version').run(id,JSON.stringify(allocation),user.id,Date.now(),version);
 return {issue_id:id,allocation,version,unit};
});
app.post('/api/aircraft/allocations/:id',(req,res)=>res.json(allocateAircraft.immediate(req.params.id,req.body,req.user)));
const html=fs.readFileSync(path.join(root,'index.html'),'utf8').replace('<head>','<head><meta name="jt-server" content="1">').replace('<body>','<body class="auth-only">');
app.get('/favicon.ico',(req,res)=>res.status(204).end());
app.get(['/','/index.html'],(req,res)=>res.type('html').send(html));
for(const file of ['manifest.webmanifest','sw.js','icons/icon-180.png','icons/icon-192.png','icons/icon-512.png']) app.get('/'+file,(req,res)=>res.sendFile(path.join(root,file)));
app.use((err,req,res,next)=>{
  const status=err.code==='SQLITE_CONSTRAINT_UNIQUE'?409:err.status||500;
  res.status(status).json({error:err.code==='SQLITE_CONSTRAINT_UNIQUE'?'Логин уже занят':status===500?'Ошибка сервера':err.message});
});
app.listen(Number(process.env.PORT||3000),'127.0.0.1',()=>startBot(db,hash));
