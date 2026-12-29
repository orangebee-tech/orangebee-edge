'use strict';
const all=q=>Array.from(document.querySelectorAll(q));
function make(tag,text,cls){
 const e=document.createElement(tag);
 if(text!=null)e.textContent=text;
 if(cls)e.className=cls;
 return e;
}
function action(text,fn,cls=''){
 const b=make('button',text,cls);b.type='button';b.onclick=fn;return b;
}
function gridTable(headers,rows){
 const table=make('table'),head=table.createTHead().insertRow(),body=table.createTBody();
 headers.forEach(k=>head.append(make('th',k)));
 for(const data of rows){
  const row=body.insertRow();
  data.forEach(item=>{const cell=row.insertCell();if(item instanceof Node)cell.append(item);else cell.textContent=item??'—'});
 }
 return table;
}
const samplePlan={planName:'焊装工位接入',vendor:'',amount:1,protocol:'',interval:1000,destination:'MES',props:Object.keys(propDefs)};
let plan={...samplePlan},tab='table',sheetPage=0,selection=null,rows=[],delta=[],stage=null,undo=null,mode='local',replyId=0,sourceDemo=true,diagnosing=false;
let lastVersion=-1,valid=false;
const stageBox=$('staging'),planBox=$('planBox');
const labelOf=r=>r.asset==='ST02.GUN_A'&&r.prop==='temperature'?'A 枪温度':r.asset==='ST02.GUN_B'&&r.prop==='temperature'?'B 枪温度':propName(r.prop);
const brief=r=>r.asset+' · '+labelOf(r);
const baseline=()=>$('first').checked?'':$('old').value;
let newTask=false;
const snapshotSheet=()=>({old:$('old').value,next:$('new').value,first:$('first').checked,demo:sourceDemo,at:version+1,plan});
const needsAddr=()=>$('first').checked&&rows.length&&rows.some(r=>!r.address);
const returned=()=>historyList[0]?.version===revision()&&historyList[0]?.decision==='退回';
function resetChoice(){
 selection=null;all('[data-node]').forEach(n=>n.setAttribute('aria-pressed','false'));
 $('context').textContent='当前工程 · '+revision();
}
function tabTo(t){
 tab=t;sheetPage=0;paintGrid();
}
function paintGrid(){
 const g=$('grid');g.dataset.sheet=tab;g.replaceChildren();
 all('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',String(tab===b.dataset.tab)));
 $('pointN').textContent=rows.length;
 $('deltaN').textContent=valid?delta.length:'—';
 const issues=result?.state==='ERR'?result.rows:[];
 let n=tab==='table'?rows.length:tab==='delta'?delta.length:0;
 const start=sheetPage*15,end=Math.min(n,start+15);
 $('backPage').hidden=start===0;$('morePage').hidden=end>=n;
 const note=!result?'等待校验':!valid?'存在错误 · 禁止复核':reviewed?'复核通过':returned()?'已退回，请修改':delta.length?'待人工复核':'与基准一致';
 $('gridNote').textContent=(n?'第 '+(start+1)+'–'+end+' 行，共 '+n+' 行　/　':'')+note;
 if(tab==='log'){
  for(const text of [revision()+'　Rust 校验用时 '+(result?.ms||'—')+' ms',...issues.map(s=>s.replace('\t','表 · ')),...(!issues.length?[$('result').textContent,$('explain').textContent]:['每张表最多列出 30 条提示。'])])g.append(make('p',text));
  return;
 }
 if(!n){g.append(make('p',valid?'没有差异。':'请先检查原表和校验日志。'));return}
 if(tab==='delta'){
  g.append(gridTable(['变更','设备 / 点位','基准地址','候选地址'],delta.slice(start,end).map(c=>[c.kind,brief(c.row||c.was),c.was?.address,c.row?.address])));
  return;
 }
 const changed=new Map(delta.filter(d=>d.row).map(d=>[d.row.line,d.kind]));
 const t=gridTable(['行','点位名称','设备编号','候选地址','类型','单位','比对结果'],rows.slice(start,end).map(r=>{
  const issue=issues.some(s=>s.startsWith('候选\t第 '+r.line+' 行'));
  const status=valid?changed.get(r.line)||'一致':!r.address?'待补地址':issue?'错误':'待校验';
  return [r.line,action(labelOf(r)||'未知',()=>pickRow(r),'link'),r.asset,r.address||'—',r.type,r.unit,make('span',status,!r.address?'warn':issue?'q1':changed.has(r.line)?'diffMark':'subtle')];
 }));
 Array.from(t.tBodies[0].rows).forEach((tr,i)=>{
  tr.onclick=e=>{if(!e.target.closest('button'))pickRow(rows[start+i])};
  tr.classList.toggle('picked',selection===rows[start+i]);
 });
 g.append(t);
}
function showFlow(){
 $('undo').hidden=undo?.at!==version;
 const ctrls=[...new Set(rows.map(p=>p.address.split('.')[0]).filter(x=>/^[a-z]\w*$/i.test(x)))];
 $('projectTitle').textContent=plan.planName;
 $('vtag').textContent=revision();
 $('origin').textContent=sourceDemo?'示例工程':'本地草稿';
 $('srcLabel').textContent=plan.amount>1?plan.amount+' 台控制器':plan.vendor||((ctrls.length===1&&ctrls[0])||'控制器');
 $('srcDesc').textContent=plan.vendor&&plan.amount>1?plan.vendor:'采集源';
 $('destLabel').textContent=plan.destination||'待选目标';
 $('edgeDesc').textContent=plan.interval?'采样 '+plan.interval+' ms':'周期待确认';
 $('wireLabel').textContent=plan.protocol||'拟采集';
 const names=[$('srcLabel').textContent,'OrangeBee Edge',$('destLabel').textContent];
 $('tree').replaceChildren(...names.map((v,i)=>action(v,()=>{go('studio');pickNode(i)},'treeNode')));
 $('flowSummary').textContent=(plan.amount?plan.amount+' 台控制器':'数量待确认')+'　/　'+plan.props.length+' 类信号';
 $('reviewBtn').textContent=reviewed?'导出配置':returned()?'退回修改':valid&&delta.length?'复核 '+delta.length+' 项':valid?'查看原表':'修正点表';
}
function refreshWorkspace(){
 if(!core)return;
 if(lastVersion!==version){
  lastVersion=result?version:-1;resetChoice();
  rows=parsePoints($('new').value);
  valid=result?.state==='OK';
  delta=valid?compareRows(parsePoints(baseline()),rows):[];
  sheetPage=0;tab=valid||needsAddr()?'table':'log';analyse();
 }
 showFlow();paintGrid();
}
function begin(title,source='工程分析'){
 replyId++;diagnosing=false;
 const box=$('feed');box.replaceChildren();
 box.append(make('small',source+'　/　'+revision(),'byline'),make('h3',title));
 box.scrollTop=0;return box;
}
function addButtons(box,...buttons){
 const el=make('div',null,'replyActions');el.append(...buttons);box.append(el);
}
function showReview(){
 go('map');if(valid&&delta.length&&!returned())$('proof').parentElement.scrollIntoView({block:'center'});
}
function focusAssistant(){
 if(matchMedia('(max-width:1060px)').matches)$('copilot').scrollIntoView({block:'start'});
}
function analyse(){
 if(!result){begin('暂时无法校验').append(make('p',$('result').textContent));return}
 if(!valid){
  if(needsAddr()){
   const missing=rows.filter(r=>!r.address);
   const box=begin(missing.length+' 个点位待补地址','首次建表');
   box.append(make('p','已建立 '+rows.length+' 行草稿。设备代号为占位符，请按工程图纸核对。可点选表格逐行填写，或导入补齐后的 CSV。'),make('p','地址为空时不能复核或导出配置。'));
   addButtons(box,action('填写下一行',()=>{tabTo('table');sheetPage=Math.floor(rows.indexOf(missing[0])/15);paintGrid();pickRow(missing[0])},'primary'),action('导入 CSV',openImport));
   return;
  }
  const box=begin('有 '+(result.left+result.right)+' 个校验问题','Rust 点表校验');
  for(const m of result.rows.slice(0,4))box.append(make('p',m.replace('\t','表 · '),'proofLine'));
  box.append(make('p','请核对原始点表。单位不一致时，要先确认实际数值是否需要换算。'));
  addButtons(box,action('编辑原表',()=>go('map'),'primary'),action('完整日志',()=>tabTo('log')));return;
 }
 const pair=findSwap(delta),items=pair.length?pair:delta.slice(0,3);
 const box=begin(pair.length?'两个点位的地址互换了':delta.length?'发现 '+delta.length+' 项点表变更':'点表与基准一致','本地比对');
 if(pair.length)box.append(make('p','候选表第 '+pair.map(c=>c.row.line).join('、')+' 行均通过格式校验，但两路信号的来源相反。'));
 else box.append(make('p',$('first').checked?'首次接入，没有旧表。请核实每个点位的设备归属。':delta.length?'逐项核对接线和变更工单。':'没有新增、移除或换址。仍需现场确认信号来源。'));
 for(const c of items){
  const ev=make('div',null,'evidence');
  ev.append(make('b',labelOf(c.row||c.was)),make('small',c.kind+' · 第 '+(c.row||c.was).line+' 行'),make('code',(c.was?.address||'—')+' → '+(c.row?.address||'—')));
  box.append(ev);
 }
 if(delta.length>items.length)box.append(make('p','另有 '+(delta.length-items.length)+' 项变更，见完整清单。'));
 if(returned())box.append(make('p','已退回，请按复核记录修改点表。'));
 else if(reviewed)box.append(make('p','本版本已在本地复核。'));
 else if(pair.length)box.append(make('p','若现场未改线，可预览恢复基准地址。若已改线，保留候选表并提交依据。'));
 if(delta.length)addButtons(box,action('定位变更',()=>{tabTo('delta');$('grid').scrollIntoView({block:'nearest'})}),action(reviewed?'查看结论':returned()?'修改点表':'人工复核',showReview));
 if(delta.some(c=>c.kind==='换址')&&!reviewed)box.append(action('预览修订建议 →',suggest,'textAction'));
}
function pickRow(r){
 resetChoice();selection=r;$('context').textContent=brief(r);
 const d=delta.find(x=>x.row===r);
 const box=begin(labelOf(r),'候选表 · 第 '+r.line+' 行');
 box.append(make('p',r.asset+'  /  '+r.prop),make('code',r.address),make('p','数据类型 '+r.type+'，单位 '+r.unit+'。'+(!valid?'当前表校验未通过。':d?.was?'原地址为 '+d.was.address+'。':d?'首次出现此点位。':'与基准地址一致。')));
 if(valid&&d?.was)box.append(make('p','核对控制器符号表，再对照采样记录检查信号归属。'));
 const form=make('form'),input=make('input'),save=make('button','保存地址');
 form.id='setAddr';input.placeholder='输入已核实的源地址';input.value=r.address;input.required=true;
 input.setAttribute('aria-label','候选源地址');input.maxLength=120;input.pattern='[a-zA-Z][A-Za-z0-9_.:\\-]*';
 form.append(input,save);box.append(form);
 const at=version;
 form.onsubmit=e=>{
  e.preventDefault();
  if(at!==version||!form.reportValidity())return;
  const lines=$('new').value.split('\n'),cells=lines[r.line-1].split(',');
  if(cells.length!==5)return toast('请在原表修正列数。');
  if(input.value===cells[2])return toast('地址未变化。');
  cells[2]=input.value;lines[r.line-1]=cells.join(',');
  undo=snapshotSheet();setSheet(undo.old,lines.join('\n'),undo.first,false);
 };
 addButtons(box,action('检查全表',analyse),action('定位原文',()=>{go('map');const t=$('new'),lines=t.value.split('\n'),start=lines.slice(0,r.line-1).join('\n').length+1;t.focus();t.setSelectionRange(start,start+lines[r.line-1].length);t.scrollTop=(r.line-2)*25}));
 all('#grid tbody tr').forEach((tr,i)=>tr.classList.toggle('picked',rows[sheetPage*15+i]===r));focusAssistant();
}
function pickNode(i){
 resetChoice();selection=i;
 all('[data-node]')[i].setAttribute('aria-pressed','true');
 $('context').textContent=all('[data-node] b')[i].textContent;
 const box=begin($('context').textContent,'工程对象');
 box.append(make('p',[
 '方案中有 '+(plan.amount||'数量待确认的')+' 台控制器。协议为 '+(plan.protocol||'待确认')+'。当前候选表共 '+rows.length+' 行，设备编号需与现场对照。',
 '网关计划按 '+(plan.interval?plan.interval+' ms':'待确认的周期')+' 采集。'+(valid?'候选表通过规则校验，变更 '+delta.length+' 项。':'请先修复点表错误。')+'采集监测使用独立模拟器。',
 '目标为 '+(plan.destination||'待确认')+'。需确定接口、鉴权方式、数据单位和失败重传策略。当前没有转发数据。'][i]));
 addButtons(box,action('编辑方案',()=>openPlan(plan)),action(i===1?'模拟监测':'检查点表',()=>i===1?go('monitor'):analyse()));
 all('#grid .picked').forEach(tr=>tr.classList.remove('picked'));focusAssistant();
}
function showPreview(rows,caption){
 $('preview').replaceChildren(gridTable(caption,rows.slice(0,10)));
 if(rows.length>10)$('preview').append(make('p','仅显示前 10 项，共 '+rows.length+' 项。'));
}
function previewImport(){
 stage=null;$('applyStage').disabled=true;$('preview').replaceChildren();
 const kind=$('loadMode').value;
 const first=kind==='first'||kind==='new'&&$('first').checked;
 $('stageWarning').textContent=(first?'首次建表，忽略基准表。':'日常变更，保留另一份点表。')+'确认后替换当前草稿，旧复核失效。仅保存在本次会话。';
 if(!$('raw').value.trim()){$('stageStatus').textContent='等待输入。';return}
 try{
  const csv=normaliseTable($('raw').value),ps=parsePoints(csv);
  const check=runCheck(kind==='old'?csv:first?'':$('old').value,kind==='old'?$('new').value:csv,first);
  $('stageStatus').textContent='识别 '+ps.length+' 个点位。'+(check.state==='OK'?'校验通过，'+check.total+' 项变更。':'有 '+(check.left+check.right)+' 条提示，只能导入草稿。'+check.rows[0]?.replace('\t','表 · '));
  showPreview(ps.map(r=>[r.asset,r.prop,r.address,r.type,r.unit]),headerFields);
  stage={csv,first,kind,at:version};$('applyStage').disabled=false;
 }catch(e){$('stageStatus').textContent=e.message}
}
function openImport(){
 $('inputOptions').hidden=false;$('stageTitle').textContent='导入点表';$('applyStage').textContent='确认导入草稿';
 $('loadMode').value=$('first').checked?'first':'new';$('raw').value='';$('upload').value='';
 previewImport();stageBox.showModal();
}
function suggest(){
 if(!valid||reviewed||!delta.some(c=>c.kind==='换址')){analyse();return}
 const pair=findSwap(delta),edits=pair.length?pair:delta.filter(c=>c.kind==='换址');
 const csv=proposed($('new').value,edits),check=runCheck(baseline(),csv);
 $('inputOptions').hidden=true;$('stageTitle').textContent='修订预览 · 恢复基准地址';
 $('stageStatus').textContent='仅修改候选表内以下 '+edits.length+' 个地址。'+(check.state==='OK'?'修改后与基准仍有 '+check.total+' 项差异。':'恢复会产生冲突，请手动核查。');
 $('stageWarning').textContent='请先确认现场未改线。此操作仅更新本地候选表，不改基准、不发布。';
 showPreview(edits.map(c=>[c.row.line,brief(c.row),c.row.address,c.was.address]),['行','点位','当前','拟改为']);
 stage={csv,kind:'fix',at:version,first:false};
 $('applyStage').textContent='应用到候选表';$('applyStage').disabled=check.state!=='OK';
 stageBox.showModal();
}
function setSheet(old,next,first,demo){
 $('old').value=old;$('new').value=next;$('first').checked=first;sourceDemo=demo;
 setMode();invalidate();validate();refreshWorkspace();
}
function applyStage(){
 if(!stage||stage.at!==version)return toast('版本已改变，请重新预览。');
 const {csv,first,kind}=stage;
 const previous=snapshotSheet();
 stageBox.close();
 undo=previous;
 setSheet(kind==='old'?csv:previous.old,kind==='old'?previous.next:csv,first,false);
 toast('草稿已更新。可撤销本次修改。');
}
function undoEdit(){
 if(undo?.at!==version)return;
 const u=undo;undo=null;plan=u.plan;setSheet(u.old,u.next,u.first,u.demo);toast('已还原为上一份点表草稿。');
}
const planKeys=['planName','vendor','amount','protocol','interval','destination'];
function readPlan(){
 const draft=Object.fromEntries(planKeys.map(k=>[k,$(k).value.trim()]));
 draft.props=all('#props input:checked').map(el=>el.value);
 return draft;
}
function planText(p){
 const missing=['厂商','数量','协议','采样周期','目标系统','采集信号'].filter((_,i)=>![p.vendor,p.amount,p.protocol,p.interval,p.destination,p.props.length][i]);
 return (missing.length?'请补充'+missing.join('、')+'。':'方案参数齐全。')+'还需核对真实地址和现场权限。';
}
function openPlan(draft,fresh=false){
 newTask=fresh;
 $('templateWarning').textContent=fresh?'新建将替换当前点表和方案，并清除复核状态。控制器编号为占位符，地址留空。可撤销一次。':'仅更新设计视图。原点表保持不变，需另行核对。';
 $('savePlan').textContent=fresh?'新建点表草稿':'更新设计视图';
 for(const key of planKeys)$(key).value=draft[key]||'';
 all('#props input').forEach(el=>el.checked=draft.props.includes(el.value));
 $('planNote').textContent=planText(draft);planBox.showModal();
}
function explainPlan(q){
 const p=extractPlan(q);
 const box=begin('接入方案草稿','本地参数提取');
 box.append(make('p',[p.vendor,p.amount?p.amount+' 台控制器':'',p.protocol,p.interval?p.interval+' ms':'',p.destination?'目标 '+p.destination:''].filter(Boolean).join(' · ')||'请补充设备型号和台数。'));
 box.append(make('p','采集信号　'+(p.props.map(propName).join('、')||'待确定')),make('p',planText(p)));
 const count=p.props.length*p.amount;
 box.append(make('p',count?'每台 '+p.props.length+' 个点，预计生成 '+count+' 行模板。地址留待现场核实。':'选择采集信号并填写台数后可生成空地址模板。'));
 addButtons(box,action('核对方案与模板',()=>openPlan(p,true),'primary'));
}
function updateDiagnostic(){
 if(!diagnosing||!$('diagText'))return;
 const f=goodFrame(),age=Math.min(4294967295,Math.max(0,Date.now()-f.t));
 const good=f.values.filter(v=>!core.quality(+link,+(v!=null),age,config.ttl)).length;
 $('diagText').textContent=config.code+'　'+good+' / 5 个有效点位。'+(!link?'通道已断开。':age>=config.ttl?'数据已过期。':pause?'采样暂停。':bad?'A 枪温度无效。':'模拟采集正常。');
}
function diagnose(){
 const box=begin('采集诊断','ST02 模拟器 · 独立于草稿');
 diagnosing=true;
 const text=make('p');text.id='diagText';box.append(text);updateDiagnostic();
 box.append(make('p','采样周期 '+config.step+' ms。连续 '+config.ttl/1000+' 秒未收到新数据将标记过期。断线时请先查通道，再查单个传感器。'));
 addButtons(box,action('打开模拟监测',()=>go('monitor')));
}
function route(id,q){
 if(id===1)analyse();
 else if(id===2)explainPlan(q);
 else if(id===3)diagnose();
 else if(id===4&&selection!==null)typeof selection==='number'?pickNode(selection):pickRow(selection);
 else if(id===5)suggest();
 else if(id===6){
  const box=begin('交付前检查','复核流程');
  box.append(make('p',!valid?'先处理表中错误。':reviewed?'复核已通过，可导出只读配置。':!delta.length?'没有可提交的变更。':'核对 '+delta.length+' 项差异，填写复核依据、编号与理由，逐项确认后导出只读配置。'),make('p','导出文件含源地址。此处不能发布或写入设备。'));
  addButtons(box,action('打开点表管理',showReview));
 }else begin('需要更明确的任务','离线识别').append(make('p','可以选中一个点位询问来源，或输入“接入 12 台西门子 PLC，每秒采集温度和节拍，发送到 MES”。此处不会执行设备写入。'));
 if(q)$('feed').prepend(make('div',q,'asked'));
 focusAssistant();
}
function classify(q){
 const bytes=new TextEncoder().encode(q),ptr=core.reserve_input(bytes.length);
 new Uint8Array(core.memory.buffer,ptr,bytes.length).set(bytes);
 const id=core.identify_task();
 if(/写入|下发|停机|启动设备|删除|强制|自动批准/.test(q))return 0;
 if(/接入|新建|采集/.test(q)&&/\d+\s*台|[一二三四五六七八九十两]台|MES|OPC\s*UA|modbus/i.test(q))return 2;
 return id;
}
function ask(q){
 if(!q){$('query').focus();return}
 if(mode==='model'){prepareModel(q);return}
 route(classify(q),q);
}
function startTask(){
 go('studio');resetChoice();const box=begin('要接入哪些设备？','新建接入任务');
 box.append(make('p','说明设备数量、要采集的信号和目标系统。我会提取可用参数，列出缺项，并生成待填地址的点表模板。'));
 const q='接入 12 台西门子 PLC，每秒采集温度、节拍、产量和运行状态，发送到 MES';
 box.append(action('使用示例任务',()=>{$('query').value=q;$('query').focus()},'textAction'));
 $('query').placeholder=q;focusAssistant();$('query').focus();
}
const provider=null; // Replaced only in the local model server response.
let pending=null;
function prepareModel(question){
 if(!provider)return;
 const context=JSON.stringify({question,工程:plan,版本:revision(),候选点数:rows.length,校验通过:valid,变更数:valid?delta.length:null,
  当前对象:typeof selection==='object'?selection:selection!==null?$('context').textContent:null,
  校验摘要:result?.rows.slice(0,5)},null,2);
 $('sendHost').textContent=provider.model+' · '+provider.host+'。本次仅发送下列工程内容和固定助手指令。';
 $('payload').textContent=context;
 pending={context,at:version,question};$('sendBox').showModal();
}
async function sendModel(){
 const {context,at,question}=pending;$('sendBox').close();
 if(at!==version||mode!=='model')return;
 const box=begin('正在请求模型…',provider.model),stamp=replyId;
 try{
  const response=await fetch('/ask',{method:'POST',headers:{'Content-Type':'application/json','X-Edge-Request':'manual'},body:context,signal:AbortSignal.timeout(45000)});
  if(!response.ok)throw Error('请求失败');
  const answer=await response.json();
  if(stamp!==replyId||at!==version||mode!=='model')return;
  begin('模型建议 · 需核实',provider.model);
  box.prepend(make('div',question,'asked'));
  box.append(make('p',answer.text,'modelReply'));
  addButtons(box,action('本地核对',analyse),action('提取方案',()=>explainPlan(question)));
  $('query').value='';
 }catch{
  if(stamp===replyId&&at===version&&mode==='model'){
   begin('未获得模型回复','连接失败').append(make('p','请检查服务地址、凭据和模型状态。没有自动重试或转发。'));
   addButtons(box,action('本地处理此任务',()=>route(classify(question),question)));
  }
 }
}
function setupStudio(){
 let opened;
 $('draftFiles').onclick=()=>{
  $('openProject').value='';$('loadNote').textContent='';$('loadProject').disabled=true;
  $('projectFiles').showModal();
 };
 $('saveProject').onclick=()=>download('OrangeBee-draft-'+revision(),{schema:'edge.draft/1',plan,initial:$('first').checked,baseline:baseline(),candidate:$('new').value});
 $('openProject').onchange=async e=>{
  $('loadProject').disabled=true;
  const f=e.target.files[0];if(!f)return;
  try{
   if(f.size>6500000)throw Error();
   const doc=readDraft(await f.text());
   if($('openProject').files[0]!==f)return;
   opened=doc;
   $('loadNote').textContent=doc.plan.planName+' · 候选表 '+parsePoints(doc.candidate).length+' 行';
   $('loadProject').disabled=false;
  }catch{$('loadNote').textContent='无法读取。请选择工作空间保存的工程草稿 JSON。'}
 };
 $('loadProject').onclick=()=>{
  undo=snapshotSheet();plan=opened.plan;$('projectFiles').close();
  setSheet(opened.baseline,opened.candidate,opened.initial,false);
  opened=null;
 };
 for(const [k,[name]] of Object.entries(propDefs)){
  const l=make('label'),el=make('input');el.type='checkbox';el.value=k;l.append(el,name);$('props').append(l);
 }
 all('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
 all('[data-tab]').forEach(b=>b.onclick=()=>tabTo(b.dataset.tab));
 all('[data-node]').forEach(b=>b.onclick=()=>pickNode(+b.dataset.node));
 all('[data-intent]').forEach(b=>b.onclick=()=>+b.dataset.intent===2?startTask():route(+b.dataset.intent,''));
 $('create').onclick=startTask;
 $('undo').onclick=undoEdit;
 $('backPage').onclick=()=>{sheetPage--;paintGrid()};$('morePage').onclick=()=>{sheetPage++;paintGrid()};
 $('reviewBtn').onclick=showReview;
 $('flowEdit').onclick=()=>openPlan(plan);
 $('planForm').oninput=()=>$('planNote').textContent=planText(readPlan());
 $('planForm').onsubmit=e=>{
  e.preventDefault();const next=readPlan();if(!next.planName)return;
  if(newTask){
   let csv;
   try{csv=templateOf(next)}catch(err){$('planNote').textContent=err.message;return}
   undo=snapshotSheet();plan=next;planBox.close();setSheet('',csv,true,false);return;
  }
  undo=null;plan=next;sourceDemo=false;planBox.close();showFlow();resetChoice();
  const box=begin('方案已更新','设计视图');
  box.append(make('p',planText(plan)),make('p','当前点表仍是原有的 '+rows.length+' 行。补齐 CSV 模板后，请选择首次建表或与相应的基准表比对。'));
  addButtons(box,action('查看方案',()=>openPlan(plan)),action('导入点表',openImport,'primary'));
 };
 $('template').onclick=()=>{
  try{
   const data=templateOf(readPlan());
   const a=make('a');a.href=URL.createObjectURL(new Blob(['\uFEFF',data],{type:'text/csv;charset=utf-8'}));a.download='OrangeBee-points-template.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500);
  }catch(e){$('planNote').textContent=e.message}
 };
 $('importBtn').onclick=$('attach').onclick=openImport;
 $('fillDemo').onclick=()=>{$('raw').value='设备编号,源地址,属性,单位,类型\nST02.GUN_A,PLC01.DB10.DBD4,温度,℃,FLOAT\nST02.GUN_B,PLC01.DB10.DBD0,温度,℃,FLOAT\nST02,PLC01.DB10.DBD8,节拍,s,float\nST02,PLC01.DB10.DBD12,累计件数,pcs,int\nST02,PLC01.DB10.DBX16.0,运行状态,-,bool';previewImport()};
 $('raw').oninput=$('loadMode').onchange=previewImport;
 $('upload').onchange=async e=>{
  const f=e.target.files[0];if(!f)return;
  $('raw').value='';previewImport();
  try{
   if(f.size>2000000)throw Error();
   const s=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer());
   if($('upload').files[0]!==f||!stageBox.open)return;
   $('raw').value=s;previewImport();
  }catch{$('stageStatus').textContent='无法读取。请选择 2 MB 以内的 UTF-8 文件。'}
 };
 $('applyStage').onclick=applyStage;
 $('ask').onsubmit=e=>{e.preventDefault();ask($('query').value.trim());if(mode==='local')$('query').value=''};
 $('query').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey){e.preventDefault();$('ask').requestSubmit()}};
 $('modelBtn').onclick=()=>$('modelBox').showModal();
 $('confirmSend').onclick=sendModel;
 if(provider){
  const toggle=action('启用大模型',()=>{
   mode=mode==='local'?'model':'local';toggle.textContent=mode==='local'?'启用大模型':'切回离线';
   $('modelName').textContent=mode==='local'?'本地识别':'外接模型';
   $('modelBox').close();analyse();
  });
  $('gatewaySetup').replaceChildren(make('h3',provider.model),make('p',provider.host+' · 仅输入框任务可发送。每次先预览内容并确认，快捷按钮始终在本地执行。'),toggle);
 }
 for(const [btn,name] of [['swapCase','after'],['conflictCase','example']]){
  $(btn).onclick=()=>{
   if(!sourceDemo&&!confirm('载入示例将替换本次草稿和接入方案。继续吗？'))return;
   undo=null;sourceDemo=true;plan={...samplePlan};loadCase(name);go('studio');
  };
 }
 document.addEventListener('mapedit',()=>{replyId++;lastVersion=-1});
 document.addEventListener('checked',()=>{
  if(active==='studio')refreshWorkspace();else {sourceDemo=false;$('origin').textContent='本地草稿'}
 });
 document.addEventListener('decision',()=>{lastVersion=-1;undo=null});
 $('example').addEventListener('click',()=>{undo=null});
 for(const id of ['new','old','first'])$(id).addEventListener('input',()=>{sourceDemo=false;undo=null});
 go('studio');
}
if(core)setupStudio();
