'use strict';
const {assignKit}=require('./store');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function startBot(db,hash){
  if(!process.env.BOT_TOKEN) return;
  async function call(method,body){
    const res=await fetch('https://api.telegram.org/bot'+process.env.BOT_TOKEN+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(35000)});
    const result=await res.json();
    if(!result.ok) throw Error('Telegram временно недоступен');
    return result.result;
  }
  db.exec('CREATE TABLE IF NOT EXISTS bot_state(id INTEGER PRIMARY KEY,offset INTEGER); INSERT OR IGNORE INTO bot_state VALUES(1,0)');
  const norm=s=>String(s??'').toUpperCase().replace(/[\s\-–—_./]/g,'');
  const docs=col=>db.prepare('SELECT data FROM docs WHERE col=? AND data IS NOT NULL').all(col).map(r=>JSON.parse(r.data));
  const menu=u=>({keyboard:[['Заявки','Поиск деталей'],['Профиль',...(u.role==='staff'?[]:['Сотрудники'])]],resize_keyboard:true});
  async function reply(m){
    if(m?.chat?.type!=='private'||!m.text) return;
    const u=db.prepare('SELECT id,login,full_name,position,role FROM users WHERE tg_chat_id=? AND active=1').get(String(m.chat.id));
    const send=async text=>{for(let i=0;i<text.length;i+=3500) await call('sendMessage',{chat_id:m.chat.id,text:text.slice(i,i+3500),...(u?{reply_markup:menu(u)}:{})});};
    if(!u) return send('Привяжите Telegram в профиле приложения Jet Transfer.');
    const t=m.text.trim();
    if(t.startsWith('/start')||t==='/help') return send('Jet Transfer — '+u.full_name+'\nВыберите раздел или отправьте P/N детали.');
    if(t==='Профиль') return send(u.full_name+'\n'+u.position+'\nРоль: '+u.role.toUpperCase());
    if(t==='Поиск деталей') return send('Отправьте P/N, код пакета или название детали.');
    if(t==='Сотрудники'){
      if(u.role==='staff') return send('Недостаточно прав.');
      return send(db.prepare('SELECT full_name,position,role FROM users WHERE active=1 ORDER BY full_name').all().map(x=>x.full_name+' — '+x.position+' ('+x.role+')').join('\n')||'Нет сотрудников.');
    }
    const cmd=t.match(/^\/(take|release|assign)\s+(\S+)(?:\s+(\S+))?$/);
    if(cmd){
      try{
        const k=assignKit.immediate(cmd[2],cmd[1],u,cmd[3]);
        return send('Заявка: '+k.name+'\nОтветственный: '+(k.assembler?.full_name||'Не назначен'));
      }catch(e){return send(e.status?e.message:'Не удалось изменить заявку.');}
    }
    if(t==='Заявки'||t==='/kits'){
      const rows=docs('kits').filter(k=>k.status!=='closed').slice(0,30);
      return send(rows.map(k=>k.name+'\n'+({new:'Новая',assembling:'Сборка',in_work:'В работе',returning:'Возврат'}[k.status]||k.status)+' · '+(k.done??0)+'/'+(k.total??k.lines?.length??0)+'\nОтветственный: '+(k.assembler?.full_name||'Не назначен')+(['new','assembling'].includes(k.status)?'\nID: '+k.id+'\n'+(!k.assembler?'/take '+k.id:k.assembler.login===u.login?'/release '+k.id:'')+(u.role!=='staff'||k.assembler?.login===u.login?'\n/assign '+k.id+' ЛОГИН':''):'')).join('\n\n')||'Нет открытых заявок.');
    }
    if(t.startsWith('/')) return send('Неизвестная команда. Используйте меню.');
    const q=norm(t);if(q.length<2||t.length>150) return send('Введите минимум два символа.');
    const rows=docs('items').filter(x=>[x.pn,x.code,x.ext,x.name].some(v=>norm(v).includes(q))).slice(0,20);
    return send(rows.map(x=>[x.pn,x.name,x.code].filter(Boolean).join(' · ')+'\nОстаток: '+(x.qty??0)+' '+(x.unit||'шт')).join('\n\n')||'Детали не найдены.');
  }
  async function poll(){
    for(;;)try{
      const offset=db.prepare('SELECT offset FROM bot_state').pluck().get();
      for(const u of await call('getUpdates',{offset,timeout:25,allowed_updates:['message']})){
        const m=u.message, code=m?.text?.match(/^\/start ([\w-]+)$/)?.[1];
        db.transaction(()=>{
          if(code && m.chat.type==='private'){
            const link=db.prepare('DELETE FROM links WHERE code=? AND expires>? RETURNING user_id').get(hash(code),Date.now());
            if(link){
              db.prepare('UPDATE users SET tg_chat_id=NULL WHERE tg_chat_id=?').run(String(m.chat.id));
              db.prepare('UPDATE users SET tg_chat_id=? WHERE id=? AND active=1').run(String(m.chat.id),link.user_id);
            }
          }
          db.prepare('UPDATE bot_state SET offset=?').run(u.update_id+1);
        })();
        try{await reply(m);}catch{ /* delivery failure must not replay linking */ }
      }
    }catch{await delay(4000);}
  }
  poll();
  for(;;){
    for(const n of db.prepare("SELECT n.id,n.text,u.tg_chat_id FROM notifications n JOIN users u ON u.id=n.recipient WHERE delivery='pending' AND active=1 AND role IN ('chief','dev') AND tg_chat_id IS NOT NULL ORDER BY n.id LIMIT 40").all()){
      try{
        for(let i=0;i<n.text.length;i+=4000) await call('sendMessage',{chat_id:n.tg_chat_id,text:n.text.slice(i,i+4000)});
        db.prepare("UPDATE notifications SET delivery='sent' WHERE id=?").run(n.id);
      }catch{break;}
    }
    await delay(2000);
  }
}
module.exports={startBot};
