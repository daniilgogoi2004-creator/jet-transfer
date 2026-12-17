'use strict';
// Public product images only. Never forward a warehouse query, cookie or URL.
const urls=require('./catalog.json');
const {createHash}=require('node:crypto');
const index={}, sources=new Map(), cache=new Map(), pending=new Map();
for(const [pn,url] of Object.entries(urls)){
  const id=createHash('sha256').update(url).digest('hex').slice(0,20);
  index[pn]=id;
  sources.set(id,url);
}
let bytes=0;
async function loadImage(id){
  const response=await fetch(sources.get(id),{redirect:'error',signal:AbortSignal.timeout(9000)});
  if(!response.ok || Number(response.headers.get('content-length'))>1500000){
    await response.body?.cancel();
    throw Error('Unavailable');
  }
  const chunks=[];let size=0;
  for await(const chunk of response.body){
    size+=chunk.length;
    if(size>1500000)throw Error('Too large');
    chunks.push(chunk);
  }
  const data=Buffer.concat(chunks);
  const type=data[0]===255&&data[1]===216&&data[2]===255?'jpeg':
    data.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':
    data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP'?'webp':null;
  if(!type)throw Error('Bad image');
  return {data,type,expires:Date.now()+86400000};
}
function get(id){
  const hit=cache.get(id);
  if(hit?.expires>Date.now())return hit;
  if(hit){bytes-=hit.data?.length||0;cache.delete(id)}
  if(!pending.has(id)){
    const job=loadImage(id).catch(()=>({expires:Date.now()+60000})).then(entry=>{
      bytes+=entry.data?.length||0;
      cache.set(id,entry);
      while(bytes>16*1024*1024){
        const key=cache.keys().next().value;
        bytes-=cache.get(key).data?.length||0;
        cache.delete(key);
      }
      return entry;
    }).finally(()=>pending.delete(id));
    pending.set(id,job);
  }
  return pending.get(id);
}
async function serve(req,res){
  const id=req.params.id;
  if(!sources.has(id))return res.sendStatus(404);
  const entry=await get(id);
  if(!entry.data)return res.status(204).end();
  res.set({'Cache-Control':'private, max-age=86400','X-Content-Type-Options':'nosniff'})
    .type('image/'+entry.type).send(entry.data);
}
module.exports={serve,index};
