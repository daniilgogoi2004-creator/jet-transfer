'use strict';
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
