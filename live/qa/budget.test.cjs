'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const input=fs.readFileSync(path.join(__dirname,'../field-ui.js'),'utf8');
const numbers=input.split('\n').filter(l=>/^const ef(Num|Size)=/.test(l)).join('\n');
const from=input.indexOf('function efBudgetLine('),to=input.indexOf('function efHome(');
assert.ok(from>=0 && to>from);
const {line,size,stop}= vm.runInNewContext(numbers+'\n'+input.slice(from,to)+'\n({line:efBudgetLine,size:efSize,stop:efStopLine})');
test('late polls stay visible during a stop or fast restart without claiming a lost frame',()=>{
 assert.equal(stop([{running:false},{running:true,retiring_poll:false,discarded_polls:10}]),'');
 const result=stop([{running:false,retiring_poll:true},{running:true,retiring_poll:true}]);
 assert.match(result,/^2 组/);
 assert.ok(result.includes('不会作为新读数入库')&&!result.includes('漏存'));
});
test('quota target does not claim a completed retention interval',()=>{
 assert.equal(line({mode:'local',retentionHours:24}),'目标 24 小时 · 仅本机');
 assert.equal(line({mode:'sync',retentionHours:8,capacity:{warning:false}}),'目标 8 小时 · 同步已启用');
});
test('warning is visible even while writes are outstanding',()=>{
 const x={mode:'local',retentionHours:24,flow:{uncommitted:100},capacity:{warning:true,summary:'配额可能不足'}};
 assert.equal(line(x),'配额可能不足');
 x.capacity.warning=false;
 assert.equal(line(x),'待提交 100 帧');
});
test('binary byte units on screen match runtime quota',()=>{
 assert.equal(size(512*1024*1024),'512 MiB');
 assert.equal(size(66560),'65 KiB');
 assert.equal(size(1),'1 B');
});
test('deployment check and overview keep the route to capacity details',()=>{
 const storage=fs.readFileSync(path.join(__dirname,'../workspace.js'),'utf8');
 for(const name of ['核对配额','查看存储记录','查看数据存储 →'])assert.ok(input.includes("efLink('"+name+"',()=>go('storage'))"));
 assert.ok(storage.includes("efKV('保留时间'"));
 assert.ok(storage.includes("v.capacity?.projected_bytes!=null?efSize(v.capacity.projected_bytes):'样本不足'"));
 assert.ok(!storage.includes('自动保留最近 24 小时'));
 assert.ok(!input.includes('自动保留最近 24 小时'));
});
