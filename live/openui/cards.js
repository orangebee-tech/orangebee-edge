// OpenUI Lang parser + a small local DOM renderer. Only registered, read-only blocks.
const obCards=(()=>{
 const paths={
  factory:'M3 20V9l6 3V8l6 4V4h5l1 16H3ZM7 16h1m3 0h1m3 0h1',
  box:'M3 7l9-5 9 5v10l-9 5-9-5V7zm0 0 9 5 9-5m-9 5v10M7.5 4.5l9 5',
  monitor:'M3 4h18v13H3ZM8 21h8m-4-4v4M6 11h3l2-4 3 7 2-3h2',
  plug:'M8 3v5m8-5v5M5 8h14v2a7 7 0 0 1-14 0zM12 17v5',
  copy:'M8 8h12v13H8zM4 16V3h12',
  panel:'M3 4h18v16H3zM15 4v16',
  plus:'M12 5v14M5 12h14',minus:'M5 12h14',send:'M12 20V4M5 11l7-7 7 7',stop:'M6 6h12v12H6Z',
  menu:'M4 6h16M4 12h16M4 18h16',close:'M6 6l12 12M18 6L6 18',right:'M6 12h12m-5-5 5 5-5 5',
  bars:'M4 20V9h3v11zm7 0V4h3v16zm7 0v-7h3v7z',
  history:'M3 11a9 9 0 1 1 2.6 7M3 5v6h6M12 7v5l3 2',
  paper:'M5 3h12v18H5zM17 7h3v12a2 2 0 0 1-2 2M8 8h6M8 12h6M8 16h4',
  alert:'M12 3 2 20h20ZM12 9v4m0 3v.5',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  truck:'M2 17V6h12v11H8m-6 0h2m10-8h4l4 5v3h-2m-6 0h2M8 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0m12 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  layers:'M2 8l10-5 10 5-10 5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  pulse:'M2 12h5l3-8 4 16 3-8h5',grid:'M3 3h7v7H3zM14 3h7v7h-7zm0 11h7v7h-7zM3 14h7v7H3z',
  folder:'M3 19V5h7l2 2h9v12z',query:'M5 8h7a6 6 0 0 1 6 6v3M9 4 5 8l4 4',
  chevron:'M9 6l6 6-6 6',info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5M12 7v.5'
 };
 function icon(key){
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('class','obIcon');
  p.setAttribute('d',paths[key]);svg.append(p);return svg
 }
 function node(tag,txt='',cls=''){const n=document.createElement(tag);n.className=cls;n.textContent=txt;return n}
 const div=(cls,txt)=>node('div',txt,cls);
 const int=v=>Number.isSafeInteger(v)&&v>=0;
 function button(label,on,cls=''){
  const b=node('button',label,cls);b.type='button';b.onclick=on;return b
 }
 function shell(symbol,name,side){
  const card=div('obCard'),head=div('obCardHead');
  head.append(icon(symbol),node('strong',name),node('small',side));card.append(head);return card
 }
 function evidence(card,summary,details){
  const box=node('details','','obBasis'),head=node('summary',summary);
  head.prepend(icon('chevron'));box.append(head,node('p',details));card.append(box)
 }
 function metric(label,value,code,unit=''){
  const x=div('obMetric '+code),key=node('span',label),n=node('strong',String(value));
  key.prepend(node('i'));n.append(node('small',unit));x.append(key,n);return x
 }
 function delivery(d,ask){
  if(!int(d.need)||!d.need||d.need>200||!int(d.ready)||d.ready>d.need||!int(d.extra)||d.extra>9999)throw Error('Invalid quantity');
  const {need,ready,extra}=d,missing=Math.max(0,need-ready-extra);
  const card=shell('truck','订单交付测算','10:00 预测  ·  12:00 提货');
  const metrics=div('obMetrics');
  metrics.append(metric('已备合格品',ready,'ready','台'),metric('预计新增',extra,'future','台'),metric('预计缺口',missing,missing?'short':'ready','台'));
  const units=div('obUnits');units.setAttribute('aria-hidden','true');
  for(let i=0;i<need;i++)units.append(node('i','',i<ready?'ready':i<ready+extra?'future':'short'));
  const tools=div('obTry'),group=div('obStep'),quantity=node('input'),apply=button('试算',()=>{},'obApply');
  quantity.type='number';quantity.min='0';quantity.max='9999';quantity.step='1';quantity.value=String(extra);
  quantity.setAttribute('aria-label','假设新增台数');
  const change=delta=>{quantity.value=String(Math.max(0,Math.min(9999,(quantity.valueAsNumber||0)+delta)));update()};
  const minus=button('',()=>change(-1)),plus=button('',()=>change(1));
  minus.append(icon('minus'));plus.append(icon('plus'));minus.setAttribute('aria-label','减少一台');plus.setAttribute('aria-label','增加一台');
  group.append(minus,quantity,plus);apply.append(icon('right'));
  const result=node('span','','obEstimate');result.setAttribute('aria-live','polite');
  function update(){
   const n=quantity.valueAsNumber,ok=int(n)&&n<=9999;
   apply.disabled=!ok;minus.disabled=n===0;plus.disabled=n===9999;
   result.textContent=!ok?'请输入 0 至 9999 的整数':n===extra?'':n+ready>=need?'预计可备齐':'预计缺 '+(need-ready-n)+' 台'
  }
  quantity.oninput=update;update();
  apply.onclick=()=>{if(!apply.disabled)ask('如果再做 '+quantity.valueAsNumber+' 台呢？')};
  quantity.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();apply.click()}};
  tools.append(node('label','假设新增'),group,node('span','台'),result,apply);
  card.append(metrics,units,tools);
  evidence(card,'查看计算依据','演练订单 DEMO-O40 需要 '+need+' 台。备货批次 STOCK-28 已确认 '+ready+' 台。'+
   (extra===8?'一线预计在 11:50 前完成 8 台。':'本次假设可新增 '+extra+' 台。')+
   '预计缺口取 '+need+' − '+ready+' − '+extra+' 和 0 中的较大值。新增量须通过终检，试算不会改变已备数量。');
  return card
 }
 function progress(d){
  const card=shell('bars','生产进度',d.demo?'早班 · 08:00 – 10:00':d.rows.length&&d.rows.every(r=>int(r.shiftTarget))?'实际 / 当班目标':'实际 / 同期计划');
  const useShift=!d.demo&&d.rows.every(r=>int(r.shiftTarget));
  for(const r of d.rows){
   const row=div('obListRow'),head=div('obItem'),known=int(r.actual)&&int(r.target);
   const total=useShift?r.shiftTarget:r.target;
   head.append(node('b',r.name),node('span',known?r.actual+' / '+total+' '+r.unit:'待核实'));
   row.append(head);
   if(known&&total){
    const track=div('obTrack'),fill=node('i');fill.style.width=Math.min(100,100*r.actual/total)+'%';track.append(fill);
    if(useShift){
     const tick=node('b');tick.style.left=Math.min(100,100*r.target/total)+'%';tick.title='同期计划 '+r.target+' '+r.unit;track.append(tick)
    }
    row.append(track)
   }
   const gap=known?Math.max(0,r.target-r.actual):null;
   const goal=useShift?'同期计划 '+r.target+' '+r.unit:'';
   row.append(node('small',[r.device,goal,known?(gap?'同期差 '+gap+' '+r.unit:r.target?'达到同期计划':'尚未到首个节拍'):r.reason||'当前计数不可用'].filter(Boolean).join('　·　')));
   card.append(row)
  }
  if(!d.rows.length)card.append(div('obListRow','还没有当班计划，暂时无法比较进度。请在生产看板选择累计计数并设置目标。'));
  if(d.demo)evidence(card,'查看台账依据','统计截至 10:00，台账 C1 在 10:00:03 收到。三个独立出口累计净增 102、120、116 台。生产计划差额不等于订单缺口。');
  return card
 }
 function incidents(d){
  const card=shell('alert','未结报警',d.total+' 项');
  for(const r of d.rows){
   const line=div('obListRow'),head=div('obItem');
   head.append(node('b',r.name),node('span',r.owner));line.append(head,node('small',r.kind+' · '+r.status));card.append(line)
  }
  if(!d.rows.length)card.append(div('obListRow','当前没有未结记录。未采集设备的状态仍未知。'));
  if(d.total>d.rows.length)card.append(div('obListRow','其余 '+(d.total-d.rows.length)+' 项可在报警管理查看。'));
  return card
 }
 function fleet(d){
  if(![d.total,d.active,d.good].every(int)||d.total<d.active||d.active<d.good)throw Error('Invalid counts');
  const card=shell('pulse','设备采集',d.total+' 台已配置'),m=div('obMetrics');
  m.append(metric('采集正常',d.good,d.good?'ready':'idle','台'),metric('待核查',d.active-d.good,d.active>d.good?'short':'idle','台'),metric('未采集',d.total-d.active,'idle','台'));
  card.append(m);
  if(!d.active&&d.total)card.append(div('obListRow','尚无实时读数，暂时无法判断设备是否异常。'));
  if(d.problems.length){
   const summary=div('obListRow obAttention');
   summary.append(node('b','需核查'),node('span',d.problems.slice(0,3).join('、')));card.append(summary);
   if(d.problems.length>3)evidence(card,'查看全部异常记录',d.problems.join('、'))
  }
  return card
 }
 function replay(d){
  const card=shell('history','采集复盘',d.sampled+' 组有读数');
  for(const r of d.rows){
   const x=div('obListRow'),h=div('obItem');
   h.append(node('b',r.name),node('span',r.interval==null?'接收时钟倒退':r.interval+' ms'));
   x.append(h,node('small','第 '+r.from.epoch+' 轮 #'+r.from.seq+' → 第 '+r.to.epoch+' 轮 #'+r.to.seq+'　·　本轮异常 '+r.issues+' 帧'));card.append(x)
  }
  if(!d.rows.length)card.append(div('obListRow',d.sampled?'这段记录未显示采集切换，发现 '+d.issues+' 次采样异常。':'没有本次采集记录，暂时无法判断是否重连。'));
  return card
 }
 function review(d,ask){
  const box=shell('pulse',d.restored?'信号恢复，产量待复核':'计数中断，暂停预测','演练');
  box.append(div('obListRow','已备 28 台。请核对计数器、批号和终检台账，再恢复交付测算。'));
  box.append(button(d.restored?'查看核实分工':'模拟信号恢复',()=>ask(d.restored?'谁去核实？':'信号恢复后呢？'),'obInline'));return box
 }
 const renderers=new Map(Object.entries({Delivery:delivery,Progress:progress,Incidents:incidents,Fleet:fleet,Replay:replay,Review:review}));
 const initial=n=>'root = Reply(['+Array.from({length:n},(_,i)=>'part'+i).join(',')+'])\n';
 const statement=(kind,i)=>'part'+i+' = '+kind+'("fact'+i+'")\n';
 // Streaming statements and the trusted local data arrive separately. Validate the
 // complete reference graph before exposing any interactive control.
 function decoder(live){
  let lang='',count=0;const facts=[],parser=OrangeBeeOpenUI.create();
  function add(chunk,block){
   if(!lang){
    count=[1,2,3].find(n=>chunk===initial(n));
    if(!count||block)throw Error('Bad OpenUI root');
   }else{
    if(!block||!renderers.has(block.kind)||facts.length>=count||!block.data||
       live&&['Delivery','Review'].includes(block.kind)||chunk!==statement(block.kind,facts.length))throw Error('Bad OpenUI block');
    facts.push(block)
   }
   lang+=chunk;parser.set(lang)
  }
  function finish(){
   if(!count||count!==facts.length)throw Error('Incomplete reply');
   const {root,meta}=parser.set(lang,true);
   if(root?.typeName!=='Reply'||meta.errors.length||meta.incomplete||meta.unresolved.length||meta.orphaned.length||root.props.items.length!==count)throw Error('Bad OpenUI tree');
   return root.props.items.map((child,i)=>{
    if(child.typeName!==facts[i].kind||child.props.ref!=='fact'+i)throw Error('Missing local fact');
    return {kind:child.typeName,data:facts[i].data}
   })
  }
  return {add,finish}
 }
 function parse(blocks,live){
  const d=decoder(live);d.add(initial(blocks.length));
  blocks.forEach((b,i)=>d.add(statement(b.kind,i),b));return d.finish()
 }
 function draw(host,blocks,ask){
  const cards=blocks.map(b=>{const card=renderers.get(b.kind)(b.data,ask);card.dataset.kind=b.kind;return card});host.append(...cards)
 }
 return {parse,decoder,draw,icon,button}
})();
