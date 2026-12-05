'use strict';
const crypto=require('node:crypto');
function verifyInitData(raw,token,now=Date.now()){
  if(typeof raw!=='string'||raw.length>16384||!token)return null;
  const p=new URLSearchParams(raw);
  if(new Set(p.keys()).size!==Array.from(p.keys()).length)return null;
  const hash=p.get('hash');
  if(!/^[a-f0-9]{64}$/.test(hash||''))return null;
  p.delete('hash');
  const data=Array.from(p.entries()).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+'='+v).join('\n');
  const secret=crypto.createHmac('sha256','WebAppData').update(token).digest();
  const expected=crypto.createHmac('sha256',secret).update(data).digest();
  if(!crypto.timingSafeEqual(expected,Buffer.from(hash,'hex')))return null;
  const date=Number(p.get('auth_date'))*1000;
  if(!Number.isSafeInteger(date)||date>now+30000||now-date>300000)return null;
  try{const user=JSON.parse(p.get('user'));return Number.isSafeInteger(user.id)&&user.id>0?String(user.id):null;}catch{return null;}
}
module.exports={verifyInitData};
