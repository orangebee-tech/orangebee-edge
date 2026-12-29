// Local protocol workshop and shared plant views.
const save5=(name,obj)=>{
 const a=make('a'),url=URL.createObjectURL(new Blob([typeof obj==='string'?obj:JSON.stringify(obj,null,2)],{type:'text/plain;charset=utf-8'}));
 a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),4000)
};
const demo5=/* EXAMPLE */;
let built5=null,revision5=0;
const wireControls={name:'wireName',period_ms:'periodWire',header:'wireHeader',checksum:'wireSum',definitions:'wireFields',samples:'wireExamples'};
function load5(x){for(const [k,id] of Object.entries(wireControls))$(id).value=x[k]??'';dirty5()}
function spec5(){return Object.fromEntries(Object.entries(wireControls).map(([k,id])=>[k,k==='period_ms'?+$(id).value:$(id).value]))}
function dirty5(){
 revision5++;built5=null;$('wireActions').hidden=true;write('wireStatus','等待生成');
 $('wireReport').replaceChildren(make('h3','从对照读数推断字段'),make('p','填写字段名称、类型和单位，系统搜索字节偏移、大小端和倍率。最后一帧不会参与推断。'),make('p','支持 bool、u8、i8、u16、i16、u32、i32、f32。多字节用 BE 或 LE，偏移从 0 开始。'),make('p','拧紧机示例故意填错扭矩字节序。生成后可查看自动修正及异常帧测试结果。'))
}
$('defPane').oninput=dirty5;
$('exForge').onclick=()=>load5(demo5);
$('saveDef').onclick=()=>save5('protocol-input.json',spec5());
$('fileForge').onclick=()=>$('rawForge').click();
$('rawForge').onchange=async e=>{
 try{const f=e.target.files[0];if(!f)return;if(f.size>26000)throw Error('文件超过 26 KB');const t=await f.text();
 if(f.name.endsWith('.txt')){$('wireExamples').value=t;dirty5()}else load5(JSON.parse(t))
 }catch(err){toast(err.message)}finally{e.target.value=''}
};
async function generate5(){
 dirty5();const rev=revision5,box=$('wireReport');
 try{
  write('wireStatus','调试中');const x=await request('forge',spec5(),12000);
  if(rev!==revision5)return;
  built5=x;const p=x.profile;
  write('wireStatus',(x.rows.length+x.checks.length)+' 项通过');
  const bytes=make('div',null,'bytes5');
  const fill=row=>{bytes.replaceChildren(...row.raw.split(' ').map((b,i)=>{
    const hit=p.points.findIndex(q=>i>=q.offset&&i<q.offset+(q.type.endsWith('32')?4:q.type.endsWith('16')?2:1));
    const el=make('div',null,'byte'+hit%3);el.append(make('small',String(i).padStart(2,'0')),make('b',b));el.title=p.points[hit]?.name||'帧头、保留位或校验';return el
  }))};fill(x.rows.at(-1));
  const table=(heads,rows)=>{const el=make('div',null,'scroll');el.append(gridTable(heads,rows));return el};
  box.replaceChildren(make('h3',p.size+' 字节　/　'+p.checksum.toUpperCase()+'　/　'+p.points.length+' 个测点'),bytes,
    ...x.repairs.map(s=>make('p','自动修正　'+s,'repair5')),
    table(['字段','偏移','解码','倍率','单位'],p.points.map(t=>[t.name,t.offset,t.type+' '+t.order,t.scale,t.unit])),
    make('h3','报文回放与独立验收'),
    table(['帧',...p.points.map(t=>t.name),'结果'],x.rows.map((r,i)=>[action(String(i+1).padStart(2,'0'),()=>fill(r),'link'),...r.values.map(n=>+n.toPrecision(7)),make('span',r.tag+'通过','q0')])),
    ...x.checks.map(c=>make('small','✓ '+c.label+'　'+c.detail)));
  $('wireActions').hidden=false;$('deployWire').disabled=!channels[0]?.device.bench
 }catch(err){if(rev===revision5){write('wireStatus','未通过');box.replaceChildren(make('h3','调试已暂停'),make('p',err.message,'repair5'),make('p','修正后重新生成，未通过的定义无法部署。'))}}
}
$('generateWire').onclick=generate5;
$('getSource').onclick=()=>save5('orangebee_driver.rs',built5.source);
$('getReport').onclick=()=>{const {source,...report}=built5;save5('replay.json',report)};
$('fieldWire').onclick=async()=>{
 try{const config={...built5.profile,endpoint:$('wireEndpoint').value.trim()};await request('validate',{config});save5('OrangeBee-wire.json',config)}
 catch(e){toast(e.message)}
};
$('deployWire').onclick=async()=>{
 try{
   const out=await request('install',{...spec5(),confirmed:true,profile:built5.profile});
   await reload5();picked=out.channel;resetLibrary();selectChannel(picked,true)
 }catch(e){toast(e.message)}
};
load5(demo5);
let boards=[],selected5=0,signal5=0,target5=0,focusEvent='',records=[],task5=0,stages=[],scene=null,rendering=false;
let moment5=null,play5=null,history5=[],frozen5=null,eventFrame=null;
const stationNames=['01　前段','02　总拼','03　终检'];
const ops=['watch','alarms','twin'];
const good5=b=>['online','partial'].includes(b?.state)&&b.latest?.epoch===b.generation;
const sample5=b=>good5(b)?b.latest:null;
const current5=(b,i)=>sample5(b)?.values[i]??null;
const number5=(v,p)=>v==null?'—':p.type==='bool'?(p.name==='运行状态'?(v?'运行':'停止'):(v?'是':'否')):Number(v.toPrecision(6))+(p.unit==='-'?'':' '+p.unit);
const label5=b=>make('span',status[b.state],'dot '+(colors[b.state]||''));
const options5=(el,arr,value)=>{el.replaceChildren(...arr.map(([name,v])=>new Option(name,v)));el.value=String(value);if(el.selectedIndex<0)el.selectedIndex=0};
const key5=()=> 'ob/stages/'+JSON.stringify(channels.slice(0,12).map(c=>[c.device.name,c.device.bench?'bench':c.device.endpoint]));
async function reload5(){
 const cat=await request('catalog',{});channels=cat.rows;model6=cat.model;
 if(!stages.length){
   let saved;try{saved=JSON.parse(localStorage.getItem(key5()))}catch{}
   stages=[1,0,10].map((n,i)=>{
      const match=channels.findIndex(c=>c.device.name===saved?.[i]);return saved?.[i]===null?-1:match>=0?match:channels[0].device.bench?n:i<channels.length?i:-1
   })
 }
 const choices=channels.map(c=>[c.device.name,c.channel]);
 options5($('alarmDevice'),[['全部设备','all'],...choices],$('alarmDevice').value||'all');
 options5($('ruleDevice'),choices,selected5);
 $('allBench').hidden=!channels[0].device.bench;
 write('libTitle',channels[0].device.bench?'快速接入':'现场设备');
 write('catalogNote',channels[0].device.bench?'本机测试台　·　各设备独立采集。未连接现场设备。':'已加载固定读取范围。切换设备不会停止其他通道。');
 showChannels()
}
function stats5(el,defs){
 $(el).replaceChildren(...defs.map(([k,v,c])=>{const a=make('div');a.append(make('small',k),make('b',v,c));return a}))
}
function series5(el,history,index,period){
 const all=history.map(r=>r.values[index]).filter(Number.isFinite);
 if(!all.length){el.textContent='暂无有效采样';return}
 const lo=Math.min(...all),hi=Math.max(...all),width=500;
 const range=Math.max(hi-lo,.01);
 const first=history[0].time,last=history.at(-1).time,span=Math.max(last-first,period*6);
 let line='',dots='',prev;
 for(const s of history){
   const v=s.values[index];if(!Number.isFinite(v)){prev=null;continue}
   const x=14+(width-28)*(s.time-(last-span))/span,y=hi===lo?73:125-104*(v-lo)/range;
   line+=(prev&&prev.epoch===s.epoch&&s.time-prev.time<period*2.2?'L':'M')+x+' '+y;
   dots+='<circle cx="'+x+'" cy="'+y+'" r="2.4"/>';prev=s;
 }
 el.innerHTML='<svg viewBox="0 0 500 147" fill="#346880"><path d="M10 20H490M10 55H490M10 90H490M10 125H490" stroke="#e5e7e1"/><path d="'+line+'" fill="none" stroke="#346880" stroke-width="2.4"/>'+dots+'</svg>';
 const footer=make('div',null,'row');footer.append(make('small',stamp(first)),make('small','范围 '+(+lo.toPrecision(6))+' – '+(+hi.toPrecision(6))),make('small',stamp(last)));el.append(footer)
}
function pointList(el,x,values){
 $(el).replaceChildren(gridTable(['测点','读数','有效性'],x.points.map((p,i)=>[p.name,number5(values?.[i],p),make('span',values?.[i]!=null?'有效':'无数据',values?.[i]!=null?'q0':'q2')])))
}
function view5(storage){
 const count=boards.filter(b=>b.running).length,b=boards[selected5],x=channels[selected5].device;
 stats5('watchStats',[['正在采集',count+' / '+boards.length],['正常通信',boards.filter(b=>good5(b)).length,'q0'],['有效测点',boards.reduce((n,r)=>n+(sample5(r)?.values.filter(Number.isFinite).length||0),0)],['持续报警',boards.reduce((n,r)=>n+r.alerts,0),'q3']]);
 $('allBench').disabled=count===boards.length;write('allBench',count===boards.length?'本机产线已启动':'启动本机产线');
 write('watchTick','最后同步　'+stamp(Date.now()));
 if(page7==='storage')return storage9(storage);
 if(page7==='quality')return quality8();
 if(page7==='signals')return list7();
 const filter=$('watchFilter').value;
 const list=boards.filter(r=>filter==='all'||(filter==='on'?r.running:r.alerts>0));
 const data=gridTable(['设备','通信','首个测点','读数','报警'],list.map(r=>{
   const c=channels[r.channel],p=c.device.points[0];
   const name=action(r.name,()=>{selected5=r.channel;signal5=0;sync5()},'link');
   const icon=make('div',null,'mini5');icon.innerHTML=equipment(c.meta.id);name.prepend(icon);
   return [name,label5(r),p.name,number5(current5(r,0),p),r.alerts?make('b',r.alerts,'q3'):'—']
 }));
 list.forEach((r,i)=>data.tBodies[0].rows[i].classList.toggle('sel5',r.channel===selected5));
 $('devices5').replaceChildren(list.length?data:make('p','此筛选下没有设备。','hint5'));
 write('watchName',x.name);
 const choose=$('traceSelect');
 if(choose.dataset.ch!==String(selected5)){options5(choose,x.points.map((p,i)=>[p.name,i]),signal5);choose.dataset.ch=selected5}
 choose.value=String(signal5);
 write('traceVal',number5(current5(b,signal5),x.points[signal5]));
 series5($('trace5'),(b.history||[]).slice(-60),signal5,x.period_ms);
 pointList('watchValues',x,sample5(b)?.values);
 write('watchHint',!b.running?'采集未启动。可在设备联调中核对后开始。':!good5(b)?'当前无有效响应，已隐藏实时值。曲线仅保留历史采样。':(b.alerts?'有 '+b.alerts+' 条持续报警。':'所有测点有效。')+'　第 '+b.seq+' 帧 · '+stamp(b.latest.time)+' · '+driver(x))
}
$('traceSelect').onchange=e=>{signal5=+e.target.value;view5()};
$('watchFilter').onchange=view5;
$('watchLive').onclick=()=>selectChannel(selected5,false);
function openAlarms(id){$('alarmDevice').value=String(id);$('eventState').value='all';focusEvent='';go('archive')}
$('watchIncident').onclick=()=>openAlarms(selected5);
$('watchTwin').onclick=()=>locate5(selected5);
$('allBench').onclick=async()=>{
 await reload5();const list=channels.filter(c=>c.device.bench&&!c.running);
 if(!list.length)return toast('所有本机通道均已启动');
 $('batchList').replaceChildren(gridTable(['设备','只读范围','测点'],list.map(c=>[c.device.name,scope(c.device),c.device.points.length])));
 $('batchOK').onclick=async()=>{
   $('batch5').close();
   const done=await Promise.allSettled(list.map(c=>request('control',{channel:c.channel,generation:c.generation,action:'start',confirmed:true,profile:c.device}).then(r=>{if(!r.ok)throw Error()})));
   toast('已启动 '+done.filter(a=>a.status==='fulfilled').length+' / '+list.length+' 台');sync5()
 };
 $('batch5').showModal()
};
const dt5=t=>t?new Date(t).toLocaleString('zh-CN',{hour12:false}):'—';
const keyEvent=e=>e.channel+'/'+e.id;
const flow5=e=>e.closed?'已关闭':!e.ack?(e.restored?'已恢复 · 待确认':'待确认'):e.restored?'待关闭':'已确认 · 持续';
const incident=()=>records.find(e=>keyEvent(e)===focusEvent);
function events5(){
 records=boards.flatMap(b=>b.incidents.map(e=>({...e,channel:b.channel,name:b.name}))).sort((a,b)=>b.time-a.time);
 stats5('alarmStats',[['持续中',records.filter(e=>!e.restored).length,'q3'],['待确认',records.filter(e=>!e.ack).length,'q2'],['恢复待关闭',records.filter(e=>e.restored&&e.ack&&!e.closed).length],['已关闭',records.filter(e=>e.closed).length,'q0']]);
 const f=$('eventState').value,id=$('alarmDevice').value;
 const list=records.filter(e=>(id==='all'||+id===e.channel)&&(f==='all'||(f==='active'?!e.restored:f==='closed'?e.closed:!e.closed)));
 if(!list.some(e=>keyEvent(e)===focusEvent)){focusEvent=list.length?keyEvent(list[0]):'';$('alarmNote').value=''}
 const table=gridTable(['发生时间','设备','报警','处理状态'],list.map(e=>[stamp(e.time),action(e.name,()=>{focusEvent=keyEvent(e);$('alarmNote').value='';events5()},'link'),make('b',e.kind,e.restored?'':'q3'),flow5(e)]));
 list.forEach((e,i)=>table.tBodies[0].rows[i].classList.toggle('sel5',keyEvent(e)===focusEvent));
 $('alarmRows').replaceChildren(list.length?table:make('p','没有符合条件的事件。可在设备联调页选择测试断线，或设置测点上限。','hint5'));
 const e=incident(),detail=$('alarmDetail');
 $('alarmProcess').hidden=!e;$('alarmLocate').disabled=!e;
 if(!e){detail.replaceChildren(make('p','选择一条事件查看首次异常快照。'));return}
 detail.replaceChildren(make('h3',e.name+' · '+e.kind),make('p',e.detail,'hint5'));
 for(const [k,t] of [['首次触发',e.time],['确认',e.ack],['恢复',e.restored],['关闭',e.closed]]){
   const r=make('div',null,'row');r.append(make('span',k),make('small',dt5(t)));detail.append(r)
 }
 if(e.owner)detail.append(make('p','确认人　'+e.owner));
 if(e.note)detail.append(make('p','处置记录　'+e.note));
 if(e.sample){
   detail.append(make('h3','触发快照 · 第 '+e.sample.seq+' 帧'));
   const x=channels[e.channel].device;
   detail.append(gridTable(['测点','触发时读数'],x.points.slice(0,8).map((p,i)=>[p.name,number5(e.kind==='通信中断'?null:e.sample.values[i],p)])))
 }
 $('ackEvent').disabled=!!e.ack;$('closeEvent').disabled=!!e.closed||!e.restored||!e.ack;
 $('alarmNote').hidden=!!e.closed;$('alarmNote').placeholder=e.ack?'关闭前填写处置记录':'确认人（可选）';
}
$('eventState').onchange=$('alarmDevice').onchange=events5;
async function changeEvent(cmd){
 const e=incident();if(!e)return;
 try{await request('alarm',{channel:e.channel,id:e.id,action:cmd,note:$('alarmNote').value.trim()});$('alarmNote').value='';sync5()}
 catch(err){toast(err.message)}
}
$('ackEvent').onclick=()=>changeEvent('ack');$('closeEvent').onclick=()=>changeEvent('close');
$('saveEvents').onclick=()=>save5('events.json',records);
$('eventLive').onclick=()=>selectChannel(incident().channel,false);
$('alarmLocate').onclick=()=>locate5(incident().channel,incident());
function setRule(){
 const id=+$('ruleDevice').value,rule=boards[id]?.rule;
 options5($('rulePoint'),channels[id].device.points.map((p,i)=>[p.name+' / '+p.unit,i]),rule?.point??0);
 $('ruleHigh').value=rule?.high??'';$('ruleClear').value=rule?.clear??'';write('ruleIssue','');
 $('dropRule').disabled=!rule
}

$('ruleDevice').onchange=setRule;
for(const [id,remove] of [['keepRule',false],['dropRule',true]])$(id).onclick=async()=>{
 try{
   await request('alarm',{channel:+$('ruleDevice').value,point:+$('rulePoint').value,action:'rule',remove,high:$('ruleHigh').valueAsNumber,clear:$('ruleClear').valueAsNumber});
   write('ruleIssue','');toast(remove?'已移除上限':'规则已保存');ruleInitial7=true;sync5()
 }catch(err){write('ruleIssue',err.message)}
};
function scene5(){
 if(scene||rendering)return;rendering=true;
 const fail=()=>{
   $('sceneControls').hidden=true;$('model').innerHTML=['drive','robot','vision'].map(k=>equipment(k)).join('');
   $('model').className='simple5';write('sceneTip','当前环境未启用 WebGL，显示工位示意图。');$('tags').hidden=true;$('focusTwin').disabled=true
 };
 sceneLib().then(()=>{
   try{scene=buildScene(i=>{target5=i;twin5()});write('sceneTip','拖动旋转 · 滚轮缩放　|　机械臂动作示意，非现场姿态');twin5()}
   catch(e){console.warn(e);fail()}
 }).catch(fail)
}
function cleanTime(){clearInterval(play5);play5=null;moment5=null;frozen5=null;eventFrame=null;write('playTwin','回放')}
let awaiting5=null;
function locate5(id,e){
 cleanTime();let idx=stages.indexOf(id);
 if(idx===-1){awaiting5={id,e};go("mapping");return}
 target5=idx;
 if(e){eventFrame=e;moment5=e.time}
 go(e?'replay':'twin')
}
function editBindings(id){
 $('binds').replaceChildren(...stationNames.map((n,i)=>{
   const l=make('label',n),el=make('select');options5(el,[['未绑定',-1],...channels.map(c=>[c.device.name,c.channel])],id!=null&&i===target5?id:stages[i]);l.append(el);return l
 }));

}

$('bindOK').onclick=()=>{
 const next=all('#binds select').map(el=>+el.value);
 if(new Set(next.filter(n=>n>=0)).size!==next.filter(n=>n>=0).length)return toast('请选择不同的设备');
 stages=next;
 try{localStorage.setItem(key5(),JSON.stringify(stages.map(n=>channels[n]?.device.name??null)))}catch{}
 cleanTime();
 if(awaiting5&&stages.includes(awaiting5.id)){const {id,e}=awaiting5;awaiting5=null;locate5(id,e)}else go('twin')
};
function stageData(i){
 const id=stages[i],c=channels[id],b=(frozen5||boards)[id];
 if(!c||!b)return {state:'idle',label:'未绑定'};
 const x=c.device;
 let row=sample5(b),label=status[b.state],alert=!!b.alerts,bad=['offline','stale'].includes(b.state);
 if(moment5!=null){
   const ev=eventFrame?.channel===id?eventFrame:null;
   row=ev?ev.sample:b.history?.findLast(s=>s.time<=moment5);
   if(ev?.kind==='通信中断'||(!ev&&row&&moment5-row.time>x.period_ms*2+1400))row=null;
   bad=!row||row.values.every(v=>v==null);alert=!!ev||!!row?.values.some(v=>v==null);
   label=ev?ev.kind:bad?'无有效样本':alert?'部分无效':'历史采样'
 }
 const run=x.points.findIndex(p=>p.name==='运行状态');
 const stopped=run>=0&&row?.values[run]===0;
 if(stopped)label+=' · 停机';
 const state=bad?'fault':!row?'idle':alert?'warning':stopped?'idle':'run';
 return {id,x,b,row,label,state,alert,showFinish:i===2}
}
function twin5(){
 if(active!=='twin'||!boards.length)return;

 if(!frozen5)history5=[...new Set(stages.flatMap(id=>boards[id]?.history?.map(r=>r.time)||[]))].sort((a,b)=>a-b);
 if(page7==='replay'&&moment5==null&&history5.length)moment5=history5[0];
 const data=stages.map((_,i)=>stageData(i));
 $('scrub').max=Math.max(0,history5.length-1);
 $('playTwin').disabled=$('scrub').disabled=!history5.length;
 $('scrub').value=moment5==null?history5.length-1:Math.max(0,history5.findLastIndex(t=>t<=moment5));
 write('timeTwin',moment5==null?(page7==='replay'?'暂无历史采样':'实时 · '+stamp(Date.now())):(eventFrame?'事件 · ':'回放 · ')+stamp(moment5));
 if(!frozen5&&moment5!=null)frozen5=boards;
 for(const [i,s] of data.entries()){
   const name=stationNames[i];
   for(const root of ['stationBar','tags']){
      const btn=$(root).children[i];btn.className='stage5 '+s.state+(target5===i?' selected5':'');
      btn.replaceChildren(make('b',name),make('small',root==='tags'?s.label:(s.x?.name||'未绑定')+' · '+s.label));
   }
 }
 scene?.update(data,moment5==null);
 const s=data[target5];
 write('stageName',stationNames[target5]);$('stageText').replaceChildren(make('h3',s.x?.name||'未绑定设备'),make('p',s.label+'　'+(s.row?'第 '+s.row.seq+' 帧':'')));
 if(s.x)pointList('stagePoints',s.x,s.row?.values);else $('stagePoints').replaceChildren();
 write('stageHint',moment5!=null?'当前显示历史快照，记录间断处不补值。':!s.x?'请绑定当前工位的数据源。':s.b.pending?'有 '+s.b.pending+' 条未关闭事件。':'当前信号来自设备采集，工位布置与动作仅作示意。');
 for(const id of ['stageWatch','stageEvents','stageDevice'])$(id).disabled=!s.x;
}
for(const root of ['tags','stationBar'])$(root).replaceChildren(...stationNames.map((n,i)=>action(n,()=>{target5=i;twin5()})));
$('focusTwin').onclick=()=>scene?.reset(target5);
$('stageWatch').onclick=()=>{selected5=stages[target5];signal5=0;go('watch')};
$('stageEvents').onclick=()=>openAlarms(stages[target5]);
$('stageDevice').onclick=()=>selectChannel(stages[target5],false);
$('twinLive').onclick=()=>go('twin');
$('scrub').oninput=e=>{cleanTime();moment5=history5[+e.target.value];twin5()};
$('playTwin').onclick=()=>{
 if(play5){clearInterval(play5);play5=null;write('playTwin','回放');return}
 eventFrame=null;let i=moment5==null?0:+$('scrub').value;if(i>=history5.length-1)i=0;
 write('playTwin','暂停');
 play5=setInterval(()=>{
    moment5=history5[i++];twin5();
    if(i>=history5.length){clearInterval(play5);play5=null;write('playTwin','回放')}
 },320)
};
async function sync5(){
 const view=active;if(!ops.includes(view)||finished)return;
 const token=++task5;
 try{
   if(!channels.length)await reload5();
   const data=await request('plant',{review:page7==='quality',history:view==='twin'?stages:page7==='watch'||page7==='trend'?[selected5]:[],incidents:view==='alarms'});
   const storage=page7==='storage'?await request('storage',{}):null;
   if(active!==view||token!==task5)return;
   if(data.rows.length!==channels.length){await reload5();return sync5()}
   boards=data.rows;
   boards.forEach(b=>Object.assign(channels[b.channel],{generation:b.generation,running:b.running,state:b.state}));
   $('plantLost').hidden=true;
   write('origin',channels[0].device.bench?'本机模拟产线':'现场配置');
   if(view==='watch')view5(storage);else if(page7==='rules'){rules7();if(ruleInitial7){setRule();ruleInitial7=false}}else if(view==='alarms')events5();else if(page7!=='mapping'){twin5();scene5()}
 }catch(e){if(token===task5&&active===view){console.error(e);$('plantLost').hidden=false;scene?.update([],false)}}
}
setInterval(()=>{if(!document.hidden)sync5()},1000);

function quality8(){
 const table=gridTable(['设备','当前通信','采样记录','异常帧','恢复次数','末帧时间','读取 P95'],boards.map(b=>{
   const {frames,issues,recoveries,timed,p95Us}=b.review;
   const fmtUs=n=>n==null?'—':n===0?'<1 μs':n<1000?n+' μs':(n/1000).toFixed(2)+' ms';
   const p95=make('span',fmtUs(p95Us));
   p95.title='完整帧 '+timed+' 次 · 95% 的读取耗时不超过此值（显示值经舍入）';
   const bar=make('div',null,'qualityStrip');
   frames.forEach((r,i)=>{
     const cell=make('i',null,r.gap||r.skew?'gap':r.state);
     cell.style.gridColumn=61-frames.length+i;
     cell.title=stamp(r.received)+' · 第 '+r.seq+' 帧 · '+({partial:'部分无效',empty:'全无效',full:'完整'}[r.state])+(r.gap?' · 间隔异常':'')+(r.skew?' · 时钟偏差':'')+' · 读取 '+fmtUs(r.us);
     bar.append(cell)
   });
   const name=action(b.name,()=>{selected5=b.channel;signal5=0;go('trend')},'link');
   return [name,label5(b),bar,frames.length?make('b',String(issues),issues?'q3':'q0'):'—',frames.length?recoveries:'—',frames.length?stamp(frames.at(-1).received):'—',p95]
 }));
 $('qualityRows').replaceChildren(table);
 const report={bench:channels[0].device.bench,window:60,rows:boards.map(({name,generation,state,review})=>({name,generation,state,...review}))};
 $('saveQuality').onclick=()=>save5('OrangeBee-quality.json',report)
}

const size9=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(2)+' MiB';
const ratio9=(a,b)=>b?(a/b).toFixed(2)+'×':'—';
const num9=n=>n.toLocaleString('zh-CN');
let lastBlocks9='',busy9=false;
const checked9=new Map();
async function verify9(first){
 try{
   const a=await request('verify-block',{first},6500);
   if(!a.match)throw Error('未能核对接收端数据');
   checked9.set(first,a.sha256);if(checked9.size>24)checked9.delete(checked9.keys().next().value);
   lastBlocks9='';sync5();toast('已从接收端读回，压缩数据逐字节一致')
 }catch(e){toast(e.message)}
}
async function export9(first){
 try{save5('OrangeBee-'+first+'.json',await request('export-block',{first},6000))}
 catch(e){toast(e.message)}
}
$('seal9').onclick=async()=>{
 if(busy9)return;
 busy9=true;$('seal9').disabled=true;
 try{
   const result=await request('flush',{},6000);
   if(!result.ok)throw Error('未启用归档');
   toast('已封存本机数据，等待接收端确认')
 }catch(e){toast(e.message)}
 finally{busy9=false;sync5()}
};
function storage9(v){
 $('storageNone9').hidden=!!v.enabled;$('storageOn9').hidden=!v.enabled;
 if(!v.enabled){$('watchStats').replaceChildren();return}
 const c=v.cursor,bytes=c.stored+c.journal,percent=bytes*100/v.limit;
 const loss=v.missed>0||v.writeIssue;
 stats5('watchStats',[['本机保留记录',num9(c.last-c.expired)],['已封块压缩比',ratio9(c.raw,c.stored)],['等待上传',num9(c.pending)+' 块',c.pending?'q2':''],['云端确认至',c.ack?'#'+num9(c.ack):'—','q0']]);
 write('edgeName9',c.edge);write('disk9',size9(bytes)+' / '+size9(v.limit));
 $('used9').style.width=Math.min(100,percent)+'%';
 $('used9').style.background=percent>=80?'#bb4b24':'#2a7b6c';
 write('keep9','确认后保留 '+v.retentionHours+' 小时 · 未确认块保留至补传');
 write('size9',size9(c.raw)+' → '+size9(c.stored));
 write('saving9',c.stored?'已封块节省 '+((1-c.stored/c.raw)*100).toFixed(1)+'%':'等待第一块数据');
 write('pending9','待封存 '+num9(c.last-c.sealed)+' 条 · 每 '+v.seconds+' 秒或 256 KiB 封块');
 write('codec9','zlib / '+v.level+' 级 · 无损');
 write('recv9','127.0.0.1:'+v.port);
 write('sync9',v.syncIssue?'等待重试':c.pending?'上传中':c.ack?'已封块均获确认':'等待数据');
 write('last9','本机序号 #'+num9(c.last)+' · 本次重试 '+num9(v.retries)+' 次');
 $('seal9').disabled=busy9||c.last===c.sealed;
 const messages=[loss?'本次进程未归档 '+v.missed+' 条。'+v.writeIssue:'',percent>=80?'归档负载超过配额的 80%，请检查同步状态和存储配额。':'',v.syncIssue].filter(Boolean);
 $('notice9').hidden=!messages.length;write('notice9',messages.join('　'));
 const key=JSON.stringify(v.blocks);
 if(key===lastBlocks9)return;
 lastBlocks9=key;
 const list=v.blocks.map(b=>{
   const button=action(checked9.get(b.first)===b.sha256?'核对一致 ✓':'云端核对',()=>verify9(b.first),'link');
   button.disabled=!b.confirmed;
   const act=make('div',null,'actions');
   act.append(action('导出',()=>export9(b.first),'link'),button);
   const time=make('span',stamp(b.created));time.title=dt5(b.created);
   const state=make('span',b.confirmed?'已确认':'待上传',b.confirmed?'q0':'q2');state.title=b.confirmed?dt5(b.confirmed):'尚未获得接收端落库确认';
   return [time,b.first+' – '+b.last,b.last-b.first+1,size9(b.raw),size9(b.bytes),ratio9(b.raw,b.bytes),(b.compress_us/1000).toFixed(2)+' ms',state,act]
 });
 $('blocks9').replaceChildren(list.length?gridTable(['封块时间','记录序号','条数','原始','压缩后','压缩比','压缩耗时','接收状态','操作'],list):make('p','启动本机产线后，首批数据会先写入日志。可点击「立即封块」提前上传。','hint5'))
}
