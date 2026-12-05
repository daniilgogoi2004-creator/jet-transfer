'use strict';
const {assignKit,transact,setPhoto}=require('./store');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function startBot(db,hash){
  if(!process.env.BOT_TOKEN) return;
  const dispatcher=process.env.BOT_PROXY_URL?new (require('undici').ProxyAgent)(process.env.BOT_PROXY_URL):undefined;
  const tgFetch=(url,options)=>fetch(url,{...options,...(dispatcher?{dispatcher}:{})});
  async function call(method,body){
    const res=await tgFetch('https://api.telegram.org/bot'+process.env.BOT_TOKEN+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(35000)});
    const result=await res.json();
    if(!result.ok) throw Error(String(result.description||'Telegram временно недоступен').slice(0,300));
    return result.result;
  }
  db.exec('CREATE TABLE IF NOT EXISTS bot_state(id INTEGER PRIMARY KEY,offset INTEGER); INSERT OR IGNORE INTO bot_state VALUES(1,0)');
  db.exec('CREATE TABLE IF NOT EXISTS bot_edits(user_id INTEGER PRIMARY KEY,data TEXT,expires INTEGER)');
  db.exec('CREATE TABLE IF NOT EXISTS bot_photos(user_id INTEGER PRIMARY KEY,item TEXT,version INTEGER,jpeg BLOB,expires INTEGER)');
  db.exec('CREATE TABLE IF NOT EXISTS staff_audit(id INTEGER PRIMARY KEY,created INTEGER,actor_id INTEGER,target_login TEXT,action TEXT)');
  db.exec('CREATE TABLE IF NOT EXISTS staff_wizard(user_id INTEGER PRIMARY KEY,data TEXT,expires INTEGER)');
  db.exec('CREATE TABLE IF NOT EXISTS kit_wizard(user_id INTEGER PRIMARY KEY,data TEXT,expires INTEGER)');
  const audit=(u,login,action)=>db.prepare('INSERT INTO staff_audit(created,actor_id,target_login,action) VALUES(?,?,?,?)').run(Date.now(),u.id,login,action);
  const norm=s=>String(s??'').toUpperCase().replace(/[\s\-–—_./]/g,'');
  const docs=col=>db.prepare('SELECT data FROM docs WHERE col=? AND data IS NOT NULL').all(col).map(r=>JSON.parse(r.data));
  const location=x=>{const b=docs('bins').find(b=>b.key===x.loc||b.id===x.loc||b.code===x.loc);return b?'Стеллаж '+b.rack+' · Полка '+b.shelf+' · '+(b.code||b.key):String(x.loc||'Не указано');};
  const menu=u=>{const manager=['chief','dev'].includes(u?.role);return {keyboard:[[{text:'Заявки'},{text:'Поиск деталей'}],[{text:'Профиль'},...(manager?[{text:'Отчёт'}]:[])],...(manager?[[{text:'Сотрудники'},{text:'Создать заявку'}]]:[]),[{text:'Главное меню'}]],resize_keyboard:true};};
  call('setChatMenuButton',{menu_button:{type:'web_app',text:'Открыть склад',web_app:{url:process.env.WEBAPP_URL||'https://212-193-50-33.sslip.io/'}}}).catch(e=>console.warn('Telegram Mini App menu button setup failed:',e.message));
  async function reply(m){
    if(m?.chat?.type!=='private'||(!m.text&&!m.photo)) return;
    const u=db.prepare('SELECT id,login,full_name,position,role FROM users WHERE tg_chat_id=? AND active=1').get(String(m.chat.id));
    const send=async text=>{for(let i=0;i<text.length;i+=3500) await call('sendMessage',{chat_id:m.chat.id,text:text.slice(i,i+3500),...(u?{reply_markup:menu(u)}:{})});};
    if(!u) return send('Привяжите Telegram в профиле приложения Jet Transfer.');
    if(m.photo){
      if(u.role!=='dev') return send('Недостаточно прав.');
      const id=(m.caption||'').trim();
      const row=db.prepare("SELECT data FROM docs WHERE col='items' AND id=?").get(id);
      if(!row?.data) return send('Отправьте фото с ID пакета в подписи.');
      const f=await call('getFile',{file_id:m.photo.at(-1).file_id});
      if(!f.file_path||f.file_size>307200) return send('Фото слишком большое.');
      const response=await tgFetch('https://api.telegram.org/file/bot'+process.env.BOT_TOKEN+'/'+f.file_path,{signal:AbortSignal.timeout(30000)});
      if(!response.ok) return send('Не удалось получить фото.');
      const jpeg=Buffer.from(await response.arrayBuffer());
      if(jpeg.length>307200||jpeg[0]!==255||jpeg[1]!==216||jpeg.at(-2)!==255||jpeg.at(-1)!==217) return send('Требуется JPEG до 300 КиБ.');
      db.prepare('INSERT OR REPLACE INTO bot_photos VALUES(?,?,?,?,?)').run(u.id,id,JSON.parse(row.data).photoVersion||0,jpeg,Date.now()+300000);
      return send('Фото для пакета '+id+'\n/confirmphoto — сохранить\n/cancelphoto — отменить');
    }
    const t=m.text.trim();
    const manager=['chief','dev'].includes(u.role);
    const kw=db.prepare('SELECT data FROM kit_wizard WHERE user_id=? AND expires>?').get(u.id,Date.now());
    const kc=()=>db.prepare('DELETE FROM kit_wizard WHERE user_id=?').run(u.id);
    const kp=d=>db.prepare('INSERT OR REPLACE INTO kit_wizard VALUES(?,?,?)').run(u.id,JSON.stringify(d),Date.now()+900000);
    const ka=(text,buttons=[['Отмена']])=>call('sendMessage',{chat_id:m.chat.id,text,reply_markup:{keyboard:buttons,resize_keyboard:true}});
    if(t==='Отмена'||t==='/cancel'||t==='Главное меню'||t==='Назад')kc();
    else if(t==='Создать заявку'){
      if(!manager)return send('Недостаточно прав.');
      db.prepare('DELETE FROM staff_wizard WHERE user_id=?').run(u.id);
      kp({step:0});return ka('Введите название заявки.');
    }else if(kw){
      if(!manager){kc();return send('Недостаточно прав.');}
      const d=JSON.parse(kw.data);
      if(d.step===0){if(!t||t.length>120)return ka('Название до 120 символов.');d.name=t;d.step=1;kp(d);return ka('Введите список: один P/N и количество на строку. Например MS28775-217 8');}
      if(d.step===1){
        const rows=t.split(/\n/).map(s=>s.trim()).filter(Boolean).map(s=>s.match(/^(\S+)\s+([1-9]\d{0,5})$/));
        if(!rows.length||rows.length>100||rows.some(x=>!x))return ka('До 100 строк в формате P/N количество.');
        const wanted=new Map();for(const x of rows){const key=norm(x[1]);const old=wanted.get(key);wanted.set(key,{pn:x[1],qty:Number(x[2])+(old?.qty||0)});}
        d.rows=[...wanted.values()];d.step=2;kp(d);
        const items=docs('items');
        await send(d.rows.map(row=>{const hits=items.filter(x=>[x.pn,x.code,x.ext].some(v=>norm(v)===norm(row.pn))&&Number(x.qty)>0);const qty=hits.reduce((s,x)=>s+Number(x.qty),0);return row.pn+' · надо '+row.qty+' · есть '+qty+'\n'+hits.map(x=>location(x)+' — '+x.qty+' '+(x.unit||'шт')).join('\n')+(qty<row.qty?'\nНе хватает '+(row.qty-qty):'');}).join('\n\n'));
        return ka('Проверка наличия завершена. Остатки не списаны.',['Продолжить','Отмена'].map(x=>[x]));
      }
      if(d.step===2&&t==='Продолжить'){d.step=3;d.choices=db.prepare('SELECT login,full_name FROM users WHERE active=1 ORDER BY full_name').all().map(x=>({login:x.login,label:x.full_name+' ('+x.login+')'}));kp(d);return ka('Выберите исполнителя.',[['Общая заявка'],...d.choices.map(x=>[x.label]),['Отмена']]);}
      if(d.step===3){const target=t==='Общая заявка'?null:db.prepare('SELECT login FROM users WHERE login=? AND active=1').get(d.choices?.find(x=>x.label===t)?.login||t)?.login;if(t!=='Общая заявка'&&!target)return ka('Логин не найден.');d.target=target;d.step=4;kp(d);return ka('Название: '+d.name+'\nПозиций: '+d.rows.length+'\nИсполнитель: '+(target||'Общая заявка')+'\nПодтвердите создание.',[['Создать','Отмена']]);}
      if(d.step===4&&t==='Создать'){
        try{
          const id=require('node:crypto').randomUUID();
          db.transaction(()=>{
            const fresh=db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(u.id);
            if(!fresh||!['chief','dev'].includes(fresh.role))throw Error('Недостаточно прав.');
            const pending=db.prepare('SELECT data FROM kit_wizard WHERE user_id=? AND expires>?').get(u.id,Date.now());
            if(!pending||pending.data!==kw.data)throw Error('Подтверждение уже обработано или устарело.');
            transact({writes:[{col:'kits',id,data:{kit:id,name:d.name,who:fresh.full_name,status:'new',rows:d.rows.map(r=>({pn:r.pn,name:'',n:r.qty,unit:'шт'})),lines:[],version:0}}]},fresh);
            if(d.target)assignKit(id,'assign',fresh,d.target);
            kc();
          }).immediate();
          return send('Заявка создана: '+d.name);
        }catch(e){return ka(e.status?e.message:'Не удалось сохранить заявку. Повторите или отмените.');}
      }
      return ka('Выберите предложенное действие.');
    }

    const staffMenu=()=>call('sendMessage',{chat_id:m.chat.id,text:'Управление сотрудниками',reply_markup:{keyboard:[['Добавить сотрудника','Список сотрудников'],['Отключить сотрудника','Восстановить сотрудника'],['Редактировать сотрудника','Журнал сотрудников'],['Назад']],resize_keyboard:true}});
    const wizard=db.prepare('SELECT data FROM staff_wizard WHERE user_id=? AND expires>?').get(u.id,Date.now());
    const clear=()=>db.prepare('DELETE FROM staff_wizard WHERE user_id=?').run(u.id);
    const put=d=>db.prepare('INSERT OR REPLACE INTO staff_wizard VALUES(?,?,?)').run(u.id,JSON.stringify(d),Date.now()+900000);
    const ask=text=>call('sendMessage',{chat_id:m.chat.id,text,reply_markup:{keyboard:[['Отмена']],resize_keyboard:true}});
    if(t==='Отмена'||t==='Главное меню'||t==='Назад'||t==='/cancel'){clear();return send('Главное меню');}
    if(t==='Сотрудники'||t==='/view_staff'){clear();return manager?staffMenu():send('Недостаточно прав.');}
    if(t==='Добавить сотрудника'){
      kc();
      if(!manager)return send('Недостаточно прав.');
      put({step:0});return ask('Введите фамилию сотрудника.');
    }
    if(wizard){
      if(!manager){clear();return send('Недостаточно прав.');}
      const d=JSON.parse(wizard.data),fields=['surname','name','patronymic','position','login'];
      if(d.step===20){
        const x=d.choices.find(x=>x.label===t);if(!x)return ask('Выберите сотрудника или отмените.');
        d.target=x.login;d.step=21;put(d);return ask('Введите новое ФИО.');
      }
      if(d.step===21||d.step===22||d.step===23){
        if(!t||t.length>120||t.startsWith('/'))return ask('Введите корректное значение.');
        if(d.step===21){d.name=t;d.step=22;put(d);return ask('Введите новую должность.');}
        if(d.step===22){d.position=t;d.step=23;put(d);return ask('Введите новый логин (3–40 латинских букв, цифр, точек, дефисов или подчёркиваний).');}
        if(!/^[a-zA-Z0-9._-]{3,40}$/.test(t))return ask('Логин: 3–40 латинских букв, цифр, точек, дефисов или подчёркиваний.');
        const login=t.toLowerCase();if(db.prepare('SELECT 1 FROM users WHERE login=? AND login<>?').get(login,d.target))return ask('Логин уже занят. Введите другой.');
        d.login=login;d.step=24;put(d);return call('sendMessage',{chat_id:m.chat.id,text:d.name+'\\n'+d.position+'\\nЛогин: '+d.login+'\\nСохранить изменения?',reply_markup:{keyboard:[['Подтвердить','Отмена']],resize_keyboard:true}});
      }
      if(d.step===24){
        if(t!=='Подтвердить')return ask('Подтвердите или отмените.');
        const changed=db.transaction(()=>{const fresh=db.prepare('SELECT role FROM users WHERE id=? AND active=1').get(u.id);if(!fresh||!['chief','dev'].includes(fresh.role))return false;const result=db.prepare("UPDATE users SET full_name=?,position=?,login=?,updated=? WHERE login=? AND (role='staff' OR (role='chief' AND ?='dev'))").run(d.name,d.position,d.login,Date.now(),d.target,fresh.role);if(result.changes){audit(u,d.target,'edit');db.prepare('DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE login=?)').run(d.login);}clear();return !!result.changes;})();
        await send(changed?'Профиль обновлён. Сотруднику нужно войти с новым логином.':'Изменение недоступно или логин уже занят.');return staffMenu();
      }
      if(d.step===10){
        const selected=d.choices.find(x=>x.label===t);
        if(!selected)return ask('Выберите сотрудника из списка или отмените.');
        d.target=selected.login;d.step=11;put(d);
        return call('sendMessage',{chat_id:m.chat.id,text:(d.active?'Отключить ':'Восстановить ')+selected.label+'?',reply_markup:{keyboard:[['Подтвердить','Отмена']],resize_keyboard:true}});
      }
      if(d.step===11){
        if(t!=='Подтвердить')return ask('Подтвердите действие или отмените.');
        const changed=db.transaction(()=>{const fresh=db.prepare('SELECT role FROM users WHERE id=? AND active=1').get(u.id);if(!fresh||!['chief','dev'].includes(fresh.role))return false;const result=db.prepare("UPDATE users SET active=?,updated=? WHERE login=? AND role='staff' AND active=?").run(1-d.active,Date.now(),d.target,d.active);if(result.changes){audit(u,d.target,d.active?'disable':'enable');db.prepare('DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE login=?)').run(d.target);}clear();return !!result.changes;})();
        await send(changed?'Доступ обновлён.':'Состояние уже изменилось или доступ запрещён.');return staffMenu();
      }
      if(d.step<5){
        if(!t||t.length>120||t.startsWith('/'))return ask('Введите корректное значение или нажмите Отмена.');
        if(d.step===4){
          if(!/^[a-zA-Z0-9._-]{3,40}$/.test(t))return ask('Логин: 3–40 латинских букв, цифр, точек, дефисов или подчёркиваний.');
          if(db.prepare('SELECT 1 FROM users WHERE login=?').get(t.toLowerCase()))return ask('Логин занят. Придумайте другой.');
        }
        d[fields[d.step]]=d.step===4?t.toLowerCase():t;d.step++;put(d);
        if(d.step<5)return ask(['','Введите имя.','Введите отчество (или —).','Введите должность.','Придумайте логин.'][d.step]);
        return call('sendMessage',{chat_id:m.chat.id,text:'Проверьте данные:\n'+[d.surname,d.name,d.patronymic].join(' ')+'\nДолжность: '+d.position+'\nЛогин: '+d.login+'\nРоль: сотрудник. Пароль устанавливается на сайте.',reply_markup:{keyboard:[['Подтвердить создание','Отмена']],resize_keyboard:true}});
      }
      if(d.step===5&&t==='Подтвердить создание'){
        const digest=await require('bcrypt').hash(require('node:crypto').randomBytes(32).toString('base64url'),12);
        try{
          db.transaction(()=>{const fresh=db.prepare('SELECT role FROM users WHERE id=? AND active=1').get(u.id);if(!fresh||!['chief','dev'].includes(fresh.role))throw Error('denied');const pending=db.prepare('SELECT data FROM staff_wizard WHERE user_id=? AND expires>?').get(u.id,Date.now());if(!pending||pending.data!==wizard.data)throw Error('stale confirmation');db.prepare("INSERT INTO users(login,full_name,position,role,pass_hash,created,updated) VALUES(?,?,?,'staff',?,?,?)").run(d.login,[d.surname,d.name,d.patronymic==='—'?'':d.patronymic].filter(Boolean).join(' '),d.position,digest,Date.now(),Date.now());audit(u,d.login,'create');clear();})();
          await send('Сотрудник создан. Установите пароль через сайт.');return staffMenu();
        }catch(e){return ask('Не удалось создать сотрудника. Нажмите Отмена и проверьте логин и права.');}
      }
      return ask('Подтвердите создание или нажмите Отмена.');
    }
    if(t==='Редактировать сотрудника'){
      if(!manager)return send('Недостаточно прав.');
      const choices=db.prepare("SELECT login,full_name FROM users WHERE role='staff' OR (role='chief' AND ?='dev') ORDER BY full_name").all(u.role).map(x=>({login:x.login,label:x.full_name+' ('+x.login+')'}));
      if(!choices.length)return send('Нет доступных профилей.');
      put({step:20,choices});return call('sendMessage',{chat_id:m.chat.id,text:'Выберите сотрудника.',reply_markup:{keyboard:[...choices.map(x=>[x.label]),['Отмена']],resize_keyboard:true}});
    }
    if(t==='Список сотрудников'){
      if(!manager)return send('Недостаточно прав.');
      await send(db.prepare('SELECT login,full_name,position,active FROM users ORDER BY full_name').all().map(x=>x.full_name+' — '+x.position+' · '+x.login+' · '+(x.active?'Активен':'Отключён')).join('\n')||'Нет сотрудников.');
      return staffMenu();
    }
    if(t==='Отключить сотрудника'||t==='Восстановить сотрудника'){
      if(!manager)return send('Недостаточно прав.');
      const active=t==='Отключить сотрудника'?1:0;
      const choices=db.prepare("SELECT login,full_name FROM users WHERE role='staff' AND active=? ORDER BY full_name").all(active);
      if(!choices.length)return send('Нет подходящих сотрудников.');
      put({step:10,active,choices:choices.map(x=>({login:x.login,label:x.full_name+' ('+x.login+')'}))});
      return call('sendMessage',{chat_id:m.chat.id,text:'Выберите сотрудника.',reply_markup:{keyboard:[...choices.map(x=>[x.full_name+' ('+x.login+')']),['Отмена']],resize_keyboard:true}});
    }

    const photoCmd=t.match(/^\/photo\s+(\S+)$/);
    if(photoCmd){
      const p=db.prepare('SELECT jpeg FROM package_photos WHERE id=?').get(photoCmd[1]);
      if(!p) return send('Фото пакета не найдено.');
      const form=new FormData();
      form.append('chat_id',String(m.chat.id));
      form.append('photo',new Blob([p.jpeg],{type:'image/jpeg'}),'package.jpg');
      const response=await tgFetch('https://api.telegram.org/bot'+process.env.BOT_TOKEN+'/sendPhoto',{method:'POST',body:form,signal:AbortSignal.timeout(35000)});
      const result=await response.json();
      if(!result.ok)return send('Не удалось отправить фото.');
      return;
    }
    if(t==='/cancelphoto'){db.prepare('DELETE FROM bot_photos WHERE user_id=?').run(u.id);return send('Отменено.');}
    if(t==='/confirmphoto'){
      if(u.role!=='dev') return send('Недостаточно прав.');
      const p=db.prepare('DELETE FROM bot_photos WHERE user_id=? AND expires>? RETURNING *').get(u.id,Date.now());
      if(!p) return send('Нет ожидающего фото.');
      try{setPhoto.immediate(p.item,p.jpeg,p.version);return send('Фото сохранено.');}catch(e){return send(e.status?e.message:'Ошибка сохранения.');}
    }
    if(t.startsWith('/start')||t==='/help') return send('Jet Transfer — '+u.full_name+'\nВыберите раздел или отправьте P/N детали.');
    if(t==='/report'||t==='Отчёт') return u.role==='staff'?send('Недостаточно прав.'):send(report());
    if(t==='Профиль') return send(u.full_name+'\n'+u.position+'\nРоль: '+u.role.toUpperCase());
    if(t==='Поиск деталей') return send('Отправьте P/N, код пакета или название детали.');
    const create=t.match(/^\/newstaff\s+([a-zA-Z0-9._-]{3,40})\s+([^|]+)\|([^|]+)$/);
    if(create){
      if(!['chief','dev'].includes(u.role)) return send('Недостаточно прав.');
      const login=create[1].toLowerCase(),name=create[2].trim(),position=create[3].trim();
      if(!name||!position||name.length>120||position.length>120) return send('Проверьте поля.');
      const bcrypt=require('bcrypt'),crypto=require('node:crypto');
      const digest=await bcrypt.hash(crypto.randomBytes(32).toString('base64url'),12);
      const fresh=db.prepare('SELECT role FROM users WHERE id=? AND active=1').get(u.id);
      if(!fresh||!['chief','dev'].includes(fresh.role)) return send('Права изменились.');
      try{
        db.transaction(()=>{db.prepare("INSERT INTO users(login,full_name,position,role,pass_hash,created,updated) VALUES(?,?,?,'staff',?,?,?)").run(login,name,position,digest,Date.now(),Date.now());audit(u,login,'create');})();
        return send('Профиль '+login+' создан. Установите пароль сотруднику через защищённый интерфейс сайта.');
      }catch(e){return send(e.code==='SQLITE_CONSTRAINT_UNIQUE'?'Логин занят.':'Ошибка создания.');}
    }
    if(t==='/staffaudit'||t==='Журнал сотрудников'){
      if(!['chief','dev'].includes(u.role)) return send('Недостаточно прав.');
      const rows=db.prepare('SELECT a.*,u.full_name FROM staff_audit a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 30').all();
      return send(rows.map(x=>new Date(x.created).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' · '+(x.full_name||'—')+' · '+({create:'Создал',enable:'Восстановил доступ',disable:'Отключил доступ'}[x.action]||x.action)+' · '+x.target_login).join('\n')||'Журнал пуст.');
    }
    const staffCmd=t.match(/^\/(disable|enable)\s+(\S+)$/);
    if(staffCmd){
      if(!['chief','dev'].includes(u.role)) return send('Недостаточно прав.');
      const changed=db.transaction(()=>{const result=db.prepare("UPDATE users SET active=?,updated=? WHERE login=? AND role='staff' AND id<>? AND active<>?").run(staffCmd[1]==='enable'?1:0,Date.now(),staffCmd[2],u.id,staffCmd[1]==='enable'?1:0);if(result.changes){audit(u,staffCmd[2],staffCmd[1]);db.prepare('DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE login=?)').run(staffCmd[2]);}return result;})();
      return send(changed.changes?'Доступ сотрудника обновлён.':'Сотрудник не найден или изменение запрещено.');
    }
    if(t==='Сотрудники'){
      if(u.role==='staff') return send('Недостаточно прав.');
      await send('Создать профиль: /newstaff логин Имя Фамилия | Должность\nЖурнал: /staffaudit');
      return send(db.prepare('SELECT login,full_name,position,role,active FROM users ORDER BY full_name').all().map(x=>x.full_name+' — '+x.position+' ('+x.role+') · '+(x.active?'Активен':'Отключён')+(x.role==='staff'?'\n/'+(x.active?'disable':'enable')+' '+x.login:'')).join('\n')||'Нет сотрудников.');
    }
    const cmd=t.match(/^\/(take|release|assign|join|leave)\s+(\S+)(?:\s+(\S+))?$/);
    if(cmd){
      try{
        const k=assignKit.immediate(cmd[2],cmd[1],u,cmd[3]);
        return send('Заявка: '+k.name+'\nОтветственный: '+(k.assembler?.full_name||'Не назначен'));
      }catch(e){return send(e.status?e.message:'Не удалось изменить заявку.');}
    }
    if(t==='Заявки'||t==='/kits'){
      const rows=docs('kits').filter(k=>k.status!=='closed').slice(0,30);
      if(!rows.length) return send('Нет открытых заявок.');
      for(const k of rows){
        const buttons=[];
        if(['new','assembling'].includes(k.status)){
          if(k.assembler&&k.assembler.login!==u.login) buttons.push({text:(k.participants||[]).some(p=>p.login===u.login)?'Выйти из сборки':'Присоединиться',callback_data:((k.participants||[]).some(p=>p.login===u.login)?'leave:':'join:')+k.id});
          if(!k.assembler) buttons.push({text:'Взять в работу',callback_data:'take:'+k.id});
          if(k.assembler?.login===u.login||u.role!=='staff') buttons.push({text:'Освободить',callback_data:'release:'+k.id});
          if(u.role!=='staff'||k.assembler?.login===u.login) buttons.push({text:'Назначить / передать',callback_data:'choose:'+k.id});
        }
        await call('sendMessage',{chat_id:m.chat.id,text:kitText(k),...(buttons.length?{reply_markup:{inline_keyboard:buttons.filter(b=>Buffer.byteLength(b.callback_data)<=64).map(b=>[b])}}:{})});
      }
      return;
    }
    const edit=t.match(/^\/edit\s+(\S+)\s+(name|description)\s+(.+)$/);
    if(edit){
      if(u.role!=='dev') return send('Недостаточно прав.');
      const row=db.prepare("SELECT id,data,rev FROM docs WHERE col='items' AND id=? AND data IS NOT NULL").get(edit[1]);
      if(!row||edit[3].length>500) return send('Пакет не найден или текст слишком длинный.');
      const item=JSON.parse(row.data);
      const pending={id:row.id,rev:row.rev,field:edit[2],value:edit[3]};
      db.prepare('INSERT OR REPLACE INTO bot_edits VALUES(?,?,?)').run(u.id,JSON.stringify(pending),Date.now()+300000);
      return send('Пакет: '+(item.pn||item.code||row.id)+'\nБыло: '+(item[edit[2]]||'—')+'\nБудет: '+edit[3]+'\n/confirmedit — подтвердить\n/canceledit — отменить');
    }
    if(t==='/canceledit'){db.prepare('DELETE FROM bot_edits WHERE user_id=?').run(u.id);return send('Отменено.');}
    if(t==='/confirmedit'){
      if(u.role!=='dev') return send('Недостаточно прав.');
      const p=db.prepare('DELETE FROM bot_edits WHERE user_id=? AND expires>? RETURNING data').get(u.id,Date.now());
      if(!p) return send('Нет ожидающего изменения.');
      const e=JSON.parse(p.data);
      const row=db.prepare("SELECT data FROM docs WHERE col='items' AND id=?").get(e.id);
      if(!row?.data) return send('Пакет не найден.');
      try{transact.immediate({reads:[{col:'items',id:e.id,rev:e.rev}],writes:[{col:'items',id:e.id,data:{...JSON.parse(row.data),[e.field]:e.value}}],adds:[{col:'log',data:{act:'catalog_edit',note:e.field+' → '+e.value,itemId:e.id}}]},u);return send('Сохранено.');}catch(err){return send(err.status?err.message:'Ошибка сохранения.');}
    }
    if(t==='/missing'){
      if(u.role!=='dev') return send('Недостаточно прав.');
      const rows=docs('items').filter(x=>!x.name||!x.description||!x.photoVersion);
      return send('Требуют проверки: '+rows.length+'\n'+rows.slice(0,30).map(x=>(x.pn||x.code||x.id)+' — '+[!x.name?'название':'',!x.description?'описание':'',!x.photoVersion?'фото':''].filter(Boolean).join(', ')).join('\n'));
    }
    if(t.startsWith('/')) return send('Неизвестная команда. Используйте меню.');
    const q=norm(t);if(q.length<2||t.length>150) return send('Введите минимум два символа.');
    const rows=docs('items').filter(x=>[x.pn,x.code,x.ext,x.name].some(v=>norm(v).includes(q))).slice(0,20);
    return send(rows.map(x=>[x.pn,x.name,x.code].filter(Boolean).join(' · ')+'\nОстаток: '+(x.qty??0)+' '+(x.unit||'шт')+'\nРасположение: '+location(x)).join('\n\n')||'Детали не найдены.');
  }
  const kitText=k=>String(k.name).slice(0,1000)+'\nСтатус: '+({new:'Новая',assembling:'Сборка',in_work:'В работе',returning:'Возврат',closed:'Закрыта'}[k.status]||k.status)+'\nПрогресс: '+(k.done??0)+'/'+(k.total??k.lines?.length??0)+'\nОтветственный: '+(k.assembler?.full_name||'Не назначен')+(k.assignment_history?.length?'\nПоследнее назначение: '+(k.assignment_history.at(-1).by?.full_name||'—'):'');
  async function callback(q){
    const u=db.prepare('SELECT * FROM users WHERE tg_chat_id=? AND active=1').get(String(q.from.id));
    const answer=text=>call('answerCallbackQuery',{callback_query_id:q.id,text,show_alert:true});
    const privateChat=q.message?.chat?.type==='private'&&String(q.message.chat.id)===String(q.from.id);
    const groupChat=!!process.env.BOT_GROUP_ID&&String(q.message?.chat?.id)===process.env.BOT_GROUP_ID&&/^(take|join|leave):/.test(String(q.data||''));
    if(!u||(!privateChat&&!groupChat)) return answer('Нет доступа.');
    const [action,id,target]=String(q.data||'').split(':');
    try{
      if(action==='choose'){
        const k=docs('kits').find(x=>x.id===id);
        if(!k||!['new','assembling'].includes(k.status)|| (u.role==='staff'&&k.assembler?.login!==u.login)) return answer('Нет доступа.');
        const buttons=db.prepare('SELECT id,full_name FROM users WHERE active=1 ORDER BY full_name LIMIT 50').all().map(x=>[{text:x.full_name.slice(0,60),callback_data:'assign:'+id+':'+x.id}]).filter(b=>Buffer.byteLength(b[0].callback_data)<=64);
        await call('answerCallbackQuery',{callback_query_id:q.id});
        return call('sendMessage',{chat_id:q.message.chat.id,text:'Выберите исполнителя:',reply_markup:{inline_keyboard:buttons}});
      }
      const login=action==='assign'?db.prepare('SELECT login FROM users WHERE id=? AND active=1').pluck().get(target):undefined;
      const k=assignKit.immediate(id,action,u,login);
      await call('answerCallbackQuery',{callback_query_id:q.id,text:'Готово'});
      if(groupChat) return;
      await call('editMessageText',{chat_id:q.message.chat.id,message_id:q.message.message_id,text:kitText(k),reply_markup:{inline_keyboard:[]}});
    }catch(e){await answer(e.status?e.message:'Не удалось выполнить действие.').catch(()=>{});}
  }
  async function poll(){
    for(;;)try{
      const offset=db.prepare('SELECT offset FROM bot_state').pluck().get();
      for(const u of await call('getUpdates',{offset,timeout:25,allowed_updates:['message','callback_query']})){
        const m=u.message, code=m?.text?.match(/^\/start ([\w-]+)$/)?.[1];
        let linkConflict=false,linkedAccount=false;
        db.transaction(()=>{
          if(code && m.chat.type==='private'){
            const link=db.prepare('SELECT user_id FROM links WHERE code=? AND expires>?').get(hash(code),Date.now());
            if(link){
              db.prepare('DELETE FROM links WHERE code=?').run(hash(code));
              const existing=db.prepare('SELECT id FROM users WHERE tg_chat_id=?').get(String(m.chat.id));
              if(existing&&existing.id!==link.user_id) linkConflict=true;
              else linkedAccount=!!db.prepare('UPDATE users SET tg_chat_id=? WHERE id=? AND active=1').run(String(m.chat.id),link.user_id).changes;
            }
          }
          db.prepare('UPDATE bot_state SET offset=?').run(u.update_id+1);
        })();
        if(linkConflict){
          await call('sendMessage',{chat_id:m.chat.id,text:'Этот Telegram уже подключён к другому профилю Jet Transfer. Для безопасности он не был перенесён. Сначала отвяжи его в прежнем профиле.'});
          continue;
        }
        if(linkedAccount){
          await call('sendMessage',{chat_id:m.chat.id,text:'Telegram успешно подключён к профилю Jet Transfer.'});
          continue;
        }
        try{if(u.callback_query) await callback(u.callback_query); else await reply(m);}catch{ /* delivery failure must not replay linking */ }
      }
    }catch{await delay(4000);}
  }
  const group=process.env.BOT_GROUP_ID;
  db.exec('CREATE TABLE IF NOT EXISTS bot_group_cards(chat TEXT,kit TEXT,message INTEGER,body TEXT,PRIMARY KEY(chat,kit))');
  db.exec('CREATE TABLE IF NOT EXISTS bot_group_events(chat TEXT,kind TEXT,kit TEXT,PRIMARY KEY(chat,kind,kit))');
  async function groupEvents(){
    if(!group||!/^-[0-9]+$/.test(group)) return;
    const rows=db.prepare("SELECT kind,kit_id,MIN(id) AS id FROM notifications WHERE kind IN ('shortage','in_work','closed') GROUP BY kind,kit_id ORDER BY id").all();
    for(const n of rows){
      if(db.prepare('SELECT 1 FROM bot_group_events WHERE chat=? AND kind=? AND kit=?').get(group,n.kind,n.kit_id)) continue;
      const k=docs('kits').find(x=>x.id===n.kit_id);
      if(!k|| (k.status==='closed'&&n.kind!=='closed')) continue;
      const title={shortage:'Требуется закупка / проверка наличия',in_work:'Заявка взята в работу',closed:'Заявка закрыта'}[n.kind];
      await call('sendMessage',{chat_id:group,text:title+'\n'+kitText(k),reply_markup:{inline_keyboard:[[{text:'Открыть Jet Transfer',url:process.env.WEBAPP_URL||'https://212-193-50-33.sslip.io/'}]]}});
      db.prepare('INSERT OR IGNORE INTO bot_group_events VALUES(?,?,?)').run(group,n.kind,n.kit_id);
    }
  }
  async function syncGroup(){
    if(!group||!/^-[0-9]+$/.test(group)) return;
    for(const k of docs('kits')){try{
      const old=db.prepare('SELECT * FROM bot_group_cards WHERE chat=? AND kit=?').get(group,k.id);
      if(!old&&k.status==='closed') continue;
      const body=kitText(k)+(k.participants?.length?'\nУчастники: '+k.participants.map(p=>p.full_name).join(', '):'');
      if(old?.body===body) continue;
      const buttons=!k.assembler&&['new','assembling'].includes(k.status)&&Buffer.byteLength('take:'+k.id)<=64?[[{text:'Взять в работу',callback_data:'take:'+k.id}]]:k.assembler&&['new','assembling'].includes(k.status)&&Buffer.byteLength('join:'+k.id)<=64?[[{text:'Присоединиться',callback_data:'join:'+k.id},{text:'Выйти',callback_data:'leave:'+k.id}]]:[];
      buttons.push([{text:'Открыть Jet Transfer',url:process.env.WEBAPP_URL||'https://212-193-50-33.sslip.io/'}]);
      const payload={chat_id:group,text:body,reply_markup:{inline_keyboard:buttons}};
      if(old){
        try{await call('editMessageText',{...payload,message_id:old.message});}catch(e){if(!/message is not modified/i.test(e.message)) throw e;}
        db.prepare('UPDATE bot_group_cards SET body=? WHERE chat=? AND kit=?').run(body,group,k.id);
      }else{
        const m=await call('sendMessage',payload);
        db.prepare('INSERT INTO bot_group_cards VALUES(?,?,?,?)').run(group,k.id,m.message_id,body);
      }
    }catch(e){console.warn('Group card update failed:',k.id,e.message);}}
  }
  db.exec('CREATE TABLE IF NOT EXISTS bot_daily(day TEXT,recipient TEXT,PRIMARY KEY(day,recipient))');
  const report=()=>{const rows=docs('kits').filter(k=>k.status!=='closed');return 'Сводка склада\nОткрытых заявок: '+rows.length+'\n\n'+rows.map(kitText).join('\n\n');};
  async function daily(){
    const hour=process.env.BOT_REPORT_HOUR;
    if(!/^(?:[01]?[0-9]|2[0-3])$/.test(hour||'')) return;
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
    const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));
    if(Number(p.hour)<Number(hour)) return;
    const day=p.year+'-'+p.month+'-'+p.day;
    for(const u of db.prepare("SELECT id,tg_chat_id FROM users WHERE active=1 AND role='chief' AND tg_chat_id IS NOT NULL").all()){
      if(db.prepare('SELECT 1 FROM bot_daily WHERE day=? AND recipient=?').get(day,u.id)) continue;
      const body=report();
      for(let i=0;i<body.length;i+=3500) await call('sendMessage',{chat_id:u.tg_chat_id,text:body.slice(i,i+3500)});
      db.prepare('INSERT OR IGNORE INTO bot_daily VALUES(?,?)').run(day,u.id);
    }
  }
  db.exec('CREATE TABLE IF NOT EXISTS bot_reminders(kit TEXT,recipient INTEGER,day TEXT,PRIMARY KEY(kit,recipient,day))');
  async function reminders(){
    const hours=Number(process.env.BOT_REMINDER_HOURS||0);
    if(!Number.isFinite(hours)||hours<1) return;
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    for(const k of docs('kits')){
      if(!['new','assembling'].includes(k.status)||!k.assembler||!(Date.now()-Date.parse(k.t_updated)>=hours*3600000)) continue;
      const u=db.prepare('SELECT id,tg_chat_id FROM users WHERE login=? AND active=1').get(k.assembler.login);
      if(!u?.tg_chat_id||db.prepare('SELECT 1 FROM bot_reminders WHERE kit=? AND recipient=? AND day=?').get(k.id,u.id,day)) continue;
      await call('sendMessage',{chat_id:u.tg_chat_id,text:'Напоминание: заявка ожидает завершения.\n'+kitText(k)});
      db.prepare('INSERT OR IGNORE INTO bot_reminders VALUES(?,?,?)').run(k.id,u.id,day);
    }
  }
  // Queue one private task digest per recipient per Moscow calendar day.
  function taskReminders(){
    db.exec('CREATE TABLE IF NOT EXISTS bot_task_daily(day TEXT NOT NULL,recipient INTEGER NOT NULL,PRIMARY KEY(day,recipient))');
    const hour=process.env.BOT_TASK_REPORT_HOUR;
    if(!/^(?:[01]?[0-9]|2[0-3])$/.test(hour||''))return;
    const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(x=>[x.type,x.value]));
    if(Number(p.hour)<Number(hour))return;
    const day=p.year+'-'+p.month+'-'+p.day;
    const insert=db.prepare('INSERT OR IGNORE INTO notifications(created,kind,text,kit_id,user_id_from,recipient,delivery) VALUES(?,?,?,?,?,?,?)');
    for(const u of db.prepare("SELECT id,role FROM users WHERE active=1 AND tg_chat_id IS NOT NULL").all()){
      const manager=['chief','dev'].includes(u.role);
      const sql="SELECT t.*,u.full_name FROM staff_tasks t JOIN users u ON u.id=t.assignee WHERE t.status<>'done'";
      const rows=manager?db.prepare(sql+" ORDER BY t.due='' ,t.due").all():db.prepare(sql+" AND t.assignee=? ORDER BY t.due='',t.due").all(u.id);
      if(!rows.length)continue;
      if(db.prepare('SELECT 1 FROM bot_task_daily WHERE day=? AND recipient=?').get(day,u.id))continue;
      const body='Задачи на '+day+' · открыто: '+rows.length+'\n'+rows.map(t=>(t.due&&t.due<day?'Просрочено · ':t.due===day?'Сегодня · ':'')+t.title+(manager?' — '+t.full_name:'')+(t.due?' · до '+t.due:'')+(t.status==='review'?' · на проверке':'')).join('\n');
      db.transaction(()=>{
        const claimed=db.prepare('INSERT OR IGNORE INTO bot_task_daily VALUES(?,?)').run(day,u.id);
        if(claimed.changes)insert.run(Date.now(),'assignment:task:daily',body,'task-daily:'+day,u.id,u.id,'pending');
      })();
    }
  }
  poll();
  for(;;){
    try{await daily();await reminders();}catch{ /* retry */ }
    try{taskReminders();}catch{ /* retry */ }
    try{await syncGroup();await groupEvents();}catch{ /* retry on next cycle */ }
    for(const n of db.prepare("SELECT n.id,n.text,u.tg_chat_id FROM notifications n JOIN users u ON u.id=n.recipient WHERE delivery='pending' AND active=1 AND (role IN ('chief','dev') OR n.kind LIKE 'assignment:%') AND tg_chat_id IS NOT NULL ORDER BY n.id LIMIT 40").all()){
      try{
        for(let i=0;i<n.text.length;i+=4000) await call('sendMessage',{chat_id:n.tg_chat_id,text:n.text.slice(i,i+4000)});
        db.prepare("UPDATE notifications SET delivery='sent' WHERE id=?").run(n.id);
      }catch{break;}
    }
    await delay(2000);
  }
}
module.exports={startBot};
