// The default view answers two questions separately. A valid packet is not
// independent confirmation of the value on a machine. Only a saved, matching
// sample in the current run can appear as an operator comparison.
const obDailyPages=['edge','watch','signals'];
const obDailyPage=id=>obDailyPages.includes(id);
function obAssess(s,devices){
 const groups=new Map(),items=[],byKind={off:0,waiting:0,issue:0,mismatch:0,matched:0,unchecked:0};
 let watch=60,recentBad=0,gaps=0,missingHistory=false;
 for(const r of s.rows){
   const device=devices[r.channel]?.device;
   if(!device||device.points.length!==r.points)throw Error('设备清单已变更，正在重新读取');
   const id=r.asset_id||'ch-'+r.channel;
   let a=groups.get(id);
   if(!a){a={id,name:r.display_name||r.asset||r.name,rows:[],points:[],bad:0,off:0,waiting:0,matched:0,wrong:0,count:0,last:0,delays:0,alarms:0};groups.set(id,a)}
   a.rows.push(r);a.alarms+=r.alerts||0;
   const h=r.window_health||{};
   if(r.running){
     if(!Number.isInteger(h.count)||!Number.isInteger(h.invalid)||!Number.isInteger(h.gaps))missingHistory=true;
     watch=Math.min(watch,h.count||0);recentBad+=h.invalid||0;gaps+=h.gaps||0;a.delays+=(h.invalid||0)+(h.gaps||0)
   }
   for(const [i,p] of device.points.entries()){
     const item={...obPointStatus(r,i),r,i,p,id,asset:a.name};
     byKind[item.kind]++;items.push(item);a.points.push(item);
     if(item.valid){a.count++;a.last=Math.max(a.last,item.at||0)}
     if(item.kind==='mismatch')a.wrong++;
     if(item.kind==='matched')a.matched++;
     if(item.kind==='issue')a.bad++;
     if(item.kind==='off')a.off++;
     if(item.kind==='waiting')a.waiting++
   }
 }
 const all=[...groups.values()];
 const affected=all.filter(a=>a.bad).length,stopped=all.filter(a=>a.off).length;
 const ok=all.filter(a=>a.count===a.points.length&&a.count>0).length;
 const active=all.some(a=>a.rows.some(r=>r.running)),valid=all.reduce((n,a)=>n+a.count,0);
 const stats=s.storage||{},issue=stats.error||stats.writeIssue||stats.syncIssue||stats.missed>0||stats.cursor?.recovered_unclean||s.rows.some(r=>r.alarm_storage==='error');
 const risk=stats.capacity?.warning, pending=s.rows.some(r=>r.retiring_poll);
 let process;
 if(stats.missed>0||stats.writeIssue||stats.error)process=['需检查数据保存',stats.missed>0?'有 '+stats.missed+' 条记录未保存。':'历史记录可能不完整，请检查。','bad'];
 else if(s.rows.some(r=>r.alarm_storage==='error'))process=['报警记录保存异常','请检查存储空间和写入权限。','bad'];
 else if(stats.cursor?.recovered_unclean)process=['上次异常退出','请核对停机期间的记录。','warn'];
 else if(stats.syncIssue)process=['上传中断','请检查网络和接收端。','warn'];
 else if(affected)process=[affected+' 台设备读数异常',valid+' / '+items.length+' 项有可用读数','bad'];
 else if(!active)process=['尚未采集',pending?'已停止接收，等待上次读取结束。':'当前没有新的读数。','idle'];
 else if(risk)process=['存储空间需检查','当前空间可能无法保留所需时长。','warn'];
 else if(stopped)process=['部分设备未采集',ok+' / '+all.length+' 台读数完整','warn'];
 else if(byKind.waiting||watch<2||missingHistory)process=['正在确认状态',valid+' / '+items.length+' 项已收到读数','idle'];
 else if(gaps||recentBad)process=['近期有间断','当前 '+ok+' / '+all.length+' 台读数完整','warn'];
 else process=['采集正常',ok+' 台设备持续更新，最近 '+watch+' 次读取完整。','good'];
 const problems=byKind.issue+byKind.mismatch;
 let proof;
 if(byKind.mismatch)proof=[byKind.mismatch+' 项核对有偏差','请对照当时的仪表数值。','bad'];
 else if(byKind.issue)proof=[byKind.issue+' 项暂不可用','异常读数已隐藏，恢复后再核对。','bad'];
 else if(!valid)proof=['暂无可核对的读数','收到数据后可与现场仪表比对。','idle'];
 else if(!s.project_id)proof=[valid+' 项有读数','尚无独立对照记录。','idle'];
 else if(!byKind.matched)proof=[valid+' 项读数可用','已通过采集检查，尚未与仪表核对。','idle'];
 else if(byKind.unchecked)proof=[valid+' 项读数可用',byKind.matched+' 项上次核对一致，'+byKind.unchecked+' 项未核对。','idle'];
 else if(valid<items.length)proof=[valid+' 项上次核对一致','其余读数不可用，暂时无法核对。','idle'];
 else proof=[byKind.matched+' 项核对一致','仅代表本次采集已核对的样本。','good'];
 return {all,items,byKind,valid,problems,active,process,proof,issue:!!issue,risk:!!risk,affected,gaps,recentBad,watch,pending}
}
// Daily UI
const obNode=(cls,...nodes)=>{const node=make('div',null,'ob-'+cls);node.append(...nodes.filter(x=>x!=null));return node};
const obText=(s,c)=>make('span',String(s),c?'ob-'+c:'');
const obTime=n=>n>0?efDate(n).split('.')[0]:'—';
const obTone=x=>({matched:'good',issue:'bad',mismatch:'bad',off:'idle',unchecked:'neutral',waiting:'idle'})[x.kind];
const obFlag=(label,tone)=>obNode('flag '+tone,obText('','dot'),obText(label));
let obRecovering=0,obFilter='all',obFocus='',obQuery='',obPage=0,obTarget=null,obCurrent=null,obDrawToken=0;
const obPageSize=()=>page7==='signals'?20:page7==='watch'?8:12;
function obOpenPoints(id='',filter='all'){
 obTarget={id,filter};
 if(page7!=='signals')go('signals');
 else{obInitialize(page7);obShow(efData,true)}
}
function obInitialize(page){
 obFocus=page==='signals'&&obTarget?obTarget.id:'';
 obFilter=page==='signals'&&obTarget?obTarget.filter:'all';
 obQuery='';obPage=0;obTarget=null;obCurrent=null;obDrawToken++;
}
function obSampleSite(s){
 return !!s&&(s.demo||s.mode==='bench')
}
function obDayHeader(s,model){
 const area=obCurrent?.shell.isConnected?obCurrent.actions:$('efActions');
 const part=s.rows.filter(r=>!r.running);
 const key=[page7,s.mode,s.fault,s.rows.length,part.length,s.rows.map(r=>r.generation).join('.')].join('-');
 if(area.dataset.draw===key&&area.childElementCount)return;
 area.dataset.draw=key;area.replaceChildren();
 if(!s.rows.length)return;
 if(page7!=='edge'){
   if(page7==='signals'&&s.project_id)area.append(efBtn('核对记录',()=>obHistory(),'','book'));
   return
 }
 const control=(start,range)=>efConfirm(range,start);
 if(!s.rows.every(r=>obCanOperate(s,r)))return;
 if(s.mode==='bench'){
   if(part.length)area.append(efBtn('启动模拟采集',()=>$('allBench').click(),'primary','run'))
 }else{
   if(part.length)area.append(efBtn(part.length===s.rows.length?'启动采集':'启动其余设备',()=>control(true,part),'primary','run'));
   if(model.active&&page7==='edge')area.append(efBtn('停止采集',()=>control(false,s.rows),'','stop'))
 }
 if(s.demo&&s.fault)area.append(efBtn('恢复模拟设备',async()=>{await request('project/lab',{...efSigned(),action:'restore'});obRecovering=Date.now()+35000;await efPull(true)},'primary','reload'));
 else if(s.demo&&page7==='edge'&&model.active)area.append(efBtn('模拟故障',obSimulation,'','bolt'));
}
function obSummary(m){
 const resolve=()=>{
   if(m.issue||m.risk)return obBasis();
   if(m.affected)return obOpenPoints('','issue');

   if(m.gaps||m.recentBad||m.process[2]==='good')return obBasis();
   if(page7!=='edge')return obBasis();
   if(m.active)return go('watch')
 };
 const render=(icon,tag,data,link,fn)=>{
   const [title,desc,tone]=data;
   return obNode('result '+tone,obNode('symbol',efIcon(icon,24)),obNode('statement',obText(tag,'label'),make('strong',title),obText(desc,'explain')),link?efLink(link,fn):null)
 };
 const already=page7==='signals'&&obFilter==='issue'&&!obFocus&&!obQuery;
 const link=m.issue||m.risk?'查看原因':m.affected?(already?null:'查看异常'):m.gaps||m.recentBad?'查看记录':m.process[2]==='good'?'查看依据':null;
 const next=m.problems?'issue':m.byKind.unchecked?'unchecked':'matched';
 return obNode('answers',render('bolt','运行状态',m.process,link,resolve),render(m.proof[2]==='good'?'check':m.proof[2]==='bad'?'info':'search','数据核对',m.proof,
    m.valid&&!m.affected&&(page7!=='signals'||(m.problems&&!already))?(m.problems?'查看偏差':m.byKind.unchecked&&efData.project_id?'核对读数':'查看读数'):null,()=>obOpenPoints('',next)))
}
function obDeviceFlag(a){
 if(a.bad)return obFlag(a.bad===a.points.length?a.points[0].label:a.bad+' 项读数异常','bad');
 if(a.off)return obFlag(a.off===a.points.length?'未采集':'部分未采集',a.count?'warn':'idle');
 if(a.waiting||a.rows.some(r=>!(r.window_health?.count>=2)))return obFlag('正在确认','idle');
 if(a.delays)return obFlag('近期有间断','warn');
 return obFlag('持续更新','good')
}
function obDeviceCheck(a){
 if(a.wrong)return obFlag(a.wrong+' 项有偏差','bad');
 if(!a.count)return obText('暂无读数','muted');
 if(a.matched<a.count)return obText((a.count-a.matched)+' 项未核对','muted');
 return obFlag(a.matched+' 项上次一致','good')
}
function obAction(text,fn,key){
 const b=efLink(text,fn);b.dataset.dailyKey=key;
 if(text==='停止')b.classList.add('ef-stop-link');
 return b
}
const obPriority=item=>({issue:0,mismatch:1,waiting:2,unchecked:3,matched:4,off:5})[item.kind];
function obFleet(rows){
 return efTable(['设备','采集状态','可用读数','数据核对','最近更新','操作'],rows.map(a=>{
   const stopped=a.rows.filter(r=>!r.running),start=!!stopped.length;
   const buttons=obNode('links',obAction('配置与调试',()=>efNavigate(a.rows[0],'device'),'detail-'+a.id),obAction('读数',()=>obOpenPoints(a.id),'read-'+a.id));
   if(efData.mode!=='bench'&&a.rows.every(r=>obCanOperate(efData,r)))buttons.append(obAction(start?'启动':'停止',()=>efConfirm(start?stopped:a.rows,start),'start-'+a.id));
   else if(efData.mode==='bench')buttons.append(obAction('联调',()=>selectChannel(a.rows[0].channel,false),'open-'+a.id));
   return [obAction(a.name,()=>efNavigate(a.rows[0],'device'),'asset-'+a.id),obDeviceFlag(a),a.count+' / '+a.points.length,obDeviceCheck(a),obText(obTime(a.last),'time'),buttons]
 }),'ob-grid')
}
function obWall(rows){
 return obNode('wall',...rows.map(a=>{
   const values=a.points.slice().sort((x,y)=>obPriority(x)-obPriority(y)).slice(0,4);
   const details=values.map(item=>obNode('measure',obText(item.p.name),!item.valid?obText(item.label,item.kind==='off'||item.kind==='waiting'?'muted':'error'):obNode('numeral',item.kind==='mismatch'?obText('上次有偏差','error'):null,make('b',obValue(item)))));
   const alert=a.alarms?obAction(a.alarms+' 条报警',()=>openAlarms(a.rows.find(r=>r.alerts)?.channel),'alarm-'+a.id):null;
   return obNode('machine',obNode('machineHead',make('h2',a.name),obDeviceFlag(a)),obNode('values',...details),
     obNode('machineFoot',alert||obText(a.last?'更新于 '+obTime(a.last):'暂无更新','muted'),obAction('查看全部 '+a.points.length+' 项',()=>obOpenPoints(a.id),'read-'+a.id)))
 }))
}
function obPointRows(rows){
 return efTable(['设备','数据项','当前读数','核对情况','更新时间','操作'],rows.map(item=>{
   const {r,i,p,asset,valid,proof,kind}=item,key=r.channel+'-'+i;
   const trend=obAction('趋势',()=>obOpenTrend(r.channel,i),'trend-'+key);
   const check=valid&&r.has_points?obAction(proof?'复核':'核对',()=>obCompare(item),'check-'+key):
     null;
   const status=proof?obAction(item.label,()=>obProof(item),'proof-'+key):obText(item.label);
   const flag=obNode('flag '+obTone(item),['matched','mismatch','issue'].includes(kind)?obText('','dot'):null,status);
   return [obText(asset,'asset'),p.name,obText(obValue(item),valid?'value':'muted'),flag,obText(obTime(item.at),'time'),obNode('links',check,trend)]
 }),'ob-grid ob-signals')
}
function obFiltered(m){
 const q=obQuery.trim().toLowerCase(),points=page7==='signals';
 const list=points?m.items:m.all;
 return list.filter(x=>(!obFocus||x.id===obFocus)&&(!q||(points?x.asset+' '+x.p.name:x.name).toLowerCase().includes(q)))
}
function obBucket(x){
 if(page7==='signals')return x.kind==='mismatch'?'issue':x.kind;
 return x.wrong||x.bad||x.delays?'issue':x.off?'off':x.waiting?'waiting':'running'
}
function obRender(){
 if(!obCurrent||!obCurrent.shell.isConnected)return;
 const {model:m,results,filters,info}=obCurrent;
 const list=obFiltered(m),counts={all:list.length};
 for(const x of list){const k=obBucket(x);counts[k]=(counts[k]||0)+1}
 for(const button of filters.children){
   const key=button.dataset.filter;
   button.setAttribute('aria-pressed',String(obFilter===key));
   button.lastChild.textContent=String(counts[key]||0)
 }
 const match=list.filter(x=>obFilter==='all'||obBucket(x)===obFilter);
 const size=obPageSize(),total=match.length,pages=Math.ceil(total/size);
 obPage=Math.max(0,Math.min(pages-1,obPage));
 const rows=match.slice(obPage*size,obPage*size+size);
 const label=page7==='signals'?'项':'台';
 info.textContent=total?'共 '+total+' '+label:'';
 const focus=results.contains(document.activeElement)?document.activeElement.dataset.dailyKey:null;
 const scroll=results.querySelector('.ef-scroll')?.scrollLeft||0;
 if(rows.length)results.replaceChildren(page7==='signals'?obPointRows(rows):page7==='watch'?obWall(rows):obFleet(rows));
 else results.replaceChildren(obNode('none',obText(!obFocus&&!obQuery&&obFilter==='issue'?'当前没有需要处理的异常':'没有符合条件的记录'),efLink('查看全部',()=>{obInitialize(page7);obShow(efData,true)})));
 if(pages>1){
   const change=n=>{obPage=n;obRender();obCurrent.shell.scrollIntoView({block:'start'})};
   const prev=obAction('上一页',()=>change(obPage-1),'prev'),next=obAction('下一页',()=>change(obPage+1),'next');
   prev.disabled=obPage===0;next.disabled=obPage+1===pages;
   results.append(obNode('pager',prev,obText((obPage+1)+' / '+pages),next))
 }
 const view=results.querySelector('.ef-scroll');if(view)view.scrollLeft=scroll;
 if(focus)[...results.querySelectorAll('[data-daily-key]')].find(b=>b.dataset.dailyKey===focus)?.focus({preventScroll:true})
}
function obShow(s,force=false){
 const m=obAssess(s,channels),box=$('efContent');
 if(!m.affected||s.fault)obRecovering=0;
 if(s.demo&&m.affected&&!m.issue&&obRecovering>Date.now())m.process=['正在重新连接','模拟信号已恢复，等待设备返回新读数。','warn'];
 obDayHeader(s,m);
 if(!m.items.length){
   obCurrent=null;
   if(box.querySelector('[data-empty-page="'+page7+'"]'))return;
   const state=page7==='edge'?obFirstDevice():emptyState7(page7);
   state.dataset.emptyPage=page7;box.replaceChildren(state);return
 }
 const points=page7==='signals';
 if(!obCurrent||!obCurrent.shell.isConnected){
   const filters=obNode('filters'),results=obNode('results'),info=obText('','count');
   const tools=obNode('tools'),header=obNode('summary'),shell=obNode('shell'+(page7==='watch'?' isWall':''),obNode('bar',filters,tools),results);
   const options=points?[['all','全部'],['issue','需处理'],['unchecked','未核对'],['matched','已核对']]:[['all','全部设备'],['issue','需处理'],['off','未采集']];
   for(const [key,label] of options){
     const btn=efBtn(label,()=>{obFilter=key;obPage=0;obRender()});
     btn.dataset.filter=key;btn.append(obText(0,'num'));filters.append(btn)
   }
   if(points){
     const picker=efSelect([['','全部设备'],...m.all.map(a=>[a.id,a.name])],obFocus,v=>{obFocus=v;obPage=0;obRender()},'按设备筛选');
     tools.append(picker)
   }
   if(points||m.all.length>8){
     const search=efInput('',points?'搜索设备或数据项':'搜索设备','search');
     search.setAttribute('aria-label',search.placeholder);search.value=obQuery;
     search.oninput=()=>{obQuery=search.value;obPage=0;obRender()};
     tools.append(obNode('search',efIcon('search',16),search))
   }
   if(page7==='watch'){
     for(const [id,title] of details7.watch)tools.append(efBtn(title,()=>go(id),'ef-link','clock'))
   }
   const actions=obNode('table-actions');
   actions.dataset.draw=$('efActions').dataset.draw||'';
   actions.append(...$('efActions').children);tools.append(actions);
   const foot=obNode('foot',info);
   box.replaceChildren(header,shell,foot);obCurrent={header,shell,filters,results,info,actions,model:m}
 }
 const key=JSON.stringify([m.process,m.proof]);
 if(force||obCurrent.last!==key){obCurrent.header.replaceChildren(obSummary(m));obCurrent.last=key}
 obCurrent.model=m;obRender()
}

const obUnit=u=>u&&u!=='-'?' '+u:'';
const obSampleTime=t=>efDate(t,true).split('.')[0];
function obProof(item){
 const x=item.proof,u=obUnit(item.p.unit);
 efDialog(item.asset+' · '+item.p.name,
    efNote((obSampleSite(efData)?'模拟数据。':'')+'仅代表 '+obSampleTime(x.at)+' 核对的这一次读数。',item.kind==='matched'?'ok':'warn'),
    efEl('two',efKV('当时采集值',x.value+u),efKV('参照值',x.reference+u),efKV('实际偏差',efNum(Math.abs(x.value-x.reference))+u),efKV('允许偏差',x.tolerance+u)),
    efEl('dialog-actions',efBtn('关闭',()=>$('efDialog').close()),efBtn('重新核对',()=>obCompare(item),'primary')))
}
async function obCompare(item){
 const {r,i,asset}=item,snapshot=efSigned(),turn=obDrawToken;
 const row=await request('project/freeze',{...snapshot,channel:r.channel,point:i,fingerprint:r.fingerprint});
 if(turn!==obDrawToken||page7!=='signals'||active!=='fieldCenter')return;
 if(row.quality!=='good'||!Number.isFinite(row.value)||row.epoch!==r.generation)throw Error('当前读数已变化或暂不可用，请刷新后重试。');
 const bit=row.type==='bool',u=obUnit(row.unit),demo=obSampleSite(efData);
 const name=efInput('','姓名或工号'),ref=efInput('','如 仪表编号或设备画面');
 if(window.obAccount?.id){name.value=window.obAccount.id;name.readOnly=true}
 const expected=efInput('',bit?'填写 0 或 1':'输入同一时刻的读数','number');
 const tolerance=efInput(bit?0:'','完全一致请填 0','number');
 tolerance.min='0';tolerance.readOnly=bit;
 const save=efBtn('保存核对结果',async()=>{
   if(!expected.value.trim()||!tolerance.value.trim()||![expected,tolerance].every(el=>Number.isFinite(el.valueAsNumber))||tolerance.valueAsNumber<0)throw Error('请填写参照读数和允许偏差。偏差不能小于 0。');
   if(bit&&![0,1].includes(expected.valueAsNumber))throw Error('开关状态请填写 0 或 1。');
   if(!ref.value.trim()||!name.value.trim())throw Error('请填写参照来源和核对人。');
   save.disabled=true;
   try{
     const {record:x}=await request('project/witness',{...snapshot,freeze:row.freeze,kind:'normal',witness:name.value.trim(),reference:ref.value.trim(),expected:expected.valueAsNumber,tolerance:tolerance.valueAsNumber,unit:row.unit});
     if(turn!==obDrawToken||page7!=='signals')return;
     const result=x.verified?'这次核对一致':'这次核对有偏差';
     const detail='采集值 '+obNumber(x.value)+u+'，参照值 '+x.expected+u+'，相差 '+efNum(Math.abs(x.difference))+u+'。';
     efDialog(result,efNote((demo?'模拟数据。':'')+detail+(x.verified?'仅代表这次抽查结果。':'请核实采样时间、单位和现场仪表。'),x.verified?'ok':'warn'),
       efEl('dialog-actions',efBtn('返回读数',()=>{$('efDialog').close();efPull(true)},'primary')))
   }finally{save.disabled=false}
 },'primary','check');
 efDialog('核对读数 · '+asset+' / '+row.name,
   obNode('sample',obNode('sampleName',obText('已选读数','muted'),make('strong',obNumber(row.value)+u)),obText(obSampleTime(row.received_ms||row.captured),'time')),
   obNode('instructions',obText((demo?'这是本机模拟数据，仅供练习。':'')+'请对照同一时刻、同一单位的独立读数。15 分钟内有效。')),
   efEl('two',efFormItem('参照读数'+u,expected),efFormItem('允许偏差'+u,tolerance),efFormItem('参照来源',ref),efFormItem('核对人',name)),
   efEl('dialog-actions',efBtn('重新取值',()=>obCompare(item),'','reload'),save))
}
async function obHistory(cursor){
 const x=await request('project/evidence',cursor?{digest:cursor.digest,watermark:cursor.watermark,before:cursor.before}:{},20000);
 const rows=x.records.filter(r=>['normal','change'].includes(r.kind)).map(r=>[obSampleTime(r.received_ms||r.captured),r.name,r.value+obUnit(r.unit),r.expected+obUnit(r.unit),efNum(Math.abs(r.difference))+obUnit(r.unit),r.witness,obFlag(r.verified?'一致':'有偏差',r.verified?'good':'bad')]);
 efDialog('核对记录',efNote((obSampleSite(efData)?'本机模拟。':'')+'每条记录对应一次抽查，包含之前采集时的记录。','neutral'),
   rows.length?efTable(['时间','数据项','采集值','参照值','偏差','核对人','结果'],rows):obNode('none',obText(cursor?'本页没有读数核对记录。':'暂无核对记录。可在读数旁选择「核对」。')),
   efEl('dialog-actions',cursor?efBtn('最新记录',()=>obHistory()):null,x.more?efBtn('更早记录',()=>obHistory(x)):null,efBtn('关闭',()=>$('efDialog').close(),'primary')))
}
$('efDialog').addEventListener('close',()=>{if(obDailyPage(page7)&&active==='fieldCenter'&&!efLoading)efPull()});
document.addEventListener('visibilitychange',()=>{
 if(active!=='fieldCenter'||!obDailyPage(page7)||$('efDialog').open)return;
 if(document.hidden){efTurn++;efLoading=false;$('efContent').classList.add('ob-paused')}
 else efPull(true)
});

function obBasis(){
 const m=obCurrent.model,s=efData,stats=s.storage||{},run=s.rows.filter(r=>r.running);
 const start=run.length?Math.max(...run.map(r=>r.run_since||0)):0;
 const storage=stats.missed>0?'有 '+stats.missed+' 条记录未保存':stats.error||stats.writeIssue?'保存异常':
   !stats.enabled||!stats.flow?'未获取保存状态':stats.flow.committed>0?'已保存 '+stats.flow.committed.toLocaleString('zh-CN')+' 条，未报告漏存':'等待首次保存';
 const device=m.all.filter(a=>a.delays||a.bad).map(a=>a.name).join('、');
 const detail=device?'近期出现间断或读数不可用的设备有 '+device+'。':'当前可用读数 '+m.valid+' / '+m.items.length+'。';
 const history=m.watch>1?'每路最近最多 60 次读取中，有 '+m.gaps+' 次间隔异常，'+m.recentBad+' 次读数不完整。':'暂时没有足够的连续读数。';
 efDialog('运行依据 · '+obTime(s.now),efNote((obSampleSite(s)?'本机模拟。':'')+detail,'neutral'),
   efKV('所选设备全部启动时间',start?obSampleTime(start):'未采集'),efKV('最近采集情况',history),efKV('本次服务启动后',storage),
   obNode('instructions',obText('这里检查设备是否持续更新。要确认数值是否准确，请在「实时读数」中与同一时刻的仪表读数核对。')),
   efEl('dialog-actions',efBtn('详细记录',()=>{$('efDialog').close();go(m.issue||m.risk?'storage':'quality')}),efBtn('知道了',()=>$('efDialog').close(),'primary')))
}
function obSimulation(){
 const rows=[['drop','密封测试台断线','检查该设备的读数是否隐藏。'],['bad','泄漏量超出量程','检查错误读数是否单独隐藏。'],['clock','空压机数据过期','检查旧读数是否停止显示。']];
 efDialog('模拟故障',efNote('只影响本机模拟设备。演练后点击「恢复模拟设备」即可恢复。','neutral'),
   ...rows.map(([action,name,hint])=>efEl('choice',efEl('identity',make('b',name),make('small',hint)),efBtn('开始模拟',async()=>{
     await request('project/lab',{...efSigned(),action});$('efDialog').close();await efPull(true)
   }))))
}
function obChooseSource(){
 write('efTitle','添加设备');
 const ways=[
  ['table','import','我有设备表格','上传 Excel 或 CSV，一次导入多台设备。'],
  ['manual','book','粘贴手册片段','粘贴 Modbus 寄存器表并核对各列。'],
  ['form','cable','我知道设备地址','选择设备类型，填写地址和需要查看的读数。'],
  ['json','stack','我有橙蜂工程文件','打开已导出的工程，检查变更后再使用。']
 ];
 const choices=ways.map(([id,icon,title,hint])=>{
   const b=efBtn('',()=>efAdd(id),'ob-way');
   b.append(obNode('wayIcon',efIcon(icon,23)),obNode('copy',make('b',title),obText(hint)),efIcon('arrow'));
   return b
 });
 const note=efData.demo?'这是本机模拟环境。外部设备只能预览，实际接入请使用现场工作区。':
  efData.mode==='site'?'确认后才会启动只读采集，不会向设备写入数据。':'这里可以检查和导出配置。实际接入请使用现场工作区。';
 $('efContent').replaceChildren(obNode('onboard',obProtocolStart(),make('h2','其他添加方式'),obNode('ways',...choices),
   obNode('smallprint',efIcon('info'),obText(note)),obNode('resources',efLink('协议市场',()=>go('market')),efLink('下载表格模板',efGetTemplate),efLink('查看设备模板',()=>go('library')),efLink('自定义通信格式',()=>go('forge')))))
}
