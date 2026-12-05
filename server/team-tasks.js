'use strict';
const {db,fail}=require('./store');
const crypto=require('node:crypto');
db.exec(`
CREATE TABLE IF NOT EXISTS team_tasks(id TEXT PRIMARY KEY,title TEXT NOT NULL,description TEXT NOT NULL,creator INTEGER NOT NULL REFERENCES users(id),created INTEGER NOT NULL,due TEXT,priority TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS team_task_members(task_id TEXT REFERENCES team_tasks(id),user_id INTEGER REFERENCES users(id),status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','working','done')),PRIMARY KEY(task_id,user_id));
`);
const members=id=>db.prepare('SELECT m.user_id,m.status,u.full_name FROM team_task_members m JOIN users u ON u.id=m.user_id WHERE m.task_id=? ORDER BY u.full_name').all(id);
const list=()=>db.prepare('SELECT t.*,u.full_name AS creator_name FROM team_tasks t JOIN users u ON u.id=t.creator ORDER BY t.created DESC').all().map(t=>({...t,members:members(t.id)}));
const create=db.transaction((b,user)=>{
 const {title,description='',due=null,priority='normal',assignees}=b;
 if(typeof title!=='string'||!title.trim()||title.length>200||typeof description!=='string'||description.length>4000||!['normal','high','low'].includes(priority)|| (due!==null&&(typeof due!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due))) fail(400,'Проверь поля задачи');
 const active=db.prepare('SELECT id,tg_chat_id FROM users WHERE active=1').all();
 const ids=assignees==='all'?active.map(u=>u.id):Array.isArray(assignees)?[...new Set(assignees)]:[];
 if(!ids.length||ids.some(id=>!active.some(u=>u.id===id))) fail(400,'Выбери исполнителей');
 const id=crypto.randomUUID(),created=Date.now();
 db.prepare('INSERT INTO team_tasks VALUES(?,?,?,?,?,?,?)').run(id,title.trim(),description, user.id,created,due,priority);
 for(const uid of ids){
 db.prepare('INSERT INTO team_task_members(task_id,user_id) VALUES(?,?)').run(id,uid);
 const dest=active.find(u=>u.id===uid);
 db.prepare('INSERT INTO notifications(created,kind,text,kit_id,user_id_from,recipient,delivery) VALUES(?,?,?,?,?,?,?)').run(created,'team-task', 'Новая задача: '+title.trim(),id,user.id,uid,dest.tg_chat_id?'pending':null);
 }
 return {id};
});
const change=db.transaction((id,status,user)=>{
 if(!['new','working','done'].includes(status)) fail(400,'Некорректный статус');
 const result=db.prepare('UPDATE team_task_members SET status=? WHERE task_id=? AND user_id=?').run(status,id,user.id);
 if(!result.changes) fail(403,'Вы не исполнитель задачи');
 return {ok:true};
});
module.exports={list,create,change};
