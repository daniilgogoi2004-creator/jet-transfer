'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const telegram=fs.readFileSync(path.join(__dirname,'telegram.js'),'utf8');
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
 assert.match(fn,/if\(tg\?\.initData&&!passwordLogin\)/);
});
test('bot exposes the confirmed HTTPS warehouse URL as Mini App launch button',()=>{
 assert.match(telegram,/web_app:\{url:process\.env\.WEBAPP_URL\|\|'https:\/\/212-193-50-33\.sslip\.io\/'\}/);
});
test('bot configures a persistent Mini App menu button on startup',()=>{
 assert.match(telegram,/call\('setChatMenuButton',\{menu_button:\{type:'web_app',text:'Открыть склад'/);
});
test('persistent Telegram menu button is the only Mini App launcher',()=>{
 assert.match(telegram,/call\('setChatMenuButton',\{menu_button:\{type:'web_app',text:'Открыть склад'/);
 assert.match(telegram,/const menu=u=>\{/);
 assert.doesNotMatch(telegram,/const menu=u=>.*Открыть склад/);
});
test('private bot keyboard restores role-aware navigation and a back action',()=>{
 assert.match(telegram,/\{text:'Заявки'\},\{text:'Поиск деталей'\}/);
 assert.match(telegram,/\{text:'Сотрудники'\},\{text:'Создать заявку'\}/);
 assert.match(telegram,/t==='Назад'/);
});
test('group cards and lifecycle notifications link back to Jet Transfer',()=>{
 assert.match(telegram,/buttons\.push\(\[\{text:'Открыть Jet Transfer',url:process\.env\.WEBAPP_URL\|\|'https:\/\/212-193-50-33\.sslip\.io\/'\}\]\)/);
 assert.match(telegram,/text:title\+'\\n'\+kitText\(k\),reply_markup:\{inline_keyboard:/);
 assert.match(telegram,/in_work:'Заявка взята в работу'/);
});
test('PWA manifest is configured for home-screen installation',()=>{
 assert.equal(manifest.display,'standalone');
 assert.ok(manifest.icons.some(i=>i.sizes==='192x192'));
 assert.ok(manifest.icons.some(i=>i.sizes==='512x512'));
});

test('password login is not auto-reloaded on an authentication error',()=>{
 assert.match(html,/res\.status===401 && account && !\['login','telegram\/login'\]\.includes\(path\)/);
});
test('Telegram identity can be bypassed for an explicit password login',()=>{
 assert.match(html,/jt-password-login/);
 assert.match(html,/switch-account/);
 assert.match(html,/use-telegram-login/);
});
test('profile receives and displays the actual Telegram link state',()=>{
 assert.match(html,/telegram_linked/);
 assert.match(html,/Telegram подключён/);
});
test('linking refuses to steal a Telegram identity from another user',()=>{
 assert.match(telegram,/const existing=db\.prepare\('SELECT id FROM users WHERE tg_chat_id=\?'\)/);
 assert.match(telegram,/if\(existing&&existing\.id!==link\.user_id\) linkConflict=true/);
 assert.doesNotMatch(telegram,/UPDATE users SET tg_chat_id=NULL WHERE tg_chat_id/);
});

test('employee login can be edited in the user form and API',()=>{
 assert.match(html,/const u=editUser\|\|\{\},fields=\[\['full_name','ФИО'\],\['position','Должность'\],\['login','Логин'\]/);
 const app=fs.readFileSync(path.join(__dirname,'app.js'),'utf8');
 assert.match(app,/b\.login===undefined\?null:normalize\(b\.login\)/);
 assert.match(app,/nextLogin!==u\.login&&db\.prepare\('SELECT 1 FROM users WHERE login=\? AND id<>\?'\)/);
 assert.match(app,/nextLogin!==u\.login\) db\.prepare\('DELETE FROM sessions WHERE user_id=\?'\)/);
});
test('Telegram employee edit flow asks for and validates a new login',()=>{
 assert.match(telegram,/Введите новый логин/);
 assert.match(telegram,/d\.login=login;d\.step=24/);
});
