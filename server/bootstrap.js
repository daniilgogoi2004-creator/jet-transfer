'use strict';
const fs=require('node:fs');
const bcrypt=require('bcrypt');
const {db}=require('./store');
const users=JSON.parse(fs.readFileSync(0,'utf8'));
db.transaction(()=>{
  for(const [role,name,login,password] of users){
    if(!['dev','chief'].includes(role)||!login.trim()||password.length<8||Buffer.byteLength(password)>72)throw Error('Проверь логины и длину паролей');
    db.prepare('INSERT INTO users(role,full_name,login,position,pass_hash,created,updated) VALUES(?,?,?,?,?,?,?)').run(role,name,login.trim().toLowerCase(),role==='dev'?'Разработчик':'Руководитель',bcrypt.hashSync(password,12),Date.now(),Date.now());
  }
})();
