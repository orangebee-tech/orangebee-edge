'use strict';
const $=id=>document.getElementById(id);
const icons={
work:'M3 3H21V21H3ZM3 9H21M10 9V21',
plus:'M4 12H20M12 4V20',
upload:'M3 15V20H21V15M12 16V3M6 9L12 3L18 9',
send:'M12 20V4M5 11L12 4L19 11',
clip:'M17 7L9 15A2 2 0 0 0 12 18L20 10A5 5 0 0 0 13 3L4 12A7 7 0 0 0 14 22L21 15',
assistant:'M12 2L21 7V17L12 22L3 17V7ZM3 7L12 12L21 7M12 12V22M8 5L17 10',

nodes:'M9 3H15V9H9ZM3 16H9V22H3ZM15 16H21V22H15ZM12 9V12M6 16V12H18V16',
arm:'M2 21H15M5 21V17H12V21M7 17L4 8L7 5L12 14L10 17M7 5L17 3L18 6L9 9M18 6L20 10M17 14L17 11L21 9L23 12',
pulse:'M2 12H7L10 3L14 21L17 12H22',
list:'M3 4H21V20H3ZM3 9H21M3 14H21M9 4V20',
check:'M4 12L10 18L21 6',
monitor:'M2 4H22V18H2ZM8 22H16M12 18V22M5 12H8L10 8L14 15L16 11H19',
settings:'M3 6H8M12 6H21M3 18H13M17 18H21M12 6A2 2 0 1 1 8 6A2 2 0 1 1 12 6M17 18A2 2 0 1 1 13 18A2 2 0 1 1 17 18',
layers:'M12 2L22 7L12 12L2 7ZM2 12L12 17L22 12M2 17L12 22L22 17',
history:'M3 4V10H9M3 10A9 9 0 1 1 4 17M12 7V13L16 15',
help:'M22 12A10 10 0 1 0 2 12A10 10 0 1 0 22 12M9 9C9 4 17 6 14 10L12 12V14M12 17V17.2',
cpu:'M5 5H19V19H5ZM9 9H15V15H9ZM9 2V5M15 2V5M9 19V22M15 19V22M2 9H5M2 15H5M19 9H22M19 15H22',
lock:'M5 10H19V21H5ZM8 10V7A4 4 0 1 1 16 7V10M12 14V17',
plug:'M8 3V8M16 3V8M5 8H19V11A7 7 0 0 1 5 11ZM12 18V22',
factory:'M3 21V5H7V12L14 8V12L21 8V21ZM7 16H8M12 16H13M17 16H18',
right:'M9 5L16 12L9 19',search:'M17 10A7 7 0 1 0 3 10A7 7 0 1 0 17 10M15 15L21 21'};
document.querySelectorAll('[data-i]').forEach(el=>el.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[el.dataset.i]+'"/></svg>');
let active='studio',toastTimer;
function toast(msg){clearTimeout(toastTimer);$('toast').textContent=msg;$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,3300)}
function go(id){
  active=id;document.body.dataset.view=id;
  document.querySelectorAll('main section').forEach(n=>n.hidden=n.id!==id);
  document.querySelectorAll('button[data-view]').forEach(n=>{n.classList.toggle('active',n.dataset.view===id);n.setAttribute('aria-pressed',String(n.dataset.view===id))});
  window.scrollTo(0,0);if(id==='monitor')draw();if(id==='studio')refreshWorkspace();
}
$('guide').onclick=()=>$('help').showModal();$('closeGuide').onclick=()=>$('help').close();
const stamp=(t,ms=false)=>new Date(t).toTimeString().slice(0,8)+(ms?'.'+String(t%1000).padStart(3,'0'):'');
const signals=['A 枪温度','B 枪温度','车身节拍','累计件数','运行状态'],units=[' °C',' °C',' s',' 件',''];
const addresses=samples.before.trim().split('\n').slice(1).map(v=>v.split(',')[2]);
const qNames=['良好','坏值','过期','离线'];
let config={code:'WELD-02',step:1000,ttl:8000},link=true,pause=false,bad=false,series=[],lastGood=[],seq=0,selected=0;
let core, windowSeconds=60, lastChart='';
function sample(t,blank=false){
  const x=++seq;
  const values=[64+5.5*Math.sin(x/5.2)+2.7*Math.sin(x/2.1)+.6*Math.cos(x*4.1),
    56+3.3*Math.sin(x/6)+1.8*Math.cos(x/2.6),58+Math.sin(x/3)*1.8,386+Math.floor(x*config.step/58500),1];
  if(bad)values[0]=null;
  if(!blank)values.forEach((v,i)=>{if(v!==null)lastGood[i]=v});
  series.push({t,source:t-38,values:blank?values.map(()=>null):values,blank});
  while(series.length>1&&series[0].t<t-62000)series.shift();
}
function restart(){series=[];lastGood=[];link=true;bad=false;pause=false;seq=0;const now=Date.now();for(let n=60000;n>=0;n-=config.step)sample(now-n);controls()}
const fmt=(v,i)=>v==null?'—':i===4?(v?'运行':'停止'):(i<3?v.toFixed(1):v)+units[i];
const pill=q=>'<span class="pill dot q'+q+'">'+qNames[q]+'</span>';
const goodFrame=()=>series.findLast(f=>!f.blank);
function chart(now){
 const svg=$('plot'),w=svg.clientWidth||440,h=svg.clientHeight||170;
 const span=windowSeconds*1000,key=[w,h,span,selected,seq,series.at(-1).t,Math.floor(now/1000)].join('/');
 if(key===lastChart)return;
 lastChart=key;
 const pts=series.filter(f=>f.t>=now-span),ys=pts.map(f=>f.values[selected]).filter(v=>v!==null);
 const min=ys.length?Math.floor(Math.min(...ys))-1:0,max=ys.length?Math.ceil(Math.max(...ys))+1:2;
 const left=selected===3?51:40,right=w-12,base=h-29;
 let out='';
 const text=(x,y,label,align='end')=>'<text fill="var(--muted)" x="'+x+'" y="'+y+'" font-family="Consolas,monospace" font-size="12" text-anchor="'+align+'">'+label+'</text>';
 for(let k=0;k<=4;k++){
 const y=13+(base-13)*k/4;
 out+='<path d="M'+left+' '+y+'H'+right+'" stroke="var(--rule)"/>'+text(left-8,y+4,(max-(max-min)*k/4).toFixed(1))}
 const ticks=w>395?(windowSeconds===15?3:4):2;
 for(let k=0;k<=ticks;k++){const f=k/ticks;out+='<path d="M'+(left+f*(right-left))+' 13V'+base+'" stroke="#e8e8e2"/>'+text(left+f*(right-left),h-7,stamp(now-span+f*span),f===0?'start':f===1?'end':'middle')}
 let run=[],prev;
 function flush(){
  if(run.length){
   const line=run.map(([x,y])=>x+','+y).join(' '),[x,y]=run.at(-1);
   out+='<polyline points="'+line+'" stroke="var(--trace)" stroke-linejoin="round" stroke-width="2" fill="none"/><circle cx="'+x+'" cy="'+y+'" r="3.7" fill="var(--trace)" stroke="white" stroke-width="1.2"/>';run=[]}}
 for(const p of pts){
 const v=p.values[selected];
 if(v==null||(prev&&p.t-prev>config.step*1.8))flush();
 if(v!=null)run.push([left+(p.t-now+span)*(right-left)/span,13+(max-v)*(base-13)/(max-min)]);prev=p.t}
 flush();if(!ys.length)out+=text(w/2,h/2,'暂无有效样本','middle');svg.innerHTML=out;
}
function controls(){
 $('drop').lastChild.textContent=link?'模拟断线':'恢复连接';
 $('pause').textContent=pause?'恢复数据':'暂停数据';$('pause').disabled=!link;
 $('bad').textContent=bad?'恢复 A 枪':'模拟坏值';$('bad').disabled=!link||pause;
 $('channelName').textContent=config.code;$('period').textContent=config.step+' ms';$('threshold').textContent='过期阈值 '+config.ttl/1000+' 秒';
}
function choose(i){selected=i;$('signal').value=String(i);draw()}
function draw(){
 if(!core||!series.length)return;
 const now=Date.now(),f=goodFrame(),age=Math.max(0,now-f.t);
 const quality=signals.map((_,i)=>core.quality(+link,+(f.values[i]!=null),Math.min(age,4294967295),config.ttl));
 const count=quality.filter(q=>q===0).length,q=quality[selected];
 $('machineState').textContent=quality[4]?qNames[quality[4]]:f.values[4]?'运行中':'停止';
 $('machineState').className='stationState q'+quality[4];
 for(let i=0;i<2;i++){
  const readout=$('gun'+i),button=readout.parentElement;
  readout.textContent=quality[i]?qNames[quality[i]]:fmt(f.values[i],i);
  button.dataset.q=quality[i];
  button.setAttribute('aria-pressed',String(i===selected));
  $('wire'+i).setAttribute('class','wire q'+quality[i]);
 }
 $('link').className='dot q'+(!link?3:pause?2:0);$('link').textContent=!link?'已断开':pause?'已暂停':'已连接';
 $('ok').innerHTML=count+'<span class="unit">/ 5</span>';
 $('qualityNote').textContent=count===5?'全部质量良好':(5-count)+' 个点位不可用';
 $('age').innerHTML=(age/1000).toFixed(1)+'<span class="unit">秒</span>';
 $('reading').textContent=q===0?fmt(f.values[selected],selected):'—';$('readingQuality').innerHTML=pill(q);
 $('sourceTime').textContent=stamp(f.source,true);$('receiveTime').textContent=stamp(f.t,true);
 $('legend').textContent=signals[selected]+units[selected];
 const msg=!link?'通道已断开。检查连接，恢复后等待新样本。':age>=config.ttl?'数据已过期。当前值已停用，请检查数据源。':pause?'通道仍连接，采样暂停。达到阈值后读数失效。':bad?'A 枪读数无效，请核对传感器与源记录。':'采样正常，未发现异常点位。';
 if($('advice').textContent!==msg)$('advice').textContent=msg;
 $('advice').className=quality.some(q=>q===1||q===3)?'error':count===5&&!pause?'':'caution';
 const search=$('filter').value.trim().toLowerCase();
 let shown=0;
 signals.forEach((name,i)=>{
 const r=$('point'+i);r.hidden=($('status').value==='alert'&&!quality[i])||!(name+addresses[i]).toLowerCase().includes(search);
 if(!r.hidden)shown++;r.className=i===selected?'current':'';
 const cells=r.cells;
 cells[2].textContent=quality[i]?'—':fmt(f.values[i],i);
 if(cells[3].dataset.q!==String(quality[i])){cells[3].innerHTML=pill(quality[i]);cells[3].dataset.q=quality[i]}
 cells[4].textContent=fmt(lastGood[i],i);
 cells[2].dataset.last='上次 '+cells[4].textContent;
 const toggle=cells[5].firstElementChild;
 toggle.textContent=i===selected?'查看中':'查看趋势';
 toggle.setAttribute('aria-pressed',String(i===selected));
 });
 $('totalShown').textContent=shown;
 $('emptyRows').hidden=!!shown;chart(now)
}
function tick(){
 const now=Date.now();$('clock').textContent=stamp(now);
 if(!core||!series.length)return;
 const due=now-series.at(-1).t;
 if(due>=config.step){
 if(!pause&&link)sample(now);
 else if(due<120000&&now-goodFrame().t<=61000)sample(now,true);
 }
 if(active==='monitor')draw();
 else if(active==='studio'&&document.body.dataset.view)updateDiagnostic()
}
function initMonitor(){
 document.querySelectorAll('[data-pick]').forEach(el=>el.addEventListener('click',()=>{
  choose(+el.dataset.pick);
  if(matchMedia('(max-width:920px)').matches)$('plot').scrollIntoView({block:'center'});
 }));
 const ranges=document.querySelectorAll('[data-range]');
 ranges.forEach(el=>el.onclick=()=>{
  windowSeconds=+el.dataset.range;
  ranges.forEach(b=>b.setAttribute('aria-pressed',String(b===el)));
  $('plot').setAttribute('aria-label','最近 '+windowSeconds+' 秒趋势图，异常时留空');
  draw();
 });
 signals.forEach((name,i)=>{
 $('signal').add(new Option(name,String(i)));
 const tr=$('points').insertRow();tr.id='point'+i;
 tr.innerHTML='<td>'+name+'</td><td class="mono">'+addresses[i]+'</td><td></td><td></td><td></td><td><button class="link" aria-label="查看'+name+'趋势">查看趋势</button></td>';
 tr.cells[0].dataset.id=String(i+1).padStart(2,'0');tr.cells[0].dataset.addr=addresses[i];
 tr.querySelector('button').onclick=()=>{choose(i);$('plot').scrollIntoView({block:'center',behavior:'smooth'})}
 });
 $('points').insertAdjacentHTML('beforeend','<tr id="emptyRows" hidden><td colspan="6">没有匹配的点位，请调整筛选条件。</td></tr>');
 $('signal').onchange=e=>choose(+e.target.value);
 $('status').onchange=$('filter').oninput=draw;
 $('drop').onclick=()=>{link=!link;pause=false;sample(Date.now(),!link);controls();draw()};
 $('pause').onclick=()=>{pause=!pause;if(!pause)sample(Date.now());controls();draw()};
 $('bad').onclick=()=>{bad=!bad;sample(Date.now());controls();choose(0)};
 $('resetCfg').onclick=()=>{$('code').value='WELD-02';$('cycle').value='1000';$('ttl').value='8';$('cfgError').textContent=''};
 $('config').onsubmit=e=>{e.preventDefault();const ttl=+$('ttl').value*1000,step=+$('cycle').value;
 if(ttl<step*2){$('cfgError').textContent='阈值不得低于 '+step*2/1000+' 秒。';return}
 $('cfgError').textContent='';config={code:$('code').value,step,ttl};restart();go('monitor');toast('已重启模拟通道，重新生成一分钟示例记录。')};
 restart();tick();setInterval(tick,250);window.addEventListener('resize',()=>{if(active==='monitor')draw()});
}
let version=0, timer, page=0, result=null,reviewed=false, historyList=[],loadGen=0;
function download(name,obj){
 const a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));
 a.href=url;a.download=name+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500)
}
function revision(){return 'R'+String(version).padStart(3,'0')}
function invalidate(){
 document.dispatchEvent(new Event('mapedit'));loadGen++;clearTimeout(timer);version++;result=null;reviewed=false;page=0;
 $('rev').textContent=revision();$('exportRow').hidden=true;$('proof').reset();$('proof').hidden=true;
 $('changes').textContent='—';$('reviewLabel').textContent='等待校验';$('result').textContent='正在校验…';$('detail').replaceChildren();$('explain').textContent='';$('badge').hidden=true;
 $('prev').hidden=$('next').hidden=true;$('engineMsg').textContent='';
}
function loadCase(name){
 $('first').checked=false;setMode();
 $('old').value=samples.before;
 $('new').value=name==='same'?samples.before:name==='new'?samples.before.replace('GUN_A','GUN_C'):samples[name];invalidate();validate()
}
function runCheck(a,b,initial=$('first').checked){
 const t=performance.now(),enc=new TextEncoder(),l=enc.encode(a),r=enc.encode(b);
 if(a.length>500000||b.length>500000)throw Error('单表不能超过 50 万字符，请分批导入。');
 const ptr=core.reserve_input(l.length+r.length);if(!ptr)throw Error('输入过长。');
 const input=new Uint8Array(core.memory.buffer,ptr,l.length+r.length);input.set(l);input.set(r,l.length);
 const len=core.inspect_maps(l.length,+initial);
 if(!len)throw Error('校验未返回有效结果，禁止复核。');
 const rows=new TextDecoder().decode(new Uint8Array(core.memory.buffer,core.output_ptr(),len)).trimEnd().split('\n');
 const [state,left,right,total]=rows.shift().split('\t');
 if(state!=='OK'&&state!=='ERR')throw Error('引擎返回格式异常');
 return {state,left:+left,right:+right,total:+total||0,rows,ms:(performance.now()-t).toFixed(2)}
}
function validate(){
 queueMicrotask(()=>document.dispatchEvent(new Event('checked')));
 const a=$('first').checked?'':$('old').value,b=$('new').value;
 try{result=runCheck(a,b)}catch(err){$('result').textContent=err.message;$('reviewLabel').textContent='输入无效';return}
 const {state,left,right,total,rows,ms}=result;
 $('engineMsg').textContent='Rust · 本次比对 '+ms+' ms';
 const valid=state==='OK';
 for(const [id,v] of [['old',left],['new',right]]){$(id+'Note').textContent=valid?v+' 个点位 · 通过校验':v?'发现 '+v+' 条提示':'通过校验'}
 $('changes').textContent=valid?total:'—';$('badge').hidden=valid&&!total;$('badge').textContent=valid?String(total):'!';
 $('reviewLabel').textContent=!valid?'点表存在错误':total?'点表有差异':'两表一致';
 $('result').textContent=valid?'比对结果 · '+total+' 项变更':'需修正 '+(left+right)+' 条提示';
 $('explain').textContent=!valid?'请先修正错误。单位不同时须核实源值换算，不可只改单位名称。':!total?'未发现新增、移除或换址。首次接入仍须现场核对设备。':'校验通过仅表示符合模板。请核查各行来源与物理接线，确认依据后再导出。';
 $('proof').hidden=!valid||!total;renderDetails()
}
function renderDetails(){
 const box=$('detail');box.replaceChildren();
 const {state,rows}=result, size=20;
 $('prev').hidden=$('next').hidden=rows.length<=size;$('prev').disabled=page===0;$('next').disabled=(page+1)*size>=rows.length;
 if(!rows.length){box.innerHTML='<p>两份表中的设备、属性和地址一致。</p>';return}
 if(state==='ERR'){
 for(const msg of rows.slice(page*size,(page+1)*size)){const d=document.createElement('div');d.className='issue';d.textContent=msg.replace('\t','表 · ');box.append(d)}
 if(rows.length<result.left+result.right)box.insertAdjacentHTML('beforeend','<p>每份表最多显示前 30 条提示。</p>');
 return}
 const tab=document.createElement('table');
 tab.innerHTML='<thead><tr><th>位置</th><th>变更类型</th><th>设备及属性</th><th>基准地址</th><th>候选地址</th></tr></thead>';
 const body=tab.createTBody();
 for(const msg of rows.slice(page*size,(page+1)*size)){
 const [n,part,addr]=msg.split('　'),[kind,target]=part.split(' '),[a,b]=addr.split(' → ');
 const tr=body.insertRow();
 for(const [i,s] of [n,kind,target,kind==='新增'?'—':a,kind==='移除'?'—':b||a].entries()){
 const td=tr.insertCell();td.textContent=s;td.className=i===1?'warn':i>1?'mono':''}
 }
 box.append(tab)
}
function historyView(){
 $('redact').disabled=!historyList.length;
 $('history').replaceChildren();
 if(!historyList.length)$('history').innerHTML='<tr><td colspan="6" class="empty">本次会话还没有复核记录。</td></tr>';
 for(const item of historyList){
 const tr=$('history').insertRow();
 for(const val of [new Date(item.time).toLocaleTimeString('zh-CN'),item.version,item.decision,item.count,item.evidence+' · '+item.ref,item.note])tr.insertCell().textContent=val;
 }
}
function record(approve){
 if(!result||result.state!=='OK'||!result.total||reviewed||$('proof').hidden)return;
 const evidence=$('evidence').value,ref=$('docid').value.trim(),note=$('why').value.trim();
 if(!note||note.length<4)return toast('请填写至少 4 个字的复核理由。');
 if(approve&&(!evidence||!ref||!$('ack').checked))return toast('请补齐依据类型、编号，并勾选已核对。');
 historyList.unshift({time:new Date().toISOString(),version:revision(),decision:approve?'通过':'退回',count:result.total,evidence:evidence||'未提供',ref:ref||'—',note});
 historyList=historyList.slice(0,50);reviewed=approve;historyView();document.dispatchEvent(new Event('decision'));
 $('proof').hidden=true;$('exportRow').hidden=!approve;
 $('explain').textContent=approve?'已完成本地复核。导出的是候选表数据，文件含原始地址，请妥善保管。':'已退回。请修改点表后再提交复核。';
 $('changes').textContent=approve?'0':String(result.total);$('badge').hidden=approve;$('reviewLabel').textContent=approve?'本次变更已复核':'已退回，等待修正';
 toast(approve?'已记录复核结论，可导出配置。':'已记录退回原因。')
}
function setMode(){
 const first=$('first').checked;
 $('old').parentElement.hidden=first;$('editors').classList.toggle('single',first);
 $('firstTip').textContent=first?'每个候选点位均按新增处理，请逐项复核。':'日常变更必须提供两份点表。';
}
function initMap(){
 $('first').onchange=()=>{setMode();invalidate();validate()};
 for(const [id,label] of [['old','基准点表'],['new','候选点表']]){
 const card=document.createElement('div');card.className='panel edit';
 card.innerHTML='<div class="row"><h2>'+label+'</h2><button id="'+id+'Open">导入 CSV</button></div><input type="file" hidden accept=".csv,.txt" id="'+id+'File"><textarea spellcheck="false" wrap="off" aria-label="'+label+'" id="'+id+'"></textarea><small id="'+id+'Note"></small>';
 $('editors').append(card);const el=$(id);
 el.oninput=()=>{invalidate();timer=setTimeout(validate,160)};
 $(id+'Open').onclick=()=>$(id+'File').click();
 $(id+'File').onchange=async e=>{
 const file=e.target.files[0];if(!file)return;
 e.target.value='';invalidate();el.value='';const request=loadGen;
 try{
 if(file.size>2000000)throw Error('文件过大');
 const s=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
 if(request!==loadGen)return;
 el.value=s;validate()
 }catch{if(request===loadGen){validate();toast('无法导入，请使用 2 MB 以内的 UTF-8 文本。')}}
 }
 }
 $('example').onclick=()=>loadCase($('case').value);
 $('prev').onclick=()=>{page--;renderDetails()};$('next').onclick=()=>{page++;renderDetails()};
 $('proof').onsubmit=e=>{e.preventDefault();record(true)};
 $('reject').onclick=()=>record(false);
 $('export').onclick=()=>{
 if(!reviewed||!result)return;
 const points=$('new').value.trim().split('\n').slice(1).filter(s=>s.trim()).map(s=>{const [asset,property,address,type,unit]=s.split(',').map(x=>x.trim());return {asset,property,address,type,unit}});
 download('edge-'+revision(),{schema:'edge.review/1',mode:'read-only',initial:$('first').checked,review:historyList[0],points})
 };
 $('redact').onclick=()=>download('edge-reviews',historyList.map(({time,version,decision,count,evidence})=>({time,version,decision,count,evidence})));
 historyView();loadCase('after')
}
try{
 const bytes=Uint8Array.from(atob(module64),c=>c.charCodeAt(0));
 core=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
 $('core').textContent='Rust / WASM · 离线';
 initMap();initMonitor();
 document.querySelectorAll('[data-view],[data-go]').forEach(btn=>btn.onclick=()=>go(btn.dataset.view||btn.dataset.go));
}catch(e){$('fatal').hidden=false;$('core').textContent='引擎初始化失败';console.error(e)}
