// Run after building the release binary. Only starts a fresh loopback bench.
// node --test operations.test.cjs
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const net=require('node:net');
test('production counter, interruption, alarm verification and cold restart',async t=>{
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'ob-operations-'));
 const exe=path.join(folder,'orangebee-live'+(process.platform==='win32'?'.exe':''));
 fs.copyFileSync(path.join(__dirname,'target','release',path.basename(exe)),exe);
 const socket=net.createServer();
 socket.listen(0,'127.0.0.1');await once(socket,'listening');
 const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
 const root='http://127.0.0.1:'+port;
 let proc,devices;
 const call=async (key,data={})=>{
  const res=await fetch(root+'/'+key,{method:'POST',headers:{Origin:root,'X-Edge-Request':'manual','Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(3000)});
  assert.equal(res.status,200);return res.json()
 };
 const plant=async()=> (await call('plant',{incidents:true,production:true})).rows;
 const control=async(channel,action)=>{
  const row=devices[channel];
  assert(row.device.bench);
  const result=await call('control',{channel,action,confirmed:true,profile:row.device,generation:row.generation});
  assert.equal(result.ok,true,result.error);
  if(action==='start')row.generation++
 };
 const until=async predicate=>{
  const end=Date.now()+14000;
  do{const rows=await plant(); if(predicate(rows))return rows; await wait(90)}while(Date.now()<end);
  assert.fail('timeout '+predicate)
 };
 const start=async()=>{
  const env={...process.env,OB_PORT:String(port),OB_ALARM_DIR:folder};delete env.OB_EDGE_DIR;
  proc=spawn(exe,[],{cwd:folder,env,windowsHide:true,stdio:['ignore','pipe','inherit']});
  const [line]=await Promise.race([once(proc.stdout,'data'),once(proc,'exit').then(()=>[Buffer.from('exit')])]);
  assert.match(line.toString(),/loopback bench/);
  devices=(await call('catalog')).rows;
  assert.equal(devices.length,12);assert(devices.every(d=>d.device.bench))
 };
 const stop=async()=>{
  const exit=once(proc,'exit');assert((await call('exit',{confirm:true})).ok);assert.equal((await exit)[0],0)
 };
 t.after(async()=>{
  if(proc&&proc.exitCode===null){const exit=once(proc,'exit');proc.kill();await exit}
  fs.rmSync(folder,{recursive:true,force:true,maxRetries:4})
 });
 await start();
 assert.deepEqual(await call('chat-model',{action:'status'}),{model:'off',local:false,bench:true});
 assert.ok((await call('chat-model',{action:'glm',key:'bad'})).error);
 const offline=await fetch(root+'/chat-stream',{method:'POST',headers:{Origin:root,'X-Edge-Request':'manual','Content-Type':'application/json'},body:JSON.stringify({question:'看看今天的生产进度',model:'glm-5.3'}),signal:AbortSignal.timeout(4000)});
 const withoutProvider=(await offline.text()).trim().split('\n').map(x=>JSON.parse(x));
 assert.equal(withoutProvider[0].model,'off');
 assert.match(withoutProvider[1].error,/尚未连接/);
 assert.ok(withoutProvider.at(-1).done);
 assert.ok(!withoutProvider.some(x=>x.delta||x.text||x.openui));
 const ui=require('./openui/cards.test.cjs').library();
 const chat=async (question,validate)=>{
  const result=await fetch(root+'/snapshot-stream',{method:'POST',headers:{Origin:root,'X-Edge-Request':'manual','Content-Type':'application/json'},body:JSON.stringify({question}),signal:AbortSignal.timeout(4000)});
  assert.match(result.headers.get('content-type'),/ndjson/);
  const records=(await result.text()).trim().split('\n').map(x=>JSON.parse(x));
  assert.ok(records[0].at>0);assert.equal(records.at(-1).done,true);
  if(validate){
   const d=ui.decoder(true);
   for(const part of records)if(part.openui)d.add(part.openui,part.block);
   validate(d.finish())
  }
  return records.slice(1,-1).map(x=>x.text).join('\n')
 };
 assert.match(await (await fetch(root+'/bot')).text(),/每日生产简报/);
 assert.match(await chat('今天简报',blocks=>{
   assert.equal(blocks[0].kind,'Fleet');
   assert.equal(blocks[0].data.active,0);
   assert.equal(blocks[0].data.total,12);
 }),/尚未启动采集/);
 assert.match(await chat('能按时交付吗'),/无法判断/);
 assert.ok((await call('brief',{save:true,minute:1440,enabled:true})).error);
 const daily=await call('brief',{save:true,minute:0,enabled:true});
 assert.equal(daily.messages.length,1);assert.equal(daily.persistent,true);
 assert.equal(ui.parse(daily.messages[0].blocks,true)[0].kind,'Fleet');
 assert.deepEqual((await call('brief')).messages,daily.messages);
 assert.equal((await call('brief',{save:true,minute:420,enabled:false})).enabled,false);
 await Promise.all(devices.map(d=>control(d.channel,'start')));
 const rows=await until(rows=>rows.every(b=>b.state==='online'));
 assert.equal(rows.reduce((sum,r)=>sum+r.latest.values.length,0),50);
 const plan={channel:0,action:'start',generation:rows[0].generation,confirmed:true,label:'一线',point:3,device:rows[0].name,signal:'累计件数',target:10,cycle:1};
 assert((await call('shift',{...plan,channel:1,device:rows[1].name,signal:'生产目标',point:2})).error);
 assert.equal((await call('shift',plan)).ok,true);
 assert((await call('shift',plan)).error);
 assert.equal((await call('alarm',{action:'rule',channel:0,point:1,high:90,clear:80})).ok,true);
 const trial=await call('alarm-preview',{channel:0,point:1,high:30,clear:29});
 assert.equal(trial.proposal.raised,1);assert.equal(trial.applied.raised,0);
 assert.equal((await plant())[0].alerts,0);
 await Promise.all([control(0,'disconnect'),control(10,'invalid')]);
 const fault=await until(([a,,,,,,,,,,b])=>a.state==='offline' && b.state==='partial' && a.shift.plan>=1);
 assert.equal(fault[0].shift.actual,null);assert.equal(fault[0].shift.gap,null);
 assert.match(fault[0].shift.brief,/待核实/);
 assert.match(await chat('生产进度',blocks=>{
  assert.equal(blocks[0].kind,'Progress');
  assert.equal(blocks[0].data.rows[0].actual,null);
  assert.equal(blocks[0].data.rows[0].shiftTarget,10);
  assert.equal(blocks[0].data.rows[0].gap,null);
  assert.equal(blocks[0].data.rows[0].unit,'件');
 }),/待核实/);
 assert(fault.every((r,i)=>[0,10].includes(i)||r.seq>rows[i].seq));
 const ack={channel:0,action:'ack',note:'测试班组',id:fault[0].incidents[0].id};
 const results=await Promise.all([call('alarm',ack),call('alarm',ack)]);
 assert.equal(results.filter(r=>r.ok).length,1);
 assert.match(await chat('谁在处理报警',blocks=>{
  assert.equal(blocks[0].kind,'Incidents');
  assert.ok(blocks[0].data.rows.some(r=>r.owner==='测试班组'));
 }),/测试班组/);
 await chat('简报',blocks=>assert.equal(blocks.map(b=>b.kind).join(','),'Fleet,Progress,Incidents'));
 const close={...ack,action:'close',note:'核对测试台记录'};
 assert((await call('alarm',close)).error);
 await Promise.all([control(0,'restore'),control(10,'restore')]);
 const first=await until(r=>r[0].state==='online');
 assert.equal(first[0].verifiedFrames,1);assert.equal(first[0].alerts,1);
 const verified=await until(r=>r[0].alerts===0&&r[10].alerts===0);
 assert.equal(verified[0].verifiedFrames,3);
 assert(Number.isInteger(verified[0].shift.actual));
 const original=verified[0].shift;
 assert(original.trace.some(([,n])=>n===null));
 assert.equal(original.trace.at(-1)[1],original.actual);
 assert((await call('shift',{...original,channel:0,action:'end',start:0,confirmed:true})).error);
 assert((await call('shift',{...original,channel:0,action:'end',confirmed:true})).ok);
 assert.equal((await plant())[0].shift,null);
 await stop();await start();
 const saved=(await plant())[0];
 const savedBrief=await call('brief');
 assert.equal(savedBrief.minute,420);assert.equal(savedBrief.enabled,false);
 assert.deepEqual(savedBrief.messages,daily.messages);
 assert.equal(saved.alarmStore,'local');assert.equal(saved.incidents[0].owner,ack.note);
 assert.equal(saved.rule.high,90);assert.equal(saved.verifiedFrames,0);assert.equal(saved.running,false);
 assert((await call('alarm',close)).error);
 await control(0,'start');await until(r=>r[0].state==='online');
 assert((await call('alarm',{...close,note:''})).error);
 assert((await call('alarm',close)).ok);
 await stop();await start();
 assert.equal((await plant())[0].incidents[0].note,close.note);
 await stop()
});
