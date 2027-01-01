
// OrangeBee Edge / physical assets and acquisition groups. The browser never
// connects to an OT peer. It only renders and approves immutable local drafts.
const efPages=['edge','onboard','sources','assets','tags','strategy','diagnose','versions','watch','signals','inspect'];
const efTitles=['接入总览','添加设备','数据源','设备资产','测点清单','采集策略','联调诊断','部署运维','设备状态','实时读数','接入详情'];
const efQuality={bad_unit:'单位不符',substituted:'源值已替代',good:'有效',bad_decode:'解码失败',bad_type:'类型不符',bad_source:'源端坏质量',uncertain:'不确定',missing:'字段缺失',expired:'数据过期',bad_segment:'地址段异常',bad_time:'源时钟异常',missing_time:'缺少源时间',time_conflict:'同一时间值冲突',out_of_order:'时间倒退',counter_reset:'计数回退',out_of_range:'超出量程',awaiting_message:'等待新消息',offline:'断线'};
const efState={stopped:'未启动',online:'正常',waiting:'等待首帧',partial:'数据异常',offline:'连接中断',stale:'已过期'};
const efRoute={existing:'复用已有系统',gateway:'通过网关',direct:'直连设备'};
const efRouteText=d=>d?.source?.route==='sample'?'样本回放':efRoute[d?.source?.route]||(d?.protocol==='pi-web-api'?efRoute.existing:'路径待标注');
const efProto={'pi-web-api':'AVEVA PI Web API','modbus-tcp':'Modbus TCP','modbus-rtu':'Modbus RTU','s7':'Siemens S7','opc-ua':'OPC UA','https-json':'HTTPS JSON','http-json':'HTTP JSON','mqtt-json':'MQTT JSON','sparkplug-b':'Sparkplug B','tcp-frame':'TCP 定长帧'};
const efIconPath={
 asset:'M3 21V7h6v5l6-4v4l6-4v13H3ZM5 7V3h3v4M7 16v1m5-1v1m5-1v1',
 stack:'m12 3 10 5-10 5L2 8l10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5',
 bolt:'M2 12h5l3-9 4 18 3-9h5',
 clock:'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-8-5v5l4 2',
 disk:'M4 6v12c0 4 16 4 16 0V6M4 6c0-4 16-4 16 0S4 10 4 6Zm0 6c0 4 16 4 16 0',
 arrow:'M4 12h15m-6-6 6 6-6 6',
 plus:'M12 4v16M4 12h16',
 download:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
 import:'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4',
 check:'M5 12l4 4L19 6',
 cable:'M8 4v5M16 4v5M5 9h14v2a7 7 0 0 1-14 0V9Zm7 9v4',
 search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
 book:'M5 3h14v18H5zM9 3v18m3-13h4m-4 4h4',
 run:'M7 4l13 8-13 8Z',stop:'M5 5h14v14H5z',
 info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 8v.5M12 12v5',
 edit:'m5 15 11-11 4 4L9 19l-5 1 1-5Zm8-8 4 4',
 cloud:'M6 18a4.6 4.6 0 0 1-.7-9.1 7 7 0 0 1 13.6 1.8A3.7 3.7 0 0 1 18 18Z',
 reload:'M19 8a8 8 0 1 0 1 6M19 3v5h-5'
};
function efIcon(id,size=17){
 const ns='http://www.w3.org/2000/svg',s=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');
 for(const[k,v] of Object.entries({width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))s.setAttribute(k,v);
 p.setAttribute('d',efIconPath[id]||efIconPath.info);s.append(p);return s
}
const efDate=(n,day=false)=>{if(!(n>0))return '—';const t=new Date(n),z=(v,d=2)=>String(v).padStart(d,'0');return (day?z(t.getMonth()+1)+'-'+z(t.getDate())+' ':'')+z(t.getHours())+':'+z(t.getMinutes())+':'+z(t.getSeconds())+'.'+z(t.getMilliseconds(),3)};
const efNum=n=>Number.isFinite(n)?Number(n.toPrecision(7)).toLocaleString('zh-CN',{maximumFractionDigits:7}):'—';
const efSpan=n=>n==null?'—':n<1000?n+' ms':n<60000?efNum(Math.round(n/10)/100)+' 秒':efNum(Math.floor(n/60000))+' 分 '+Math.round(n%60000/1000)+' 秒';
const efMs=n=>n==null?'—':n<1000?n+' μs':efNum(Math.round(n/10)/100)+' ms';
const efSize=n=>n>=1048576?efNum(Math.round(n/104857.6)/10)+' MiB':n>=1024?efNum(Math.round(n/1024))+' KiB':n+' B';
const efText=(s,cls='')=>make('span',s,cls);
const efEl=(cls,...children)=>{const el=make('div',null,'ef-'+cls);el.append(...children.filter(n=>n!=null));return el};
function efBtn(text,fn,variant='',icon){
 const b=action(text,async e=>{try{await fn(e)}catch(err){efError(err)}},'ef-btn '+variant);
 if(icon)b.prepend(efIcon(icon));
 if(icon==='stop')b.classList.add('danger');
 return b
}
const efLink=(text,fn)=>efBtn(text,fn,'ef-link');
const efBadge=(text,state='')=>efText(text,'ef-pill '+state);
const efDot=(label,state)=>efEl('dot '+state,efText(''),efText(label));
const efRange=d=>{
 const seg=(d.segments||[]).map(s=>s.start+(s.count>1?'–'+(s.start+s.count-1):'')).join('、');
 if(d.protocol==='tcp-frame'){
    const size=Number.isInteger(d.size)?d.size+' 字节':'定长';
    const verify=d.checksum==='none'?'无校验':String(d.checksum||'').toUpperCase();
    return [d.source?.route==='sample'?'本机样本回放':'TCP 每次连接只接收一帧',size,verify].filter(Boolean).join(' · ')
 }
 if(d.protocol==='pi-web-api')return 'PI · '+d.points.length+' 个 WebId · '+(d.source?.security==='tls'?'HTTPS':'本机联调');
 if(d.protocol==='opc-ua')return (d.mode==='subscribe'?'订阅快照 · ':'批读 · ')+(d.source?.security==='None'?'本机匿名':'签名加密')+' · '+d.points.length+' 个节点';
 if(d.source?.topic)return d.source.topic;
 if(d.protocol==='s7')return 'DB'+d.db+' · 字节 '+seg;
 if(['http-json','https-json'].includes(d.protocol))return 'GET '+d.path;
 return (d.source?.route==='sample'?'本机样本回放 · ':'')+'站 '+d.station+' · FC0'+d.function+' · '+seg
};
function efGauge(done,total,cls=''){
 const el=efEl('gauge '+cls),line=efEl('fill');
 line.style.width=(total?Math.min(100,100*done/total):0)+'%';el.append(line);return el
}
function efTable(head,rows,cls=''){
 const table=gridTable(head,rows);table.className='ef-table '+cls;
 return efEl('scroll',table)
}
function efBlock(title,detail,extra){
 return efEl('card',efEl('heading',efEl('heading-name',make('h2',title),detail?efText(detail,'ef-detail'):null),extra))
}
function efKV(key,value){return efEl('kv',efText(key),value instanceof Node?value:make('b',value??'—'))}
function efNote(msg,type='warn'){return efEl('note '+type,efIcon(type==='ok'?'check':'info',17),efText(msg))}
function efEmpty(title,text,button){return efEl('empty',efIcon('cable',33),make('h3',title),make('p',text),button)}
function efError(err){
 const text=String(err?.message||err||'操作失败');
 if($('efDialog').open){const n=$('efDialogBody');n.querySelector('.ef-error')?.remove();n.prepend(efNote(text,'ef-error'));n.scrollTop=0;return}
 $('efNotice').hidden=false;$('efNotice').replaceChildren(efNote(text,'ef-error'));
}
function efDialog(title,...nodes){
 const modal=$('efDialog');write('efDialogTitle',title);
 $('efDialogBody').replaceChildren(...nodes.filter(Boolean));if(!modal.open)modal.showModal();
 const actions=modal.querySelector('.ef-dialog-actions');
 if(actions?.querySelector('.danger'))actions.querySelector('button:not(.danger)')?.focus({preventScroll:true});
 $('efDialogBody').scrollTop=0
}
$('efClose').onclick=()=>$('efDialog').close();
function efSave(filename,v,mime='application/json'){
 const a=make('a');a.href=URL.createObjectURL(new Blob([typeof v==='string'?v:JSON.stringify(v,null,2)],{type:mime}));a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2500)
}
function efStats(items){
 return efEl('stats',...items.map(([label,value,caption,icon,cls])=>efEl('stat '+(cls||''),efEl('stat-title',efText(label),efIcon(icon,18)),efEl('big',...(Array.isArray(value)?value:[value])),make('small',caption))))
}
const efCount=(a,b)=>[make('strong',efNum(a)),efText('/ '+efNum(b))];
function efGroups(rows,key){const map=new Map();for(const r of rows){if(!map.has(r[key]))map.set(r[key],[]);map.get(r[key]).push(r)}return [...map.values()]}
function efOverall(rows){return ['offline','stale','partial','waiting','stopped','online'].find(s=>rows.some(r=>r.state===s))||'stopped'}
const efBusyState=r=>['offline','stale','partial'].includes(r.state);
const efPick=r=>channels[r.channel]?.device||r.device;
const efDeviceInfo=r=>channels[r.channel]?.meta?.asset||{};
const efKey=r=>r.fingerprint||r.name;
let efData=null,efCurrent=0,efTurn=0,efLoading=false,efFilter='',efFilterState='all',efPageNum=0,efHistory=null,efLog=null,efMode='choose',efNextMode=null,efDraft=null,efPin=null,efGraph=[],efCached='',efGuard=0;
const efSigned=()=>({confirmed:true,session:efData.session,previous:efData.digest});
function efNavigate(r,target='diagnose',index=0){
 efCurrent=r.channel;efHistory=null;efGraph=[];selected5=r.channel;signal5=index;
 if(page7!==target)go(target);else efPull(true)
}
function efAdd(mode='choose'){efDraft=null;if(page7==='onboard'){efMode=mode;efOnboard()}else{efNextMode=mode;go('onboard')}}
function efActionBar(){
 const area=$('efActions'),s=efData,group=s.rows[efCurrent];area.replaceChildren();
 if(page7==='inspect'){
   if(s.project_id)area.append(efBtn('交付检查',efDelivery,'','check'));
   if(s.demo)area.append(efBtn('故障演练',efExercise,'','bolt'));
   if(s.mode==='bench')area.append(efBtn('设备模板',()=>go('library'),'','book'));
   area.append(efBtn('导入点表',()=>efAdd('table'),'','import'),efBtn('新增接入',()=>efAdd('form'),'primary','plus'))
 }else if(page7==='onboard'){
   return
 }else if(page7==='versions'){
   if(s.project_id)area.append(efBtn('交付检查',efDelivery,'','check'),efBtn('对照记录',()=>efProofs(),'','book'));
   if(s.mode!=='bench'&&s.rows.length)area.append(efBtn('导出当前工程',efExport,'','download'));
   area.append(efBtn('导入新版本',()=>efAdd('json'),'primary','import'))
 }else if(group){
   if(page7==='diagnose'&&group?.protocol==='pi-web-api')area.append(efBtn('比对 PI 原始历史',()=>efPiHistory(efData.rows[efCurrent])));
   if(page7==='diagnose'&&s.project_id)area.append(efBtn('对照记录',()=>efProofs(),'','check'));
   if(page7==='diagnose'&&s.project_id)area.append(efBtn('查曲线',()=>efSeries(s.rows[efCurrent]),'','clock'));
   if(page7==='diagnose')area.append(efBtn('查历史',()=>efShowHistory(s.rows[efCurrent]),'','book'));
   if(s.mode!=='bench'&&['diagnose','strategy','sources','assets'].includes(page7))area.append(efBtn('编辑工程',efEdit,'','edit'));
   if(page7==='tags')area.append(efBtn('导入点表',()=>efAdd('table'),'primary','import'));
   if(page7!=='diagnose'&&page7!=='tags')area.append(efBtn('新增接入',()=>efAdd('form'),'primary','plus'))
 }
}
function efOpen(target){
 obProtocolStop();
 efTurn++;efLoading=false;efFilter='';efFilterState='all';efPageNum=0;efLog=null;
 $('efNotice').hidden=true;$('efActions').replaceChildren();$('efContent').classList.remove('ob-paused');
 const daily=obDailyPage(target);if(daily)obInitialize(target);else obDrawToken++;
 if(target==='onboard'){efMode=efNextMode||'choose';if(!efNextMode)efDraft=null;efNextMode=null}
 $('efContent').replaceChildren(efEl('loading',efText(daily?'正在获取设备状态…':'正在读取本机工程…')));
 write('efTitle',efTitles[efPages.indexOf(target)]);write('efKicker',daily?'':'ORANGEBEE EDGE');
 write('core',daily?'':'Rust · 只读采集');write('origin',daily?'':'本机工作区');
 write('efScope','');write('efUpdated','');
 return efPull(true)
}
async function efPull(force=false){
 if(active!=='fieldCenter'||finished||(!force&&(efLoading||document.hidden||$('efDialog').open||['onboard','versions'].includes(page7))))return;
 const turn=++efTurn,page=page7;
 efLoading=true;
 try{
   const daily=obDailyPage(page);
   const data=await request('edge',daily?{daily:true}:{channel:efCurrent},daily?5000:10000);
   if(turn!==efTurn||page!==page7)return;
   if((efBackend.digest&&(efBackend.digest!==data.digest||efBackend.session!==data.session))||(efData&&efData.session!==data.session)){location.reload();return}
   efData=data;const r=data.rows[efCurrent]||data.rows[0];efCurrent=r?.channel??0;
   if(data.rows.length!==channels.length){await reload5();if(turn!==efTurn)return}
   if(daily){
     if(!force&&(efPointerDown||$('efDialog').open))return;
     $('plantLost').hidden=true;$('efContent').classList.remove('ob-paused');
     write('origin',obSampleSite(data)?'本机模拟':'只读采集');
     write('efKicker',obSampleSite(data)?'本机模拟':'');write('core','');
     write('efUpdated','更新于 '+obTime(data.now));write('efScope',obSampleSite(data)?'本机模拟数据':'');
     obShow(data,force);return
   }
   if(data.mode!=='bench'&&page==='versions')efLog=await request('project/log',{},10000);
   if(r&&page==='inspect'&&r.running&&data.rows.length<=40&&r.points<=40){
     const key=efKey(r)+'-'+r.generation;
     if(key!==efCached){efGraph=[];efCached=key}
     const points=await request('snapshot',{channel:r.channel,after:efGraph.at(-1)?.seq||0});
     if(turn!==efTurn||page!==page7)return;
     efGraph=[...efGraph,...points.samples.filter(p=>p.epoch===r.generation)].slice(-60)
   }else efGraph=[];
   if(turn!==efTurn||page!==page7)return;
   $('plantLost').hidden=true;
   write('efKicker',(data.demo?'本机协议演示':data.mode==='bench'?'设备测试台':data.mode==='file'?'文件模式':'现场工作区')+(data.project_id?'　/　'+data.project_id+'　·　R'+data.revision:''));
   write('origin',data.demo||data.mode==='bench'?'本机模拟数据':'现场工程');
   write('efUpdated','更新于 '+efDate(data.now));
   write('efScope',data.demo?'本机模拟数据 · Modbus TCP / HTTP JSON · 仅回环地址':data.mode==='bench'?'本机测试台 · 不连接现场设备':'仅按确认范围读取 · 测点时钟采用本机时区');
   if(force)efActionBar();
   if(page==='onboard'){efOnboard();return}
   if(page==='versions'){efVersions();return}
   if(!r){$('efContent').replaceChildren(efEmpty('还没有接入设备','导入已有点表，或选用协议模板。校验工程不会连接现场设备。',efBtn('建立第一个接入',()=>efAdd('form'),'primary','plus')));return}
   const prior=[...$('efContent').querySelectorAll('button')],focused=document.activeElement,position=prior.indexOf(focused);
   if(!force&&(efPointerDown||$('efDialog').open||$('efContent').querySelector(':is(input,select,textarea):focus')))return;
   const scrolls=[...$('efContent').querySelectorAll('div')].map(n=>n.scrollLeft);
   if(page==='inspect')efHome();else if(page==='diagnose')efDiagnose();else efBrowse();
   if(!force){
      [...$('efContent').querySelectorAll('div')].forEach((n,i)=>{if(scrolls[i])n.scrollLeft=scrolls[i]});
      const next=$('efContent').querySelectorAll('button')[position];
      if(next&&next.textContent===focused.textContent)next.focus({preventScroll:true})
   }
 }catch(err){
   if(turn!==efTurn)return;
   $('plantLost').hidden=obDailyPage(page);
   if(obDailyPage(page)){
     $('efContent').classList.remove('ob-paused');$('efActions').replaceChildren();write('efUpdated','更新中断');
     $('efContent').replaceChildren(efEmpty('暂时无法确认设备状态','已隐藏之前的读数。正在尝试恢复连接。',efBtn('重新连接',()=>efPull(true),'','reload')));return
   }
   if(page!=='onboard'||$('efContent').querySelector('.ef-loading'))$('efContent').replaceChildren(efEmpty('暂时读不到本机服务','当前值已隐藏，确认采集进程运行后重试。',efBtn('重新读取',()=>efPull(true),'','reload')));
   if(force)efError(err)
 }finally{if(turn===efTurn)efLoading=false}
}
let efPointerDown=false;
$('efContent').addEventListener('pointerdown',()=>efPointerDown=true);
for(const event of ['pointerup','pointercancel','blur'])window.addEventListener(event,()=>efPointerDown=false);
setInterval(()=>{if((obDailyPage(page7)||!efPointerDown&&!document.querySelector('#efContent :is(input, select, textarea):focus')))efPull()},2000);

function efPlot(samples,index){
 const series=samples.map(r=>r.values[index]),v=series.filter(Number.isFinite);
 if(v.length<2)return efEl('no-plot',efText('暂无连续读数'));
 const min=Math.min(...v),max=Math.max(...v),range=max-min||1;
 const ns='http://www.w3.org/2000/svg';
 const svg=document.createElementNS(ns,'svg');
 svg.setAttribute('viewBox','0 0 320 76');svg.setAttribute('preserveAspectRatio','none');svg.setAttribute('class','ef-plot');
 svg.setAttribute('role','img');svg.setAttribute('aria-label','最近 '+v.length+' 个有效读数，最小 '+efNum(min)+'，最大 '+efNum(max));
 function line(d,color,w,dash){
    const path=document.createElementNS(ns,'path');path.setAttribute('d',d);path.setAttribute('stroke',color);path.setAttribute('fill','none');path.setAttribute('vector-effect','non-scaling-stroke');path.setAttribute('stroke-width',w);if(dash)path.setAttribute('stroke-dasharray',dash);svg.append(path)
 }
 for(let y of [6,38,70])line('M0 '+y+' H320','#dae2e5',1,'3 3');
 let path='',connected=false;
 series.forEach((y,i)=>{
    if(!Number.isFinite(y)){connected=false;return}
    const pos=i*320/(series.length-1),level=max===min?38:70-64*(y-min)/range;
    path+=(connected?'L':'M')+pos.toFixed(2)+' '+level.toFixed(2);connected=true
 });line(path,'#277565',2.1);return svg
}
function efFleetTable(rows){
 const sel=efData.rows[efCurrent];
 const entries=efGroups(rows,'asset_id').map(items=>{
    const r=items[0],meta=efDeviceInfo(r),total=items.reduce((s,v)=>s+v.points,0),ok=items.reduce((s,v)=>s+v.ok,0),state=efOverall(items);
    const label=efEl('identity',efLink(r.asset,()=>efNavigate(r,'inspect')),make('small',meta.line?[r.asset_id,meta.line].join('  /  '):r.group_id));
    const src=efEl('identity',efText([...new Set(items.map(i=>efProto[i.protocol]||i.protocol))].join(' / ')),make('small',[...new Set(items.map(v=>v.source))].join(' · ')));
    return [label,src,efDot(state==='stopped'&&items.some(i=>i.running)?'部分启用':efState[state],state),efEl('ratio',efText(ok+' / '+total),efGauge(ok,total,ok<total?'warn':'')),efLink('诊断',()=>efNavigate(items.find(efBusyState)||r))]
 });
 const table=efTable(['设备 / 位置','连接','采集状态','有效测点',''],entries,'ef-fleet');
 efGroups(rows,'asset_id').forEach((items,i)=>{
    const tr=table.querySelector('tbody').children[i];
    if(items[0].asset_id===sel?.asset_id)tr.classList.add('selected');
    tr.onclick=e=>{if(!e.target.closest('button'))efNavigate(items[0],'inspect')};
 });
 return table
}
function efBudgetLine(a){
 const cap=a?.capacity;
 if(cap?.warning)return cap.summary;
 if(a?.flow?.uncommitted)return '待提交 '+efNum(a.flow.uncommitted)+' 帧';
 return '目标 '+a.retentionHours+' 小时 · '+(a.mode==='local'?'仅本机':'同步已启用')
}
function efStopLine(rows){
 const n=rows.filter(r=>r.retiring_poll===true).length;
 return n?n+' 组上轮轮询尚未结束。已发请求可能仍会返回，结果不会作为新读数入库。':''
}
function efHome(){
 const s=efData,a=s.storage,cur=a?.cursor,r=s.rows[efCurrent],dev=efPick(r);
 const stopped=s.rows.length-s.running,errors=s.rows.filter(efBusyState),up=s.rows.filter(row=>row.state==='online').length;
 const active=s.rows.filter(row=>row.running);
 const maxLag=Math.max(...active.map(row=>row.p95_lag??0),0);
 const issue=a?.error||a?.writeIssue||a?.missed>0||a?.syncIssue;
 const stats=efStats([
   ['采集设备',efCount(s.active_assets,s.assets),s.healthy_assets+' 台全部采集组正常','asset'],
   ['有效测点',efCount(s.good,s.points),s.points-s.good>0?(s.points-s.good)+' 个当前无有效读数':'全部测点已有有效读数','bolt',s.points>s.good&&s.running?'warn':''],
   ['采集组',efCount(up,s.rows.length),s.sources+' 个数据源 · '+(stopped?stopped+' 组未启动':errors.length?errors.length+' 组需检查':'全部组已启用'),'stack'],
   ['本机归档',cur?[make('strong',efNum(Math.max(0,cur.last-cur.expired))),efText('帧')]:[make('strong','未启用')],cur?(a.missed?'本次漏存 '+efNum(a.missed)+' 帧':efBudgetLine(a)):'现场工作区默认开启','disk',issue||a?.capacity?.warning?'warn':'']
 ]);
 const nodes=[stats];
 const retiring=efStopLine(s.rows);
 if(retiring)nodes.push(efNote(retiring,'neutral'));
 if(a?.capacity?.warning&&a.capacity.state!=='unreliable'){
    nodes.push(efEl('callout',efIcon('info'),efText(a.capacity.summary),efText(a.capacity.detail),efLink('核对配额',()=>go('versions'))))
 }
 if(cur?.recovered_unclean){
    nodes.push(efNote('上次归档未正常关闭，已恢复到已提交的数据。退出前的在途帧可能缺失，请核对源端记录。'))
 }
 if(cur?.last_loss_ms&&!a?.missed){
    nodes.push(efEl('callout',efIcon('info'),efText('最近确认漏存'),efText(efDate(cur.last_loss_ms,true)),efLink('查看存储记录',()=>go('versions'))))
 }
 if(issue){
    nodes.push(efNote(a.error||a.writeIssue||a.syncIssue||'有采集帧未保存，请检查存储队列','ef-error'))
 }
 if(errors.length){
    const first=errors[0];
    nodes.push(efEl('callout',efIcon('info'),efText(errors.length+' 组需检查'),efText(first.name+' · '+(first.error||efState[first.state])),efLink('查看原因',()=>efNavigate(first))))
 }
 const toolbar=efEl('toolbar');
 if(s.mode==='bench')toolbar.append(efBtn('选设备',()=>go('library'),'','book'));
 else if(stopped===s.rows.length)toolbar.append(efBtn('启动采集',()=>efConfirm(s.rows,true),'primary','run'));
 else {
   if(stopped)toolbar.append(efBtn('启动其余组',()=>efConfirm(s.rows.filter(x=>!x.running),true),'','run'));
   toolbar.append(efBtn('停止全部',()=>efConfirm(s.rows,false),'','stop'))
 }
 const list=efBlock('设备运行情况',s.assets+' 台设备',toolbar);
 const subset=efGroups(s.rows,'asset_id').slice(efPageNum*8,efPageNum*8+8).flat();
 list.append(efFleetTable(subset));
 if(s.assets>8)list.append(efPager(s.assets,8,efHome));
 list.append(efEl('card-foot',efText('按设备 ID 汇总 · 同一设备的多个采集组只计一次'),efLink('全部资产 →',()=>go('assets'))));
 const right=efBlock(r.asset,null,efBadge(efState[r.state],r.state));
 const detail=efEl('panel');
 detail.append(efEl('subtabs',...s.rows.filter(item=>item.asset_id===r.asset_id).map(row=>{
    const title=row.name.includes(' · ')?row.name.split(' · ').at(-1):row.group_id;
    return efBtn(title,()=>efNavigate(row,'inspect'),row.channel===efCurrent?'chosen':'')
 })));
 const index=0,p=dev.points[index],value=r.latest?.values[index];
 detail.append(efEl('readout',efText(p.name),efEl('live-value',make('strong',efNum(value)),efText(value!=null&&p.unit!=='-'?p.unit:''))));
 if(r.running&&r.state!=='offline'&&efGraph.length)detail.append(efPlot(efGraph,index),efEl('plot-labels',efText(efDate(efGraph[0].time)),efText(efDate(efGraph.at(-1).time))));
 else if(!r.running)detail.append(efNote(r.retiring_poll?'已停采，正在等待上轮轮询结束。':'当前未采集，读数未知。','neutral'));
 else if(r.error)detail.append(efNote(r.error,'warn'));
 detail.append(efKV('协议',efProto[r.protocol]),efKV('采集周期',r.period_ms+' ms'),efKV('读取耗时 P95',efMs(r.p95_us)),efKV('最近完整帧',efDate(r.last_complete)),efKV('周期偏差 P95',efSpan(r.jitter95_ms)),efKV('最长超期间隔',efSpan(r.longest_gap_ms)));
 if(r.discarded_polls>0)detail.append(efKV('停采取消的轮询',efNum(r.discarded_polls)+' 次 · 本次进程'));
 const rowActions=efEl('buttons');
 if(s.mode!=='bench')rowActions.append(efBtn(r.running?'停止本组':'启动本组',()=>efConfirm([r],!r.running),'',r.running?'stop':'run'));
 rowActions.append(efBtn('测点明细',()=>efNavigate(r,'diagnose'),'ef-blue','arrow'));detail.append(rowActions);
 right.append(detail);nodes.push(efEl('home-grid',list,right));
 const pipe=efBlock('数据流向',null,efLink('查看部署与存储 →',()=>go('versions')));
 const flow=(icon,title,text,kind)=>efEl('step '+kind,efIcon(icon,22),efEl('identity',make('b',title),make('small',text)));
 pipe.append(efEl('pipeline',
    flow('cable','设备连接',s.sources+' 个数据源 · '+s.running+' 组在采集',errors.length?'warn':''),
    efIcon('arrow',20),
    flow('clock','调度与校验',s.running&&active.some(row=>row.p95_lag!=null)?'组间最大调度延迟 P95 '+efMs(maxLag):'按确认周期采集',maxLag>100000?'warn':''),
    efIcon('arrow',20),
    flow('disk','本机存储',cur?efSize(cur.stored+cur.journal)+' / '+efSize(a.limit):'尚未开启',issue?'warn':''),
    efIcon('arrow',20),
    flow('cloud','云端接收',a?.mode==='sync'?cur.pending?'待发 '+cur.pending+' 块 · 最久 '+efSpan(a.pending_ms):'已确认 '+efNum(cur.ack)+' 帧':'未启用同步',a?.mode==='sync'?'':'off')));
 nodes.push(pipe);$('efContent').replaceChildren(...nodes)
}
function efPager(total,per,render){
 const max=Math.ceil(total/per)-1;
 const prev=efBtn('上一页',()=>{efPageNum--;render()}),next=efBtn('下一页',()=>{efPageNum++;render()});
 prev.disabled=efPageNum<=0;next.disabled=efPageNum>=max;
 return efEl('pager',efText('共 '+total+' 条'),prev,efText((efPageNum+1)+' / '+(max+1)),next)
}
function efConfirm(rows,start){
 if(!rows.length)return;
 const snapshot=efSigned(),isDemo=obSampleSite(efData);
 const groups=efTable(['设备与采集组','端点','授权读取范围','周期'],rows.map(r=>[r.name,r.endpoint,efRange(efPick(r)),r.period_ms+' ms']));
 const remember=make('input');remember.type='checkbox';remember.checked=false;
 const lbl=make('label',null,'ef-check');lbl.append(remember,efText('重启时恢复本次选择的组，仅此工程版本有效'));
 const submit=efBtn(start?'确认只读启动':'确认停止',async()=>{
    submit.disabled=true;
    try{
     await request('project/control',{...snapshot,action:start?'start':'stop',resume:remember.checked,members:rows.map(r=>({channel:r.channel,generation:r.generation,fingerprint:r.fingerprint}))});
     $('efDialog').close();$('efNotice').hidden=true;await efPull(true)
    }finally{submit.disabled=false}
 },start?'primary':'danger',start?'run':'stop');
 if(obDailyPage(page7)){
   const devices=[...new Set(rows.map(r=>r.display_name||r.asset||r.name))];
   const details=make('details',null,'ob-details');
   details.append(make('summary','查看读取范围'),groups);
   const names=devices.slice(0,6).join('、')+(devices.length>6?' 等':'');
   lbl.lastChild.textContent='服务重启后自动恢复本次采集';
   efDialog((start?'启动采集':'停止采集')+' · '+devices.length+' 台设备',obNode('names',obText(names)),
      efNote(start?(isDemo?'只读取本机模拟设备。':'只读取设备，不写入。请确认已授权下方读取范围。'):'停止后，实时读数将隐藏。已保存的历史和核对记录会保留。',start?'neutral':'warn'),
      isDemo||!start?details:groups,start&&!isDemo?lbl:null,efEl('dialog-actions',efBtn('取消',()=>$('efDialog').close()),submit));return
 }
 efDialog((start?'启动':'停止')+' '+rows.length+' 个采集组',
   efNote(start?(isDemo?'仅访问本机协议测试台，不会访问生产网络。':'请确认设备地址、站号、只读范围与负载均已获现场授权。此操作不写入设备。'):'选中组一起停采，当前读数失效并撤销重启授权。已发出的请求可能仍会返回，旧结果会被忽略。已归档数据按保留策略留存。',start?'neutral':'warn'),
   groups,start?lbl:null,efEl('dialog-actions',efBtn('取消',()=>$('efDialog').close()),submit))
}
function efExercise(){
 const s=efData;
 const pick=[['bad','泄漏量超出量程','测试台返回异常数值，验证同组的压差和累计检测仍可用。',4],['drop','密封测试台断线','观察读数失效、自动重试和报警，恢复响应后再检查。',4],['clock','空压机源时钟落后','让上游时间戳落后 15 秒，验证过期点不沿用上一帧。',5],['toggle','切换输送运行位','改变模拟的输送信号，验证开关量前后状态。',3],['restore','恢复全部模拟信号','撤销上次演练，等下一次有效采集。',s.fault===3?5:s.fault===4?3:4]];
 const rows=pick.map(([id,name,desc,index])=>efEl('choice',efEl('identity',make('b',name),make('small',desc)),efBtn(id==='restore'?'恢复':'演练',async()=>{
    await request('project/lab',{...efSigned(),action:id});$('efDialog').close();
    efNavigate(s.rows[index]||s.rows[0])
 },id==='restore'?'primary':'')));
 efDialog('本机故障演练',efNote('只改变本机协议服务的响应，不写设备。请先启动相关组，演练后记得恢复。','neutral'),...rows)
}

function efSelect(options,value,onChange,label){
 const el=make('select');el.setAttribute('aria-label',label);
 for(const [id,text] of options){const opt=make('option',text);opt.value=id;el.append(opt)}
 el.value=value;el.onchange=()=>onChange(el.value);return el
}
function efBrowse(){
 const s=efData,page=page7,box=$('efContent'),search=make('input');
 const old=box.querySelector('.ef-find input');if(old&&document.activeElement===old)return;
 search.type='search';search.placeholder=page==='tags'?'名称、ID、地址或单位':'搜索设备、协议或地址';search.value=efFilter;search.setAttribute('aria-label',search.placeholder);
 const picker=efSelect([['all','全部状态'],['on','采集中'],['issues','需要检查'],['off','未启动']],efFilterState,v=>{efPageNum=0;efFilterState=v;efBrowse()},'状态筛选');
 const data=efEl('list-body'),tools=efEl('tools',efEl('find',efIcon('search'),search),picker);
 if(page==='strategy'&&s.mode!=='bench'){
   const run=s.rows.filter(r=>!r.running);if(run.length)tools.append(efBtn('启动未采集组',()=>efConfirm(run,true),'primary','run'));
   if(s.running)tools.append(efBtn('停止全部',()=>efConfirm(s.rows,false),'','stop'))
 }
 const card=efBlock(({sources:'连接清单',assets:'资产台账',tags:'测点目录',strategy:'采集组调度'})[page],null,tools);
 card.append(data);
 const draw=()=>{
    const filtered=s.rows.filter(r=>efFilterState==='all'||(efFilterState==='on'?r.running:efFilterState==='issues'?efBusyState(r):!r.running));
    const includes=arr=>!efFilter||arr.join(' ').toLowerCase().includes(efFilter.trim().toLowerCase());
    const match=r=>includes([r.asset_id,r.asset,r.group_id,r.source,r.name,r.endpoint,efProto[r.protocol],efDeviceInfo(r).site,efDeviceInfo(r).line]);
    let head,items;
    if(page==='tags'){
        head=['测点 / ID','所属设备','组 / 地址','数据类型','换算 / 单位','周期',''];
        items=filtered.flatMap(r=>efPick(r).points.flatMap((pt,i)=>match(r)||includes([pt.id,pt.name,pt.unit,field(pt),pt.kind,pt.type])?[{pt,r,i}]:[]))
    }else if(page==='strategy'){
        head=['采集组','读取范围','周期','P95 / P99 耗时','错过周期','状态','操作'];items=filtered.filter(match)
    }else if(page==='sources'){
        head=['连接 ID','协议','地址 / 串口','采集组','测点','状态','操作'];items=efGroups(filtered.filter(match),'source')
    }else{
        head=['设备 / ID','工厂与产线','型号','数据源','采集组','有效测点','操作'];items=efGroups(filtered.filter(match),'asset_id')
    }
    const rows=items.slice(efPageNum*20,efPageNum*20+20).map(item=>{
        if(page==='tags'){
            const {pt,r,i}=item;
            return [efEl('identity',efLink(pt.name,()=>efNavigate(r,'diagnose',i)),make('small',pt.id||'测点 '+(i+1))),r.asset,efEl('identity',efText(r.group_id),make('small',String(field(pt)))),pt.type+(pt.order?' · '+pt.order:''),'× '+(pt.scale??1)+(pt.bias?' + '+pt.bias:'')+'  '+pt.unit,r.period_ms+' ms',efLink('趋势',()=>efNavigate(r,'trend',i))]
        }
        if(page==='strategy'){
            const r=item;
            return [efEl('identity',efLink(r.name,()=>efNavigate(r)),make('small',r.group_id+' / '+r.source)),efRange(efPick(r)),r.period_ms+' ms',efMs(r.p95_us)+' / '+efMs(r.p99_us),efNum(r.overruns),efDot(efState[r.state],r.state),s.mode==='bench'?efLink('联调',()=>selectChannel(r.channel,true)):efLink(r.running?'停止':'启动',()=>efConfirm([r],!r.running))]
        }
        const r=item[0],a=efDeviceInfo(r),state=efOverall(item),n=item.reduce((v,x)=>v+x.points,0),ok=item.reduce((v,x)=>v+x.ok,0);
        const buttons=efEl('toolbar',efLink('查看',()=>efGroupDialog(item)));
        if(page==='sources'){
            if(r.protocol==='opc-ua')buttons.append(efLink('浏览节点',()=>efUaBrowser(efPick(r).source)));
            return [efEl('identity',make('b',r.source),make('small',efRouteText(efPick(r)))),efProto[r.protocol],efEl('identity',efText(r.endpoint),make('small',efPick(r).source?.topic||efPick(r).path||efPick(r).source?.security||'')),item.length,n,efDot(efState[state],state),buttons]
        }
        return [efEl('identity',make('b',r.asset),make('small',r.asset_id)),[a.site,a.line].filter(Boolean).join(' / ')||'本机测试台',a.model||'—',[...new Set(item.map(v=>v.source))].join('、'),item.length,efText(ok+' / '+n),buttons]
    });
    data.replaceChildren(rows.length?efTable(head,rows):efEmpty('没有符合条件的记录','请修改搜索词或筛选条件。'));
    if(items.length>20)data.append(efPager(items.length,20,draw));
    else data.append(efEl('card-foot',efText('共 '+items.length+' 条记录')))
 };
 search.oninput=()=>{efFilter=search.value;efPageNum=0;draw()};
 draw();const nodes=[card];
 if(page==='strategy')nodes.unshift(efNote('同一连接串行读取。耗时取最近 120 帧，包含失败尝试。错过周期按本次进程累计，短脉冲应使用 PLC 锁存或累计点。','neutral'));
 if(page==='tags')nodes.push(efNote('点击测点核对原始值、换算结果、源时间、接收时间和质量。累计点发生回退时，需复核清零或回绕。','neutral'));
 box.replaceChildren(...nodes)
}
function efGroupDialog(items){
 const r=items[0],start=items.filter(row=>!row.running),stop=items.filter(row=>row.running);
 const card=efTable(['设备与采集组','范围','采集状态',''],items.map(row=>[row.name,efRange(efPick(row)),efDot(efState[row.state],row.state),efLink('诊断',()=>{$('efDialog').close();efNavigate(row)})]));
 const buttons=efEl('dialog-actions');
 if(efData.mode!=='bench'){
   if(stop.length)buttons.append(efBtn('停止已启用组',()=>efConfirm(stop,false),'','stop'));
   if(start.length)buttons.append(efBtn('启用未启动组',()=>efConfirm(start,true),'primary','run'))
 }
 efDialog(page7==='sources'?r.source:r.asset,card,buttons)
}
function efEvidence(r,frame){
 const d=efPick(r),first=frame?.quality?.find(q=>q!=='good');
 if(!r.running)return '本组未启用，旧值不参与当前判断。核对范围后可启动只读采集。';
 if(r.error)return r.error+'。请先核查连接和读取范围，通信异常不能证明设备停产。';
 if(['expired','bad_time','out_of_order','time_conflict','missing_time'].includes(first))return '源时间异常，已隔离受影响的点。检查设备与网关的时间同步、补发顺序和过期窗口。';
 if(first==='counter_reset')return '计数发生回退。请查设备清零记录、回绕和换班基准，复核前不应用于产量结算。';
 if(first==='out_of_range')return '工程值超过配置量程。请对照原始字节、字节序、倍率和仪表显示，核对量程后重新验证。';
 if(first==='bad_source'||first==='uncertain')return '上游报告质量异常，原始状态码已记录。检查仪表健康状态和上游服务。';
 if(first==='awaiting_message')return '已发起订阅，等待新的测量消息。保留消息不会作为实时数据使用。';
 if(first)return '测点未通过质量检查，请核对地址、数据类型和源报文。';
 if(r.state==='stale'||r.state==='waiting')return '尚无可用数据。等待下一帧并检查源端更新时间。';
 if(r.overruns)return '进程运行期间错过 '+r.overruns+' 个调度周期。建议拆分连接或下调非关键点频率，复测后再部署。';
 if(d.points.some(p=>p.type==='bool'))return '本组按周期读取开关状态。若需累计每一次动作，请改用设备侧计数器，或由 PLC 锁存短脉冲。';
 return '当前读数已通过类型和质量检查。投产前请对照仪表或 PLC 画面确认工程值和单位。'
}
function efDiagnose(){
 const s=efData,r=s.rows[efCurrent],d=efPick(r),frame=r.latest;
 const selector=efSelect(s.rows.map(c=>[c.channel,c.name]),r.channel,id=>efNavigate(s.rows[+id]),'选择采集组');
 const actions=efEl('toolbar',selector);
 if(s.mode==='bench')actions.append(efBtn('设备联调',()=>selectChannel(r.channel,true),'primary'));
 else actions.append(efBtn(r.running?'停止本组':'启动本组',()=>efConfirm([r],!r.running),r.running?'':'primary',r.running?'stop':'run'));
 if(r.wire?.length)actions.append(efBtn('报文详情',()=>efWire(r),'','book'));
 if(s.demo)actions.append(efBtn('故障演练',efExercise,'','bolt'));
 const title=efBlock(efProto[r.protocol],r.endpoint,actions);
 title.append(efEl('inline',efDot(efState[r.state],r.state),efText(efRange(d)),efText(r.period_ms+' ms'),efText('组序号 '+efNum(r.seq)),efText(r.resume?'已授权重启恢复':'未授权重启恢复')));
 const detail=efBlock('当前信号',r.ok+' / '+r.points+' 有效',efLink('趋势分析 →',()=>efNavigate(r,'trend',signal5)));
 const rows=d.points.map((pt,i)=>{
    const val=frame?.values[i],raw=frame?.raw?.[i],quality=frame?.quality?.[i];
    const ts=frame?.source_ms?.[i],rx=frame?.received_ms?.[i],code=frame?.status_code?.[i];
    return [efEl('identity',efLink(pt.name,()=>efPoint(r,i)),make('small',pt.id||'点 '+(i+1))),efEl('identity',efText(field(pt)),make('small',pt.type+(pt.order?' · '+pt.order:''))),
      efEl('identity',efText(raw==null?'—':String(raw),'ef-mono'),...(typeof raw==='string'?[make('small','解析 '+efNum(r.parsed?.[i]))]:[])),efText(val==null?'—':efNum(val)+(pt.unit==='-'?'':' '+pt.unit),'ef-value'),
      efEl('identity',efDot(efQuality[quality]||efState[r.state],quality==='good'?'online':r.running?'partial':''),code!=null?make('small','0x'+code.toString(16).padStart(8,'0')):null),
      efText(efDate(ts),'ef-mono'),efText(efDate(rx),'ef-mono'),...(d.fingerprint?[efLink('锁定对照',()=>efFreeze(r,i))]:[])]
 });
 const table=efTable(['测点','地址 / 类型','原始 / 解析值','工程值','质量','源时间','接收时间',...d.fingerprint?['验收']:[]],rows,'ef-values');
 const invalid=frame?.quality?.findIndex(q=>q!=='good')??-1;
 if(invalid>=0)table.querySelector('tbody').children[invalid].classList.add('invalid');
 else if(signal5<rows.length)table.querySelector('tbody').children[signal5].classList.add('selected');
 detail.append(table,efEl('card-foot',efText('无源时间显示为 — · 原始寄存器按接收字节排列 · 点击测点查看换算与上次有效值')));
 const trend=efBlock('通信表现','当前轮次最近 '+r.window+' 帧');
 trend.append(efEl('panel',efKV('读取耗时 P95',efMs(r.p95_us)),efKV('读取耗时 P99',efMs(r.p99_us)),efKV('调度延迟 P95',efMs(r.p95_lag)),efKV('实际间隔 P95 / P99',efSpan(r.interval95_ms)+' / '+efSpan(r.interval99_ms)),efKV('上次完整有效',efDate(r.last_complete,true)),efKV('最长超期间隔',efSpan(r.longest_gap_ms)),efKV('当前连续失败',r.failures+' 次'),efKV('错过周期',r.overruns+' 次')));
 const log=efBlock('运行记录','最近状态变化');
 log.append(efEl('panel',...(r.events?.slice(0,5).map(ev=>efKV(efDate(ev.time),ev.text))||[])));
 if(!r.events?.length)log.append(efEl('card-foot',efText('本轮暂无运行记录')));
 const hint=efNote(efEvidence(r,frame),efBusyState(r)?'warn':'neutral');
 $('efContent').replaceChildren(title,hint,detail,efEl('two',trend,log))
}
function efExchange(w,protocol){
 const block=make('details',null,'ef-manual-map');
 block.append(make('summary','地址 '+w.start+' · '+(protocol==='s7'?'S7 读数据 PDU':'原始请求与响应')+(w.error?' · 读取失败':'')),
    make('pre','请求   '+(w.request||'没有报文')+'\n响应   '+(w.response||'未收到有效报文')+'\n解析   '+w.values.map(v=>v??'—').join(' / ')));
 if(w.error)block.append(efNote(w.error));
 return block
}
function efWire(r){
 const blocks=r.wire.map(w=>efExchange(w,r.protocol));blocks[0].open=true;
 efDialog(r.name+' · 原始报文',efNote('第 '+r.seq+' 帧 · '+efDate(r.last_ms,true)+'。窗口内锁定此帧。断线或超时时不沿用旧响应。','neutral'),...blocks)
}
function efPoint(r,i){
 const pt=efPick(r).points[i],last=r.last_good?.[i];
 efDialog(pt.name,efKV('稳定标识',r.asset_id+' / '+(pt.id||i)),efKV('地址或节点',field(pt)),efKV('换算','原始值 × '+(pt.scale??1)+' + '+(pt.bias??0)),efKV('配置量程',(pt.min??'未设')+' 至 '+(pt.max??'未设')+' '+pt.unit),
    efKV('语义',({gauge:'连续量',counter:'累计计数器',state:'状态'})[pt.semantic]||'未指定'),
    ...(pt.origin?[efKV('手册来源',pt.origin.document+' · 第 '+pt.origin.line+' 行'),make('pre',pt.origin.header+'\n'+pt.origin.excerpt),efKV('确认方式',efExtraction(pt.origin.extraction)+' · 已核对'+(pt.origin.corrected?.length?' · 修订 '+pt.origin.corrected.join('、'):''))]:[]),
    efKV('最后一次有效读数',last?efNum(last[1])+' '+pt.unit+' · '+efDate(last[0],true):'—'),
    efNote('最后有效值仅供历史核对，不会填充当前值。','neutral'),efEl('dialog-actions',r.protocol==='pi-web-api'?efBtn('比对 PI 原始历史',()=>efPiHistory(r,i)):null,pt.id&&efData.storage?.enabled?efBtn('按时间查曲线',()=>efSeries(r,i),'','clock'):null,efBtn('看趋势',()=>{$('efDialog').close();efNavigate(r,'trend',i)},'primary')))
}

async function efShowHistory(r,before){
 if(!efData.storage?.enabled){efDialog('历史归档',efNote('此实例没有开启归档。现场工作区默认目标为 24 小时，实际保留量受配额和磁盘余量限制。','neutral'));return}
 const param={channel:r.channel,fingerprint:r.fingerprint,take:40};if(before)param.before=before;
 const h=await request('project/history',param,12000);efHistory=h;
 const rows=h.rows.map(({id,row,same_profile})=>{
    const alive=row.values.filter(Number.isFinite).length;
    return [efLink('#'+id,()=>efRecord(r,id,row,before)),efDate(row.time,true),'R'+(row.revision??'—'),efBadge(same_profile?'当前配置':'历史版本',same_profile?'online':''),alive+' / '+row.values.length,efMs(row.us)]
 });
 const buttons=efEl('dialog-actions');
 if(h.more)buttons.append(efBtn('更早记录',()=>efShowHistory(r,h.before),'','clock'));
 if(h.rows.length)buttons.append(efBtn('导出本页',()=>efSave('orangebee-'+r.group_id+'-history.json',h.rows),'','download'));
 efDialog(r.name+' · 已落盘记录',efNote('按本机入库序号从新到旧排列。跨版本按工程、设备和组 ID 关联，点击序号核验当时的测点。','neutral'),
     rows.length?efTable(['入库序号','接收时间','版本','配置','有效点数','耗时'],rows):make('p','当前范围没有该组的记录。'),buttons)
}
function efRecord(r,id,row,before){
 const table=efTable(['测点 / ID','原始值','工程值','质量','源时间','接收时间'],row.points.map(([name,unit],i)=>{
    const val=row.values[i];
    return [efEl('identity',efText(name),make('small',row.tag_ids?.[i]??'')),row.raw?.[i]!=null?String(row.raw[i]):'—',val==null?'—':efNum(val)+' '+unit,efQuality[row.quality?.[i]]||'未记载',efDate(row.source_ms?.[i],true),efDate(row.received_ms?.[i]??row.time,true)]
 }));
 efDialog('记录 #'+id+' · '+row.device,table,efKV('配置摘要',row.profile_sha256||'未记载'),efEl('dialog-actions',efBtn('返回记录列表',()=>efShowHistory(r,before))))
}
async function efExport(){
 const {config}=await request('project/current',{},12000);
 if(!config)return;
 efSave((config.project_id||'orangebee')+'-r'+(config.revision||1)+'.json',config)
}
async function efEdit(){
 const {config}=await request('project/current',{},12000);
 if(!config?.schema){efAdd('table');return}
 config.revision++;efDraft=config;efNextMode='json';go('onboard')
}
function efVersions(){
 const s=efData,a=s.storage,log=efLog||{},h=a?.cursor;
 const version=efBlock('工程版本',s.project_id||'未部署');
 const state=efBlock('本机归档',a?.mode==='sync'?'已启用同步':a?'仅本机保留':'未启用');
 if(s.mode==='bench'){
   version.append(efEl('panel',efNote('设备测试台只用于临时联调。要持久部署，请使用安装包中的「现场工作区」。','neutral')))
 }else{
   const rows=(log.versions||[]).filter(z=>z.revision!=null).map(z=>{
      const active=log.digest===z.digest;
      return ['R'+z.revision,z.groups,z.digest.slice(0,12),active?efBadge('使用中','online'):s.mode==='site'?efLink('预览回退',()=>efPreview(null,z.version)):'文件快照']
   });
   if(rows.length)version.append(efTable(['版本','组数','配置摘要','操作'],rows));
   else version.append(efEl('panel',efNote('尚无版本，部署第一份工程后可查看记录。','neutral')));
   const resume=s.rows.filter(r=>r.resume);
   const panel=efEl('panel',efKV('已授权重启恢复',resume.length+' / '+s.rows.length+' 组'));
   if(s.rows.length){
     const on=s.rows.filter(r=>r.running);
     if(on.length){
        const actions=efEl('buttons',efBtn('停止并撤销自启',()=>efConfirm(on,false),'','stop'),efBtn('管理重启授权',()=>efConfirm(on,true),'','reload'));
        panel.append(actions)
     }else panel.append(efBtn('选择全部启动',()=>efConfirm(s.rows,true),'','run'))
   }
   version.append(panel)
 }
 if(!h)state.append(efEl('panel',efNote('现场模式会开启本机归档，模拟工作台默认不保存采集帧。','neutral')));
 else{
   const bytes=h.stored+h.journal;
   const panel=efEl('panel',efKV('保留目标',a.retentionHours+' 小时'),efKV('已用 / 数据配额',efSize(bytes)+' / '+efSize(a.limit)),efGauge(bytes,a.limit,bytes/a.limit>.85?'warn':''),
     efKV('入库序号',efNum(h.last)),efKV('已封存 / 当前缓冲',efNum(h.blocks)+' 块 / '+efSize(h.journal)),efKV('封存压缩比',h.stored?efNum(Math.round(h.raw/h.stored*100)/100)+' 倍':'待封块'),
     efKV('本次未存档',efNum(a.missed)+' 帧'),efKV('云端确认序号',a.mode==='sync'?efNum(h.ack):'未启用'),efKV('最久等待上传',efSpan(a.pending_ms)));
   panel.append(efKV('累计确认漏存',efNum(h.rejected+h.admission_rejected+h.storage_errors)+' 帧'),efKV('最近记录时间',efDate(h.last_loss_ms,true)),
     efKV('异常退出次数',efNum(h.interruptions)),efKV('最近一次恢复',efDate(h.last_interruption_ms,true)));
   if(a.capacity){
      const c=a.capacity;
      panel.append(efKV('封块速率',c.bytes_per_second==null?'待测':efSize(c.bytes_per_second)+'/秒'),
         efKV(a.retentionHours+' 小时预计压缩载荷',c.projected_bytes==null?'待测':efSize(c.projected_bytes)),
         efNote(c.summary+'。'+c.detail+' 仅估算压缩载荷，另需数据库和磁盘余量。采样或点表变更后请按新负载复测。',c.warning?'warn':'neutral'))
   }
   if(h.interruptions)panel.append(efNote('异常退出前未提交的帧数未知。漏存累计值只包含已经持久化的记录。'));
   if(a.flow){
      const f=a.flow;
      panel.append(efKV('持久化方式',a.encoding==='packed'?'内存压缩后写入':'顺序日志后封存'),efKV('本次提交 / 已入队 / 已落盘',efNum(f.offered)+' / '+efNum(f.accepted)+' / '+efNum(f.committed)),
         efKV('队列容量 / 单批上限',efNum(f.capacity)+' / '+efNum(a.batch_frames)+' 帧 · '+a.batch_ms+' ms'),
         efKV('等待 / 写入中 / 峰值队列',f.queued+' / '+f.writing+' / '+f.peak_queued+' 帧'),
         efKV('待提交数据 / 配额',efSize(f.resident_bytes)+' / '+efSize(f.byte_budget)),efKV('入队至提交 P95 / P99',efMs(f.commit_lag_p95_us)+' / '+efMs(f.commit_lag_p99_us)),
         efKV('拒收 / 事务未存档',f.rejected+' / '+f.failed+' 帧'),efKV('已到期清理',efNum(h.expired)+' 帧'));
      if(f.rejected)panel.append(efNote('队列满 '+f.queue_full+'，超出字节预算 '+f.byte_limit+'，记录过大 '+f.too_large+'，写入线程关闭 '+f.closed+'。缩小采集组或降低负载。','ef-error'))
   }
   if(a.writeIssue||a.syncIssue)panel.append(efNote(a.writeIssue||a.syncIssue,'ef-error'));
   const actions=efEl('buttons',efBtn('立即封存',async()=>{await request('flush',{},12000);await efPull(true)},'','disk'));
   if(s.rows.length)actions.append(efBtn('查看历史',()=>efShowHistory(s.rows[efCurrent]),'','clock'));
   if(a.mode==='sync')actions.append(efBtn('同步详情',()=>go('storage')));
   panel.append(actions);state.append(panel)
 }
 const nodes=[efEl('two',version,state)];
 if(s.mode!=='bench'){
   const audit=efBlock('操作记录','此机最近 80 次',efBtn('刷新',()=>efPull(true),'','reload'));
   const names={login:'账户登录',denied:'权限拒绝',request:'操作申请',shift_start:'建立计划',shift_resume:'继续计数',shift_end:'结束计划',load:'加载工程',boot:'启动服务',deploy:'部署版本',rollback:'版本回退',start:'只读启动',stop:'停止采集'};
   const rows=(log.audit||[]).map(e=>[e.detail?.command_id?efLink('#'+e.id,()=>efDialog('操作 #'+e.id,efKV('命令编号',e.detail.command_id),efKV('审核账户',e.detail.actor||'本机单用户'),make('pre',JSON.stringify(e,null,2)),efBtn('导出记录',()=>efSave('command-'+e.id+'.json',e)))):String(e.id),efDate(e.time,true),names[e.action]||e.action,e.detail?.actor||'本机',e.detail?.route|| (e.detail?.groups instanceof Array?e.detail.groups.join('、'):e.detail?.revision?'R'+e.detail.revision:e.action==='boot'?'计划恢复 '+e.detail.resuming+' 组':'—'),e.action==='start'?e.detail.persist?'授权自启':'仅本次':e.action==='stop'?'撤销自启':'—',e.digest.slice(0,12)]);
   audit.append(efTable(['记录','时间','操作','账户','范围','重启权限','配置摘要'],rows));nodes.push(audit)
 }
 $('efContent').replaceChildren(...nodes)
}
async function efUaBrowser(source,node='i=85',stack=[],onPick=null){
 const list=efEl('ua-tree'),details=efKV('只读浏览',source.endpoint+source.path);
 const input=make('input');input.value=node;input.setAttribute('aria-label','起始节点');
 const form=efEl('toolbar',input);
 if(stack.length)form.append(efBtn('上一级',()=>efUaBrowser(source,stack.at(-1),stack.slice(0,-1),onPick)));
 const browse=efBtn('确认浏览节点',async()=>{
   browse.disabled=true;list.replaceChildren(efText('正在读取服务器目录…'));
   try{
     const resp=await request('project/browse',{...efSigned(),source,node:input.value.trim()},12000);
     const rows=resp.rows.map(rec=>[rec.name,rec.id,rec.class,rec.class==='Variable'&&onPick?efLink('加入测点',()=>{onPick(rec);$('efDialog').close()}):efLink('浏览',()=>efUaBrowser(source,rec.id,[...stack,resp.node],onPick))]);
     list.replaceChildren(rows.length?efTable(['名称','NodeId','节点类型',''],rows):efText('未发现下级节点'));
     if(resp.truncated)list.append(efNote('仅显示当前层前 200 项，请指定更精确的父节点。'))
   }finally{browse.disabled=false}
 },'primary','search');
 form.append(browse);
 efDialog('OPC UA 节点浏览',details,efNote('仅浏览指定层级。选择节点后仍需核对类型、量纲和用途。','neutral'),form,list)
}

const efSampleCsv=[
 '设备ID,设备名称,工厂,产线,连接ID,协议,连接地址,采集组ID,采集组,周期ms,站号,功能码,测点ID,测点,单位,零基偏移,类型,字节序,倍率,偏置,语义,下限,上限',
 'PRESS1,液压机,总装车间,装配一线,BUS1,modbus-tcp,127.0.0.1:15601,cycle,压装节拍,100,1,3,force,压装力,kN,0,u16,AB,0.1,0,gauge,0,150',
 'PRESS1,液压机,总装车间,装配一线,BUS1,modbus-tcp,127.0.0.1:15601,cycle,压装节拍,100,1,3,count,累计完成,件,100,u32,ABCD,1,0,counter,,',
 'PRESS1,液压机,总装车间,装配一线,BUS1,modbus-tcp,127.0.0.1:15601,hyd,液压系统,1000,1,4,oil,液压压力,MPa,200,u16,AB,0.01,0,gauge,,'
].join('\r\n');
function efGetTemplate(){efSave('橙蜂-点表模板.csv','\ufeff'+efSampleCsv,'text/csv;charset=utf-8')}
function efInput(value='',placeholder='',kind='text'){
 const el=make('input');el.type=kind;el.value=String(value??'');el.placeholder=placeholder;if(kind==='number')el.step='any';return el
}
function efFormItem(key,el,hint){
 const label=make('label',null,'ef-entry');label.append(efText(key),el);if(hint)label.append(make('small',hint));return label
}
function efTextArea(placeholder,body=''){
 const el=make('textarea');el.spellcheck=false;el.placeholder=placeholder;el.value=body;el.setAttribute('aria-label',placeholder);return el
}
function efValidateButton(fn,label='校验并预览'){
 const submit=efBtn(label,async()=>{
    submit.disabled=true;$('efNotice').hidden=true;
    try{await fn()}
    catch(e){efError(e);$('efNotice').scrollIntoView({block:'center'})}
    finally{submit.disabled=false}
 },'primary','check');
 return submit
}
function efOnboard(){
 write('efKicker','');write('core','');write('origin',obSampleSite(efData)?'本机模拟':'只读采集');write('efScope','');write('efUpdated','');
 $('efActions').replaceChildren();$('efNotice').hidden=true;
 const launch=obMarket.consumeLaunch();
 if(launch?.file)return obProtocolOpen(launch.file);
 if(efMode==='protocol'){if(obProtocolTask){$('efContent').replaceChildren(obProtocolTask.root);return}efMode='choose'}
 obProtocolStop();
 if(efMode==='choose'){obChooseSource();return}
 const choose=efEl('modes');
 const area=efEl('form-area');
 const base=efData,existing=base.mode!=='bench'&&!!base.project_id;
 write('efTitle',({form:'填写设备信息',manual:'从手册中提取',table:'导入设备表格',json:'打开工程文件'})[efMode]);
 choose.append(efLink('返回选择方式',()=>efAdd()));
 if(launch?.protocol)choose.append(obMarket.back());
 const meta=efEl('subhead',choose,efText('先检查内容，确认后才能采集'));
 const pid=efInput(base.project_id||'plant-01'),revision=efInput((base.revision||0)+1,'','number');
 const details=make('details',null,'ob-details');
 details.append(make('summary','工程名称与版本'),efEl('formgrid',efFormItem('工程 ID',pid),efFormItem('版本号',revision)));
 const file=efInput('','','file');
 const doc=efTextArea('粘贴 OrangeBee v2 工程 JSON',efDraft?JSON.stringify(efDraft,null,2):'');
 const text=efTextArea('可直接粘贴含中文表头的 UTF-8 CSV');
 const sample=()=>{text.value=efSampleCsv;file.value=''};
 const metaOf=()=>({project_id:pid.value.trim(),revision:Number(revision.value)});
 if(efMode==='form'||efMode==='manual'){
   area.append(efQuickForm(metaOf,details,efMode==='manual',launch?.protocol))
 }else if(efMode==='table'){
   file.accept='.xlsx,.csv';
   const open=efEl('drop',efIcon('import',25),efEl('identity',make('b','选择 Excel 或 CSV 点表'),make('small','支持 .xlsx 和 UTF-8 .csv，最多 20,000 个测点。多表工作簿请把工作表命名为“测点”。')),file);
   file.onchange=()=>{if(file.files[0])text.value=''};
   text.oninput=()=>{file.value=''};
   const run=efValidateButton(async()=>{
     let data=text.value,format='csv';const chosen=file.files[0];
     if(chosen){
       if(chosen.size>6*1024*1024)throw Error('文件需小于 6 MiB，请按产线拆分');
       if(/\.xlsx$/i.test(chosen.name)){
         format='xlsx';
         data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(Error('文件读取失败'));reader.readAsDataURL(chosen)})
       }else if(/\.csv$/i.test(chosen.name)){data=new TextDecoder('utf-8',{fatal:true}).decode(await chosen.arrayBuffer())}
       else throw Error('请选择 XLSX 或 CSV 点表')
     }
     if(!data.trim())throw Error('请先选择点表文件或粘贴 CSV 文本');
     const out=await request('project/import',{...metaOf(),data,format},30000);await efPreview(out.config)
   });
   const paste=make('details',null,'ob-details');
   paste.append(make('summary','粘贴表格内容或查看示例'),efLink('填入点表示例',sample),text,
      efNote('偏移从 0 计数。32 位寄存器请明确 ABCD、CDAB、BADC 或 DCBA。短脉冲请改为锁存状态或累计计数器。','neutral'));
   area.append(open,efEl('buttons',run,efBtn('下载 CSV 模板',efGetTemplate,'','download')),paste,details)
 }else{
   file.accept='.json';file.onchange=async()=>{const f=file.files[0];if(f){if(f.size>6*1024*1024){efError(Error('工程文件超过 6 MiB'));return}doc.value=await f.text()}};
   const submit=efValidateButton(async()=>{
     let cfg;try{cfg=JSON.parse(doc.value.trim())}catch{throw Error('工程文件不是有效的 JSON，请检查双引号与括号。')}
     await efPreview(cfg)
   });
   const actions=efEl('buttons',submit);
   if(existing)actions.prepend(efBtn('载入当前版本',async()=>{doc.value=JSON.stringify(await efBase(),null,2);file.value=''},'','edit'));
   area.append(efEl('drop',efIcon('book',24),efText('选择 OrangeBee v2 JSON 工程'),file),doc,actions)
 }
 const help=make('details',null,'ob-details ob-help');
 help.append(make('summary','接入说明与高级工具'));
 const notes=efEl('panel');
 const captions=[
    ['01','核对数据来源','确认设备 ID、连接地址和协议。设备名称可修改，ID 用于关联历史。'],
    ['02','核对读数','按组指定采集周期、地址、量程和单位。只读明确授权的区间。'],
    ['03','预览后部署','对照版本差异，停止原组后部署。启用采集和重启恢复分别确认。']
 ];
 for(const [num,title,body]of captions)notes.append(efEl('instruction',efText(num),efEl('identity',make('b',title),make('small',body))));
 notes.append(efNote(base.demo?'当前为本机协议演示。外部地址可校验和导出，请到独立现场工作区部署。':base.mode==='site'?'现场工作区会保留本机历史，版本变更清除旧的重启授权。':'本窗口可离线校验和导出。请用安装包内的现场工作区部署。','neutral'));
 if(base.mode==='bench')notes.append(efBtn('查看 12 类设备模板',()=>go('library'),'','book'));
 notes.append(efBtn('自定义报文协议',()=>go('forge'),'','stack'));help.append(notes);
 const content=efEl('card ef-new',meta);
 if(existing&&['table','json'].includes(efMode))content.append(efNote('导入时会替换整个设备清单。未列出的设备可能被删除，请在保存前检查变更。'));
 content.append(area,help);
 $('efContent').replaceChildren(content)
}
async function efBase(){
 const {config}=await request('project/current',{},15000);
 if(!config?.schema)throw Error('当前工作区没有可编辑的 v2 工程');
 config.revision++;return config
}
function efQuickForm(metaOf,details,manual=false,preferred='modbus-tcp'){
 const wrap=efEl('quick'),box=efEl('proto-config'),s=efData;
 const choices=Object.entries(efProto).filter(([k])=>k!=='tcp-frame'&&(!manual||k.startsWith('modbus-')));
 const protocols=efSelect(choices,preferred,render,'接入协议');
 const exists=!!s.project_id,method=efSelect(exists?[['add','追加到现有工程'],['replace','独立新工程']]:[['replace','独立新工程']],exists?'add':'replace',render,'工程动作');
 wrap.append(efEl('formgrid',efFormItem('接入协议',protocols),efFormItem('工程动作',method)),details,box);
 function render(){
   const add=method.value==='add',proto=protocols.value,pi=proto==='pi-web-api',ua=proto==='opc-ua',reg=proto.startsWith('modbus-')||proto==='s7',serial=proto==='modbus-rtu',s7=proto==='s7',mqtt=proto==='mqtt-json'||proto==='sparkplug-b',https=proto==='https-json',web=proto==='http-json'||https;
   details.hidden=add;
   const n=String(s.assets+1).padStart(2,'0');
   const assetId=efInput('EQ'+n),name=efInput('','如 3 号空压机'),line=efInput('','车间 / 产线'),sourceId=efInput('SRC'+n),groupId=efInput('G'+String(s.rows.length+1)),period=efInput(1000,'','number');
   const route=efSelect([...(pi?[]:[['','待标注']]),...Object.entries(efRoute).filter(([k])=>!pi||k==='existing')],pi?'existing':mqtt||ua||web?'existing':'direct',()=>{},'接入路径');
   const age=efInput(pi?60000:0,'','number');
   const address=efInput(serial?'COM1':'',serial?'COM1':pi||https?'192.168.1.20:443':ua?'127.0.0.1:4840':s7?'192.168.1.20:102':mqtt?'192.168.1.20:8883':web?'192.168.1.20:8080':'192.168.1.20:502');
   const path=efInput(pi?'/piwebapi':ua?'/':'/data'),topic=efInput('',proto==='sparkplug-b'?'spBv1.0/Shop/DDATA/Edge/Press':'line/press/reading');
   const limit=efInput('','待设备方核定','number');
   const station=efInput('1','','number'),func=efSelect([['3','FC03 · 保持寄存器'],['4','FC04 · 输入寄存器'],['1','FC01 · 线圈状态'],['2','FC02 · 离散输入']],'3',()=>{},'功能码');
   const acquisition=efSelect([['subscribe','订阅快照'],['read','周期批读']],'subscribe',()=>{},'采集方式');
   const secure=ua?'Basic256Sha256':'tls';
   const tlsName=efInput('','如 pi.plant.local'),ca=efInput('','使用系统信任库时留空');
   const security=efSelect([[secure,ua?'Basic256Sha256 · 签名加密':'TLS · 校验证书'],...(https?[]:[['None','不加密 · 仅本机联调']])],secure,()=>{},'安全策略');
   const credentials=efInput('','只填服务端凭据别名'),rack=efInput(0,'','number'),slot=efInput(1,'','number'),db=efInput(1,'','number'),baud=efInput(9600,'','number');
   const parity=efSelect([['even','偶校验'],['odd','奇校验'],['none','不校验']],'even',()=>{},'串口校验'),stop=efSelect([['1','1'],['2','2']],'1',()=>{},'停止位');
   const form=efEl('formgrid',efFormItem('接入路径',route),efFormItem('设备名称',name),efFormItem('设备 ID',assetId),efFormItem('产线',line),efFormItem('连接 ID',sourceId),efFormItem(serial?'串口':'连接地址',address),efFormItem('采集组 ID',groupId),efFormItem('采集周期 (ms)',period));
   if(!mqtt)form.append(efFormItem(pi?'每秒读取上限（必填）':'每秒读取上限（可选）',limit));
   if(pi||ua||mqtt||web)form.append(efFormItem(pi?'源数据过期时间 (ms)':'源数据过期时间 (ms，0 关闭)',age));
   if(reg&&!s7)form.append(efFormItem('站号',station),efFormItem('只读功能码',func));
   if(ua)form.append(efFormItem('采集方式',acquisition));
   if(pi||ua||web)form.append(efFormItem('固定服务路径',path));
   if(pi||https||ua||mqtt)form.append(efFormItem('安全策略',security),efFormItem('凭据别名（可选）',credentials));
   if(https||pi)form.append(efFormItem('证书域名（可选）',tlsName,'连接目标始终为已填的 IP 和端口'),efFormItem('内部 CA 指纹（可选）',ca,'SHA-256，证书保存在服务器'));
   if(mqtt)form.append(efFormItem('精确主题',topic));
   if(serial)form.append(efFormItem('波特率',baud),efFormItem('校验位',parity),efFormItem('停止位',stop));
   if(s7)form.append(efFormItem('机架',rack),efFormItem('槽位',slot),efFormItem('DB 编号',db));
   const src=()=>({id:sourceId.value.trim(),protocol:proto,...(route.value?{route:route.value}:{}),endpoint:address.value.trim(),max_reads_per_sec:Number(limit.value||0),...(pi||web||ua?{path:path.value.trim()}:{}),...(pi||https?{...(tlsName.value.trim()?{tls_name:tlsName.value.trim()}:{}),...(ca.value.trim()?{ca_sha256:ca.value.trim()}:{})}:{}),...(pi||https||ua||mqtt?{security:security.value,credentials:credentials.value.trim()}:{}),...(mqtt?{topic:topic.value.trim()}:{}),...(serial?{baud:+baud.value,parity:parity.value,stop_bits:+stop.value}:{}),...(s7?{rack:+rack.value,slot:+slot.value}:{})});
   if(add){
     const assets=new Map(),sources=new Map();
     for(const c of channels){
        const d=c.device,a=c.meta?.asset||{name:d.asset_name,id:d.asset_id,line:''};
        if(a?.id)assets.set(a.id,a);
        if(d.source?.protocol===proto&&!mqtt)sources.set(d.source.id,d.source)
     }
     const reuseAsset=efSelect([['','新建设备'],...Array.from(assets,([id,a])=>[id,a.name+' · '+id])],'',key=>{
       const sel=assets.get(key);
       for(const [el,val]of [[assetId,sel?.id||'EQ'+n],[name,sel?.name],[line,sel?.line]]){el.disabled=!!sel;el.value=val??''}
     },'选择设备');
     const lock=el=>[el,el.value];
     const controls=[sourceId,address,path,limit,security,credentials,rack,slot,baud,parity,stop,route,tlsName,ca].map(lock);
     const reuseSource=efSelect([['','新建连接'],...Array.from(sources,([id,c])=>[id,id+' · '+c.endpoint])],'',key=>{
       const sel=sources.get(key);
       ['id','endpoint','path','max_reads_per_sec','security','credentials','rack','slot','baud','parity','stop_bits','route','tls_name','ca_sha256'].forEach((k,i)=>{
          const [el,initial]=controls[i];el.disabled=!!sel;el.value=sel?(sel[k]??(k==='route'?'':initial)):initial
       })
     },'选择连接');
     if(sources.size)form.prepend(efFormItem('复用现有连接',reuseSource));
     if(assets.size)form.prepend(efFormItem('复用已有设备',reuseAsset))
   }
   const list=efEl('point-list');
   const cols=reg?['ID','名称','单位','偏移','类型','字节序','倍率']:['ID','名称','单位',pi?'WebId':ua?'NodeId':proto==='sparkplug-b'?'指标':'JSON 指针','类型','倍率'];
   const configs=[];
   function addPoint(node){
      const id=efInput('tag'+(configs.length+1)),label=efInput(node?.name||'','点名'),unit=efInput('','单位'),pos=efInput(node?.id||'',reg?'0':pi?'授权 WebId':ua?'ns=2;s=Temp':proto==='sparkplug-b'?'temp':'/data/value',reg?'number':'text');
      const scale=efInput(1,'','number');
      const order=efSelect(['AB','BA','ABCD','CDAB','BADC','DCBA'].map(v=>[v,v]),'AB',()=>{},'字节序');
      const types=reg?['u16','i16','u32','i32','f32',...(s7?[]:['bool'])]:['number','bool'];
      const type=efSelect(types.map(v=>[v,v]),types[0],v=>{order.value=v.endsWith('32')?'ABCD':'AB'},'类型');
      const fields=[id,label,unit,pos,type,...reg?[order]:[],scale];
      fields.forEach((el,i)=>{el.setAttribute('aria-label',cols[i]+' '+(configs.length+1))});
      const block=efEl('ptrow'+(reg?'':' external'),...fields);
      const more=make('details',null,'ef-extra');
      const semantic=efSelect([['gauge','连续量'],['state','状态'],['counter','累计计数器']],'gauge',()=>{},'测点用途');
      type.addEventListener('change',()=>{if(type.value==='bool')semantic.value='state'});
      const bias=efInput(0,'','number'),low=efInput('','不设','number'),high=efInput('','不设','number');
      if(pi)scale.disabled=bias.disabled=true;
      more.append(make('summary','用途、量程与偏置'),efEl('formgrid',efFormItem('用途',semantic),efFormItem('偏置',bias),efFormItem('下限',low),efFormItem('上限',high)));
      const model=()=>({id:id.value.trim(),name:label.value.trim(),unit:unit.value.trim(),...(reg?{offset:pos.value===''?null:+pos.value,...(s7||+func.value>2?{order:order.value}:{})}:{key:pos.value.trim()}),type:type.value,scale:+scale.value,bias:+bias.value,semantic:semantic.value,...(low.value?{min:+low.value}:{}),...(high.value?{max:+high.value}:{})});
      configs.push(model);
      block.append(efBtn('×',()=>{block.remove();more.remove();configs.splice(configs.indexOf(model),1)},'ef-delete'));
      list.append(block,more)
   }
   const tools=efEl('toolbar',efBtn('加测点',()=>addPoint(),'','plus'));
   if(ua&&s.mode!=='bench')tools.prepend(efBtn('浏览节点',()=>efUaBrowser(src(),'i=85',[],addPoint),'','search'));
   list.append(efEl('ptrow labels'+(reg?'':' external'),...cols.map(h=>efText(h)),efText('')));
   const assistant=manual?efManual(func):null;
   if(!manual)addPoint();
   const run=efValidateButton(async()=>{
      const points=manual?assistant.points():configs.map(get=>get());
      if(!points.length)throw Error('请添加至少一个测点');
      const input=add?await efBase():{schema:'orangebee.edge/v2',...metaOf(),assets:[],connections:[],groups:[]};
      const ids=[assetId.value,sourceId.value,groupId.value].map(v=>v.trim());
      const asset={id:ids[0],name:name.value.trim(),line:line.value.trim()};
      const prior=input.assets.find(x=>x.id===asset.id);
      if(prior&&prior.name!==asset.name)throw Error('设备 ID 已存在，复用时请填写原设备名称');
      if(!prior)input.assets.push(asset);
      const source=src(),matched=input.connections.find(x=>x.id===ids[1]);
      if(matched&&Object.keys(source).some(k=>source[k]!==matched[k]))throw Error('同一连接 ID 参数不一致，请核对端点或使用新 ID');
      if(!matched)input.connections.push(source);
      input.groups.push({id:ids[2],asset_id:ids[0],connection_id:ids[1],period_ms:+period.value,...(pi||ua||mqtt||web?{max_age_ms:+age.value}:{}),...(ua?{mode:acquisition.value}:{}),...(reg&&!s7?{station:+station.value,function:+func.value}:{}),...(s7?{db:+db.value}:{}),points});
      await efPreview(input)
   });
   const inner=manual?[assistant.wrap]:[efEl('subhead',make('b',reg?'测点 · 零基偏移':'测点映射'),tools),list];
   const guidance=pi?efNote('从已授权的 PI 数据源读取快照。每个测点每周期发 1 个 GET，每组最多 8 点，建议预留历史查询容量。单位与数据源完全一致，无单位填 1。凭据只用服务端别名。','neutral'):efNote('先确认能否复用现场已有的数据源。直连设备前，请核对只读地址、读取上限和停机窗口。','neutral');
   box.replaceChildren(guidance,form,...inner,efEl('buttons',run))
 }
 render();return wrap
}

async function efPreview(config,restore,valid=()=>true,exportOnly=false){
 const payload=restore?{restore}:{config};
 const out=await request('project/preview',payload,30000);
 if(!valid())return;
 const {diff,rows}=out;
 if(exportOnly){diff.added=out.config.groups.map(g=>g.id);diff.removed=[];diff.changed=[];diff.details=[];out.reason='此文件只包含所选设备。单独导出不会改变当前工程。'}
 const msg=restore?'将旧配置恢复为新版本 R'+out.revision+'，所有组需重新授权。':'校验通过 · '+out.config.assets.length+' 台设备，'+out.config.connections.length+' 个连接，'+rows.length+' 个采集组，'+efNum(out.points)+' 个测点。';
 const nodes=[efNote(msg,'ok')];
 const handling=efEl('diff',efBadge('新增 '+diff.added.length,'online'),efBadge('变更 '+diff.changed.length),efBadge('删除 '+diff.removed.length,diff.removed.length?'offline':''),efText('R'+out.revision+' · '+out.digest.slice(0,12),'ef-mono'));
 nodes.push(handling);
 const evidence=out.config.groups.flatMap(g=>g.points.filter(t=>t.origin).map(t=>[g.id+' / '+t.id,t.origin.document+' · 第 '+t.origin.line+' 行',efExtraction(t.origin.extraction),t.origin.example?'通过':'无样本']));
 if(evidence.length)nodes.push(efTable(['测点','提取来源','列识别','样本复算'],evidence.slice(0,50)));
 if(evidence.length>50)nodes.push(efEl('buttons',efText('显示前 50 项，共 '+evidence.length+' 项。'),efLink('导出全部核对记录',()=>efSave('测点核对记录.json',{columns:['测点','提取来源','列识别','样本复算'],rows:evidence}))));
 for(const g of out.config.groups.filter(g=>g.frame)){
    nodes.push(efNote(g.id+' · '+g.frame.document+'，定长 '+g.frame.size+' 字节，'+g.frame.samples.trim().split(/\n/).filter(s=>s.trim()).length+' 帧复算通过。上传的样本会随工程保存，请先脱敏。','neutral'))
 }
 if(out.config.connections.some(c=>c.route==='sample'))nodes.push(efNote('本工程包含本机样本回放，不能部署到现场。模拟值来自已上传的样本，不能用作现场核对结果。','neutral'));
 const oldItems=new Set(diff.removed);
 if(oldItems.size||diff.changed.length){
    const diffList=efEl('details');
    for(const id of diff.removed.slice(0,60))diffList.append(efText('删除  '+id,'ef-remove'));
    for(const row of diff.details.slice(0,30)){
        const a=make('details'),label=make('summary','修改  '+row.id);
        a.append(label,make('pre',JSON.stringify({原配置:row.before,新配置:row.after},null,2)));diffList.append(a)
    }
    if(diff.removed.length>60||diff.changed.length>30)diffList.append(efLink('下载此版本变更清单',()=>efSave('工程差异.json',diff)));
    nodes.push(diffList)
 }
 const budget=out.config.connections.filter(c=>out.rates[c.id]>0).map(c=>c.id+'  计划 '+efNum(out.rates[c.id])+' 次/秒 · '+(c.max_reads_per_sec?'上限 '+c.max_reads_per_sec+' 次/秒':'未设负载上限'));
 if(budget.length)nodes.push(efNote(budget.slice(0,6).join('　/　')+(budget.length>6?'…':''),'neutral'));
 const previewRange=r=>{
    const group=out.config.groups.find(g=>g.id===r.id);
    if(group?.frame)return group.frame.size+' 字节 · '+(r.endpoint.startsWith('sample://')?'回放':'只收不发');
    return r.segments.map(x=>x.start+(x.count>1?'–'+(x.start+x.count-1):'')).join('、')||'按字段'
 };
 const table=efTable(['采集组','设备','地址 / 协议','读取范围','周期','测点'],rows.map(r=>[
    r.id,r.asset,efEl('identity',efText(r.endpoint),make('small',efProto[r.protocol])),previewRange(r),r.period_ms+' ms',r.points
 ]));
 nodes.push(table);
 if(out.warnings.length)nodes.push(efNote(out.warnings.slice(0,4).join('。')+(out.warnings.length>4?'，共 '+out.warnings.length+' 项提示。':'')));
 const reason=out.reason||(efData.running?'部署前请先结束生产计划、停止原有采集组。可以先导出本次草案。':'');
 const check=efInput('','','checkbox');
 const checkLabel=make('label',null,'ef-check');checkLabel.append(check,efText('已核对版本差异、地址范围和量纲。部署后不自动启动设备。'));
 const confirm=efBtn('部署到本机',async()=>{
   confirm.disabled=true;
   try{
     await request('project/deploy',{...payload,digest:out.digest,session:out.session,previous:out.previous,confirmed:true},30000);
     efDialog('正在切换现场工程',efNote('正在重新载入测点和归档，切换完成后返回接入总览。','neutral'));
     for(let i=0;i<50;i++){
       await new Promise(resolve=>setTimeout(resolve,300));
       try{const next=await request('edge',{},2500);if(next.digest===out.digest&&next.session!==out.session){
          history.replaceState(null,'','#edge');location.reload();return
       }}catch{}
     }
     throw Error('版本已提交，等待服务响应超时。请刷新后核对部署记录。')
   }finally{confirm.disabled=!check.checked}
 },'primary','check');
 confirm.disabled=true;check.onchange=()=>confirm.disabled=!check.checked;
 if(reason)nodes.push(efNote(reason,'neutral'));else nodes.push(checkLabel);
 const actions=efEl('dialog-actions',efBtn('返回',()=>$('efDialog').close()),efBtn('导出工程',()=>efSave(out.config.project_id+'-r'+out.revision+'.json',out.config),'','download'));
 if(!reason)actions.append(confirm);
 if(!out.reason&&efData.running){
    actions.append(efBtn('先停止并保留草案',async()=>{
       const v=await request('edge',{});
       const next=efBtn('确认停止当前采集',async()=>{
         await request('project/control',{confirmed:true,session:v.session,previous:v.digest,action:'stop',members:v.rows.map(({channel,generation,fingerprint})=>({channel,generation,fingerprint}))});
         efData=await request('edge',{channel:efCurrent});await efPreview(config,restore)
       },'primary','stop');
       efDialog('停止当前采集',efNote('这会停止全部 '+v.running+' 个正在运行的组并撤销重启授权。已落盘记录保留，下一步将再次显示工程差异。'),
          efTable(['采集组','端点','周期'],v.rows.filter(r=>r.running).map(r=>[r.name,r.endpoint,r.period_ms+' ms'])),efEl('dialog-actions',efBtn('返回预览',()=>efPreview(config,restore)),next))
    },'','stop'))
 }
 nodes.push(actions);efDialog(exportOnly?'设备工程预览':restore?'预览版本回退':'工程校验与差异',...nodes)
}

function efUnits(rows){
 const byAsset=new Map();
 for(const r of rows){const id=r.asset_id||r.name;if(!byAsset.has(id))byAsset.set(id,[]);byAsset.get(id).push(r)}
 const list=[...byAsset.values()];
 return {total:list.length,active:list.filter(a=>a.some(r=>r.running)).length,good:list.filter(a=>a.every(r=>r.running&&r.state==='online')).length}
}
async function efFreeze(r,index){
 const profile=efSigned();
 const row=await request('project/freeze',{...profile,channel:r.channel,point:index,fingerprint:r.fingerprint});
 const failure=row.quality!=='good'||row.value==null;
 const unit=efInput(row.unit),reference=efInput('','如 仪表读数 / 设备画面编号'),name=efInput('','登记姓名或工号');
 if(window.obAccount){name.value=window.obAccount.id;name.readOnly=true}
 const expected=efInput('',row.type==='bool'?'填写 0 或 1':'实际参照值','number'),tolerance=efInput(row.type==='bool'?0:'','非负绝对偏差','number');
 const kind=efSelect(failure?[['failure','失败样本']]:[['normal','正常读数对照'],['change','与前次状态变化对照']],failure?'failure':'normal',()=>{},'样本类别');
 const grid=efEl('formgrid',efFormItem('样本类别',kind),efFormItem('见证人',name),efFormItem('参照来源 / 事件说明',reference));
 if(!failure)grid.append(efFormItem('独立参照值',expected),efFormItem('单位',unit),efFormItem('容许偏差',tolerance));
 const fields=[['采集组与帧号',r.name+' / #'+row.seq],['质量',efQuality[row.quality]||row.quality],['原始值',String(row.raw??'—')],['协议解析',String(row.parsed??'—')],['工程值',row.value==null?'—':efNum(row.value)+' '+row.unit],['源时间',efDate(row.source_ms,true)],['接收时间',efDate(row.received_ms,true)]];
 const save=efBtn('确认保存对照',async()=>{
    if(!name.value.trim()||!reference.value.trim())throw Error('需要见证人和参照来源');
    if(!failure&&(!expected.value||!tolerance.value))throw Error('请填写参照值与容许偏差');
    save.disabled=true;
    try{
      const result=await request('project/witness',{...profile,freeze:row.freeze,kind:kind.value,witness:name.value.trim(),reference:reference.value.trim(),expected:Number(expected.value),tolerance:Number(tolerance.value),unit:unit.value.trim()});
      const rec=result.record;
      efDialog('已保存对照 #'+rec.id,efNote(failure?'已留存失败样本，未作为有效读数。':rec.verified?'本次偏差 '+efNum(rec.difference)+' '+rec.unit+'，在允许范围内。':'偏差 '+efNum(rec.difference)+' '+rec.unit+'，超出容许范围。检查字节序、量程、倍率和仪表。',rec.verified?'ok':'warn'),efEl('dialog-actions',efBtn('关闭',()=>$('efDialog').close()),efBtn('查看对照清单',efProofs,'primary')))
    }finally{save.disabled=false}
 },'primary','check');
 efDialog('锁定采样 · '+row.name,efNote((row.demo?'本机模拟数据，仅供演练。':'')+'读数已锁定 15 分钟。请填写当时独立看到的值，核对单位后确认。','neutral'),efEl('two',...fields.map(([k,v])=>efKV(k,v))),...(row.exchange?[efExchange(row.exchange,r.protocol)]:[]),grid,efEl('dialog-actions',efBtn('重新取样',()=>efFreeze(r,index),'','reload'),save))
}
async function efProofs(cursor){
 const x=await request('project/evidence',cursor?{digest:cursor.digest,watermark:cursor.watermark,before:cursor.before}:{},20000);
 const types={normal:'读数',change:'变化',failure:'失败样本'};
 const rows=x.records.slice(0,100).map(r=>['#'+r.id,r.group+' / '+r.name,types[r.kind],efNum(r.value),efNum(r.expected),efNum(r.difference),r.witness,efBadge(r.kind==='failure'?'已留样':r.verified?'通过':'超差',r.verified?'online':'offline')]);
 const pending=x.pending.slice(0,8);
 const nodes=[efNote((x.demo?'本机模拟 · ':'')+'R'+x.revision+' 共 '+x.total+' 次对照，'+x.pending.length+' 项待补。各组记录失败样本，开关量和状态类另需变化样本。'+(x.demo?'模拟结果不能作为现场验收。':''),'neutral')];
 if(pending.length)nodes.push(efEl('details',...pending.map(m=>efText(m)),x.pending.length>pending.length?efText('其余项目请查看完整导出。'):null));
 if(rows.length)nodes.push(efTable(['记录','测点','类别','采集','参照','偏差','见证人','结果'],rows));
 nodes.push(efEl('dialog-actions',cursor?efBtn('返回最新记录',()=>efProofs()):null,x.more?efBtn('继续查看较早记录',()=>efProofs(x)):null,
    efBtn(x.more||cursor?'导出本页及待补项':'导出对照清单',()=>efSave('OrangeBee-'+x.project_id+'-R'+x.revision+'-对照-'+x.before+'.json',x),'','download'),efBtn('返回',()=>$('efDialog').close(),'primary')));
 efDialog('读数对照记录',...nodes)
}

async function efDelivery(){
 const src=efData;
 const v=await request('project/delivery',{digest:src.digest,session:src.session},20000);
 if(v.digest!==efData.digest||src.session!==efData.session)throw Error('工程已改变，请重新检查');
 const labels={block:'未满足',review:'待复核',info:'说明',ok:'已核对'};
 const jump=(item)=>{
    if(item.target==='proofs')return efProofs();
    $('efDialog').close();go(item.target)
 };
 const panel=efEl('quick');
 const summary=efNote((v.demo?'本机演示 · ':'')+v.project+'　R'+v.revision+'　'+efDate(v.time,true)+'　'+v.block+' 项未满足，'+v.review+' 项待复核。'+(v.demo?'本机演示不能用于现场签收。':'检查结果供现场复核，不能自动批准上线。'),v.block?'warn':'neutral');
 function stages(){
    const checks=efTable(['检查项','结果','当前依据',''],v.checks.map(x=>[x.title,efBadge(labels[x.level],x.level==='block'?'offline':x.level==='ok'?'online':''),x.detail,efLink('核对',()=>jump(x))]));
    panel.replaceChildren(checks,efEl('details',make('b','仍需人工确认'),...v.manual.map(x=>efText(x))))
 }
 function groups(page=0){
    const rows=v.groups.slice(page*14,page*14+14).map(g=>{
        const r=src.rows[g.channel];
        return [efEl('identity',make('b',g.name),make('small',g.group+' / '+g.source)),g.good+' / '+g.points,g.proof.issues+' 项',g.resume?'已授权':'保持暂停',efLink('查证',()=>{
            if(efData.digest!==src.digest||efData.session!==src.session)throw Error('工程版本已变更');
            $('efDialog').close();efNavigate(r,'diagnose',g.proof.missing[0]||0)
        })]
    });
    const controls=efEl('toolbar',page?efLink('上一页',()=>groups(page-1)):null,(page+1)*14<v.groups.length?efLink('下一页',()=>groups(page+1)):null);
    panel.replaceChildren(efTable(['采集组','有效点','待补对照','重启采集',''],rows),controls)
 }
 function sources(){
    panel.replaceChildren(efTable(['数据源','路径','协议','计划 / 上限（次每秒）','凭据'],Object.entries(v.connections).map(([id,s])=>[id,efRoute[s.route]||'待标注',efProto[s.protocol],s.planned?efNum(s.planned)+' / '+(s.cap||'待核定'):'订阅',s.credentials_missing?'缺失':'无缺项'])),
      efNote('计划值按点表和周期估算。协议握手、浏览节点和重试需要单独核对，设备侧负载以现场记录为准。','neutral'))
 }
 const menu=efEl('toolbar');
 for(const [title,fn] of [['交付项',stages],['按组核对',()=>groups()],['读取预算',sources]]){
    const b=efBtn(title,()=>{for(const m of menu.children)m.classList.toggle('chosen',b===m);fn()});menu.append(b)
 }
 menu.firstChild.classList.add('chosen');stages();
 efDialog('交付检查',summary,menu,panel,efEl('dialog-actions',efBtn('重新检查',efDelivery,'','reload'),
    efBtn('导出检查单',()=>efSave('OrangeBee-'+v.project+'-R'+v.revision+'-检查单.json',v),'primary','download')))
}
