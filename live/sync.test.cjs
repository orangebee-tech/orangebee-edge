// Two isolated loopback processes. Node 22+. Run with a local release binary.
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const assert=require('node:assert/strict'),{inflateSync}=require('node:zlib');
const {randomBytes,createHash}=require('node:crypto');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const run=fs.mkdtempSync(path.join(process.env.OB_TEST_DIR || os.tmpdir(),'orangebee-sync-'));
const source=path.resolve(process.argv[2]||'target/release/orangebee-live.exe');
const exe=path.join(run,path.basename(source));
fs.copyFileSync(source,exe);
const sha=data=>createHash('sha256').update(data).digest('hex');
let edge,cloud;
const id='weld-demo',token=randomBytes(32).toString('hex');
const cfg={...process.env,OB_SYNC_TOKEN:token,OB_EDGE_ID:id,OB_PORT:'18741',OB_CLOUD_PORT:'18742',
 OB_BLOCK_SECONDS:'5',OB_KEEP_HOURS:'24',OB_QUOTA_MIB:'16',OB_ZLIB_LEVEL:'3',OB_EDGE_DIR:path.join(run,'edge'),OB_CLOUD_DIR:path.join(run,'cloud')};
if(process.argv.includes('--bench')){cfg.OB_PORT='18744';cfg.OB_CLOUD_PORT='18745'}
const root='http://127.0.0.1:'+cfg.OB_PORT;
const service='http://127.0.0.1:'+cfg.OB_CLOUD_PORT+'/v1/';
const headers={'X-Edge-Id':id,Authorization:'Bearer '+token};
async function until(fn,label,timeout=16000){
 let end=Date.now()+timeout;
 while(Date.now()<end){const v=await fn();if(v)return v;await wait(100)}
 throw Error('timeout '+label)
}
async function api(key,data={}){
 const r=await fetch(root+'/'+key,{method:'POST',headers:{Origin:root,'X-Edge-Request':'manual','Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(5500)});
 assert(r.ok,key+' HTTP '+r.status);
 const out=await r.json();assert(!out.error,String(out.error));return out
}
const storage=()=>api('storage');
function launch(mode){
 const p=spawn(exe,mode?['--cloud']:[],{cwd:run,env:cfg,windowsHide:true,stdio:['ignore','pipe','inherit']});
 if(mode)cloud=p;else edge=p;
 return new Promise((ok,bad)=>{
    const timer=setTimeout(()=>bad(Error('startup timeout')),9000);
    p.once('exit',code=>{clearTimeout(timer);bad(Error('process exited '+code))});
    p.stdout.once('data',d=>{clearTimeout(timer);console.log(String(d).trim());ok()})
 })
}
async function end(p){
 if(!p||p.exitCode!==null||p.signalCode)return;
 const exited=once(p,'exit');p.kill();await exited;
}
async function ctrl(channel,action){
 const c=(await api('catalog')).rows[channel];assert(c.device.bench);
 assert((await api('control',{channel,action,profile:c.device,generation:c.generation,confirmed:true})).ok)
}
async function batch(action){
 const c=await api('catalog');assert.equal(c.rows.length,12);
 assert(c.rows.every(x=>x.device.bench));
 for(const r of c.rows)await ctrl(r.channel,action)
}
async function head(){const r=await fetch(service+'head',{headers});assert(r.ok);return(await r.json()).last}
const output={binary:sha(fs.readFileSync(exe)),node:process.version,platform:process.platform,arch:process.arch,deviceCount:12,signals:50,blockSeconds:Number(cfg.OB_BLOCK_SECONDS),level:Number(cfg.OB_ZLIB_LEVEL)};
const snap=async name=>{const s=await storage();console.log(name,s.cursor,'missed',s.missed,s.syncIssue);assert.equal(s.missed,0);assert(!s.writeIssue);output[name]=s;return s};
async function synced(){
 await until(async()=>{const c=(await storage()).cursor;return c.last>0&&c.last===c.ack&&!c.pending},'catch up',40000);
}
async function normalExit(){
 const ended=once(edge,'exit');
 await api('exit',{confirm:true});const [code]=await ended;assert.equal(code,0)
}
async function benchmark(){
 cfg.OB_BLOCK_SECONDS='30';output.blockSeconds=30;
 await launch(true);await launch(false);
 console.log('Test folder',run);
 await batch('start');
 const start=performance.now();
 const s=await until(async()=>{
   const s=await storage();return s.cursor.blocks>=3&&s.cursor.pending===0?s:null
 },'three 30s blocks',120000);
 await batch('stop');
 const b=s.blocks.slice(0,3);
 assert(s.missed===0&&s.cursor.pending===0&&b.length===3);
 let rows=0,points=0,raw=0,packed=0,us=0,compact=0;
 for(const m of b){
  const res=await fetch(service+'blocks',{headers:{...headers,'X-First':String(m.first)}});assert(res.ok);
  const wire=Buffer.from(await res.arrayBuffer());assert.equal(sha(wire),m.sha256);
  const buf=inflateSync(wire);raw+=buf.length;packed+=wire.length;us+=m.compress_us;
  for(const line of buf.toString().trimEnd().split('\n')){
    const [n,r]=JSON.parse(line);assert(r.values.every(Number.isFinite));
    rows++;points+=r.values.length;
    const {channel,seq,time,epoch,us,state,values}=r;
    compact+=Buffer.byteLength(JSON.stringify([n,channel,seq,time,epoch,us,state,values]))+1;
  }
 }
 const summary={seconds:(performance.now()-start)/1000,rows,points,raw,packed,compact,compressionUs:us,ratio:raw/packed,compactRatio:compact/packed,MiBperSecond:raw*1e6/1048576/us};
 fs.writeFileSync(path.join(run,'benchmark.json'),JSON.stringify({...output,summary,blocks:b},null,2));
 console.log('BENCHMARK',JSON.stringify(summary));
 await normalExit()
}
async function main(){
 console.log('Test folder',run);
 await launch(false);assert.equal((await storage()).retentionHours,24);
 await batch('start');
 await until(async()=>{const c=(await storage()).cursor;return c.pending>=1&&c.journal>0},'offline block and open journal');
 const old=await snap('offline');assert.equal(old.cursor.ack,0);
 await end(edge);await launch(false);
 const restart=await snap('restart');assert(restart.cursor.last>=old.cursor.last);assert.equal(restart.cursor.last,restart.cursor.sealed);
 await launch(true);await synced();assert.equal(await head(),restart.cursor.last);
 assert.equal((await fetch(service+'head',{headers:{...headers,Authorization:'Bearer invalid'}})).status,403);
 await batch('start');await wait(1500);
 await ctrl(2,'disconnect');await ctrl(10,'invalid');
 await until(async()=>{const p=(await api('plant')).rows;return p[2].state==='offline'&&p[10].state==='partial'},'faults');
 await ctrl(2,'restore');await ctrl(10,'restore');await wait(2600);
 await batch('stop');await api('flush');await synced();await snap('firstOnline');
 await end(cloud);
 await batch('start');await wait(6300);await batch('stop');await api('flush');
 const offline2=await snap('offlineAgain');assert(offline2.cursor.pending>0);
 await launch(true);await synced();
 const s=await snap('final');
 assert.equal(s.cursor.last,await head());
 assert.equal(s.cursor.blocks,s.blocks.length);
 let next=1,nulls=0,partial=0;
 for(const b of s.blocks.slice().reverse()){
  assert.equal(b.first,next);
  const res=await fetch(service+'blocks',{headers:{...headers,'X-First':String(next)}});assert(res.ok);
  const bytes=Buffer.from(await res.arrayBuffer());assert.equal(sha(bytes),b.sha256);
  const plain=inflateSync(bytes);assert.equal(plain.length,b.raw);
  const rows=plain.toString().trimEnd().split('\n').map(x=>JSON.parse(x));
  const exported=await api('export-block',{first:next});
  assert.deepEqual(rows,exported.rows);
  assert.equal((await api('verify-block',{first:next})).match,true);
  for(const [n,row] of rows){
    assert.equal(n,next++);assert(row.bench);assert.equal(row.points.length,row.values.length);
    assert(!('endpoint'in row));if(row.state==='offline'&&row.values.every(v=>v===null))nulls++;
    if(row.state==='partial'&&row.values.includes(null))partial++;
  }
  assert.equal(next,b.last+1);
  const resend=h=>fetch(service+'blocks',{method:'POST',headers:{...headers,'Content-Type':'application/zlib','X-First':String(b.first),'X-Last':String(b.last),'X-Sha256':h},body:bytes});
  assert.equal((await resend(b.sha256)).status,200);
  if(b.first===1)assert.equal((await resend('0'.repeat(64))).status,409)
 }
 assert(nulls&&partial);assert.equal(await head(),next-1);
 await normalExit();await launch(false);
 const persisted=await storage();assert.equal(persisted.cursor.last,next-1);assert.equal(persisted.cursor.ack,next-1);
 await normalExit();
 output.checked={rows:next-1,nulls,partial,ratio:s.cursor.raw/s.cursor.stored};
 fs.writeFileSync(path.join(run,'results.json'),JSON.stringify(output,null,2));
 console.log('PASS',output.checked)
}
(process.argv.includes('--bench')?benchmark():main()).catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await end(edge);await end(cloud)})
