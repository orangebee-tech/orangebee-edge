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
let efBackend={},boards=[],selected5=0,signal5=0,target5=0,focusEvent='',records=[],task5=0,stages=[],scene=null,rendering=false;
let moment5=null,play5=null,history5=[],frozen5=null,eventFrame=null;
const stationNames=['01　前段','02　总拼','03　终检'];
const ops=['watch','alarms','twin'];
const good5=b=>['online','partial'].includes(b?.state)&&b.latest?.epoch===b.generation;
const sample5=b=>good5(b)?b.latest:null;
const current5=(b,i)=>sample5(b)?.values[i]??null;
const number5=(v,p)=>v==null?'—':p.type==='bool'?(p.name==='运行状态'?(v?'运行':'停止'):(v?'是':'否')):Number(v.toPrecision(6))+(p.unit==='-'?'':' '+p.unit);
const label5=b=>make('span',status[b.state],'dot '+(colors[b.state]||''));
const options5=(el,arr,value)=>{el.replaceChildren(...arr.map(([name,v])=>new Option(name,v)));el.value=String(value);if(el.selectedIndex<0)el.selectedIndex=0};
const groupRef5=d=>d?.group_id?JSON.stringify([d.asset_id,d.group_id]):d?.name;
const key5=()=>channels[0]?.device.project_id?'ob/stages/v2/'+channels[0].device.project_id:'ob/stages/'+JSON.stringify(channels.slice(0,12).map(c=>[c.device.name,c.device.bench?'bench':c.device.endpoint]));
async function reload5(){
 const cat=await request('catalog',{},12000);channels=cat.rows;efBackend={session:cat.session,digest:cat.digest,demo:cat.demo};model6=cat.model;if(!channels.length)return;
 if(!stages.length){
   let saved;try{saved=JSON.parse(localStorage.getItem(key5()))}catch{}
   stages=[1,0,10].map((n,i)=>{
      const match=channels.findIndex(c=>groupRef5(c.device)===saved?.[i]);return saved?.[i]===null?-1:match>=0?match:channels[0].device.bench?n:-1
   })
 }
 const choices=channels.map(c=>[c.device.name,c.channel]);
 options5($('alarmDevice'),[[channels[0].device.group_id?'全部采集组':'全部设备','all'],...choices],$('alarmDevice').value||'all');
 options5($('ruleDevice'),choices,selected5);
 $('allBench').hidden=true;
 write('libTitle',channels[0].device.bench?'快速接入':'现场设备');
 write('catalogNote',channels[0].device.bench?'本机测试台　·　各设备独立采集。未连接现场设备。':'已加载固定读取范围。切换设备不会停止其他通道。');
 showChannels()
}
function stats5(el,defs){
 $(el).replaceChildren(...defs.map(([k,v,c])=>{const a=make('div');a.append(make('small',k),make('b',v,el==='alarmStats'&&v===0?'':c));return a}))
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
function view5(){
 const count=boards.filter(b=>b.running).length,b=boards[selected5],x=channels[selected5].device;
 $('allBench').disabled=count===boards.length;write('allBench',count===boards.length?'本机产线已启动':'启动本机产线');
 write('watchTick','最后同步　'+stamp(Date.now()));
 if(page7==='production')return productionView();
 const assets=efUnits(boards);
 write('efWatchGroup',x.group_id?'采集组状态':'设备状态');
 $('watchFilter').options[0].textContent=x.group_id?'全部采集组':'全部设备';
 stats5('watchStats',[['采集设备',assets.active+' / '+assets.total],['全部组正常',assets.good,'q0'],['有效测点',boards.reduce((n,r)=>n+(sample5(r)?.values.filter(Number.isFinite).length||0),0)],['持续报警',boards.reduce((n,r)=>n+r.alerts,0),'q3']]);
 if(page7==='quality')return quality8();
 if(page7==='signals')return list7();
 const filter=$('watchFilter').value;
 const list=boards.filter(r=>filter==='all'||(filter==='on'?r.running:r.alerts>0));
 const data=gridTable([x.group_id?'设备 / 采集组':'设备','通信','首个测点','读数','报警'],list.map(r=>{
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
 write('watchHint',!b.running?'当前没有新的读数。':!good5(b)?'当前无有效响应，已隐藏实时值。曲线仅保留历史采样。':(b.alerts?'有 '+b.alerts+' 条持续报警。':'所有测点有效。')+'　更新于 '+stamp(b.latest.time))
}
$('traceSelect').onchange=e=>{signal5=+e.target.value;view5()};
$('watchFilter').onchange=view5;
$('watchLive').onclick=()=>obOpenPoints(channels[selected5]?.device.asset_id||'ch-'+selected5);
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
const flow5=e=>e.closed?'已关闭':e.retired?(e.ack?'原映射待复核':'映射已变 · 待接手'):!e.ack?(e.restored?'已恢复 · 待接手':'待接手'):e.restored?'待关闭':'已接手 · 持续';
const incident=()=>records.find(e=>keyEvent(e)===focusEvent);
function empty11(name,detail,verified=false){
 const box=make('div',null,'allClear11'+(verified?' good11':''));
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('viewBox','0 0 40 40');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.7');svg.setAttribute('fill','none');svg.setAttribute('aria-hidden','true');
 svg.innerHTML=verified?'<circle cx="20" cy="20" r="17"/><path d="m11 20 6 6 12-13"/>':'<rect x="6" y="4" width="28" height="32" rx="3"/><path d="M12 13h16M12 20h16M12 27h9"/>';
 box.append(svg,make('b',name),make('small',detail));return box
}
function clearState11(){
 const {active,good:normal,total}=efUnits(boards);
 return empty11(active?'暂无未结报警':'暂无实时状态',active?normal===total?'全部 '+normal+' 台设备读数正常。':normal+' / '+total+' 台读数正常，其余设备状态需单独核实。':'尚未收到运行信号，暂时无法判断是否存在报警。',normal>0&&normal===total)
}
function events5(){
 records=boards.flatMap(b=>b.incidents.map(e=>({...e,channel:b.channel,name:b.name}))).sort((a,b)=>b.time-a.time);
 stats5('alarmStats',[['持续中',records.filter(e=>!e.restored&&!e.retired).length,'q3'],['待接手',records.filter(e=>!e.ack).length,'q2'],['恢复待关闭',records.filter(e=>e.restored&&e.ack&&!e.closed).length],['已关闭',records.filter(e=>e.closed).length,'q0']]);
 const f=$('eventState').value,id=$('alarmDevice').value;
 const list=records.filter(e=>(id==='all'||+id===e.channel)&&(f==='all'||(f==='active'?!e.restored&&!e.retired:f==='closed'?e.closed:!e.closed)));
 if(!list.some(e=>keyEvent(e)===focusEvent)){focusEvent=list.length?keyEvent(list[0]):'';$('alarmNote').value=''}
 const table=gridTable(['发生时间','设备','报警','处理状态'],list.map(e=>[stamp(e.time),action(e.name,()=>{focusEvent=keyEvent(e);$('alarmNote').value='';events5()},'link'),make('b',e.kind,e.restored?'':'q3'),flow5(e)]));
 list.forEach((e,i)=>table.tBodies[0].rows[i].classList.toggle('sel5',keyEvent(e)===focusEvent));
 $('alarmRows').replaceChildren(list.length?table:id==='all'&&f==='open'?clearState11():empty11('没有匹配的事件','可切换设备或处理状态，查看其他记录。'));
 const e=incident(),detail=$('alarmDetail');
 $('alarmProcess').hidden=!e;$('alarmLocate').disabled=!e||!!e?.mapping_changed;
 $('mappingCheck').hidden=!e?.retired||!!e?.closed;
 if($('mappingCheck').dataset.event!==focusEvent){$('mappingConfirmed').checked=false;$('mappingCheck').dataset.event=focusEvent}
 if(!e){
  const title=make('h3','报警核查'),steps=make('div',null,'check11');
  const configured=boards.filter(r=>r.rule).length;
  for(const [label,value] of [['采集设备',efUnits(boards).active+' / '+efUnits(boards).total+' 台'],['设有上限规则',configured+' 组'],['通信恢复条件','连续 3 次读数有效']]){
    const row=make('div',null,'row');row.append(make('span',label),make('b',value));steps.append(row)
  }
  detail.replaceChildren(title,steps,action('核对报警规则',()=>go('rules'),'link'));return
 }
 detail.replaceChildren(make('h3',e.name+' · '+e.kind),make('p',e.detail,'hint5'));
 if(e.origin){
   const origin=make('details',null,'obOrigin');
   origin.append(make('summary','查看报警来源'),make('small','工程 V'+e.origin.revision+' · '+e.origin.asset+' / '+e.origin.group+' · '+e.origin.source));
   detail.append(origin)
 }
 if(e.mapping_changed)detail.append(make('p',e.retired?'来源已经变更，无法用新值证明原事件恢复。请独立复核再关闭。':'本次显示事件发生时的点表和单位。','warn10'));
 for(const [k,t] of [['首次触发',e.time],['确认',e.ack],['恢复',e.restored],['关闭',e.closed]]){
   const r=make('div',null,'row');r.append(make('span',k),make('small',dt5(t)));detail.append(r)
 }
 if(e.owner)detail.append(make('p','接手人　'+e.owner));
 const source=boards[e.channel];
 const trendPoint=obEventPoint(e,channels[e.channel]?.device);
 $('eventLive').hidden=!source||trendPoint===null;
 if(trendPoint!==null)$('eventLive').textContent=e.kind==='通信中断'?'查看事发时段趋势':'查看触发测点趋势';
 if(source&&!e.retired&&!e.restored&&e.kind!=='超过上限')detail.append(make('p',source.verifiedFrames?'已连续收到 '+source.verifiedFrames+' 次有效读数，满 3 次后确认恢复。':'等待设备连续返回 3 次有效读数。','verify10'));
 if(e.restored&&!e.closed&&source?.state!=='online')detail.append(make('p','这台设备的读数尚未完全恢复，暂不能关闭。','verify10'));
 if(e.note)detail.append(make('p','处置记录　'+e.note));
 if(e.sample){
   detail.append(make('h3','触发快照 · 第 '+e.sample.seq+' 帧'));
   const x=channels[e.channel]?.device;
   detail.append(gridTable(['测点','触发时读数'],(e.origin?.tags||x?.points||[]).map((p,i)=>[p.name,number5(e.kind==='通信中断'?null:e.sample.values[i],p)])))
 }
 if(window.obAccount){$('ackEvent').textContent='由 '+window.obAccount.id+' 接手';$('alarmNote').placeholder='填写关闭时的处置记录'}
 $('ackEvent').disabled=!!e.ack;$('closeEvent').disabled=!!e.closed||(!e.restored&&!e.retired)||!e.ack||source?.state!=='online';
 $('alarmNote').hidden=!!e.closed;$('alarmNote').placeholder=e.ack?'关闭前填写处置记录':'请填写接手人';
}
$('eventState').onchange=$('alarmDevice').onchange=events5;
async function changeEvent(cmd){
 const e=incident();if(!e)return;
 if(e.retired&&cmd==='close'&&!$('mappingConfirmed').checked){toast('请对照变更前的点表，并勾选复核确认');return}
 try{const result=await request('alarm',{channel:e.channel,id:e.id,action:cmd,mapping_reviewed:!!e.retired&&$('mappingConfirmed').checked,note:cmd==='ack'&&window.obAccount?window.obAccount.id:$('alarmNote').value.trim()});if(result.saveIssue)toast('操作已记录在内存，写盘失败，正在重试');$('alarmNote').value='';sync5()}
 catch(err){toast(err.message)}
}
$('ackEvent').onclick=()=>changeEvent('ack');$('closeEvent').onclick=()=>changeEvent('close');
$('saveEvents').onclick=()=>save5('events.json',records);
$('eventLive').onclick=()=>{
 const e=incident();if(!e||e.retired||e.mapping_changed||!channels[e.channel])return;
 const point=obEventPoint(e,channels[e.channel].device);
 if(point!==null)obOpenTrend(e.channel,point,e.time)
};
$('alarmLocate').onclick=()=>locate5(incident().channel,incident());
function setRule(){
 clearTrial10();
 const id=+$('ruleDevice').value,rule=boards[id]?.rule;
 options5($('rulePoint'),channels[id].device.points.map((p,i)=>[p.name+' / '+p.unit,i]),rule?.point??0);
 $('ruleHigh').value=rule?.high??'';$('ruleClear').value=rule?.clear??'';write('ruleIssue','');
 write('suspendedRule',boards[id]?.suspendedRule?.reason||'');
 $('dropRule').disabled=!rule&&!boards[id]?.suspendedRule
}

$('ruleDevice').onchange=setRule;
let trialVersion10=0;
function clearTrial10(){
 trialVersion10++;$('trial10').hidden=true;write('ruleIssue','')
}
for(const id of ['rulePoint','ruleHigh','ruleClear'])$(id).oninput=clearTrial10;
$('tryRule10').onclick=async()=>{
 clearTrial10();
 const version=trialVersion10;
 try{
  const r=await request('alarm-preview',{channel:+$('ruleDevice').value,point:+$('rulePoint').value,high:$('ruleHigh').valueAsNumber,clear:$('ruleClear').valueAsNumber});
  if(version!==trialVersion10)return;
  const box=$('trial10'),p=r.proposal;
  const rows=[['拟用规则',p],['现行规则',r.applied]].filter(x=>x[1]).map(([name,v])=>[name,v.raised,v.cleared,v.invalid]);
  box.replaceChildren(make('h3','同窗试算 · '+r.count+' 帧'),gridTable(['规则','触发','恢复','无效'],rows),
   make('p','截至第 '+r.seq+' 帧，窗口初始按未触发计算。无效值保持原状态。'+(p.first?'拟用规则首次触发于 '+stamp(p.first)+'。':'')+(r.applied?'':'该点暂无现行规则。')+'未修改现场规则或事件。'));
  box.hidden=false
 }catch(e){if(version===trialVersion10)write('ruleIssue',e.message)}
};
for(const [id,remove] of [['keepRule',false],['dropRule',true]])$(id).onclick=async()=>{
 try{
   const result=await request('alarm',{channel:+$('ruleDevice').value,point:+$('rulePoint').value,action:'rule',remove,high:$('ruleHigh').valueAsNumber,clear:$('ruleClear').valueAsNumber});
   write('ruleIssue','');toast(result.saveIssue?'写盘失败，正在重试':remove?'已移除上限':'规则已生效');ruleInitial7=true;sync5()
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
// Binding drafts stay in memory. Never reapply indices to a different project,
// service session or channel list. Commit only after the local save succeeds.
let bindingDraft=null;
function bindingKey(){
 return JSON.stringify([key5(),efBackend.session,efBackend.digest,channels.map(c=>groupRef5(c.device)),stages])
}
function bindingState(values,original){
 const connected=values.filter(n=>n>=0);
 const conflicts=values.map(n=>n>=0&&connected.indexOf(n)!==connected.lastIndexOf(n));
 return {
   changed:values.some((v,i)=>v!==original[i]),
   count:new Set(connected).size,
   conflicts
 }
}
function readBindings(){
 const controls=all('#binds select'),values=controls.map(el=>+el.value);
 const state=bindingState(values,stages);
 bindingDraft=state.changed?{key:bindingKey(),values}:null;
 const repeated=state.conflicts.some(Boolean);
 controls.forEach((el,i)=>{
   const card=el.closest('.binding-cell'),c=channels[values[i]];
   const conflict=state.conflicts[i],changed=values[i]!==stages[i];
   el.setAttribute('aria-invalid',String(conflict));
   if(conflict)el.setAttribute('aria-errormessage','bindingError');
   else el.removeAttribute('aria-errormessage');
   card.dataset.state=conflict?'error':changed?'edited':c?'bound':'empty';
   card.querySelector('.binding-state').textContent=conflict?'重复选择':changed?'待保存':c?'已绑定':'未绑定';
   const n=c?.device.points?.length;
   card.querySelector('.binding-detail').textContent=c&&Number.isInteger(n)?n+' 个测点':'';
 });
 write('bindingCount','已选 '+state.count+' / '+controls.length);
 const names=stationNames.filter((_,i)=>state.conflicts[i]).map(n=>n.slice(3)).join('、');
 write('bindingError',repeated?names+'选择了相同的信号组，请重新选择。':'');
 $('bindingError').hidden=!repeated;
 $('bindingNote').hidden=repeated;
 write('bindingNote',state.changed?'尚未保存。刷新页面会丢失更改。':'各产线的工位绑定保存在此浏览器中。');
 $('resetBinds').disabled=!state.changed;
 $('bindOK').disabled=repeated;
 return repeated?null:values
}
function editBindings(id){
 const values=bindingDraft?.key===bindingKey()?bindingDraft.values:stages;
 const choices=[['未绑定',-1],...channels.map(c=>[c.device.name,c.channel])];
 $('binds').replaceChildren(...stationNames.map((name,i)=>{
   const cell=make('article',null,'binding-cell'),top=make('div',null,'binding-head');
   const label=make('label',null,'binding-label'),el=make('select');
   label.htmlFor=el.id='binding-'+i;
   el.setAttribute('aria-label',name);
   const number=make('span',name.slice(0,2));
   label.append(number,make('strong',name.slice(3)));
   top.append(label,make('span',null,'binding-state'));
   const figure=make('div',null,'binding-art');
   figure.append($('binding-art-'+i).content.cloneNode(true));
   const data=make('div',null,'binding-pick'),caption=make('div',null,'binding-caption');
   const detail=make('span',null,'binding-detail');detail.id='binding-detail-'+i;
   el.setAttribute('aria-describedby',detail.id);
   caption.append(make('span','信号组'),detail);
   options5(el,choices,id!=null&&i===target5?id:values[i]);
   el.onchange=readBindings;
   data.append(caption,el);cell.append(top,figure,data);return cell
 }));
 readBindings()
}
$('resetBinds').onclick=()=>{
 all('#binds select').forEach((el,i)=>el.value=String(stages[i]));
 readBindings();
 $('binds').querySelector('select')?.focus({preventScroll:true})
};
$('bindOK').onclick=()=>{
 const next=readBindings();
 if(!next||next.length!==stationNames.length)return;
 try{
   localStorage.setItem(key5(),JSON.stringify(next.map(n=>groupRef5(channels[n]?.device)??null)))
 }catch{
   write('bindingError','当前浏览器无法保存映射。请允许本地存储后重试。');
   $('bindingError').hidden=false;$('bindingNote').hidden=true;return
 }
 stages=next;bindingDraft=null;cleanTime();
 if(awaiting5&&stages.includes(awaiting5.id)){const {id,e}=awaiting5;awaiting5=null;locate5(id,e)}else go('twin');
 toast('工位映射已保存到此浏览器')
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
      btn.replaceChildren(make('b',name),make('small',root==='tags'||!s.x?s.label:s.x.name+' · '+s.label));
   }
 }
 scene?.update(data,moment5==null);
 const s=data[target5];
 write('stageName',stationNames[target5]);$('stageText').replaceChildren(make('h3',s.x?.name||'暂无工位信号'),make('p',s.row?s.label+(s.row.running&&s.row.latest?.epoch===s.row.generation?'　更新于 '+stamp(s.row.latest.time):''):''));
 if(s.x)pointList('stagePoints',s.x,s.row?.values);else $('stagePoints').replaceChildren();
 write('stageHint',moment5!=null?'当前显示历史快照，记录间断处不补值。':!s.x?'关联运行信号后，可在这里查看数值、趋势和报警。':s.b.pending?'有 '+s.b.pending+' 条未关闭事件。':'工位数值来自运行信号，布局与机械动作仅作示意。');
 $('stageBindSignal').parentElement.hidden=!!s.x;
 $('stageActions').hidden=!s.x;
 for(const id of ['stageWatch','stageEvents','stageDevice'])$(id).disabled=!s.x;
}
for(const root of ['tags','stationBar'])$(root).replaceChildren(...stationNames.map((n,i)=>action(n,()=>{target5=i;twin5()})));
$('focusTwin').onclick=()=>scene?.reset(target5);
$('stageBindSignal').onclick=()=>go('mapping');
$('stageWatch').onclick=()=>{selected5=stages[target5];signal5=0;go('watch')};
$('stageEvents').onclick=()=>openAlarms(stages[target5]);
$('stageDevice').onclick=()=>obOpenTrend(stages[target5],0,moment5);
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
let polling5=0;
async function sync5(){
 const view=active;if(!ops.includes(view)||finished)return;
 const token=++task5;
 polling5=token;
 try{
   if(!channels.length)await reload5();
   const data=await request('plant',{production:page7==='production',review:page7==='quality',history:view==='twin'?stages:page7==='watch'||page7==='trend'?[selected5]:[],incidents:view==='alarms'});
   if(active!==view||token!==task5)return;
   if(efBackend.digest&&(data.digest!==efBackend.digest||data.session!==efBackend.session)){location.reload();return}
   if(data.rows.length!==channels.length){await reload5();return sync5()}
   boards=data.rows;
   boards.forEach(b=>Object.assign(channels[b.channel],{generation:b.generation,running:b.running,state:b.state}));
   $('plantLost').hidden=true;
   if(view==='alarms')alarmStorage10();
   write('origin',efBackend.demo||channels[0].device.bench?'本机模拟':'现场工作区');
   if(view==='watch')view5();else if(page7==='rules'){rules7();if(ruleInitial7){setRule();ruleInitial7=false}}else if(view==='alarms')events5();else if(page7!=='mapping'){twin5();scene5()}
 }catch(e){if(token===task5&&active===view){console.error(e);$('plantLost').hidden=false;scene?.update([],false)}}
 finally{if(polling5===token)polling5=0}
}
setInterval(()=>{if(!document.hidden&&!polling5)sync5()},1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&ops.includes(active))sync5()});

function runChanges8(rows){
 const host=$('runChanges8'),changed=rows.filter(b=>b.review.boundary);
 const hasFrames=rows.some(b=>b.review.frames.length);
 const note=make('p',changed.length
  ?'核对前后两帧的接收时间与操作记录。接收间隔不能推算设备停机时长。'
  :hasFrames?'当前窗口没有可核对的轮次切换。仅在上轮末帧和本轮首帧仍保留时显示。'
  :'暂无本轮采样。启动采集并收到数据后，在这里核对轮次变化。','hint5');
 const time=t=>dt5(t)+'.'+String(t%1000).padStart(3,'0');
 const endpoint=(s,side)=>{
   const x=make('div',null,'runFrame8');
   x.append(make('b','第 '+s.epoch+' 轮 · '+side+' #'+s.seq),make('span',time(s.received)));
   x.title=s.source==null?'设备源时间未知':'设备源时间 '+time(s.source);
   return x
 };
 const items=changed.sort((a,b)=>b.review.boundary.current.received-a.review.boundary.current.received).map(b=>{
   const {previous,current,clockReversed,intervalMs}=b.review.boundary;
   const row=make('div',null,'runChange8');
   const delta=clockReversed?'接收时钟倒退':intervalMs==null?'接收间隔未知':'接收间隔 '+intervalMs.toLocaleString('zh-CN')+' ms';
   row.append(make('b',b.name),endpoint(previous,'末帧'),make('span','→','runArrow8'),endpoint(current,'首帧'),make('b',delta,clockReversed?'q3':''));
   return row
 });
 host.replaceChildren(...items,note)
}
function quality8(){
 runChanges8(boards);
 const table=gridTable(['设备','当前通信','采样记录','异常帧','恢复次数','末帧时间','读取 P95'],boards.map(b=>{
   const {frames,issues,recoveries,timed,p95Us,lastGap}=b.review;
   const fmtUs=n=>n==null?'—':n===0?'<1 μs':n<1000?n+' μs':(n/1000).toFixed(2)+' ms';
   const p95=make('span',fmtUs(p95Us));
   p95.title='完整帧 '+timed+' 次 · 95% 的读取耗时不超过此值（显示值经舍入）';
   const bar=make('div',null,'qualityStrip');
   let lastNote='';
   frames.forEach((r,i)=>{
     const cell=make('i',null,r.gap||r.skew?'gap':r.state);
     let gapText=r.gap?' · 间隔异常':'';
     if(r.gap&&lastGap?.seq===r.seq&&lastGap.received===r.received){
       const causes=[];
       if(lastGap.missingCount>0)causes.push('跳过 '+lastGap.missingCount+' 个序号');
       if(lastGap.clockReversed)causes.push('接收时钟倒退');
       else if(lastGap.overLimit)causes.push('接收间隔 '+lastGap.intervalMs+' ms，超过 '+lastGap.limitMs+' ms');
       if(causes.length){
         gapText=' · '+causes.join(' · ');
         lastNote='最近间隔异常 · 第 '+r.seq+' 帧'+gapText
       }
     }
     cell.style.gridColumn=61-frames.length+i;
     cell.title='第 '+b.generation+' 轮 · '+stamp(r.received)+' · 第 '+r.seq+' 帧 · '+({partial:'部分无效',empty:'全无效',full:'完整'}[r.state])+gapText+(r.sourceReversed?' · 设备源时间倒退':r.skew?' · 时钟偏差':'')+' · 读取 '+fmtUs(r.us);
     bar.append(cell)
   });
   const name=action(b.name,()=>{selected5=b.channel;signal5=0;go('trend')},'link');
   let record=bar;
   if(lastNote){
     record=make('div');
     record.append(bar,make('small',lastNote,'qualityGap8'))
   }
   return [name,label5(b),record,frames.length?make('b',String(issues),issues?'q3':'q0'):'—',frames.length?recoveries:'—',frames.length?stamp(frames.at(-1).received):'—',p95]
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
   lastBlocks9='';if(page7==='storage')efPull(true);toast('已从接收端读回，压缩数据逐字节一致')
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
   toast(obArchiveStatus?.mode==='sync'?'已封存本机数据，等待接收端确认':'已封存到本机')
 }catch(e){toast(e.message)}
 finally{busy9=false;if(page7==='storage')efPull(true)}
};
function storage9(v){
 $('storageNone9').hidden=!!v.enabled;$('storageOn9').hidden=!v.enabled;
 if(!v.enabled){$('obStoreStats').replaceChildren();return}
 const c=v.cursor,bytes=c.stored+c.journal,percent=bytes*100/v.limit,local=v.mode==='local';
 const loss=v.missed>0||v.writeIssue;
 stats5('obStoreStats',[['本机保留记录',num9(c.last-c.expired)],['已封块压缩比',ratio9(c.raw,c.stored)],local?['已封存',num9(c.blocks)+' 块']:['等待上传',num9(c.pending)+' 块',c.pending?'q2':''],local?['本次未归档',num9(v.missed)+' 条',v.missed?'q3':'q0']:['云端确认至',c.ack?'#'+num9(c.ack):'—','q0']]);
 write('edgeName9',c.edge);write('disk9',size9(bytes)+' / '+size9(v.limit));
 $('used9').style.width=Math.min(100,percent)+'%';
 $('used9').style.background=percent>=80?'#bb4b24':'#2a7b6c';
 write('keep9',local?'封存后保留 '+v.retentionHours+' 小时 · 仅本机':'确认后保留 '+v.retentionHours+' 小时 · 未确认块保留至补传');
 write('size9',size9(c.raw)+' → '+size9(c.stored));
 write('saving9',c.stored?'已封块节省 '+((1-c.stored/c.raw)*100).toFixed(1)+'%':'等待第一块数据');
 write('pending9',v.encoding==='packed'?'按批在内存中压缩，再写入本机':'待封存 '+num9(c.last-c.sealed)+' 帧 · 最长 '+v.seconds+' 秒');
 write('codec9','zlib / '+v.level+' 级 · 无损');
 write('recv9',local?'本机留存':'127.0.0.1:'+v.port);
 write('cloudHint9',local?'没有建立云端连接':'按序补传 · 事务提交后确认');
 write('cloudExport9',local?'最多显示 12 块，支持本机解压导出':'最多显示 12 块，支持解压导出与云端读回比对');
 write('sync9',local?'未启用同步':v.syncIssue?'等待重试':c.pending?'上传中':c.ack?'已封块均获确认':'等待数据');
 write('last9','本机序号 #'+num9(c.last)+(local?'':' · 本次重试 '+num9(v.retries)+' 次'));
 $('seal9').disabled=busy9||c.last===c.sealed;
 const messages=[loss?'本次进程未归档 '+v.missed+' 条。'+v.writeIssue:'',percent>=80?'归档负载超过配额的 80%，请检查同步状态和存储配额。':'',v.syncIssue].filter(Boolean);
 $('notice9').hidden=!messages.length;write('notice9',messages.join('　'));
 const key=JSON.stringify(v.blocks);
 if(key===lastBlocks9)return;
 lastBlocks9=key;
 const list=v.blocks.map(b=>{
   const button=action(checked9.get(b.first)===b.sha256?'核对一致 ✓':'云端核对',()=>verify9(b.first),'link');
   button.hidden=local;button.disabled=local||!b.confirmed;
   const act=make('div',null,'actions');
   act.append(action('导出',()=>export9(b.first),'link'),button);
   const time=make('span',stamp(b.created));time.title=dt5(b.created);
   const state=make('span',local?'本机已存':b.confirmed?'已确认':'待上传',local||b.confirmed?'q0':'q2');state.title=local?'仅在本机留存':b.confirmed?dt5(b.confirmed):'尚未获得接收端落库确认';
   return [time,b.first+' – '+b.last,b.last-b.first+1,size9(b.raw),size9(b.bytes),ratio9(b.raw,b.bytes),(b.compress_us/1000).toFixed(2)+' ms',state,act]
 });
 $('blocks9').replaceChildren(list.length?gridTable(['封块时间','记录序号','条数','原始','压缩后','压缩比','压缩耗时','接收状态','操作'],list):make('p','暂无已封存的数据块。提交的日志记录也可直接查询。','hint5'))
}
