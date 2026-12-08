'use strict';
const {db,fail}=require('./store');
const crypto=require('node:crypto');
db.exec(`
CREATE TABLE IF NOT EXISTS team_tasks(id TEXT PRIMARY KEY,title TEXT NOT NULL,description TEXT NOT NULL,creator INTEGER NOT NULL REFERENCES users(id),created INTEGER NOT NULL,due TEXT,priority TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS team_task_members(task_id TEXT REFERENCES team_tasks(id),user_id INTEGER REFERENCES users(id),status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','working','done')),PRIMARY KEY(task_id,user_id));
`);
const members=id=>db.prepare('SELECT m.user_id,m.status,u.full_name FROM team_task_members m JOIN users u ON u.id=m.user_id WHERE m.task_id=? ORDER BY u.full_name').all(id);
const list=()=>db.prepare('SELECT t.*,u.full_name AS creator_name FROM team_tasks t JOIN users u ON u.id=t.creator ORDER BY t.created DESC').all().map(t=>({...t,members:members(t.id)}));
const ruDate=d=>d.split('-').reverse().join('.');
const notice=db.prepare('INSERT OR IGNORE INTO notifications(created,kind,text,kit_id,user_id_from,recipient,delivery) VALUES(?,?,?,?,?,?,?)');
// recipients: user ids. Inactive users are skipped; an unlinked Telegram keeps the notice in the app only.
function send(kind,text,taskId,from,recipients){
 for(const uid of new Set(recipients)){
 const dest=db.prepare('SELECT id,tg_chat_id FROM users WHERE id=? AND active=1').get(uid);
 if(dest) notice.run(Date.now(),kind,text,taskId,from,uid,dest.tg_chat_id?'pending':null);
 }
}
const once=kind=>'team-task:'+kind+':'+crypto.randomUUID();
const managers=()=>db.prepare("SELECT id FROM users WHERE active=1 AND role IN ('chief','dev')").pluck().all();
const intro=(title,due)=>'Новая задача: '+title+(due?'\nСрок: '+ruDate(due):'');
function parse(b,kept=[]){
 const {title,description='',due=null,priority='normal',assignees}=b||{};
 if(typeof title!=='string'||!title.trim()||title.length>200||typeof description!=='string'||description.length>4000||!['normal','high','low'].includes(priority)|| (due!==null&&(typeof due!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due))) fail(400,'Проверь поля задачи');
 const active=db.prepare('SELECT id FROM users WHERE active=1').pluck().all();
 const ids=assignees==='all'?active:Array.isArray(assignees)?[...new Set(assignees)]:[];
 if(!ids.length||ids.some(id=>!active.includes(id))) fail(400,'Выбери исполнителей');
 return {title:title.trim(),description,due,priority,ids:[...new Set([...ids,...kept.filter(id=>!active.includes(id))])]};
}
function editable(id,user){
 const t=db.prepare('SELECT * FROM team_tasks WHERE id=?').get(id);
 if(!t) fail(404,'Задача не найдена');
 if(t.creator!==user.id&&!['chief','dev'].includes(user.role)) fail(403,'Изменить задачу может её автор или руководитель');
 return t;
}
const create=db.transaction((b,user)=>{
 const {title,description,due,priority,ids}=parse(b),id=crypto.randomUUID();
 db.prepare('INSERT INTO team_tasks VALUES(?,?,?,?,?,?,?)').run(id,title,description,user.id,Date.now(),due,priority);
 for(const uid of ids) db.prepare('INSERT INTO team_task_members(task_id,user_id) VALUES(?,?)').run(id,uid);
 send('team-task',intro(title,due),id,user.id,ids);
 return {id};
});
const update=db.transaction((id,b,user)=>{
 const t=editable(id,user),old=members(id).map(m=>m.user_id),n=parse(b,old);
 db.prepare('UPDATE team_tasks SET title=?,description=?,due=?,priority=? WHERE id=?').run(n.title,n.description,n.due,n.priority,id);
 const added=n.ids.filter(x=>!old.includes(x)),removed=old.filter(x=>!n.ids.includes(x));
 for(const uid of removed) db.prepare('DELETE FROM team_task_members WHERE task_id=? AND user_id=?').run(id,uid);
 for(const uid of added) db.prepare('INSERT INTO team_task_members(task_id,user_id) VALUES(?,?)').run(id,uid);
 send(once('new'),intro(n.title,n.due),id,user.id,added);
 send(once('off'),'Вы больше не исполнитель задачи: '+t.title,id,user.id,removed.filter(x=>x!==user.id));
 if(['title','description','due','priority'].some(k=>t[k]!==n[k])) send(once('edit'),'Задача изменена: '+n.title+(n.due?'\nСрок: '+ruDate(n.due):''),id,user.id,n.ids.filter(x=>!added.includes(x)&&x!==user.id));
 return {ok:true};
});
const remove=db.transaction((id,user)=>{
 const t=editable(id,user),open=members(id).filter(m=>m.status!=='done'&&m.user_id!==user.id).map(m=>m.user_id);
 db.prepare("UPDATE notifications SET delivery=NULL WHERE kit_id=? AND kind LIKE 'team-task%' AND delivery='pending'").run(id);
 db.prepare('DELETE FROM team_task_members WHERE task_id=?').run(id);
 db.prepare('DELETE FROM team_tasks WHERE id=?').run(id);
 send(once('cancel'),'Задача отменена: '+t.title,id,user.id,open);
 return {ok:true};
});
const change=db.transaction((id,status,user)=>{
 if(!['new','working','done'].includes(status)) fail(400,'Некорректный статус');
 const list=members(id),mine=list.find(m=>m.user_id===user.id);
 if(!mine) fail(403,'Вы не исполнитель задачи');
 if(mine.status===status) return {ok:true};
 db.prepare('UPDATE team_task_members SET status=? WHERE task_id=? AND user_id=?').run(status,id,user.id);
 if(status==='done'){
 const t=db.prepare('SELECT * FROM team_tasks WHERE id=?').get(id),done=list.filter(m=>m.status==='done').length+1;
 send(once('done'),'✅ Задача выполнена: '+t.title+'\nИсполнитель: '+mine.full_name+(list.length>1?'\nВыполнили '+done+' из '+list.length:''),id,user.id,[t.creator,...managers()].filter(x=>x!==user.id));
 }
 return {ok:true};
});
const moscow=t=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(t).map(x=>[x.type,x.value]));return {day:p.year+'-'+p.month+'-'+p.day,hour:Number(p.hour)}};
// Once each: the day before, on the day, and when overdue (the author hears about overdue too). From 9:00 Moscow time.
const remind=db.transaction((at=Date.now())=>{
 const {day,hour}=moscow(at);
 if(hour<9) return;
 const tomorrow=new Date(Date.parse(day)+86400000).toISOString().slice(0,10);
 for(const t of db.prepare('SELECT * FROM team_tasks WHERE due IS NOT NULL AND due<=?').all(tomorrow)){
 const open=members(t.id).filter(m=>m.status!=='done');
 if(!open.length||moscow(t.created).day===day) continue;
 const late=t.due<day,stage=late?'late':t.due===day?'today':'tomorrow';
 send('team-task:due:'+t.due+':'+stage,(late?'⚠️ Задача просрочена: ':t.due===day?'⏰ Срок задачи сегодня: ':'⏰ Срок задачи завтра: ')+t.title+'\nСрок: '+ruDate(t.due)+(late?'\nНе выполнили: '+open.map(m=>m.full_name).join(', '):''),t.id,t.creator,[...open.map(m=>m.user_id),...(late?[t.creator]:[])]);
 }
});
module.exports={list,create,update,remove,change,remind};
