// The overview counts devices. Keep the same identity and validity rules in the drill-down.
function obAssetView(rows){
 const groups=new Map();
 for(const r of rows){
  const id=r.asset_id?'asset:'+r.asset_id:'channel:'+r.channel;
  if(!groups.has(id))groups.set(id,{id,name:r.asset_name||r.name,rows:[]});
  groups.get(id).rows.push(r)
 }
 return Array.from(groups.values(),a=>{
  const running=a.rows.some(r=>r.running);
  const ok=a.rows.every(r=>r.running&&r.state==='online'&&Array.isArray(r.latest?.values)&&r.latest.values.length>0&&
    r.latest.values.every((_,i)=>obPointStatus(r,i).valid));
  const state=!running?'stopped':ok?'online':a.rows.every(r=>r.running&&r.state==='offline')?'offline':
   a.rows.every(r=>r.running&&r.state==='stale')?'stale':a.rows.every(r=>r.running&&r.state==='waiting')?'waiting':'partial';
  return {...a,running,state}
 })
}
// Live view of the local workspace. Never use a report or model answer as current state.
const obOverview=({el,node,post,icon,button,ask,menu})=>{
 const root=document.getElementById('bot'),feed=el('Feed');
 const div=(cls,txt='')=>node('div',txt,cls);
 const title=(name,symbol)=>{const h=node('h2',name);h.prepend(icon(symbol));return h};
 function jump(route,name,symbol){
  const a=node('a',name);a.href='/#'+route;
  if(symbol)a.prepend(icon(symbol));a.append(icon('right'));return a
 }
 const tools=el('Tools');
 el('Clear').before(tools.previousElementSibling,tools);
 el('Rail').querySelector('.obBrand b').append(node('small','Industrial AI OS'));
 const center=el('Feed').parentNode;
 const side=node('aside','','obLiveSide');side.id='obLiveSide';side.setAttribute('aria-label','现场动态');
 center.after(side);
 const sideBtn=button('现场动态',()=>toggle(!root.classList.contains('obPeek')),'obSideBtn');
 sideBtn.setAttribute('aria-label','现场动态');sideBtn.setAttribute('aria-expanded','false');sideBtn.prepend(icon('panel'));sideBtn.setAttribute('aria-controls',side.id);
 el('Clock').after(sideBtn);
 const close=button('',()=>toggle(false),'obSideClose');close.append(icon('close'));close.setAttribute('aria-label','收起现场动态');
 const shade=div('obSideShade');side.before(shade);shade.onclick=()=>toggle(false);
 function toggle(force){
  root.classList.toggle('obPeek',force);
  sideBtn.setAttribute('aria-expanded',String(force));
  if(force){menu(false);close.focus()}else sideBtn.focus()
 }
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&root.classList.contains('obPeek'))toggle(false)});
 const mast=div('obSideTitle'),updated=node('small','同步中');mast.append(title('现场动态','pulse'),updated,close);
 const equipment=div('obEquip'),alarms=div('obAlarmLive'),list=div('obDevices');
 const filters=div('obFilters');
 let units=[],filter='全部',data=null,selected=null,reading=false,expanded=null,catalog=[],signature='';
 const labels={online:'正常',partial:'待核查',waiting:'等待响应',offline:'通信中断',stale:'数据过期'};
 for(const name of ['全部','待核查','未采集']){
  const b=button(name,()=>{filter=name;expanded=null;renderList()});filters.append(b)
 }
 const listHead=div('obSideListTitle');listHead.append(node('strong','设备明细'),jump('watch','查看全部'));
 side.append(mast,equipment,alarms,listHead,filters,list);
 const home=div('obHome');home.id='obHome';
 const banner=div('obHero'),headline=div('obHeadline'),date=node('small'),heading=node('h2','正在读取生产数据'),lead=node('p');
 const actionLink=jump('edge','查看设备');
 actionLink.className='obPrimary';
 headline.append(date,heading,lead,actionLink);banner.append(headline,el('Art').content.cloneNode(true));
 const block=div('obOverviewCard'),section=div('obOverviewHead'),choose=node('select');choose.setAttribute('aria-label','选择跟踪的生产计划');
 const planLink=jump('production','生产看板'),planHeading=title('当班进度','bars');
 section.append(planHeading,choose,planLink);
 const progress=div('obLiveProgress');block.append(section,progress);
 home.append(banner,block);
 const show=()=>{if(!home.isConnected)feed.prepend(home);root.classList.remove('obTalking');feed.scrollTop=0};
 show();
 choose.onchange=()=>{selected=+choose.value;renderProgress()};
 function stamp(ms){return new Date(ms+28800000).toISOString().slice(11,19)}
 function metric(label,n,unit='',cls=''){
  const box=div('obValue '+cls),value=node('strong',n==null?'—':String(n));
  if(unit&&n!=null)value.append(node('small',unit));box.append(node('span',label),value);return box
 }
 function renderProgress(){
  const plans=data.rows.filter(r=>r.shift);
  choose.hidden=plans.length<2;
  const r=plans.find(x=>x.channel===selected)||plans[0];
  block.classList.toggle('obNoPlan',!r);
  section.hidden=!r;
  if(!r){
   if(progress.firstChild?.classList.contains('obShortcuts'))return;
   const links=div('obShortcuts');
   for(const [route,symbol,name,desc] of [
    ['signals','pulse','实时读数','核对设备数据'],
    ['archive','history','报警记录','回看处理过程'],
    ['production','bars','生产看板','设置当班目标']
   ]){
    const link=jump(route,'',symbol),copy=div('obLinkCopy');
    copy.append(node('strong',name),node('small',desc));
    link.insertBefore(copy,link.lastChild);links.append(link)
   }
   progress.replaceChildren(links);return
  }
  const opts=plans.map(p=>[p.channel,p.shift.label]),key=JSON.stringify(opts);
  if(choose.dataset.opts!==key){
   choose.replaceChildren(...opts.map(([k,label])=>new Option(label,k)));choose.dataset.opts=key
  }
  selected=r.channel;choose.value=String(selected);
  const s=r.shift,known=Number.isSafeInteger(s.actual)&&!s.reason,unit=s.unit||'件';
  const name=div('obLineName'),flag=!known?'计数待核实':s.actual>=s.target?'已达目标':s.gap?'落后 '+s.gap+' '+unit:s.plan||s.actual?'进度正常':'等待首个节拍';
  name.append(node('b',s.label),node('span',r.name),node('em',flag,!known||s.gap?'warn':''));
  const stats=div('obNumbers');stats.append(metric('实际下线',known?s.actual:null,unit,'big'),metric('同期计划',s.plan,unit),metric('当班目标',s.target,unit),metric('目标完成率',known&&s.target?(s.actual*100/s.target).toFixed(1):null,'%'));
  const band=div('obLiveBand');
  if(known){const fill=node('i');fill.style.width=Math.min(100,100*s.actual/s.target)+'%';band.append(fill)}
  const mark=node('b');mark.style.left=Math.min(100,100*s.plan/s.target)+'%';mark.title='同期计划 '+s.plan+' '+unit;band.append(mark);
  progress.replaceChildren(name,stats,band);
  if(!known)progress.append(node('p',s.reason||'当前未收到有效计数，不计算完成率。','obReason'));
  else if(s.trace?.length>1)progress.append(chart(s));
  const foot=div('obLiveFoot');
  const query=button('分析进度',()=>ask('请比较当前各计划的实际产量、同期计划和当班目标，说明需要关注的风险。'));
  query.prepend(icon('query'));foot.append(node('small','计划节拍 '+s.cycle+' 秒 / '+unit+'　·　'+stamp(data.now)+' 更新'),query);
  progress.append(foot)
 }
 function chart(s){
  const box=div('obLineChart'),head=div('obChartHeader');
  head.append(node('b','累计下线趋势'),node('span','实际'),node('span','同期计划'));
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  const draw=(tag,attrs)=>{const e=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);svg.append(e);return e};
  const rows=s.trace,first=rows[0][0],last=rows.at(-1)[0],span=Math.max(1,last-first);
  const per=s.cycle*1000,plan=t=>Math.min(s.target,Math.floor(t/per));
  const vals=rows.map(r=>r[1]).filter(Number.isFinite),low=Math.max(0,Math.min(plan(first),...vals)-1),high=Math.max(low+2,plan(last),...vals);
  const x=t=>+((t-first)*800/span).toFixed(2),y=v=>+(93-82*(v-low)/(high-low)).toFixed(2);
  svg.setAttribute('viewBox','0 0 800 98');svg.setAttribute('preserveAspectRatio','none');svg.setAttribute('aria-hidden','true');
  const axis=div('obChartAxis');
  for(const v of [high,Math.floor((high+low)/2),low]){
    const label=node('small',String(v));label.style.top=y(v)/.98+'%';axis.append(label);
    draw('path',{d:'M0 '+y(v)+'H800',class:'grid'})
  }
  let actual='',due='M0 '+y(plan(first)),prior=null;
  for(let i=plan(first)+1;i<=plan(last)&&i<=plan(first)+400;i++)due+='H'+x(i*per)+'V'+y(i);
  for(const [t,v] of rows){
   if(v==null){prior=null;continue}
   if(prior===null||t-prior>6000)actual+='M'+x(t)+' '+y(v);else actual+='H'+x(t)+'V'+y(v);prior=t
  }
  draw('path',{d:actual,class:'actual'});draw('path',{d:due+'H800',class:'due'});
  const lane=div('obChartLane'),times=div('obChartTimes');
  lane.append(axis,svg);
  for(const pct of [0,.25,.5,.75,1])times.append(node('span',stamp(s.start+first+span*pct)));
  box.append(head,lane,times);return box
 }
 function status(r){return !r.running?'idle':r.state==='online'?'ok':'warn'}
 function renderList(){
  for(const b of filters.children)b.setAttribute('aria-pressed',String(b.textContent===filter));
  if(!data){list.replaceChildren();signature='';return}
  const shown=units.filter(r=>filter==='全部'||status(r)===(filter==='待核查'?'warn':'idle'));
  if(!shown.some(r=>r.id===expanded))expanded=null;
  const key=JSON.stringify([filter,expanded,shown.map(r=>[r.id,r.name,r.state,r.rows.length])]);
  if(key===signature){renderPoints();return}
  signature=key;
  const restore=list.contains(document.activeElement)?document.activeElement.dataset.asset:null;
  const rows=shown.map(r=>{
    const item=div('obDeviceItem'),label=!r.running?'未采集':labels[r.state]||'等待读数';
    const row=button('',()=>{
      expanded=expanded===r.id?null:r.id;renderList();
      list.querySelector('[aria-expanded=true]')?.parentNode.scrollIntoView({block:'nearest'})
    },'obDevice '+status(r));
    row.dataset.asset=r.id;row.setAttribute('aria-expanded',String(expanded===r.id));
    const name=node('span',r.name);name.title=r.name;
    row.append(node('i'),name,node('small',label),icon('chevron'));item.append(row);
    if(expanded===r.id)item.append(div('obPoints'));
    return item
  });
  list.replaceChildren(...(rows.length?rows:[div('obQuiet',filter==='全部'?'暂无设备':'暂无'+filter+'设备')]));
  if(restore)[...list.querySelectorAll('button')].find(b=>b.dataset.asset===restore)?.focus({preventScroll:true});
  renderPoints()
 }
 function renderPoints(){
  const panel=list.querySelector('.obPoints'),asset=units.find(a=>a.id===expanded);
  if(!panel||!asset)return;
  const sections=asset.rows.map(row=>{
   const device=catalog.find(c=>c.channel===row.channel)?.device;
   const section=div('obPointGroup');
   if(asset.rows.length>1){
    const title=row.name.startsWith(asset.name+' · ')?row.name.slice(asset.name.length+3):row.name;
    section.append(node('strong',title))
   }
   if(!device?.points){section.append(node('small','测点目录暂不可用'));return section}
   let at=0;
   for(const [i,point] of device.points.entries()){
    const r=obPointStatus(row,i);
    if(r.valid)at=r.at;
    const value=obValue({...r,p:point});
    const entry=div('obPoint'),v=node('b',value);entry.append(node('span',point.name),v);
    if(!r.valid&&row.running){v.textContent=r.label;v.className='obPointWarning'}
    section.append(entry)
   }
   section.append(node('small',at?'更新于 '+stamp(at):row.running?'暂无有效实时读数':'未采集'));return section
  });
  panel.replaceChildren(...sections)
 }
 function render(){
  const rows=data.rows;
  units=obAssetView(rows);
  const n=units.length,ok=units.filter(r=>status(r)==='ok').length,active=units.filter(r=>r.running).length;
  const pending=rows.reduce((a,r)=>a+r.pending,0),ongoing=rows.reduce((a,r)=>a+r.alerts,0);
  const unknown=rows.filter(r=>r.shift&&r.shift.actual==null).length,lag=rows.filter(r=>r.shift?.gap>0).length;
  const issue=active-ok,now=new Date(data.now+28800000);
  date.textContent=(now.getUTCMonth()+1)+' 月 '+now.getUTCDate()+' 日　星期'+'日一二三四五六'[now.getUTCDay()];
  const shifts=rows.map(r=>r.shift).filter(Boolean);
  heading.textContent=unknown?unknown+' 项计划的计数待核实':lag?lag+' 项计划落后于同期进度':issue?issue+' 台设备的采集需要核查':pending?pending+' 条报警待跟进':!active?n?'设备尚未开始采集':'尚未添加设备':!shifts.length?'已收到设备数据':shifts.every(s=>s.actual>=s.target)?'当班目标已达成':shifts.every(s=>!s.plan&&!s.actual)?'等待首个生产节拍':'当班生产进度正常';
  lead.textContent=active?ok+' / '+n+' 台采集正常　·　'+(pending?pending+' 条未结报警':'暂无未结报警'):n?'已配置 '+n+' 台设备。启动采集后可查看实时读数。':'添加第一台设备后，即可查看实时读数。';
  const [route,caption]=unknown||lag?['production','查看当班进度']:issue?['watch','核查设备']:pending?['alarms','处理报警']:
    !n?['onboard','添加设备']:!active?['edge','前往设备接入']:['signals','核对读数'];
  actionLink.hidden=false;
  if(actionLink.dataset.route!==route){
   actionLink.dataset.route=route;actionLink.href='/#'+route;
   actionLink.replaceChildren(document.createTextNode(caption),icon('right'))
  }
  updated.textContent=stamp(data.now);updated.title='最近读取时间（北京时间）';
  root.classList.remove('obLost');
  const m=div('obMiniStats');m.append(metric('正常',ok,'',ok?'good':''),metric('待核查',issue,'',issue?'warn':''),metric('未采集',n-active));
  const strip=div('obStrip');
  for(const r of units){const part=node('i','',status(r));part.title=r.name;strip.append(part)}
  equipment.replaceChildren(m,strip);
  const anchor=jump(active||pending?'alarms':'archive',''),alarmTitle=div('obAlarmTitle');
  alarmTitle.append(node('b',pending?'未结报警 '+pending+' 条':active?'暂无未结报警':'报警监测未启动'),node('small',pending?'持续中 '+ongoing+'　·　恢复待核实 '+(pending-ongoing):'查看报警记录'));
  anchor.prepend(icon('alert'),alarmTitle);alarms.classList.toggle('warn',!!pending);alarms.replaceChildren(anchor);
  renderList();renderProgress()
 }
 async function update(){
  if(reading||document.hidden||root.closest('[hidden]'))return;reading=true;
  try{
   const res=await post('plant',{production:true},AbortSignal.timeout(4500));
   const prev=data?.digest;data=await res.json();
   if(prev&&prev!==data.digest){catalog=[];expanded=null;signature=''}
   if(catalog.length!==data.rows.length){
     try{catalog=(await (await post('catalog',{},AbortSignal.timeout(2200))).json()).rows||[]}catch{}
   }
   render()
  }catch{
   data=null;units=[];expanded=null;signature='';root.classList.add('obLost');
   updated.textContent='连接中断';heading.textContent='实时数据暂不可用';date.textContent='实时概览';lead.textContent='请检查本机采集服务。简报和已发送的回答仅供回看。';
   equipment.replaceChildren();alarms.replaceChildren();list.replaceChildren();choose.hidden=true;section.hidden=true;actionLink.hidden=true;
   progress.replaceChildren(button('重新连接',update))
  }finally{reading=false}
 }
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)update()});
 update();setInterval(update,5000);
 return {show,refresh:update,talk:()=>root.classList.add('obTalking')}
};
