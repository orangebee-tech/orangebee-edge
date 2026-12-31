const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const icons={
 view:'M3 4h18v13H3z M8 21h8M12 17v4 M6 12l4-4 4 4 4-5',
 bell:'M4 17h16l-2-3V9a6 6 0 0 0-12 0v5z M10 20q2 3 4 0M12 3V2',
 next:'M4 12h15m-6-6 6 6-6 6', down:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
 close:'M5 5l14 14M5 19 19 5',good:'M4 13l5 5L20 6',clock:'M12 3a9 9 0 1 0 .1 0M12 7v5l3 2',
 drop:'M3 3l18 18M2 8a15 15 0 0 1 3-2m4-1a16 16 0 0 1 13 3M5 12a11 11 0 0 1 4-2m6 0a10 10 0 0 1 4 2M8 16q4-3 8 0M12 20h.1',
 file:'M6 3h9l4 4v14H5V3zM14 3v5h5M9 12h6M9 16h5',
 eye:'M2 12Q12-3 22 12Q12 27 2 12 M9 12a3 3 0 1 0 .1-.1',
 back:'M20 12H4m7-7-7 7 7 7',log:'M3 12a9 9 0 1 0 3-7L3 8m0-5v5h5M12 7v6l4 2',
 factory:'M3 21V10l6-4v5l6-4v4l5-4v14zM6 16h1m4 0h1m4 0h1',list:'M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13',
};
const ico=k=>'<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[k]+'"/></svg>';
const btn=(a,label,cl='',v='',off=false)=>'<button type="button" data-a="'+a+'" data-v="'+v+'" class="'+cl+'" '+(off?'disabled':'')+'>'+label+'</button>';
const badge=(s,c='')=>'<span class="tag '+c+'">'+s+'</span>';
const tag=e=>e.done?badge('已归档','ok'):state.lost?badge('待核实'):e.restored?badge('待归档','ok'):e.owner?badge('处理中','amber'):badge('待接手','red');
const pages={view:'生产总览',signals:'设备与测点',trend:'趋势对比',quality:'采集复盘',alarm:'异常事件',raw:'原始报警',history:'历史复盘',rules:'规则验证'};
const keys=Object.keys(pages);
const route=()=>keys.includes(location.hash.slice(1))?location.hash.slice(1):'view';
const go=p=>{if(route()===p){render()}else location.hash=p};
function selectLine(){
 return '<select id="line" aria-label="筛选产线">'+lineNames.map((n,i)=>'<option value="'+i+'" '+(i===state.line?'selected':'')+'>'+n+'</option>').join('')+'</select>';
}
function render(){
 const p=route(),alarm=keys.indexOf(p)>=4;
 $('apps').innerHTML=[['view','02','实时监控'],['alarm','03','报警管理']].map(([id,num,t],i)=>btn('go','<small>'+num+'</small>'+t+(i&&open().length?'<b>'+open().length+'</b>':''),!!i===alarm?'on':'',id)).join('');
 $('tabs').innerHTML=keys.slice(alarm?4:0,alarm?8:4).map(k=>btn('go',pages[k],k===p?'on':'',k)).join('');
 $('clock').innerHTML='<i></i>离线演练　'+now();
 $('drop').innerHTML=ico('drop')+(state.lost?'恢复数据源':'模拟断流');
 $('drop').className=state.lost?'bad':'';
 $('lost').innerHTML=state.lost?'<div class="warning">演练数据源已断开。当前值已隐藏，历史快照截至 10:00，现场状态与恢复条件待核实。</div>':'';
 const actions=alarm?btn('export',ico('down')+'导出记录'):(p==='signals'?'<input type="search" id="q" placeholder="搜索设备或测点" aria-label="搜索设备或测点" value="'+esc(state.q)+'">':'')+selectLine();
 $('work').innerHTML='<div class="heading"><div><div class="kicker">OrangeBee '+(alarm?'Alarm':'View')+'<em>/</em>焊装车间</div><h1>'+pages[p]+'</h1></div><div class="tools">'+actions+btn('brief',ico('file')+'交班摘要','dark')+'</div></div>'+({view,signals:signalPage,trend,quality,alarm:alarmPage,raw:rawPage,history:historyPage,rules:rulesPage})[p]();
 document.title='OrangeBee '+(alarm?'Alarm':'View')+' · '+pages[p];
}
function metrics(){
 const f=figures(),line=state.line,items=open().filter(e=>!line||line===e.line);
 const value=(v,u='')=>f.gap<0?'—':v+'<small>'+u+'</small>';
 const cells=[['实际下线',value(f.count,'台'),'同期计划 '+f.plan+' 台'],['计划达成率',value(f.pct),'早班　08:00 – 10:00'],['进度差额',value(f.gap,'台'),f.gap<0?'等待更新':f.gap?'需核对产出进度':'已达到同期计划'],['未结事件',items.length+'<small>项</small>',items.filter(e=>!e.owner).length+' 项待接手']];
 return '<section class="stats">'+cells.map(([k,v,d],i)=>'<div><span>'+k+'</span><strong class="'+(i===2&&f.gap>0?'orange':'')+'">'+v+'</strong><small>'+d+'</small></div>').join('')+'</section>';
}
function pace(){
 const line=state.line,plan=line?5:15,max=line?8:20,x=t=>48+t*652/120,y=n=>181-151*n/max;
 const grid=[0,1,2,3,4].map(i=>{const v=max*i/4;return '<path d="M48 '+y(v)+'H700" stroke="#e3e8e5"/><text x="35" y="'+(y(v)+4)+'" text-anchor="end">'+v+'</text><text x="'+x(30*i)+'" y="205" text-anchor="middle">'+at(30*i)+'</text>'}).join('');
 const bars=Array.from({length:24},(_,k)=>{
 const minute=5*k,n=core.actual(line,minute+5)-core.actual(line,minute),late=(!line||line===1)&&k>=20;
 return '<rect x="'+(x(minute)+4)+'" y="'+y(n)+'" width="19" height="'+(181-y(n))+'" rx="1" fill="'+(late?'#cc6937':'#227c70')+'"><title>'+at(minute)+' – '+at(minute+5)+'　下线 '+n+' 台</title></rect>';
 }).join('');
 const marker=(!line||line===1)?'<path d="M'+x(102)+' 24v157" stroke="#ad4e1b" stroke-dasharray="3 3"/><text text-anchor="end" x="'+(x(102)-6)+'" y="17" style="fill:#a64719">09:42　一线通信异常</text>':'';
 const svg='<svg class="curve" role="img" aria-label="本班每五分钟下线量" viewBox="0 0 734 216">'+grid+bars+'<path d="M48 '+y(plan)+'H700" stroke="#33403e" stroke-width="1.8" stroke-dasharray="5 4"/>'+marker+'</svg>';
 return '<section class="panel plot"><div class="ph"><h2>下线节奏 <small> / 每 5 分钟</small></h2><div class="legend"><i></i>实际 <i></i>计划 '+plan+' 台</div></div><div class="graph">'+svg+'</div><div class="foot">'+(state.lost?'历史快照　·　数据源已断开':'来源　下线台账 C1　/　班次计划 S1')+btn('go','累计趋势 '+ico('next'),'link','trend')+'</div></section>';
}
function chart(full=false){
 const line=state.line,start=full&&state.hour?60:0,ceil=line?120:360,factor=line?1:3;
 const x=t=>48+(t-start)*652/(120-start),y=v=>181-(v-start*factor)*152/(ceil-start*factor),point=t=>x(t)+','+y(core.actual(line,t));
 const pts=Array.from({length:121-start},(_,i)=>point(i+start)).join(' ');
 const grid=[0,1,2,3,4].map(i=>{const n=start+(120-start)*i/4,h=y(n*factor);return '<path d="M48 '+h+'H700" stroke="#e1e6e5"/><text x="36" y="'+(h+4)+'" text-anchor="end">'+(factor*n)+'</text><text x="'+x(n)+'" y="205" text-anchor="middle">'+at(n)+'</text>'}).join('');
 let mark=(!line||line===1)?'<rect x="'+x(102)+'" y="29" width="'+(700-x(102))+'" height="152" fill="#fef0e8"/><path d="M'+x(102)+' 28V181" stroke="#c05b29" stroke-dasharray="3 4"/><text x="'+(x(102)-8)+'" y="16" text-anchor="end" style="fill:#ad4816;font-size:13px">09:42　一线通信异常</text>':'';
 const svg='<svg class="curve" role="img" aria-label="早班累计下线与计划趋势图" viewBox="0 0 734 216">'+grid+mark+'<polygon points="48,181 '+pts+' 700,181" fill="#137665" opacity=".09"/><path d="M48 181L700 29" fill="none" stroke="#75838a" stroke-width="2" stroke-dasharray="6 5"/><polyline points="'+pts+'" fill="none" stroke="#087662" stroke-linejoin="round" stroke-width="3"/><circle cx="700" cy="'+y(core.actual(line,120))+'" r="4.8" fill="#087662" stroke="white" stroke-width="2"/></svg>';
 return '<section class="panel plot"><div class="ph"><h2>累计下线 <small> / 台</small></h2><div class="legend"><i></i>实际 <i></i>计划</div></div><div class="graph">'+svg+'</div><div class="foot">'+(state.lost?'历史快照　·　数据源已断开':'来源　下线台账 C1　/　班次计划 S1')+(full?'':btn('go','查看明细 '+ico('next'),'link','trend'))+'</div></section>';
}
function analysisPanel(){
 const n=state.line||1,f=figures(n),e=inLine(n),total=figures(0).gap,unknown=total<=0||f.gap<0,pct=unknown?0:Math.round(100*f.gap/total);
 const title=unknown?'暂时无法核对':n===1?'差额集中在焊装一线':n===2?'二线达到同期计划':'三线进度落后 4 台';
 const reason=unknown?'请核对同期计划和下线台账，当前无法分摊差额。':n===1?'09:42 起未见新增下线记录，同期 4 台设备通信中断。'+(e.restored?'通信已恢复，产量仍需复核。':'是否停产仍需现场核实。'):n===2?'本班曾有 1 次短时通信异常。独立台账显示已下线 120 台。':'差额早于温度越限出现。不能把这 4 台差额直接归因于焊枪温度。';
 return '<section class="panel finding"><div class="ph"><h2>进度分析</h2>'+btn('why','计算依据','link')+'</div><div class="explain"><div class="ratio"><svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="34" fill="none" stroke="#e8ebe7" stroke-width="7"/><circle cx="40" cy="40" r="34" fill="none" stroke="#d86325" stroke-width="7" pathLength="100" stroke-dasharray="'+pct+' 100" transform="rotate(-90 40 40)"/></svg><b>'+(unknown?'—':pct+'%')+'</b></div><div><h3>'+title+'</h3><span>'+(unknown?'当前占比不可用':lineNames[n]+'占车间差额 '+f.gap+' / '+figures(0).gap+' 台')+'</span></div></div><p>'+reason+'</p><div class="bottom">'+btn('event',(e.done?'查看复盘':'查看异常事件')+'　#'+e.id+' '+ico('next'),'primary',e.id)+'</div></section>';
}
function table(head,body){
 return '<div class="scroll"><table><thead><tr>'+head.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>';
}
const row=cells=>'<tr>'+cells.map(s=>'<td>'+s+'</td>').join('')+'</tr>';
function view(){
 const list=[1,2,3].filter(i=>!state.line||i===state.line);
 return metrics()+'<div class="duo">'+pace()+analysisPanel()+'</div><section class="panel lines"><div class="ph"><h2>产线状态</h2>'+btn('go','查看采集复盘 '+ico('next'),'link','quality')+'</div>'+table(['生产线','下线 / 计划','计划达成率','设备在线','当前情况','跟进人','处置记录'],list.map(i=>{
 const e=inLine(i),f=figures(i),ok=e.restored;
 return row([btn('line',ico('factory')+lineNames[i],'strong',i),(f.gap<0?'—':f.count)+' / '+(f.plan||'—'),f.pct,state.lost?'—':(linked(i,0)?4:0)+' / 4',state.lost?badge('数据中断'):!ok?badge(i===1?'通信中断':'温度越限',i===1?'red':'amber'):badge(i===2?'运行正常':'信号恢复','ok'),e.done?'—':esc(e.owner||'待接手'),btn('event','#'+e.id+' '+ico('next'),'link',e.id)]);
 }).join(''))+'</section>';
}
function signalPage(){
 return '<section class="panel"><div class="ph"><h2>设备与关键测点</h2><small>每台展示一个代表测点</small></div><div id="signalrows">'+signalRows()+'</div></section>';
}
function signalRows(){
 let rows=[];
 for(let n=1;n<=3;n++)for(let k=0;k<4;k++){
 if(state.line&&state.line!==n)continue;
 if(!(lineNames[n]+adr(n,k)+signals[k]).toLowerCase().includes(state.q.toLowerCase().trim()))continue;
 rows.push(row([lineNames[n],adr(n,k),signals[k],readout(n,k),!linked(n,k)?badge(state.lost?'待核实':'过期','red'):badge('有效','ok'),linked(n,k)?now():n===1&&!ev(1024).restored?'09:41:59':'10:00:00',warn(n,k)||n===1?btn('event','#'+inLine(n).id,'link',inLine(n).id):'—']));
 }
 return table(['产线','设备','关键测点','当前读数','数据质量','最近有效帧','相关事件'],rows.join('')||'<tr><td colspan="7">未找到匹配的设备或测点</td></tr>');
}
function trend(){
 const line=state.line,start=state.hour?60:0;
 let rows='';
 for(let t=start+15;t<=120;t+=15){
 const n=core.actual(line,t),plan=t*(line?1:3);
 rows+=row([at(t),plan,n,n-core.actual(line,t-15),core.gap(plan,n)]);
 }
 return '<div class="toggle">'+btn('range','本班至今',!state.hour?'dark':'',0)+btn('range','最近一小时',state.hour?'dark':'',1)+'</div>'+chart(true)+'<section class="panel"><div class="ph"><h2>每 15 分钟明细 <small> / 台</small></h2>'+btn('go','返回总览','link','view')+'</div>'+table(['截至','累计计划','累计下线','区间新增','累计差额'],rows)+'</section>';
}
function quality(){
 let rows='';
 for(let n=1;n<=3;n++)for(let k=0;k<4;k++){
 if(state.line&&state.line!==n)continue;
 let band='<div class="band" aria-label="08:00 到 10:00">';
 for(let m=0;m<120;m+=2)band+='<i title="'+at(m)+' – '+at(m+2)+'" class="'+(n===1&&m>=102||n===2&&k===2&&m===16?'missing':'')+'"></i>';
 rows+=row([lineNames[n],adr(n,k),band+'</div>',linked(n,k)?badge('有效','ok'):badge('待核实','red'),btn('event','#'+inLine(n).id,'link',inLine(n).id)]);
 }
 return '<section class="panel"><div class="ph"><h2>通信记录</h2><small>2 分钟一格　·　绿色正常　/　斜线含断流</small></div>'+table(['产线','设备','08:00　　　　　　　　　09:00　　　　　　　　　10:00','当前质量','本线事件'],rows)+'<div class="foot">10:00 以前的记录保持原样。新到的有效帧不会填补历史缺口。</div></section>';
}
function queue(list,history=false){
 return '<section class="panel queue"><div class="ph"><h2>'+(history?'已归档':'待跟进')+' <small> / '+list.length+'</small></h2></div>'+list.map(e=>btn(history?'history':'pick','<span class="qtop"><b class="prio p'+e.p+'">P'+e.p+'</b>#'+e.id+'　'+e.since+' '+tag(e)+'</span><strong>'+e.title+'</strong><span class="qbottom">'+lineNames[e.line]+'　·　'+esc(e.owner||'尚未接手')+'</span>',(history?state.history:state.id)===e.id?'entry selected':'entry',e.id)).join('')+'</section>';
}
function timeline(e){
 return '<div class="timeline"><h3>处置时间线</h3>'+e.log.map(l=>'<div><b>'+esc(l.split('　')[0])+'</b>'+esc(l.split('　').slice(1).join('　'))+'</div>').join('')+'</div>';
}
function evidence(e){
 const comm=e.id===1024;
 return '<div class="evidence"><div class="ph"><h3>判断依据</h3><small>本地规则推演 · 无模型调用</small></div>'+
 (comm?'<div class="network"><b>SW-02</b><div class="bus">'+devices.map((d,k)=>btn('trace',device(1,k)+'<small>+'+times[k]+' ms</small>','unit',k)).join('')+'</div></div><p>拓扑 T3 中，'+group(raw).length+' 个通道共享交换机 SW-02，首发间隔 780 ms。优先核对上游链路和交换机日志。</p><p><b>尚缺证据</b>　没有交换机自身的故障记录，还需排除采集网关异常。</p>':
 '<div class="reading"><span>B 枪温度<strong>85.6 °C</strong></span><span>触发条件<strong>＞ 80 °C</strong></span><span>恢复条件<strong>≤ 75 °C</strong></span></div><p>09:56 首次越限，当前点位为 WELD-03。三线在 09:20 前已出现差额，需分别调查节拍和温度变化。</p><p><b>尚缺证据</b>　缺少工艺负荷与传感器校验记录，不能据此确认设备故障。</p>')+
 '<div class="tools">'+(comm?btn('review','验证归组条件','link'):btn('go','试算新阈值','link','rules'))+btn('raw','原始报警 '+(comm?4:1)+' 条 '+ico('next'),'link',e.id)+'</div></div>';
}
function alarmPage(){
 let list=open();
 if(!list.length)return '<section class="panel empty"><h2>本班事件已全部归档</h2><p>历史记录和原始报警仍可回查。</p>'+btn('go','查看复盘','primary','history')+'</section>';
 if(!list.includes(selectEvent()))state.id=list[0].id;
 const e=selectEvent(),n=e.id===1024?4:1;
 const tip=state.lost?'数据源中断，暂不能处置。':!e.owner?'请先接手事件。':!e.restored?'等待读数恢复，当前不可归档。':'请记录核查结果再归档。';
 return '<div class="summary"><span>未结事件 <b>'+list.length+'</b></span><span>待接手 <b>'+list.filter(x=>!x.owner).length+'</b></span><span>待归档 <b>'+list.filter(x=>!!x.restored).length+'</b></span><span>本轮原始报警 <b>5</b></span>'+btn('go','全部原始记录 '+ico('next'),'link','raw')+'</div>'+
 '<div class="split">'+queue(list)+'<section class="panel detail"><div class="ph"><h2>#'+e.id+'　'+lineNames[e.line]+' · '+e.title+'</h2>'+tag(e)+'</div>'+
 '<div class="meta"><span>首次发生 <b>'+e.since+'</b></span><span>关联设备 <b>'+n+' 台</b></span><span>负责人 <b>'+esc(e.owner||'未分派')+'</b></span>'+btn('line','查看本线测点 '+ico('next'),'link',e.line)+'</div>'+
 evidence(e)+timeline(e)+'<div class="actionbar"><small>'+tip+'</small><div class="tools">'+(!e.restored?btn('recover','演练信号恢复','',e.id,state.lost):'')+(!e.owner?btn('take','接手事件','primary',e.id,state.lost):btn('close','记录并归档','primary',e.id,!e.restored||state.lost))+'</div></div></section></div>';
}
function rawPage(){
 const filtered=state.rawFor?raw.filter(r=>r.event===state.rawFor):raw;
 const scope=state.rawFor?'#'+state.rawFor+' 关联报警':'本轮新增报警';
 return '<section class="panel"><div class="ph"><h2>'+scope+' <small> / '+filtered.length+' 条</small></h2>'+(state.rawFor?btn('go','显示全部报警','link','raw'):btn('go',ico('back')+' 事件队列','link','alarm'))+'</div>'+table(['首发时间','编号','设备','报警类型','首发证据','上游节点','事件'],filtered.map(r=>row([r.time,btn('trace',r.id,'link',raw.indexOf(r)),device(r.line,r.k),r.type,r.detail,'SW-0'+r.node,btn('event','#'+r.event+' '+ico('next'),'link',r.event)])).join(''))+'<div class="foot">演练清单保留本轮新增的 5 条原始报警。历史示例 #1018 单独保存在复盘页。</div></section>';
}
function historyPage(){
 const list=events.filter(e=>e.done),e=ev(state.history);
 return '<div class="split">'+queue(list,true)+'<section class="panel detail"><div class="ph"><h2>#'+e.id+'　'+lineNames[e.line]+' · '+e.title+'</h2>'+tag(e)+'</div><div class="meta"><span>负责人 <b>'+esc(e.owner)+'</b></span><span>信号恢复 <b>'+e.restored+'</b></span></div>'+timeline(e)+'<div class="note"><h3>处置说明</h3><p>'+esc(e.note)+'</p></div><div class="actionbar"><small>记录仅存于本次演练</small><div class="tools">'+(e.id===1018?'':btn('raw','原始记录','link',e.id))+btn('export',ico('down')+'导出复盘','',e.id)+'</div></div></section></div>';
}
function rulesPage(){
 return '<div class="split"><section class="panel rule"><h2>温度上限规则</h2><p>焊装三线　/　WELD-03<br>B 枪温度　·　试算样本</p><label>超过此值触发（°C）<input id="high" type="number" step=".1" value="'+state.limit+'"></label><label>降至此值或以下恢复（°C）<input id="clear" type="number" step=".1" value="'+state.clear+'"></label><div class="tools">'+btn('trial','重新试算','primary')+btn('default','还原阈值')+'</div><p class="bad" id="error" role="alert"></p><small>仅用于验证，未写入运行中的规则。</small></section><section id="trial" class="panel">'+results()+'</section></div>';
}
function results(){
 const old=trial(80,75),t=trial(state.limit,state.clear),times=s=>s.filter(r=>r.text==='触发').length;
 return '<div class="ph"><h2>样本回放</h2><small>触发 '+times(old)+' 次 → '+times(t)+' 次</small></div>'+table(['样本时间','温度 °C','原规则 80 / 75','试算 '+state.limit+' / '+state.clear],t.map((r,i)=>row([r.when,r.v??'—',old[i].text,badge(r.text,r.active?'red':'ok')])).join(''))+'<div class="foot">规则验证使用独立的 11 帧测试序列。无效帧保持原状态。</div>';
}
function modal(title,content,actions=''){
 const d=$('dialog');
 d.innerHTML='<div class="ph"><h2 id="modalTitle">'+title+'</h2>'+btn('dismiss',ico('close')+'<span class="sr">关闭</span>','plain')+'</div><div class="modalBody">'+content+'</div><div class="actionbar">'+btn('dismiss','返回')+actions+'</div>';
 if(!d.open)d.showModal();
}
function download(name,body,type){
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([body],{type}));a.download='OrangeBee-'+name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function review(switched=false){
 let members=group(raw,switched);
 modal('验证归组条件','<p>按首发时间 09:42:00.000 固定 2 秒窗口。只聚合同产线、同上游、可信时钟的普通通信异常。</p><div class="note"><h3>'+members.length+' 条符合 SW-02 归组条件</h3><p>'+members.map(r=>r.id).join('　')+'</p></div><p>'+(switched?'反证试验中把 IO-01 的上游改为 SW-04。R-6504 被排除，保留为独立线索。':'四条记录均指向 SW-02。R-6505 属于工艺温度异常，单独处理。')+'</p><small>只在试验副本中修改拓扑，不改变当前事件。</small>',btn(switched?'review':'alternative',switched?'还原试验':'假设 IO-01 改接 SW-04','primary'));
}
function toast(msg){$('toast').textContent=msg;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('toast').textContent='',2600)}
document.addEventListener('input',event=>{
 const t=event.target;
 if(t.id==='q'){state.q=t.value;$('signalrows').innerHTML=signalRows()}
 if(t.id==='note')$('dialog').querySelector('[data-a=archive]').disabled=!mayClose(selectEvent(),t.value);
});
document.addEventListener('change',event=>{if(event.target.id==='line'){state.line=Number(event.target.value);render()}});
document.addEventListener('click',event=>{
 const target=event.target.closest('[data-a]');
 if(!target||target.disabled)return;
 const a=target.dataset.a,v=target.dataset.v,d=$('dialog'),e=selectEvent();
 switch(a){
 case 'go':if(v==='raw')state.rawFor=0;go(v);break;
 case 'pick':state.id=+v;render();break;
 case 'history':state.history=+v;render();break;
 case 'raw':state.id=state.rawFor=+v;go('raw');break;
 case 'event':state.id=+v;if(ev(v).done){state.history=+v;go('history')}else go('alarm');break;
 case 'line':state.line=+v;state.q='';go('signals');break;
 case 'range':state.hour=!!Number(v);render();break;
 case 'drop':state.lost=!state.lost;render();break;
 case 'dismiss':d.close();break;
 case 'reset':modal('重置本轮演练','<p>所有演练处置和试算将清空，恢复到早班 10:00 的初始数据。</p>',btn('resetYes','重置','primary'));break;
 case 'resetYes':location.reload();break;
 case 'why':modal('进度分析的计算依据','<p>10:00 前每条线计划下线 120 台。实际下线以独立的 C1 台账为准。进度差额取计划减实际，超计划时差额为零。</p><p>一线占比取一线差额除以车间差额，按整数显示。三线同理。</p><p>通信中断只代表未收到设备数据。没有停机记录，无法推算停机时长或损失金额。</p><small>演练数据 · Rust 本地计算，无模型调用。</small>');break;
 case 'brief':modal('交班摘要','<pre>'+esc(handover())+'</pre><small>由本地规则按车间范围汇总，交接前请复核。</small>',btn('saveBrief',ico('down')+'下载摘要','primary'));break;
 case 'saveBrief':download('交班摘要.txt',handover(),'text/plain;charset=utf-8');break;
 case 'export':download('复盘'+v+'.json',JSON.stringify({simulation:true,at:now(),sourceLost:state.lost,events:v?[ev(v)]:events,raw:v?raw.filter(r=>r.event===+v):raw},null,2),'application/json');break;
 case 'review':review();break;
 case 'alternative':review(true);break;
 case 'trace':{
 const r=raw[+v];
 modal(r.id+' · 首发记录','<p>'+r.time+'　'+lineNames[r.line]+'</p><h3>'+adr(r.line,r.k)+'</h3><p>'+r.type+'　/　'+r.detail+'</p><p>上游 SW-0'+r.node+'　·　拓扑版本 T3</p><p>关联事件 #'+r.event+'，原始读数'+(r.ms==null?' 85.6 °C。':'缺失，不使用上次有效值。')+'</p>',btn('traceBack','打开事件','primary',r.event));break}
 case 'traceBack':d.close();state.id=+v;if(ev(v).done){state.history=+v;go('history')}else go('alarm');break;
 case 'take':modal('接手事件 #'+e.id,'<p>本次演练使用值班身份「林工」。接手只登记负责人，保留异常状态。</p>',btn('confirmTake','确认接手','primary'));break;
 case 'confirmTake':if(take(e,'林工')){d.close();render();toast('林工已接手 #'+e.id)}break;
 case 'recover':if(recover(e)){render();toast('模拟信号已恢复，仍需人工复核')}break;
 case 'close':modal('记录并归档 #'+e.id,'<p>责任人　'+esc(e.owner)+'　/　信号恢复 '+e.restored+'</p><label>处置记录<textarea id="note" maxlength="120" placeholder="填写已核对的证据、处置结果和待跟进事项"></textarea></label><small>最多 120 字。归档不会修改设备状态。</small>',btn('archive','确认归档','primary','',true));break;
 case 'archive':if(closeCase(e,$('note').value)){d.close();go('history');toast('事件已归档，可导出复盘')}break;
 case 'default':state.limit=80;state.clear=75;render();break;
 case 'trial':{
 const hi=$('high').valueAsNumber,cl=$('clear').valueAsNumber;
 if(![hi,cl].every(n=>Number.isFinite(n)&&n>=-100&&n<=500&&Math.abs(Math.round(n*10)-n*10)<1e-6)||hi<cl){$('error').textContent='请输入 −100 至 500 之间的温度，精确到 0.1 °C，恢复值不能超过触发值。';$('trial').innerHTML='<div class="empty">修正阈值后重新试算</div>';break}
 state.limit=hi;state.clear=cl;render();break}
 }
});
window.addEventListener('hashchange',()=>{render();window.scrollTo(0,0)});
render();
