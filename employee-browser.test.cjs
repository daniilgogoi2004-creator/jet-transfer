const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('index.html','utf8');
const start=html.indexOf('function users(){'),end=html.indexOf('async function showUsers()',start);
assert(start>=0&&end>start);
const submitStart=html.indexOf("document.addEventListener('submit',async e=>{",end);
const submitEnd=html.indexOf("document.addEventListener('click',async e=>{",submitStart);
assert(submitStart>=0&&submitEnd>submitStart);
const functions=html.slice(start,end)+html.slice(submitStart,submitEnd);
const styles=[...html.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi)].map(m=>m[1]).join('\n');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
 for(const width of [390,1440]){
 const page=await browser.newPage({viewport:{width,height:900}});
 await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><style>'+styles+'</style><main id="app"></main>');
 await page.evaluate(source=>{
 const account={role:'chief'};
 const userList=[{id:1,full_name:'Тестовый Инженер',position:'Инженер',role:'staff',login:'test',active:1,experience_years:37,specialization:'Ремонт двигателей Continental и Lycoming'},{id:2,full_name:'Тестовый Руководитель',position:'Руководитель',role:'chief',login:'chief',active:1}];
 let editUser=userList[0];
 window.savedRequests=[];
 const api=async (...args)=>{window.savedRequests.push(args)};
 const showUsers=async()=>{document.querySelector("#app").innerHTML=users()};
 const toast=message=>{throw Error(message)};
 const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const back=()=>'<button>Назад</button>';
 const button=(label,action)=>'<button data-account="'+action+'">'+esc(label)+'</button>';
 eval(source+'; document.querySelector("#app").innerHTML=users(); window.renderForm=()=>document.querySelector("#app").innerHTML=userForm();');
 },functions);
 assert.equal(await page.locator('.employee-card').count(),2);
 assert.equal(await page.locator('[data-account="edit-1"]').count(),1);
 assert.equal(await page.locator('[data-account="edit-2"]').count(),0);
 assert(await page.locator('.employee-card').first().innerText().then(s=>s.includes('37 лет')));
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.screenshot({path:'employee-'+width+'.png',fullPage:true});
 await page.evaluate(()=>window.renderForm());
 assert.equal(await page.locator('[name=experience_years]').inputValue(),'37');
 assert.equal(await page.locator('[name=specialization]').inputValue(),'Ремонт двигателей Continental и Lycoming');
 await page.locator('[name=experience_years]').fill('101');
 assert.equal(await page.locator('[name=experience_years]').evaluate(e=>e.checkValidity()),false);
 await page.screenshot({path:'employee-form-'+width+'.png',fullPage:true});
 await page.locator('[name=experience_years]').fill('38');
 await page.locator('[name=specialization]').fill('Обновленная специализация');
 await page.locator('#user-edit button').click();
 await page.waitForSelector('.employee-card');
 const requests=await page.evaluate(()=>window.savedRequests);
 assert.equal(requests.length,1);
 assert.equal(requests[0][0],'users/1');
 assert.equal(requests[0][2],'PATCH');
 assert.equal(requests[0][1].experience_years,38);
 assert.equal(requests[0][1].specialization,'Обновленная специализация');
 assert.equal('password' in requests[0][1],false);
 await page.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
