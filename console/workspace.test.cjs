const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {once}=require('node:events');
const {normaliseTable,parsePoints,compareRows,findSwap,proposed,extractPlan,templateOf,readDraft}=require('./planner.js');
const {createBridge}=require('./model-server.cjs');
const file=n=>fs.readFileSync(path.resolve(__dirname,'..',n),'utf8');
const w=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(path.resolve(__dirname,'../target/edge-web.wasm')))).exports;
function task(s){
 const b=Buffer.from(s),p=w.reserve_input(b.length);
 new Uint8Array(w.memory.buffer,p,b.length).set(b);
 return w.identify_task();
}
const request='接入 12 台西门子 PLC，每秒采集温度、节拍、产量和运行状态，发送到 MES';
const plan=extractPlan(request);
test('six offline intent families',()=>{
 ['分析点表',request,'设备离线怎么查','解释这个点位','恢复基准地址','如何导出配置'].forEach((q,i)=>assert.equal(task(q),i+1,q));
});
test('irrelevant and oversize requests abstain',()=>{for(const q of ['','天气怎么样','123','检查点表'.repeat(1024)])assert.equal(task(q),0)});
test('twelve controllers, four metrics and no fabricated addresses',()=>{
 assert.equal(plan.amount,12);assert.equal(plan.interval,1000);assert.equal(plan.destination,'MES');assert.equal(plan.protocol,'');
 const rows=parsePoints(templateOf(plan));assert.equal(rows.length,48);assert.ok(rows.every(r=>!r.address));assert.equal(rows.at(-1).asset,'PLC12');
});
test('sampling period, omissions and bounds',()=>{
 assert.equal(extractPlan('每500毫秒').interval,500);assert.equal(extractPlan('每0.5秒').interval,500);
 assert.equal(extractPlan('接入设备').amount,'');
 assert.throws(()=>templateOf({...plan,amount:1300}));
});
test('normalizes reordered Chinese TSV with BOM, retains raw units',()=>{
 assert.equal(normaliseTable('\ufeff属性\t设备\t类型\t地址\t单位\r\n节拍\tP1\tFLOAT\tPLC.A\tms'),'asset,property,address,type,unit\nP1,cycle_time,PLC.A,float,ms');
});
test('no silent loss of columns',()=>{
 for(const s of ['设备,属性,地址,类型,类型','设备,属性,地址,类型,单位,extra','设备,属性,地址,类型,单位\nA,"温度",a,float,℃'])assert.throws(()=>normaliseTable(s));
});
test('candidate correction preserves ordering and unrelated changes',()=>{
 const old=file('before.txt'),now=file('after.txt').trim()+'\nEXTRA,running,PLC.X,bool,-';
 const edits=compareRows(parsePoints(old),parsePoints(now)),pair=findSwap(edits);
 assert.equal(edits.length,3);assert.equal(pair.length,2);
 assert.deepEqual(parsePoints(proposed(now,pair)),parsePoints(old.trim()+'\nEXTRA,running,PLC.X,bool,-'));
 assert.throws(()=>proposed(old,pair));
});
test('draft restore allows only source data and plan fields',()=>{
 const d={schema:'edge.draft/1',initial:true,candidate:file('before.txt'),baseline:'stale',reviewed:true,plan:{...plan,token:'fake'}};
 const r=readDraft(JSON.stringify(d));
 assert.equal(r.baseline,'');assert.ok(!('token' in r.plan));assert.ok(!('reviewed' in r));
 assert.throws(()=>readDraft(JSON.stringify({...d,plan:{...plan,props:['constructor']}})));
 assert.throws(()=>readDraft('{}'));
});
const html="connect-src 'none'; const provider=null;";
test('refuse insecure remote and credentialed URLs',()=>{
 for(const url of ['http://example.invalid/chat','https://a:b@example.invalid/chat','https://example.invalid/chat?token=fake'])
  assert.throws(()=>createBridge({html,url,model:'test'}));
});
test('loopback model gateway uses only explicit POST, hides token, returns inert text',async t=>{
 let calls=0;
 const server=createBridge({html,url:'https://example.invalid/chat',model:'local',key:'test-only-secret',request:async(u,opt)=>{
  calls++;assert.equal(opt.headers.Authorization,'Bearer test-only-secret');assert.equal(opt.redirect,'error');
  const body=JSON.parse(opt.body);
  assert.equal(JSON.parse(body.messages[1].content).question,'检查点表');
  return Response.json({choices:[{message:{content:'<b>untrusted</b>'}}]});
 }});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
 const origin='http://127.0.0.1:'+server.address().port;
 const page=await (await fetch(origin)).text();
 assert.ok(page.includes("connect-src 'self'"));assert.ok(!page.includes('test-only-secret'));
 const ask=host=>fetch(origin+'/ask',{method:'POST',headers:{Origin:host,'Content-Type':'application/json','X-Edge-Request':'manual'},body:JSON.stringify({question:'检查点表'})});
 assert.equal((await ask('https://example.invalid')).status,403);assert.equal(calls,0);
 assert.deepEqual(await (await ask(origin)).json(),{text:'<b>untrusted</b>'});assert.equal(calls,1);
});
