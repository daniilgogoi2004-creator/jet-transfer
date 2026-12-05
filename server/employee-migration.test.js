'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const Database=require('better-sqlite3');
test('employee migration preserves legacy accounts and sessions',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jt-employee-'));
 const file=path.join(dir,'data.db');
 let db;
 try{
  const old=new Database(file);
  old.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,login TEXT UNIQUE NOT NULL,pass_hash TEXT NOT NULL,full_name TEXT NOT NULL,position TEXT NOT NULL,role TEXT,active INTEGER DEFAULT 1,tg_chat_id TEXT UNIQUE,created INTEGER,updated INTEGER); CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER REFERENCES users(id),created INTEGER,expires INTEGER);");
  old.prepare('INSERT INTO users VALUES(?,?,?,?,?,?,?,?,?,?)').run(1,'test','hash','Test','Engineer','staff',1,'123',1,2);
  old.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run('session',1,1,999);
  old.close();
  process.env.DB_PATH=file;
  db=require('./store').db;
  const u=db.prepare('SELECT * FROM users WHERE id=1').get();
  assert.equal(u.pass_hash,'hash');assert.equal(u.tg_chat_id,'123');assert.equal(u.role,'staff');
  assert.equal(u.specialization,'');assert.equal(u.experience_years,null);
  assert.equal(db.prepare('SELECT user_id FROM sessions').pluck().get(),1);
  db.prepare('UPDATE users SET specialization=?,experience_years=? WHERE id=1').run('Engine repair',37);
  assert.equal(db.prepare('SELECT experience_years FROM users').pluck().get(),37);
  db.close();db=null;
  delete require.cache[require.resolve('./store')];
  db=require('./store').db;
  assert.equal(db.prepare('SELECT specialization FROM users').pluck().get(),'Engine repair');
 }finally{if(db)db.close();fs.rmSync(dir,{recursive:true,force:true})}
});
