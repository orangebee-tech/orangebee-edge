'use strict';
const assert=require('node:assert/strict');
const base='http://127.0.0.1:'+(process.env.OB_PORT||7433);
async function api(path,params={}){
 const r=await fetch(base+'/'+path,{method:'POST',headers:{Origin:base,'Content-Type':'application/json','X-Edge-Request':'manual'},body:JSON.stringify(params)});
 if(!r.ok)throw Error(String(r.status));return r.json()
}
const snap=channel=>api('snapshot',{channel});
const ctrl=async(channel,action)=>{
 const {device,generation}=await snap(channel);
 const r=await api('control',{channel,action,confirmed:true,generation,profile:device});assert.equal(r.ok,true)
};
async function wait(channel,state){
 const deadline=Date.now()+9000;
 do{
  const s=await snap(channel);if(s.state===state)return s;
  await new Promise(r=>setTimeout(r,120))
 }while(Date.now()<deadline);throw Error('timeout '+channel+' '+state)
}
async function run(){
 const {rows}=await api('catalog');
 assert(rows.length===12&&rows.every(c=>c.device.bench&&!c.running),'Run only on idle local test bench');
 const ids=rows.map(c=>c.channel);
 const configs=rows.map(c=>c.device);
 assert.equal((await api('validate',{config:configs})).ok,true);
 assert.ok((await api('validate',{config:[configs[0],configs[0]]})).error);
 assert.ok((await api('control',{channel:2,action:'start',confirmed:true,profile:configs[0],generation:rows[2].generation})).error);
 await Promise.all(ids.map(id=>ctrl(id,'start')));
 const online=await Promise.all(ids.map(id=>wait(id,'online')));
 for(const s of online){assert(s.latest.values.every(Number.isFinite));console.log(s.channel,s.device.name,s.latest.values)}
 await ctrl(2,'disconnect');await ctrl(10,'invalid');
 const [off,bad]=await Promise.all([wait(2,'offline'),wait(10,'partial')]);
 assert(off.latest.values.every(x=>x===null));assert.equal(bad.latest.values.filter(x=>x===null).length,1);
 const answer=await api('ask',{channel:10,question:'哪些字段无效？',live:{index:0,generation:bad.generation,state:bad.state}});
 assert.match(answer.text,/检测通过/);assert.match(answer.text,/data\/passed/);console.log(answer);
 await Promise.all([ctrl(2,'restore'),ctrl(10,'restore')]);
 await Promise.all([wait(2,'online'),wait(10,'online')]);
 const {rows:end}=await api('fleet');
 assert(end.every((r,i)=>r.state==='online'&&r.seq>online[i].seq));
 await Promise.all(ids.map(id=>ctrl(id,'stop')));
 assert((await api('fleet')).rows.every(r=>r.state==='stopped'));
 console.log('12 devices, mixed failure isolation, recovery, stop OK')
}
run().catch(e=>{console.error(e);process.exitCode=1})
