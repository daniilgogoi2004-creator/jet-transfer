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
const fields='id,login,full_name,position,role,active,specialization,experience_years';
function employeeFields(b,u={}){
  const specialization=b.specialization===undefined?(u.specialization||''):b.specialization;
  const raw=b.experience_years===undefined?(u.experience_years??null):b.experience_years;
  const experience=raw===''?null:raw;
  if(typeof specialization!=='string'||specialization.length>2000|| (experience!==null&&(!Number.isInteger(experience)||experience<0||experience>100))) fail(400,'Проверь специализацию и стаж');
  return [specialization.trim(),experience];
}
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
app.get('/api/me',(req,res)=>res.json({id:req.user.id,...actor(req.user),role:req.user.role,telegram_linked:!!req.user.tg_chat_id}));
app.post('/api/logout',(req,res)=>{
  db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(req.headers.cookie.match(/(?:^|;\s*)jt=([\w-]+)/)[1]));
  res.clearCookie('jt',cookie).json({ok:true});
});
const waiting=new Set();
const catalog=require('./catalog');
app.get('/api/catalog/:id',catalog.serve);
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
app.get('/api/assignees',(req,res)=>res.json(db.prepare('SELECT id,login,full_name,position FROM users WHERE active=1 ORDER BY full_name').all()));
const teamTasks=require('./team-tasks');
app.get('/api/tasks',(req,res)=>res.json(teamTasks.list()));
app.post('/api/tasks',(req,res)=>res.status(201).json(teamTasks.create.immediate(req.body,req.user)));
app.patch('/api/tasks/:id',(req,res)=>res.json(teamTasks.update.immediate(req.params.id,req.body,req.user)));
app.delete('/api/tasks/:id',(req,res)=>res.json(teamTasks.remove.immediate(req.params.id,req.user)));
app.patch('/api/tasks/:id/status',(req,res)=>res.json(teamTasks.change.immediate(req.params.id,req.body.status,req.user)));
const admin=(req,res,next)=>req.user.role==='staff'?res.sendStatus(403):next();
app.use('/api/users',admin);
app.get('/api/users',(req,res)=>res.json(db.prepare('SELECT '+fields+' FROM users ORDER BY full_name').all()));
app.post('/api/users',async(req,res)=>{
  const {full_name,position,role}=req.body, login=normalize(req.body.login);
  if(!login||!full_name?.trim()||typeof position!=='string'||!roleOK(role)) fail(400,'Проверь поля пользователя');
  if(role!=='staff'&&req.user.role!=='dev') fail(403,'Недостаточно прав');
  const [specialization,experience]=employeeFields(req.body);
  const digest=await password(req.body.password);
  if(session(req)?.role!==req.user.role) fail(403,'Права изменились');
  db.prepare('INSERT INTO users(login,full_name,position,role,pass_hash,created,updated,specialization,experience_years) VALUES(?,?,?,?,?,?,?,?,?)').run(login,full_name.trim(),position,role,digest,Date.now(),Date.now(),specialization,experience);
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
  const [specialization,experience]=employeeFields(b,u);
  db.transaction(()=>{
    db.prepare('UPDATE users SET login=?,role=?,active=?,full_name=?,position=?,pass_hash=?,updated=?,specialization=?,experience_years=? WHERE id=?').run(nextLogin,role,+active,name,pos,digest||u.pass_hash,Date.now(),specialization,experience,u.id);
    if(digest||!active||role!==u.role||nextLogin!==u.login) db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  })();
  res.json({ok:true});
});
app.use('/api/notifications',admin);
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
// One-time reversible cancellation. Only a unique active request from the
// original journal can match. No changes to item, issue or return records.
function archiveRequestedKit(){
  const read=(col,id)=>JSON.parse(db.prepare('SELECT data FROM docs WHERE col=? AND id=?').pluck().get(col,id)||'null');
  const marker='migration-archive-request-v1';
  if(read('meta',marker))return 'applied';
  const docs=col=>db.prepare('SELECT id,data FROM docs WHERE col=? AND data IS NOT NULL').all(col).map(r=>({...JSON.parse(r.data),id:r.id}));
  const log=docs('log'),closed=new Set(log.filter(e=>e.act==='kit').map(e=>e.kitId));
  const active=docs('kits').filter(k=>k.status!=='closed'&&!closed.has(k.id));
  const key=k=>hash(JSON.stringify([k.id,String(k.name).normalize('NFC').trim()]));
  const matches=active.filter(k=>key(k)==='24a45a8d4fd0b27026907ad4ce9a27d6ac0a05535e8fd18a9a0f99a15c9b845e');
  if(matches.length!==1)return 'unmatched';
  const k=matches[0];
  const actor={login:'deployment',full_name:'Отмена по запросу владельца',position:'Склад'};
  const t=new Date().toISOString();
  const writes=[{col:'meta',id:marker,data:{t}}];
  if(!k.cancelled)writes.push({col:'kits',id:k.id,data:{...k,cancelled:true,version:(k.version||0)+1}});
  transact({writes},actor);
  const after=read('kits',k.id);
  if(!after?.cancelled||after.status!==k.status||JSON.stringify(after.lines)!==JSON.stringify(k.lines))throw Error('Verification failed');
  return 'applied';
}
let archiveState='failed';
try{archiveState=db.transaction(archiveRequestedKit).immediate()}catch{console.warn('Request cancellation rolled back')}
app.get('/',(req,res,next)=>{res.set('X-JT-Migration',archiveState);next()});

const html=fs.readFileSync(path.join(root,'index.html'),'utf8').replace('/*JT_CATALOG*/{}',()=>JSON.stringify(catalog.index)).replace('<head>','<head><meta name="jt-server" content="1">').replace('<body>','<body class="auth-only">');
app.get('/favicon.ico',(req,res)=>res.status(204).end());
app.get(['/','/index.html'],(req,res)=>res.type('html').send(html));
for(const file of ['manifest.webmanifest','sw.js','icons/icon-180.png','icons/icon-192.png','icons/icon-512.png']) app.get('/'+file,(req,res)=>res.sendFile(path.join(root,file)));
app.use((err,req,res,next)=>{
  const status=err.code==='SQLITE_CONSTRAINT_UNIQUE'?409:err.status||500;
  res.status(status).json({error:err.code==='SQLITE_CONSTRAINT_UNIQUE'?'Логин уже занят':status===500?'Ошибка сервера':err.message});
});
const remindTasks=()=>{try{teamTasks.remind.immediate()}catch(e){console.warn('Task reminders failed:',e.message)}};
remindTasks();setInterval(remindTasks,60000).unref();
app.listen(Number(process.env.PORT||3000),'127.0.0.1',()=>startBot(db,hash));
