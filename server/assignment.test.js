'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
process.env.DB_PATH=':memory:';
const {db,transact,assignKit}=require('./store');
test('claim, conflict, handover, release preserve kit lines',()=>{
 const add=db.prepare("INSERT INTO users(login,pass_hash,full_name,position,role) VALUES(?,'test',?,'test',?)");
 add.run('a','A','staff');add.run('b','B','staff');add.run('chief','Chief','chief');
 const user=login=>db.prepare('SELECT * FROM users WHERE login=?').get(login);
 const a=user('a'),b=user('b'),chief=user('chief');
 const lines=[{id:'one',done:true,n:2}];
 transact.immediate({writes:[{col:'kits',id:'test-kit',data:{name:'Test',status:'new',lines}}]},a);
 const first=assignKit.immediate('test-kit','take',a);
 assert.equal(first.assembler.login,'a');
 assert.throws(()=>assignKit.immediate('test-kit','take',b),{status:409});
 assert.throws(()=>assignKit.immediate('test-kit','release',b),{status:403});
 assert.equal(assignKit.immediate('test-kit','take',a).assignment_history.length,1);
 const next=assignKit.immediate('test-kit','assign',chief,'b');
 assert.equal(next.assembler.login,'b');
 const last=assignKit.immediate('test-kit','release',b);
 assert.equal(last.assembler,null);
 assert.deepEqual(last.lines,lines);
 assert.equal(last.assignment_history.length,3);
});

test('stale concurrent stock update cannot deduct twice',()=>{
 const a=db.prepare("SELECT * FROM users WHERE login='a'").get();
 const b=db.prepare("SELECT * FROM users WHERE login='b'").get();
 transact.immediate({writes:[{col:'items',id:'race-item',data:{qty:10}}]},a);
 const rev=db.prepare("SELECT rev FROM docs WHERE col='items' AND id='race-item'").pluck().get();
 const tx={reads:[{col:'items',id:'race-item',rev}],writes:[{col:'items',id:'race-item',data:{qty:4}}]};
 transact.immediate(tx,a);
 assert.throws(()=>transact.immediate(tx,b),{status:409});
 const item=JSON.parse(db.prepare("SELECT data FROM docs WHERE col='items' AND id='race-item'").pluck().get());
 assert.equal(item.qty,4);
});
test('additional participant does not replace owner',()=>{
 const a=db.prepare("SELECT * FROM users WHERE login='a'").get();
 const b=db.prepare("SELECT * FROM users WHERE login='b'").get();
 assignKit.immediate('test-kit','take',a);
 const joined=assignKit.immediate('test-kit','join',b);
 assert.equal(joined.assembler.login,'a');
 assert.equal(joined.participants[0].login,'b');
 assert.equal(assignKit.immediate('test-kit','leave',b).participants.length,0);
});
