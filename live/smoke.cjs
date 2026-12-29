'use strict';
const assert=require('node:assert/strict');
const origin='http://127.0.0.1:'+(process.env.OB_PORT||7433);
async function api(path,data={},source=origin){
 const r=await fetch(origin+'/'+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:source,'X-Edge-Request':'manual'},body:JSON.stringify(data)});
 if(!r.ok)throw Error(String(r.status));return r.json()
}
async function test(){
 let s=await api('snapshot');
 assert(s.device.bench,'Integration test must run against loopback bench only');
 console.log(s.device,s.state,s.model);
 const doCmd=async action=>{const r=await api('control',{action,profile:s.device,generation:s.generation,confirmed:true});assert.equal(r.ok,true);s=await api('snapshot')};
 const until=async(state,ms=10000)=>{
  const t=Date.now()+ms;
  do {s=await api('snapshot');if(s.state===state){console.log(state,s.seq,s.latest?.values);return}await new Promise(r=>setTimeout(r,180))}while(Date.now()<t);throw Error('wanted '+state+' got '+s.state)
 };
 await assert.rejects(api('snapshot',{},'http://external.invalid'),/403/);
 assert((await api('control',{profile:{},action:'start',generation:s.generation,confirmed:true})).error);
 if(s.running)await doCmd('stop');
 await doCmd('restore');
 await doCmd('start');await until('online');assert.equal(s.latest.values.length,5);
 const before=s.seq;
 if(s.model){
  const answer=await api('ask',{question:'请引用快照中 A 枪温度的值和单位，解释数据是否有效。',live:{state:s.state,generation:s.generation,index:0}});
  console.log(answer);
  assert.ok(answer.text?.length>2);
  s=await api('snapshot'); console.log('samples during model request',s.seq-before);
 }
 await doCmd('invalid');await until('partial');assert.equal(s.latest.values[4],null);assert.equal(s.lastGood[4][1],1);
 if(s.model){
   const answer=await api('ask',{question:'哪个点位当前无效？其他点位能否读取？',live:{state:s.state,generation:s.generation,index:4}});
   console.log(answer);assert.match(answer.text,/运行状态/);assert.doesNotMatch(answer.text,/A 枪温度/);
 }
 await doCmd('disconnect');await until('offline');assert(s.latest.values.every(x=>x===null));
 await doCmd('restore');await until('online');
 await doCmd('stop');await until('stopped');console.log('Loopback scenario passed')
}
test().catch(e=>{console.error(e);process.exitCode=1})
