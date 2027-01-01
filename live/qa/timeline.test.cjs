'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=name=>fs.readFileSync(path.resolve(__dirname,'..',name),'utf8');
const load=(request=null)=>vm.runInNewContext(read('timeline.js')+
  '\n({obSamplingStats,obContinuous,obTimelineStats,obEventPoint,obSeriesRead,obMergeBuckets,obTrendNumber})',
  {efNum:n=>String(n),request,setTimeout,clearTimeout});
const {obSamplingStats,obContinuous,obTimelineStats,obEventPoint,obMergeBuckets,obTrendNumber}=load();
const plain=o=>JSON.parse(JSON.stringify(o));
const raw={runtime:'abc',epoch:1,profile:'de',revision:1,group:'f',unit:'mm',period_ms:20,seq:8,time:2000,us:34,quality:'good',value:0};
const later={...raw,seq:9,time:2023,us:2,value:-2};
test('zero, negative and tiny values survive while non-finite and bad values are excluded',()=>{
  const rows=[raw,later,...[10,NaN,null,Infinity].map((value,i)=>({...raw,quality:i?'good':'stale',value}))];
  assert.deepEqual(plain(obTimelineStats(rows,false)),{valid:2,total:6,min:-2,max:0,mean:-1});
  assert.deepEqual(plain(obTimelineStats(rows.slice(2),false)),{valid:0,total:4,min:null,mean:null,max:null});
  assert.equal(+obTrendNumber(-1.2e-10),-1.2e-10)
});
test('paged buckets merge by valid count and keep versions, units, provenance and groups apart',()=>{
  const first={time:1000,until:2000,first_ms:1451,last_ms:1650,revision:3,profile:'abc',group:'a',unit:'kN',valid:2,total:3,min:6,max:10,mean:8};
  const earlier={...first,first_ms:1000,last_ms:1000,valid:1,total:1,min:2,max:2,mean:2};
  const bad={...first,valid:0,total:2,min:null,max:null,mean:null};
  const table=new Map();
  for(const r of [bad,first,earlier])obMergeBuckets(table,[r]);
  const merged=Array.from(table.values())[0];
  assert.equal(merged.first_ms,1000);assert.equal(merged.last_ms,1650);
  assert.deepEqual(plain(obTimelineStats([merged],true)),{valid:3,total:6,min:2,mean:6,max:10});
  assert.equal(bad.valid,0);
  for(const change of [{profile:'other'},{group:'b'},{revision:4},{unit:'N'},{time:900}])obMergeBuckets(table,[{...first,...change}]);
  assert.equal(table.size,6)
});
test('the chart breaks on a restart, profile change, backward clock or long gap',()=>{
  assert.equal(obContinuous(raw,later),true);
  for(const change of [{runtime:'next'},{runtime:null},{group:'g'},{epoch:2},{revision:2},{profile:'z'},{seq:10},{time:2041},{time:1999}]){
    assert.equal(obContinuous(raw,{...later,...change}),false);
  }
  const delayed={...later,seq:10,time:2088,us:900,quality:'bad'};
  assert.deepEqual(plain(obSamplingStats([raw,later,delayed])),{interval:[65,65],latency:[34,34],breaks:1});
  assert.deepEqual(plain(obSamplingStats([])),{interval:[null,null],latency:[null,null],breaks:0})
});
test('event navigation uses the original trigger, never another edition of a rule',()=>{
  const points=[{id:'temp'},{id:'press'}],device={points};
  const event={kind:'超过上限',origin:{tags:points},rule:{point:1}};
  assert.equal(obEventPoint(event,device),1);
  assert.equal(obEventPoint(event,{points:[...points].reverse()}),null);
  for(const change of [{rule:null},{rule:{point:2}},{retired:1},{mapping_changed:true}]){
    assert.equal(obEventPoint({...event,...change},device),null)
  }
  assert.equal(obEventPoint({kind:'测点无效',sample:{values:[0,null]}},device),1);
  assert.equal(obEventPoint({kind:'通信中断'},device),0)
});
test('only transient reader contention is retried, and superseded jobs stop',async()=>{
  let calls=0;
  const busy=()=>Object.assign(Error('busy'),{code:'series_busy'});
  const ctrl=new AbortController();
  const api=load(async(path,payload,_,signal)=>{
    calls++;assert.equal(signal,ctrl.signal);assert.equal(path,'project/series');
    if(calls===1)throw busy();return payload
  });
  assert.deepEqual(await api.obSeriesRead({tag:'temp'},ctrl.signal),{tag:'temp'});assert.equal(calls,2);
  const refused=load(async()=>{calls++;throw Error('档案校验失败')});
  await assert.rejects(refused.obSeriesRead({},ctrl.signal),/校验失败/);assert.equal(calls,3);
  const waiting=load(async()=>{calls++;throw busy()});
  const run=waiting.obSeriesRead({},ctrl.signal);ctrl.abort();
  await assert.rejects(run,e=>e.name==='AbortError');assert.equal(calls,4)
});
test('business empty states and module guides do not offer commissioning or a route to it',()=>{
  const nav=read('navigation.js');
  const empty=vm.runInNewContext('('+nav.split('const emptyCopy7=')[1].split(';')[0]+')');
  const guides=read('live.js').split('const topics=')[1].split('};')[0].split('watch:[')[1].split('settings:[')[0];
  const banned=/接入设备|设备接入|设备工程|启动采集|添加设备|接入总览|配置工具|协议市场|设备联调/;
  assert.doesNotMatch(guides,banned);
  for(const id of ['watch','signals','trend','production','alarms','archive','rules','twin','mapping','replay']){
    assert.ok(empty[id]?.length);assert.doesNotMatch(empty[id].join(' '),banned)
  }
  assert.doesNotMatch(nav.split('function emptyState7(')[1].split('function placeDraftTools7(')[0],/onboard|efAdd|go\('edge'\)/);
  assert.doesNotMatch(read('suite.html').split('<section id="alarms">').at(-1),/接入设备|设备联调|添加设备|启动采集/)
});
