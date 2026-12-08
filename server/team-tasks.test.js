'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
process.env.DB_PATH=':memory:';
const {db}=require('./store'),tasks=require('./team-tasks');
test('team tasks assign active users, queue notifications and track individual completion',()=>{
 const add=db.prepare('INSERT INTO users(id,login,pass_hash,full_name,position,role,active,tg_chat_id) VALUES(?,?,?,?,?,?,?,?)');
 add.run(1,'one','test','One','Engineer','staff',1,'100');
 add.run(2,'two','test','Two','Engineer','staff',1,null);
 add.run(3,'three','test','Three','Engineer','staff',0,null);
 const {id}=tasks.create.immediate({title:'Inventory',assignees:'all',due:'2026-12-10'}, {id:1});
 assert.deepEqual(tasks.list()[0].members.map(m=>m.user_id),[1,2]);
 assert.equal(db.prepare("SELECT count(*) FROM notifications WHERE kind='team-task'").pluck().get(),2);
 assert.equal(db.prepare("SELECT delivery FROM notifications WHERE recipient=1").pluck().get(),'pending');
 tasks.change.immediate(id,'done',{id:1});
 assert.deepEqual(tasks.list()[0].members.map(m=>m.status),['done','new']);
 assert.throws(()=>tasks.change.immediate(id,'done',{id:3}),{status:403});
 assert.throws(()=>tasks.create.immediate({title:'Bad',assignees:[3]},{id:1}),{status:400});
 assert.throws(()=>tasks.create.immediate({title:'Bad',assignees:[1],due:'2026-02-30'},{id:1}),{status:400});
 assert.equal(tasks.list().length,1);
});
test('/api/me returns the user id needed to find own tasks',()=>{
 const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'app.js'),'utf8');
 assert.match(source,/app\.get\('\/api\/me',.*\bid:req\.user\.id\b/);
});
