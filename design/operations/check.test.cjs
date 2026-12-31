const test=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const html=fs.readFileSync(path.resolve(__dirname,'../../target/OrangeBee-View-Alarm.html'),'utf8');
const src=new vm.Script(html.split('<script>')[1].split('</script>')[0]);
function setup(){
 const dom={};
 const c=vm.createContext({atob,location:{hash:'#view'},document:{getElementById:id=>dom[id]??={},addEventListener(){}},window:{addEventListener(){}}});
 src.runInContext(c);
 return code=>vm.runInContext(code,c);
}
test('all screens render offline in the built file',()=>{
 const run=setup();
 assert.match(html,/connect-src 'none'/);
 assert.equal(run('keys.length'),8);
 assert.equal(run("keys.every(k=>{location.hash='#'+k;render();return $('work').innerHTML.includes(pages[k])})"),true);
});
test('shift total, no plan, missing counts and a continuously increasing counter',()=>{
 const run=setup();
 assert.equal(run('figures().count'),338);
 assert.equal(run('figures().pct'),'93.9%');
 assert.equal(run('figures(1).gap'),18);
 assert.equal(run('figures(3).gap'),4);
 assert.equal(run('core.gap(0,0)'),-1);
 assert.equal(run('core.gap(100,-1)'),-1);
 assert.equal(run('core.actual(1,121)'),-1);
 assert.equal(run('[0,1,2,3].every(n=>Array.from({length:120},(_,i)=>core.actual(n,i+1)>=core.actual(n,i)).every(Boolean))'),true);
});
test('morning ledger reconciles three independent lots with the WASM curve at the same cutoff',()=>{
 const run=setup();
 assert.equal(run('morning.synthetic'),true);
 assert.equal(run('Date.parse(morning.cutoff)-Date.parse(morning.start)'),7200000);
 assert.equal(run('Date.parse(morning.ledger.receivedAt)-Date.parse(morning.cutoff)'),3000);
 assert.equal(run('raw[0].sourceAt'),null);
 assert.equal(run('raw[3].ms'),780);
 assert.equal(run('raw[4].time'),'09:56:00.000');
 assert.equal(run('Date.parse(raw[4].receivedAt)-Date.parse(raw[4].sourceAt)'),60);
 assert.equal(run('JSON.stringify([0,1,2,3].map(n=>Object.values(figures(n))))'),
  JSON.stringify([[360,338,22,'93.9%'],[120,102,18,'85.0%'],[120,120,0,'100.0%'],[120,116,4,'96.7%']]));
 assert.equal(run('[0,1,2,3].every(n=>figures(n).count===core.actual(n,120))'),true);
 assert.equal(run('morning.order.remaining-morning.allocations[0].qty-morning.forecast.estimated'),4);
 assert.equal(run('morning.allocations[0].lot!==morning.forecast.lot'),true);
});
test('missing counter, reset, duplicate ledger and mismatched cutoff invalidate the total',()=>{
 for(const edit of ['lines[0].closing=null','lines[0].target=null','lines[2].closing=0','lines[2].counter=lines[1].counter',
  'lines[1].lot=lines[0].lot','morning.ledger.asOf=morning.ledger.receivedAt']){
   const run=setup();
   assert.equal(run('const lines=morning.ledger.lines;'+edit+';figures().gap'),-1,edit);
   assert.equal(run('figures().pct'),'—');
   assert.match(run('handover()'),/台账待核实/);
   assert.doesNotMatch(run('metrics()+analysisPanel()'),/-1<|NaN|Infinity/);
 }
});
test('fixed window does not chain, group across lines, include safety or mutate evidence',()=>{
 const run=setup();
 assert.equal(run('group(raw).length'),4);
 assert.equal(run('group(raw,true).length'),3);
 assert.equal(run('raw[3].node'),2);
 for(const change of ['ms:2001','ms:-1','line:2','node:4','node:0','safety:true','badClock:true','type:"越限"']){
  assert.equal(run('group([raw[0],{...raw[1],'+change+'}]).length'),1);
 }
 assert.equal(run('group([raw[0],{...raw[1],ms:2000}]).length'),2);
});
test('a stale source hides current counts, keeps alarms and blocks updates',()=>{
 const run=setup();
 run('state.lost=true');
 assert.equal(run('figures().gap'),-1);
 assert.equal(run('readout(3,1)'),'—');
 assert.equal(run('open().length'),2);
 assert.equal(run('recover(ev(1024))'),false);
 assert.equal(run('take(ev(1024),"林工")'),false);
 assert.doesNotMatch(run('handover()'),/338 台/);
});
test('all four channels need three consecutive valid frames',()=>{
 const run=setup();
 assert.equal(run('core.recovered(4,4,2)'),0);
 assert.equal(run('core.recovered(3,4,6)'),0);
 assert.equal(run('core.recovered(4,4,3)'),1);
});
test('recovery before acknowledgement, no duplicate action, audit and handover',()=>{
 const run=setup();run('const item=ev(1024)');
 assert.equal(run('recover(item)'),true);
 assert.equal(run('closeCase(item,"记录")'),false);
 assert.equal(run('take(item,"林工")'),true);
 assert.equal(run('take(item,"另一个人")'),false);
 assert.equal(run('closeCase(item,"  ")'),false);
 assert.equal(run('closeCase(item,"字".repeat(121))'),false);
 assert.equal(run('state.lost=true;closeCase(item,"记录")'),false);
 assert.equal(run('state.lost=false;closeCase(item,"记录")'),true);
 assert.equal(run('closeCase(item,"重复操作")'),false);
 assert.equal(run('state.history'),1024);
 assert.equal(run('ev(1024).log.length'),5);
 assert.match(run('handover()'),/未结事项 1 项/);
 assert.match(run('handover()'),/通信恢复后仍须核对/);
});
test('owned but active case cannot close, notes are escaped',()=>{
 const run=setup();
 assert.equal(run('closeCase(ev(1025),"提前")'),false);
 assert.equal(run('recover(ev(1025))'),true);
 assert.equal(run('closeCase(ev(1025),"<img>")'),true);
 assert.match(run('historyPage()'),/&lt;img&gt;/);
 assert.equal(run('figures(3).gap'),4);
});
test('bad samples hold, strict high limit and inclusive clear, sandbox cannot change live settings',()=>{
 const run=setup();
 assert.equal(run('core.high_alarm(0,1,800,800,750)'),0);
 assert.equal(run('core.high_alarm(1,1,750,800,750)'),0);
 assert.equal(run('core.high_alarm(1,0,0,800,750)'),1);
 assert.equal(run('core.high_alarm(0,1,850,750,760)'),-1);
 assert.equal(run('trial(80,75).filter(x=>x.text==="触发").length'),2);
 assert.equal(run('trial(84,75).filter(x=>x.text==="触发").length'),1);
 assert.equal(run('ev(1025).restored'),undefined);
});
