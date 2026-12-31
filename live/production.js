// Production tracking consumes counter deltas calculated by the Rust collector.
let line10=null;
const counterPoint10=p=>p.type!=='bool'&&!/计划|目标|不良|报废|缺陷|返工|不合格/.test(p.name)&&['件','台','个','套','pcs','PCS'].includes(p.unit.trim());
function paceChart10(s,period){
 const rows=s.trace,first=rows[0][0],last=Math.max(rows.at(-1)[0],s.seconds*1000);
 const span=Math.max(last-first,period*6),max=Math.max(s.plan,...rows.map(([,v])=>v??0),2);
 const x=t=>62+(t-first)*520/span,y=v=>144-120*v/max;
 const xEnd=x(last);
 const box=make('div',null,'pace10'),head=make('div',null,'row');
 head.append(make('b','累计下线'),make('small','━ 实际'),make('small','┄ 同期计划'));
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('viewBox','0 0 600 172');svg.setAttribute('role','img');
 svg.setAttribute('aria-label','累计下线与计划对比，最近 '+rows.length+' 个采集记录，断流处留空');
 let grid='',planned='',path='',dots='',prev;
 for(const v of [0,Math.floor(max/2),max]){
   grid+='<path d="M62 '+y(v)+'H582" stroke="#dddeda"/><text x="52" y="'+(y(v)+4)+'" text-anchor="end">'+num9(v)+'</text>'
 }
 const step=s.cycle*1000,base=Math.floor(first/step),end=Math.min(s.target,Math.floor(last/step));
 planned='M62 '+y(Math.min(s.target,base));
 if(end-base<=180){
   for(let n=base+1;n<=end;n++)planned+='H'+x(n*step)+'V'+y(n)
 }else planned+='L'+x(end*step)+' '+y(end);
 planned+='H'+xEnd;
 for(const [t,v] of rows){
   if(v==null){prev=null;continue}
   path+=prev!=null&&t-prev<=period*3+1400?'H'+x(t)+'V'+y(v):'M'+x(t)+' '+y(v);
   dots+='<circle cx="'+x(t)+'" cy="'+y(v)+'" r="2"/>';prev=t
 }
 svg.innerHTML=grid+'<path d="'+path+'" fill="none" stroke="#20766b" stroke-width="3"/><g fill="#20766b">'+dots+'</g><path d="'+planned+'" stroke="#b3511c" stroke-width="2" stroke-dasharray="7 4" fill="none"/><text x="62" y="165">'+stamp(s.start+first)+'</text><text x="582" y="165" text-anchor="end">'+stamp(s.start+first+span)+'</text>';
 box.append(head,svg,make('small','最近 '+rows.length+' 次记录 · 按计划启动后的经过时间绘制，断流处留空'));
 return box
}
function candidates10(){
 return boards.flatMap(b=>b.shift?[]:channels[b.channel].device.points.flatMap((p,i)=>{
  const current=current5(b,i);
  if(!counterPoint10(p)||(channels[b.channel].device.fingerprint&&p.semantic!=='counter'))return [];
  return [{b,p,i,current,ready:Number.isSafeInteger(current)&&current>=0}]
 }))
}
function alarmStorage10(){
 const errors=boards.filter(b=>b.alarmStore==='error'),stored=boards.filter(b=>b.alarmStore==='local').length;
 const box=$('alarmStorage');
 const pending=boards.filter(b=>b.alarmStore==='pending');
 if(pending.length&&!errors.length){box.textContent=pending.length+' 组正在提交报警变更，尚未确认写入。';box.className='warn10';return}
 const suspended=boards.filter(b=>b.suspendedRule).length;
 if(suspended&&!errors.length){box.textContent=suspended+' 组上限规则因信号映射变更已停用。请进入规则页复核。';box.className='warn10';return}
 box.classList.toggle('warn10',!!errors.length);
 box.textContent=errors.length?'报警写盘失败，正在重试 · '+errors.map(b=>b.name).join('、'):
  (stored?'报警记录和规则已在本机保存'+(stored<boards.length?' · 临时设备的记录在退出后清除':''):'退出后记录将清除，请先导出事件')+'　/　通信中断或读数异常时，连续 3 次读数有效才确认恢复'
}
function productionView(){
 const lines=boards.filter(b=>b.shift);
 const selected=lines.find(b=>b.channel===line10)||lines[0];
 line10=selected?.channel??null;
 const pending=boards.filter(b=>b.pending).sort((a,b)=>b.alerts-a.alerts||b.pending-a.pending);
 const counterOptions=candidates10();
 const usable=counterOptions.filter(c=>c.ready);
 $('create10').disabled=!usable.length;
 write('source10',efBackend.demo?'本机协议演示':channels[0].device.bench?'本机模拟产线':'现场只读采集');
 $('trend10').hidden=!selected;
 const list=$('lines10'),evidence=$('evidence10');
 if(!selected){
  stats5('watchStats',[['采集设备',efUnits(boards).active+' / '+efUnits(boards).total],['可用计数测点',usable.length],['持续报警',boards.reduce((sum,b)=>sum+b.alerts,0),'q3'],['未结事件',boards.reduce((sum,b)=>sum+b.pending,0)]]);
  const ready=usable.length>0,bench=channels[0].device.bench;
  const intro=make('div',null,'intro10');
  intro.append(make('small','01   /   计划与实绩'),make('h2',ready?'选择一处下线计数，开始跟踪进度':bench?'先启动本机产线，读取累计件数':'等待有效的下线计数器'),
    make('p',ready?'提交计划后从当前计数开始计算新增产量。请确认一个成品只经过这个计数点一次。':bench?'本机模拟设备经回环网络只读采集。启动后选择一个计数点，设置目标和节拍。':'进入设备联调，核对累计计数的单位与范围并启用只读采集。'));
  list.replaceChildren(intro);
  write('evidenceTitle10','候选计数测点');
  const table=gridTable(['来源','测点','当前值','操作'],counterOptions.map(({b,p,i,ready,current})=>[b.name,p.name,number5(current,p),ready?action('设为基准',()=>plan10(b.channel,i),'link'):action('设备联调',()=>selectChannel(b.channel,false),'link')]));
  const wrap=make('div',null,'scroll');
  wrap.append(counterOptions.length?table:make('p','未找到单位为件、台、个、套或 pcs 的测点。','hint5'));
  evidence.replaceChildren(wrap)
 }else{
  const s=selected.shift,p=channels[selected.channel].device.points[s.point];
  stats5('watchStats',[['新增下线 / '+p.unit,s.actual??'—'],['同期计划',s.plan],['同期差额',s.gap??'—',s.gap?'q3':''],['目标完成率',s.actual==null?'—':(s.actual*100/s.target).toFixed(1)+'%']]);
  list.replaceChildren(...lines.map(b=>{
   const item=b.shift,unit=channels[b.channel].device.points[item.point].unit;
   const row=make('div',null,'line10'+(b===selected?' chosen10':''));
   const name=action(item.label,()=>{line10=b.channel;productionView()},'link');
   name.setAttribute('aria-pressed',String(b===selected));
   const text=make('div');text.append(name,make('small',b.name));
   const bar=make('div',null,'progress10'),track=make('div',null,'rail10'),meter=make('div'),marker=make('i');
   meter.style.width=Math.min(100,100*(item.actual??0)/item.target)+'%';
   marker.style.left=Math.min(100,100*item.plan/item.target)+'%';
   track.append(meter,marker);
   const legend=make('div',null,'row');
   legend.append(make('span','实际 '+(item.actual??'—')+' / '+item.target+' '+unit),make('small','同期计划 '+item.plan));
   bar.append(legend,track);
  const tag=make('strong',item.reason?'待核实':item.gap?'差 '+item.gap+' '+unit:item.actual>=item.target?'已达目标':item.plan||item.actual?'进度正常':'等待首个节拍',item.reason||item.gap?'q3':'q0');
   row.append(text,bar,tag,action('结束',()=>endPlan10(b),'link'));return row
  }));
  write('evidenceTitle10',s.label+' · 计数依据');
  const card=make('div',null,'explain10');
  card.append(make('p',s.brief,s.reason?'warn10':''));
  if(s.pending){
   card.append(make('p','上次保存 '+s.checkpoint+' '+p.unit+'　当前读数 '+(s.current??'待核对')+' '+p.unit));
   if(s.can_resume)card.append(action('核对并继续',()=>resumePlan10(selected),'primary'))
  }
  const facts=make('dl');
  for(const [label,val] of [['来源',selected.name+' / '+p.name],['当前计数',s.reading??'待核实'],['起始计数',s.baseline+' '+p.unit],['计划节拍',s.cycle+' 秒 / '+p.unit],['开始时间',dt5(s.start)],['最近采集尝试',dt5(s.received)]]){
   const item=make('div');item.append(make('dt',label),make('dd',val));facts.append(item)
  }
  card.append(paceChart10(s,channels[selected.channel].device.period_ms),facts,make('small','新增下线 = 当前计数 − 起始计数。同期计划按已过完整节拍计算，上限为本批目标。'));
  evidence.replaceChildren(card);
  $('trend10').onclick=()=>{selected5=selected.channel;signal5=s.point;go('trend')}
 }
 const tasks=pending.map(b=>{
  const row=make('div',null,'task10');
  const a=action(b.name,()=>jumpAlarm10(b.channel),'link');
  row.append(a,make('small',b.alerts?b.alerts+' 条持续 · '+b.pending+' 条未结':b.pending+' 条恢复待办',b.alerts?'q3':''));
  return row
 });
 if(!tasks.length)tasks.push(clearState11());
 $('queue10').replaceChildren(...tasks)
}
function jumpAlarm10(channel){
 $('alarmDevice').value=String(channel);$('eventState').value='open';focusEvent='';go('alarms')
}
$('alerts10').onclick=()=>jumpAlarm10('all');
function plan10(channel,index){
 const choices=candidates10().filter(x=>x.ready);
 if(!choices.length)return toast('没有有效的计数源');
 const form=$('form10');form.reset();write('issue10','');
 options5($('binding10'),choices.map(({b,p},i)=>[b.name+' / '+p.name,i]),Math.max(0,choices.findIndex(x=>x.b.channel===channel&&x.i===index)));
 const chosen=()=>choices[+$('binding10').value];
 const change=()=>{
  const {b,p,current}=chosen();
  write('input10','选取时为 '+current+' '+p.unit+' · '+stamp(b.latest.time)+' · 第 '+b.seq+' 帧');
  $('cycle10').parentNode.firstChild.nodeValue='计划节拍（秒 / '+p.unit+'）';
  $('confirmed10').checked=false;
 };
 $('binding10').onchange=change;change();
 if(channels[0].device.bench){$('label10').value='本机试产';$('target10').value=10;$('cycle10').value=56}
 form.onsubmit=async ev=>{
  ev.preventDefault();
  const {b,p,i}=chosen();
  const button=form.querySelector('button[type=submit]');button.disabled=true;
  try{
   await request('shift',{action:'start',channel:b.channel,device:b.name,signal:p.name,point:i,generation:b.generation,
    target:$('target10').valueAsNumber,cycle:$('cycle10').valueAsNumber,label:$('label10').value.trim(),confirmed:$('confirmed10').checked});
   line10=b.channel;$('plan10').close();sync5()
  }catch(e){write('issue10',e.message)}finally{button.disabled=false}
 };
 $('plan10').showModal()
}
$('create10').onclick=()=>plan10();
function resumePlan10(b){
 const {start,firstSeq,generation,label,checkpoint,baseline,current,unit}=b.shift;
 write('resumeLabel10',label+' / '+b.name+'　起始 '+baseline+'，上次保存 '+checkpoint+'，当前 '+current+' '+unit);
 $('resume10').onclick=async()=>{
  try{await request('shift',{channel:b.channel,action:'resume',confirmed:true,start,firstSeq,generation,label,baseline,checkpoint,current_generation:b.generation});sync5()}
  catch(e){toast(e.message)}finally{$('resumeBox10').close()}
 };
 $('resumeBox10').showModal()
}
function endPlan10(b){
 const {start,firstSeq,generation,label}=b.shift;
 write('endLabel10',label+'　/　'+b.name);
 $('end10').onclick=async()=>{
  try{await request('shift',{channel:b.channel,action:'end',confirmed:true,start,firstSeq,generation,label});sync5()}
  catch(e){toast(e.message)}finally{$('endBox10').close()}
 };
 $('endBox10').showModal()
}
async function handover10(){
 try{
  const {rows,now}=await request('plant',{production:true,incidents:true});
  if(rows.length!==channels.length)throw Error('设备清单已更新，请刷新');
  const lines=rows.filter(b=>b.shift),events=rows.flatMap(b=>b.incidents.filter(e=>!e.closed).map(e=>({...e,channel:b.channel,name:b.name})));
  const text=['橙蜂智能　生产与报警交班记录',dt5(now)+'　'+(efBackend.demo?'本机协议演示':channels[0].device.bench?'本机模拟产线':'现场只读采集'),'','生产计划　'+lines.length+' 项'];
  for(const b of lines){
   const s=b.shift,p=channels[b.channel].device.points[s.point];
   text.push(s.label+'　'+s.brief,b.name+' / '+p.name+'　起始 '+s.baseline+'，最新 '+(s.reading??'待核实')+'，目标 '+s.target+' '+p.unit+'，节拍 '+s.cycle+' 秒。','开始 '+dt5(s.start)+'　最近采集尝试 '+dt5(s.received))
  }
  text.push('','未结报警　'+events.length+' 项');
  events.sort((a,b)=>Number(!!a.restored)-Number(!!b.restored)||a.time-b.time);
  for(const e of events)text.push('#'+keyEvent(e)+'　'+e.name+' / '+e.kind+'　'+flow5(e),'首发 '+dt5(e.time)+'　接手人 '+(e.owner||'未登记')+'　'+(e.restored?'信号恢复 '+dt5(e.restored):'通道'+status[rows[e.channel].state]));
  if(!lines.length)text.push('未设置计数基准，无法推算生产差额。');
  if(rows.some(b=>b.alarmStore==='error'))text.push('报警写盘异常，请及时核对并保留导出记录。');
  text.push('','由本地规则整理。请人工核对实物与订单。通信恢复后仍需复核产量。');
  const content=text.join('\n');write('briefText10',content);
  $('saveBrief10').onclick=()=>save5('OrangeBee-交班-'+now+'.txt',content);
  $('briefBox10').showModal()
 }catch(e){toast(e.message)}
}
$('brief10').onclick=$('alarmBrief').onclick=handover10;
