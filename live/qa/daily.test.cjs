'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const code=fs.readFileSync(path.join(__dirname,'../reading.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'../daily.js'),'utf8').split('// Daily UI')[0];
const {obAssess,obPointStatus}=vm.runInNewContext(code+'\n({obAssess,obPointStatus})');
const row=(v={})=>({channel:0,asset_id:'A',display_name:'冲压机',state:'online',running:true,points:1,
  latest:{values:[0],quality:['good'],time:2345,epoch:7},generation:7,seq:10,window_health:{count:60,gaps:0,invalid:0},has_points:true,...v});
const summary=(rows,storage={})=>obAssess({project_id:'plant',rows,storage},rows.map(()=>({device:{points:[{name:'压力'}]}})));
const sample={seq:5,at:1234,value:12,reference:12.5,tolerance:0.5,verified:true};
test('zero is valid, continuity does not establish accuracy',()=>{
 const m=summary([row()]);
 assert.equal(m.valid,1);assert.equal(m.items[0].value,0);assert.equal(m.process[2],'good');
 assert.equal(m.byKind.unchecked,1);assert.equal(m.proof[2],'idle')
});
test('never borrow an earlier value, a bad quality or a prior run',()=>{
 for(const patch of [{state:'offline'},{state:'stale'},{state:'stopped'},{running:false},{state:'waiting'},
   {generation:8},{latest:null},...['out_of_range','counter_reset','time_conflict','future','missing',null].map(q=>({latest:{values:[0],time:23,quality:[q],epoch:7}}))]){
   const r=obPointStatus(row({checks:{0:sample},...patch}),0);
   assert.equal(r.valid,false);assert.equal(r.value,null);assert.equal(r.proof,null)
 }
});
test('a comparison is per reading and cannot cross a group, tolerance boundary or newer sequence',()=>{
 const a=summary([row({checks:{0:sample}}),row({channel:1})]);
 assert.equal(a.all.length,1);assert.equal(a.byKind.matched,1);assert.equal(a.byKind.unchecked,1);
 assert.equal(a.proof[2],'idle');assert.match(a.items[0].label,/上次/);
 for(const s of [{verified:false},{reference:12.51}]){
   const b=summary([row({checks:{0:{...sample,...s}}})]);assert.equal(b.proof[2],'bad');assert.equal(b.problems,1)
 }
 assert.equal(obPointStatus(row({checks:{0:{...sample,seq:12}}}),0).kind,'unchecked')
});
test('missing history, partial stop, recent gaps or incomplete reads prevent a green status',()=>{
 for(const h of [null,{count:1,invalid:0,gaps:0},{count:60,invalid:1,gaps:0},{count:59,invalid:0,gaps:1}])
   assert.notEqual(summary([row({window_health:h})]).process[2],'good');
 assert.equal(summary([row(),row({channel:1,running:false,state:'stopped'})]).process[2],'warn');
 assert.equal(summary([row({running:false,state:'stopped'})]).process[2],'idle');
 assert.throws(()=>obAssess({rows:[row()]},[]))
});
test('storage loss and capacity are visible separately from numeric accuracy',()=>{
 for(const storage of [{missed:1},{writeIssue:'failed'},{error:'disk'}])
  assert.equal(summary([row()],storage).process[2],'bad');
 for(const storage of [{cursor:{recovered_unclean:true}},{syncIssue:'pending'}])assert.equal(summary([row()],storage).process[2],'warn');
 assert.equal(summary([row({alarm_storage:'error'})]).process[2],'bad');
 assert.equal(summary([row()],{capacity:{warning:true}}).process[2],'warn')
});
