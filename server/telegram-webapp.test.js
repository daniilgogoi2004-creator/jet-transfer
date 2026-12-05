'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.webmanifest'),'utf8'));
test('warehouse page loads the official Telegram Web Apps bridge',()=>{
 assert.match(html,/<script src="https:\/\/telegram\.org\/js\/telegram-web-app\.js"><\/script>/);
});
test('Telegram initData is exchanged before the existing account session is loaded',()=>{
 const start=html.indexOf('async function connectAccount(){');
 const end=html.indexOf('\nfunction updateBell()',start);
 assert.ok(start>=0&&end>start,'connectAccount function exists');
 const fn=html.slice(start,end);
 const telegram=fn.indexOf("api('telegram/login',{initData:tg.initData})");
 const me=fn.indexOf("api('me')");
 assert.ok(telegram>=0&&me>telegram,'Telegram session exchange runs before /api/me');
 assert.match(fn,/if\(tg\?\.initData\)/);
});
test('PWA manifest is configured for home-screen installation',()=>{
 assert.equal(manifest.display,'standalone');
 assert.ok(manifest.icons.some(i=>i.sizes==='192x192'));
 assert.ok(manifest.icons.some(i=>i.sizes==='512x512'));
});
