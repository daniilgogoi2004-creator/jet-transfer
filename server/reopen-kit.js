'use strict';
// Вернуть заявку в «Идёт сборка» (если её статус по ошибке стал «Собрано, в работе»).
// Запуск: runuser -u jettransfer -- node /opt/jet-transfer/server/reopen-kit.js <id заявки>
const {db}=require('./store');
const id=process.argv[2];
if(!id){console.log(db.prepare("SELECT id,json_extract(data,'$.name') AS name,json_extract(data,'$.status') AS status FROM docs WHERE col='kits' AND data IS NOT NULL").all());process.exit(0)}
db.transaction(()=>{
  const row=db.prepare("SELECT data FROM docs WHERE col='kits' AND id=?").get(id);
  if(!row?.data)throw Error('Заявка не найдена: '+id);
  const k=JSON.parse(row.data);
  if(k.status==='closed')throw Error('Заявка закрыта, не трогаю');
  k.status=k.lines.some(l=>l.done)?'assembling':'new';k.version=(k.version||0)+1;k.t_updated=new Date().toISOString();
  const rev=db.prepare('UPDATE meta_rev SET rev=rev+1 RETURNING rev').pluck().get();
  db.prepare("UPDATE docs SET data=?,rev=? WHERE col='kits' AND id=?").run(JSON.stringify(k),rev,id);
  console.log('Готово: «'+k.name+'» → '+k.status);
})();
