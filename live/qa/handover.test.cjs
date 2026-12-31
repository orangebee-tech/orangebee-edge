'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const test=require('node:test'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'handover.html'),'utf8');
const script=id=>source.split('<script id="'+id+'"')[1].split('>').slice(1).join('>').split('</script>')[0];
const compare=vm.runInNewContext(script('rules')+'\ncompare');
const example=()=>JSON.parse(script('sample-data'));
function changed(fn){const samples=example();fn(samples[2],samples);return samples}
test('real opening, communication failure and recovery remain visible',()=>{
 const data=example(),r=compare(data.reverse());
 assert.equal(r.affected,2);assert.equal(r.automatic_approval,false);
 assert.ok(r.actions.some(x=>x.level==='block'));assert.equal(r.timeline[1].bad,2);
 assert.equal(r.timeline.at(-1).open,2);
 assert.equal(r.timeline.at(-1).healthy,16);assert.equal(r.confirmedLoss,0);
 assert.equal(r.groups.find(x=>x.id==='G1').skipped,0);
 assert.ok(r.groups.find(x=>x.id==='G2').incomplete===1);
 assert.equal(r.groups[0].proof,5);
});
test('startup, stop, generation or clock changes prevent subtracting per-run counters',()=>{
 for(const change of [g=>g.generation++,g=>g.started++,g=>g.started=null,g=>g.runtime_ms=null,g=>g.seq=0,g=>g.runtime_ms+=3000]){
  const d=changed(s=>change(s.groups[1]));
  const g=compare(d).groups.find(g=>g.id==='G1');
  assert.equal(g.delta,null);assert.equal(g.skipped,null);
 }
});
test('project, digest, duplicate and mixed source mismatches are rejected',()=>{
 for(const fn of [s=>s.project='other',s=>s.demo=!s.demo,s=>s.revision++,s=>s.digest='c'.repeat(64),
  s=>s.groups[1].fingerprint='0'.repeat(64),s=>s.groups[1].group='G0',s=>s.groups.pop(),
  s=>s.groups[1].period_ms++,s=>s.groups[1].asset='zzz',s=>s.groups[1].source='C0']){
   assert.throws(()=>compare(changed(fn)))
 }
 assert.throws(()=>compare([example()[0],example()[0]]))
});
test('old and new confirmed losses, expiry and regression are distinct',()=>{
 let d=changed((s,a)=>{a[0].storage.confirmed_losses=5;a[1].storage.confirmed_losses=6;s.storage.confirmed_losses=9;s.storage.expired=7});
 let r=compare(d);
 assert.equal(r.confirmedLoss,4);assert.equal(r.expired,7);assert.ok(r.commits>7);
 d[2].storage.committed=11;r=compare(d);
 assert.equal(r.commits,null);assert.equal(r.confirmedLoss,null);assert.equal(r.expired,null);
});
test('incomplete, malformed or oversized exports never enter the summary',()=>{
 assert.throws(()=>compare([]));assert.throws(()=>compare(Array(49).fill(null)));
 for(const fn of [s=>delete s.storage.flow,s=>delete s.groups[1].proof,s=>s.block=91,s=>s.groups[0].good=10,
  s=>s.groups[0].points=126,s=>s.time=NaN,s=>s.automatic_approval=true,s=>s.storage.ack=2000000,
  s=>s.groups[0].overruns=-1,s=>s.schema='some.other.export',s=>s.storage.flow.offered=undefined])
  assert.throws(()=>compare(changed(fn)));
});
test('order and names never determine group identity, authorization changes remain visible',()=>{
 const r=compare(changed(s=>{s.groups[3].resume=true;s.groups[3].name='新名字';s.groups.reverse()}));
 const row=r.groups.find(g=>g.id==='G3');
 assert.equal(row.name,'新名字');assert.ok(row.warnings.includes('重启授权已变化'));assert.ok(row.delta>1);
});
test('standalone renderer with no remote resource, no HTML injection or sensitive persistence',()=>{
 new vm.Script(script('rules')+'\n'+script('render'));
 assert.doesNotMatch(script('render'),/innerHTML|insertAdjacentHTML|fetch\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|eval\(/);
 assert.match(source,/default-src 'none'/);
 assert.doesNotMatch(source,/@@|<script[^>]*\ssrc=/);
});
if(process.env.OB_HANDOVER_FIXTURES)test('check supplied loopback delivery files and explicit restart',()=>{
 const dir=process.env.OB_HANDOVER_FIXTURES;
 const snapshots=fs.readdirSync(dir).filter(x=>x.endsWith('.json')).sort().map(file=>JSON.parse(fs.readFileSync(path.join(dir,file),'utf8')));
 assert.equal(snapshots.length,4);
 const result=compare(snapshots);
 assert.equal(result.groups.find(g=>g.id==='G0').skipped,null);
 assert.equal(result.groups.find(g=>g.id==='G1').skipped,0);
});
