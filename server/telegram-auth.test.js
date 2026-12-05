'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {verifyInitData}=require('./telegram-auth');
const token='test-bot-token';
function signed(userId=123456,authDate=Math.floor(Date.now()/1000)){
  const p=new URLSearchParams({auth_date:String(authDate),query_id:'test-query',user:JSON.stringify({id:userId,first_name:'Test'})});
  const data=Array.from(p.entries()).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+'='+v).join('\n');
  const secret=crypto.createHmac('sha256','WebAppData').update(token).digest();
  p.set('hash',crypto.createHmac('sha256',secret).update(data).digest('hex'));
  return p.toString();
}
test('accepts valid recent Telegram initData and returns Telegram user id',()=>{
 assert.equal(verifyInitData(signed(987654),token),'987654');
});
test('rejects altered payload and invalid signature',()=>{
 const p=new URLSearchParams(signed());p.set('user',JSON.stringify({id:999,first_name:'Changed'}));
 assert.equal(verifyInitData(p.toString(),token),null);
 assert.equal(verifyInitData(signed(), 'wrong-token'),null);
});
test('rejects stale and future auth dates',()=>{
 const now=Date.now();
 assert.equal(verifyInitData(signed(1,Math.floor(now/1000)-301),token,now),null);
 assert.equal(verifyInitData(signed(1,Math.floor(now/1000)+60),token,now),null);
});
test('rejects duplicate keys, malformed hash, oversized payload and missing token',()=>{
 assert.equal(verifyInitData(signed()+'&auth_date=1',token),null);
 assert.equal(verifyInitData('auth_date=1&hash=bad&user=%7B%7D',token),null);
 assert.equal(verifyInitData('x'.repeat(17000),token),null);
 assert.equal(verifyInitData(signed(),''),null);
});
test('rejects missing auth_date and malformed or unsafe Telegram user ids',()=>{
 const make=(user,authDate=true)=>{
  const p=new URLSearchParams();
  if(authDate)p.set('auth_date',String(Math.floor(Date.now()/1000)));
  if(user!==undefined)p.set('user',JSON.stringify(user));
  const data=Array.from(p.entries()).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+'='+v).join('\\n');
  const secret=crypto.createHmac('sha256','WebAppData').update(token).digest();
  p.set('hash',crypto.createHmac('sha256',secret).update(data).digest('hex'));
  return p.toString();
 };
 assert.equal(verifyInitData(make({id:42},false),token),null);
 assert.equal(verifyInitData(make({id:0}),token),null);
 assert.equal(verifyInitData(make({id:'42'}),token),null);
 assert.equal(verifyInitData(make(undefined),token),null);
});
