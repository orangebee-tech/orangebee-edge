'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');

function controller(reduce=false){
  const state={motion:'auto'},doc={documentElement:{dataset:state},hidden:false,getElementById(){},addEventListener(){}};
  const media={matches:reduce},window={addEventListener(){},matchMedia:()=>media};
  vm.runInNewContext(read('app-shell.js'),{window,document:doc});
  const calls=[];
  const view=()=>({
    attrs:{},setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]},
    animate(frames,options){
      const handle={cancelled:false,cancel(){this.cancelled=true}};
      calls.push({frames,options,handle});return handle
    }
  });
  return {enter:window.obShell7.enter,preview:window.obShell7.preview,state,media,view,calls,doc}
}
test('a late response cannot end the active view transition or its busy state',async()=>{
  const {enter,view,calls}=controller();
  const panel=view();
  let done,finish;
  const first=new Promise(ok=>done=ok),second=new Promise(ok=>finish=ok);
  enter(panel,first);
  assert.equal(panel.attrs['aria-busy'],'true');
  enter(panel,second);
  assert.equal(calls[0].handle.cancelled,true);
  done();await first;
  assert.equal(panel.attrs['aria-busy'],'true');
  assert.equal(calls[1].handle.cancelled,false);
  finish();await second;
  assert.equal(panel.attrs['aria-busy'],undefined);
  const error=Promise.reject(Error('offline'));
  enter(panel,error);await error.catch(()=>{});
  assert.equal(panel.attrs['aria-busy'],undefined)
});
test('reduced motion avoids displacement, explicit instant mode never starts an animation',()=>{
  const {enter,state,media,view,calls,doc}=controller(true);
  const node=view();
  enter(node);
  assert.ok(calls[0].frames.every(f=>!f.translate&&!f.transform&&!f.scale));
  assert.ok(calls[0].options.duration<=130);
  state.motion='smooth';enter(node);
  assert.ok(calls[1].frames[0].translate);
  assert.ok(calls[1].options.duration<=220);
  state.motion='off';enter(node);
  assert.ok(calls[1].handle.cancelled);
  state.motion='auto';media.matches=false;doc.hidden=true;enter(node);
  doc.hidden=false;enter(node,null,false);
  assert.equal(calls.length,2);
  enter(node);assert.equal(calls.length,3)
});
test('the appearance preference is optional, scoped to UI and safe without persistent storage',()=>{
  const select={options:[{}],closest(){return {}}},root={dataset:{},hasAttribute(){return false}};
  let called=0;
  const window={matchMedia:()=>({matches:true}),obShell7:{preview:()=>called++}};
  const document={getElementById:()=>select,documentElement:root};
  const localStorage={getItem:()=>{throw Error('denied')},setItem:()=>{throw Error('denied')}};
  vm.runInNewContext(read('motion.js'),{window,document,localStorage});
  assert.equal(select.value,'auto');assert.match(select.options[0].textContent,/轻柔/);
  select.value='off';select.onchange();
  assert.equal(root.dataset.motion,'off');assert.equal(called,1)
});
test('unassigned stations are independent and duplicate groups mark all affected rows',()=>{
  const src=read('suite.js');
  const binding=vm.runInNewContext(src.slice(src.indexOf('function bindingState('),src.indexOf('function readBindings('))+'\nbindingState');
  const blank=[-1,-1,-1],first=binding(blank,blank);
  assert.equal(first.count,0);assert.equal(first.changed,false);
  assert.deepEqual(Array.from(first.conflicts),[false,false,false]);
  const bad=binding([1,0,1],blank);
  assert.equal(bad.changed,true);assert.deepEqual(Array.from(bad.conflicts),[true,false,true]);
  const valid=binding([0,2,1],blank);
  assert.equal(valid.count,3);assert.ok(!valid.conflicts.some(Boolean));
  assert.deepEqual(blank,[-1,-1,-1])
});
test('failed storage preserves the applied mapping and keeps the form open',()=>{
  const src=read('suite.js'),save=src.slice(src.indexOf("$('bindOK').onclick="),src.indexOf('function stageData('));
  const entries={bindOK:{},bindingError:{hidden:true},bindingNote:{}};
  let commits=0;
  const ctx={stages:[-1,-1,-1],stationNames:['a','b','c'],channels:[{device:{id:'device1'}}],
    $:key=>entries[key],readBindings:()=>[0,-1,-1],key5:()=>'',groupRef5:d=>d?.id,write(){},
    localStorage:{setItem(){throw Error('not available')}},go:()=>commits++,cleanTime(){},toast(){},awaiting5:null,bindingDraft:{}};
  vm.runInNewContext(save,ctx);
  entries.bindOK.onclick();assert.equal(commits,0);
  assert.deepEqual(ctx.stages,[-1,-1,-1]);assert.equal(entries.bindingError.hidden,false);
  ctx.localStorage.setItem=(_,v)=>assert.deepEqual(JSON.parse(v),['device1',null,null]);
  entries.bindOK.onclick();assert.equal(commits,1);assert.deepEqual(ctx.stages,[0,-1,-1])
});
test('shared rounded geometry covers native, segmented, tab and generated actions',()=>{
  const css=read('industrial.css');
  assert.match(css,/--ob-radius:9px/);assert.match(css,/--ob-panel:14px/);
  assert.match(css,/button,\[role=button\],\[role=tab\][^{]+\{\s*border-radius:var\(--ob-radius\)/);
  assert.doesNotMatch(css,/transition:\s*all\b/);
  const icons=require('../stations.cjs')();
  assert.equal((icons.match(/<template /g)||[]).length,3);
  assert.doesNotMatch(icons,/href="(?!#)|<script|<foreignObject/);
  const html=read('../target/OrangeBee-Live.html');
  assert.match(html,/id="obMotion"/);assert.match(html,/id="binding-art-2"/);
  assert.doesNotMatch(html,/STATION_ART/);
});

test('changing the guide preference does not clear a pending data read',async()=>{
  const {enter,preview,view,calls,state}=controller();
  const panel=view(),guide=view();
  let finish;
  const request=new Promise(ok=>finish=ok);
  enter(panel,request);
  state.motion='off';preview(guide);
  assert.equal(calls[0].handle.cancelled,true);
  assert.equal(panel.attrs['aria-busy'],'true');
  assert.equal(calls.length,1);
  finish();await request;
  assert.equal(panel.attrs['aria-busy'],undefined)
});

function sampleCamera(){
  const s=read('viewport.js');
  const section=s.slice(s.indexOf(' let flight=null;'),s.indexOf(' function render(){'));
  const api={smooth:true,clock:0,hidden:false,clientWidth:980};
  const xyz=()=>({x:0,y:0,z:0,
    set(x,y,z){Object.assign(this,{x,y,z});return this},
    clone(){return xyz().copy(this)},copy(v){return this.set(v.x,v.y,v.z)},
    equals(v){return v.x===this.x&&v.y===this.y&&v.z===this.z},
    lerp(v,k){for(const d of ['x','y','z'])this[d]+=(v[d]-this[d])*k;return this}
  });
  const ctx={
    document:api,host:api,performance:{now:()=>api.clock},window:{obShell7:{smooth:()=>api.smooth}},
    yaw:Math.PI*4+.48,tilt:.49,span:5000,zoom:1,center:xyz(),frame:0,
    T:{Box3:class{isEmpty(){return true}}},models:new Map(),render(){},
    requestAnimationFrame(fn){assert.equal(api.next,undefined);api.next=fn;return 1}
  };
  vm.runInNewContext(section+'\nthis.pending=()=>!!flight;',ctx);
  const step=ms=>{const next=api.next;api.next=undefined;api.clock+=ms;next(api.clock)};
  return {ctx,step,api}
}
test('3D toolbar takes the shortest turn, compounds fast zoom clicks and stops drawing at rest',()=>{
  const {ctx,step,api}=sampleCamera();
  ctx.pose(true,true);step(75);
  assert.ok(ctx.yaw>4*Math.PI&&ctx.yaw<4*Math.PI+.48);
  assert.ok(ctx.tilt>.49&&ctx.tilt<1.569);assert.ok(ctx.center.y>0&&ctx.center.y<360);
  ctx.zoomBy(1.25);ctx.zoomBy(1.25);step(65);
  assert.ok(ctx.zoom>1&&ctx.zoom<1.5625);
  step(110);assert.equal(ctx.zoom,1.5625);assert.equal(ctx.yaw,0);
  assert.equal(ctx.center.y,360);assert.equal(ctx.pending(),false);assert.equal(api.next,undefined)
});
test('3D initial fit, reduced motion, hidden canvas and explicit off finish without a loop',()=>{
  const {ctx,step,api}=sampleCamera();
  ctx.pose(false);step(1);assert.equal(ctx.yaw,.48);assert.equal(api.next,undefined);
  api.smooth=false;ctx.pose(true,true);assert.equal(ctx.yaw,0);step(1);
  assert.equal(api.next,undefined);api.smooth=true;
  ctx.pose(false,true);step(40);api.smooth=false;step(10);assert.equal(ctx.yaw,.48);
  assert.equal(api.next,undefined);api.smooth=true;ctx.zoomBy(2);
  api.clientWidth=0;step(30);assert.equal(ctx.zoom,2);assert.equal(api.next,undefined)
});
