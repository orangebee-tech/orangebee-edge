const obBuildVersion='@@WORKSPACE_VERSION@@';
// Devices own their connection and measurements. Cross-device operations live in Settings.
function obFirstDevice(){
 const box=make('div',null,'ob-first');
 const art=make('div',null,'ob-first-art');
 art.append(efIcon('asset',31));
 const content=make('div');
 content.append(make('h2','从第一台设备开始'),make('p','有厂家点表、协议文件或通信地址，都可以直接添加。部署前会先预览读取范围。'));
 const actions=efEl('buttons',efBtn('选择添加方式',()=>efAdd(),'primary','plus'),efBtn('查找协议',()=>go('market'),'','search'));
 content.append(actions);
 box.append(art,content);
 return box
}

function obDeviceDetail(r){
 const d=efPick(r),s=efData,bench=s.mode==='bench';
 const rows=s.rows.filter(row=>r.asset_id?row.asset_id===r.asset_id:row.channel===r.channel);
 const ctrl=$('efActions');
 const state=efBadge(efState[r.state]||'状态未知',r.state);
 const choose=efSelect(rows.map(c=>[c.channel,c.name]),r.channel,id=>efNavigate(s.rows[+id],'device'),'当前设备的采集组');
 const heading=r.asset||r.name;
 write('efTitle',heading);
 write('efKicker',s.demo||bench?'本机模拟':'设备详情');
 ctrl.replaceChildren();
 if(rows.length>1)ctrl.append(choose);
 const canChange=obCanOperate(s,r);
 if(runningRole()&&s.mode==='site'&&s.project_id)ctrl.append(efBtn('修改配置',()=>obChangeGroup(r),'','edit'));
 if(bench)ctrl.append(efBtn('设备联调',()=>selectChannel(r.channel,false),'','cable'));
 ctrl.append(efBtn('联调诊断',()=>efNavigate(r,'diagnose'),'','search'));
 if(!bench&&canChange)ctrl.append(efBtn(r.running?'停止采集':'启动采集',()=>efConfirm([r],!r.running),r.running?'':'primary',r.running?'stop':'run'));
 const connection=efBlock('连接配置',rows.length>1?r.name:'',state);
 connection.append(efEl('panel',efKV('通信协议',efProto[r.protocol]||r.protocol||'—'),efKV('连接地址',r.endpoint||d.endpoint||'—'),
   efKV('读取范围',efRange(d)),efKV('采样周期',efSpan(r.period_ms))));
 const quality=efBlock('数据质量','本组');
 quality.append(efEl('panel',efKV('有效测点',d.points.filter((p,i)=>obPointStatus(r,i).valid).length+' / '+r.points),efKV('最近采样时间',obStamp(r.latest?.time)),
   efKV('最近读取耗时 P95',efMs(r.p95_us)),efKV('最大采样间隔',efSpan(r.max_interval_ms))));
 const readings=efBlock('测点',d.points.length+' 项',efBtn('查看全部读数',()=>obOpenPoints(r.asset_id||'ch-'+r.channel),'ef-link'));
 const cells=d.points.map((p,i)=>{
   const {valid,value,label}=obPointStatus(r,i);
   return [efLink(p.name,()=>efPoint(r,i)),p.unit||'—',valid?obNumber(value):'—',valid?'有效':label,
     efLink('查看趋势',()=>obOpenTrend(r.channel,i))]
 });
 readings.append(efTable(['名称','单位','当前值','质量','操作'],cells));
 $('efContent').replaceChildren(efEl('two',connection,quality),readings)
}
function obCanOperate(s,r){
 const user=window.obAccount;
 return !s.protected||user?.role==='owner'||(user?.role==='engineer'&&user.assets?.includes(r.asset_id))
}
function runningRole(){
 return !efData?.protected||window.obAccount?.role==='owner'
}
async function obChangeGroup(r){
 const session=efData.session;
 const {config}=await request('project/current',{},12000);
 if(page7!=='device'||efCurrent!==r.channel||efData.session!==session||efData.rows[efCurrent]?.fingerprint!==r.fingerprint)return;
 const group=config?.groups?.find(g=>g.id===r.group_id&&g.asset_id===r.asset_id);
 const source=config?.connections?.find(c=>c.id===group?.connection_id);
 if(!source||!group||config.revision!==efData.revision)throw Error('配置已变化，刷新页面后重试。');
 const period=efInput(group.period_ms,'','number');period.min=1;period.step=1;
 const shared=config.groups.filter(g=>g.connection_id===source.id).length;
 const address=efInput(source.endpoint||'');
 const editable=!efData.demo&&shared===1&&source.route!=='sample';
 address.disabled=!editable;
 const area=efEl('formgrid',efFormItem('连接地址',address),efFormItem('采样周期（毫秒）',period));
 const review=efBtn('预览变更',async()=>{
   if(efData.session!==session||page7!=='device')throw Error('配置已变化，请重新打开。');
   if(!period.checkValidity()||!Number.isSafeInteger(period.valueAsNumber))throw Error('请输入正整数采样周期。');
   if(editable&&!address.value.trim())throw Error('连接地址不能为空。');
   const changed=editable&&address.value.trim()!==source.endpoint;
   if(period.valueAsNumber===group.period_ms&&!changed)throw Error('连接地址和采样周期均未变化。');
   const next=structuredClone(config);
   next.revision+=1;
   next.groups.find(g=>g.id===group.id).period_ms=period.valueAsNumber;
   if(changed)next.connections.find(c=>c.id===source.id).endpoint=address.value.trim();
   await efPreview(next,null,()=>page7==='device'&&efCurrent===r.channel&&efData.session===session)
 },'primary','check');
 efDialog('修改配置 · '+r.name,area,
   !editable?efNote(shared>1?'地址由 '+shared+' 组共用。此处只修改当前组的周期。':'模拟或回放地址固定，可调整当前组的周期。','neutral'):null,
   efNote('先核对版本差异和影响范围。只有确认部署才会切换配置。','neutral'),
   efEl('dialog-actions',efBtn('取消',()=>$('efDialog').close()),review))
}

function obBackupGuide(){
 const command=make('pre','OrangeBee.exe --backup "data\\site" "backup\\copy-01"\nOrangeBee.exe --restore "backup\\copy-01" "data\\restored-01"','ob-code');
 efDialog('完整离线备份与恢复',efNote('正常退出服务后，在程序目录执行。下面的目录仅为示例，需替换为实际路径。备份和恢复的目标均使用新目录。','neutral'),
   command,efNote('备份包含当前工作区下的配置、归档及报警数据库。账户策略、外置存储目录和连接凭证需由管理员单独备份。恢复后先离线核对配置和历史。'),
   efEl('dialog-actions',efBtn('知道了',()=>$('efDialog').close(),'primary')))
}
function obRestartPlan(running){
 if(!runningRole()||!running.length)return;
 const stamp=efSigned();
 const choose=r=>{
   const resume=!r.resume;
   const title=resume?'允许重启恢复':'取消重启恢复';
   const save=efBtn('确认'+title,async()=>{
     save.disabled=true;
     try{
       const res=await request('project/control',{...stamp,action:'start',resume,
         members:[{channel:r.channel,generation:r.generation,fingerprint:r.fingerprint}]},10000);
       if(!res.ok||res.resume!==resume)throw Error('没有收到授权变更的确认，请核对状态。');
       $('efDialog').close();toast('已更新重启授权');await efPull(true)
     }finally{save.disabled=false}
   },'primary');
   efDialog(title,efKV('当前运行组',r.name),efKV('地址',r.endpoint),efKV('只读范围',efRange(efPick(r))),efKV('采样周期',efSpan(r.period_ms)),
     efNote(resume?'仅在当前配置和读取范围不变时恢复。停止采集会撤销授权。':'本次采集将继续运行。下次打开服务时不会自动恢复这组采集。','neutral'),
     efEl('dialog-actions',efBtn('返回',()=>obRestartPlan(running)),save))
 };
 efDialog('管理重启授权',efNote('只列出正在运行的采集组。更改仅影响下次启动，不会停止当前采集。','neutral'),
   efTable(['采集组','重启恢复','操作'],running.map(r=>[r.name,r.resume?'已允许':'未允许',efLink(r.resume?'取消授权':'允许恢复',()=>choose(r))])),
   efEl('dialog-actions',efBtn('关闭',()=>$('efDialog').close())))
}
function obPreferences(s){
 const motion=$('obMotion');
 const choice=efSelect(Array.from(motion.options,o=>[o.value,o.textContent]),document.documentElement.dataset.motion||'auto',value=>{
   motion.value=value;motion.dispatchEvent(new Event('change'))
 },'页面切换');
 const view=efBlock('界面与操作','当前浏览器');
 view.append(efEl('panel',efKV('页面切换',choice),efKV('本地时区',Intl.DateTimeFormat().resolvedOptions().timeZone),
   efKV('工作区',s.demo?'本机模拟':s.mode==='bench'?'测试台':s.mode==='file'?'只读配置文件':'本机工作区'),
   efKV('平台版本',obBuildVersion)));
 const session=efBlock('访问与服务','当前工作区');
 const who=window.obAccount;
 const roles={owner:'负责人',engineer:'工程师',operator:'班组成员',viewer:'查看人员'};
 session.append(efEl('panel',efKV('访问方式',s.protected?'独立账户':'本机访问'),efKV('当前身份',s.protected?(who?.id?who.id+' · '+(roles[who.role]||'身份待核实'):'正在确认'):'本机用户'),
   efKV('设备权限','仅允许读取'),efKV('服务状态',efBadge('当前可访问','online'))));
 const model=efBlock('工厂助手','模型服务');
 const ai=make('a','打开模型设置','ef-btn');
 ai.href='/bot';ai.onclick=e=>{if(e.button===0&&!e.ctrlKey&&!e.shiftKey&&!e.metaKey&&!e.altKey)window.obOpenModelOnEntry=true};
 model.append(efEl('panel',efKV('本机模型',model6?'已安装':'未安装'),efNote('模型不可用时，采集、报警和历史查询仍可运行。模型连接由工厂助手管理。','neutral'),efEl('buttons',ai)));
 const manage=efBlock('工作区维护','配置和记录');
 manage.append(efEl('panel',efKV('当前配置',s.revision?'R'+s.revision:'暂无已发布配置'),efKV('配置覆盖',s.assets+' 台设备 · '+s.points+' 个测点'),
   efEl('buttons',efBtn('备份与恢复',()=>go('versions'),'','disk'),s.mode!=='bench'?efBtn('查看操作记录',()=>{obJumpLog=true;go('versions')},'','book'):null)));
 if(s.mode==='site'&&s.rows.length){
   const running=s.rows.filter(r=>r.running);
   session.append(efEl('panel',efKV('已授权重启恢复',s.rows.filter(r=>r.resume).length+' / '+s.rows.length+' 组'),
     runningRole()&&running.length?efEl('buttons',efBtn('管理重启授权',()=>obRestartPlan(running),'','reload')):null))
 }
 write('efKicker','系统设置');$('efContent').replaceChildren(efEl('two',view,session),efEl('two',model,manage));
 write('efScope','');write('efUpdated','')
}
let obJumpLog=false;

const obStoreRoot=$('storage9');
const obPolicyLabels={hours:'本机保留时间（小时）',quota_mib:'数据配额（MiB）',encoding:'写入方式',level:'压缩级别',seconds:'封块周期（秒）'};
const obMethods={packed:'内存压缩后写入',journal:'顺序日志后压缩'};
const obPolicyValue=(k,v)=>k==='encoding'?obMethods[v]:v+({hours:' 小时',quota_mib:' MiB',level:' 级',seconds:' 秒'}[k]||'');
let obArchiveStatus=null;
async function obStorageRead(turn,force){
 const v=await request('storage',{},6000);
 if(turn!==efTurn||page7!=='storage'||active!=='fieldCenter')return;
 const c=v.cursor;
 obArchiveStatus=v;
 write('origin',efBackend.demo?'本机模拟':v.enabled?'本机归档':'实时缓存');
 write('efKicker','系统设置');write('core','');write('efScope','');write('efUpdated','更新于 '+obTime(Date.now()));
 $('plantLost').hidden=true;
 if(!obStoreRoot.isConnected||!$('efContent').contains(obStoreRoot)||force){
   const acts=$('efActions');
   acts.replaceChildren();
   if(v.enabled&&(!window.obProtected||window.obAccount?.role==='owner'))acts.append(efBtn('存储策略',obPolicyDialog,'primary','edit'));
   if(channels.length)acts.append(efBtn(v.enabled&&channels.some(c=>c.device.project_id)?'查询趋势':'查看实时趋势',()=>go('trend'),'','clock'));
   const stats=make('div',null,'metrics5');stats.id='obStoreStats';
   const path=make('div',null,'ob-storage-path');path.id='obPath';
   const perf=make('details',null,'ob-storage-details');
   const detail=make('div',null,'ob-storage-health');detail.id='obHealth';
   perf.append(make('summary','查看写入和容量详情'),detail);
   perf.hidden=!v.enabled;stats.hidden=path.hidden=!v.enabled;
   $('efContent').replaceChildren(path,stats,perf,obStoreRoot);
   lastBlocks9=''
 }
 storage9(v);
 if(!v.enabled)return;
 const f=v.flow,local=v.mode==='local',pc=v.policy;
 const metric=(title,value,hint,icon,issue=false)=>{
   const el=make('div',null,'ob-store-stage'+(issue?' has-risk':''));
   const h=make('small',title);h.prepend(efIcon(icon,16));
   el.append(h,make('b',value),make('span',hint));return el
 };
 const path=$('obPath');
 const historyLoss=c.rejected+c.admission_rejected+c.storage_errors;
 const risk=v.writeIssue||f.failed||f.rejected;
 path.replaceChildren(
   metric('写入',risk?'有未保存记录':f.committed?'本次已保存 '+num9(f.committed)+' 帧':f.accepted?'等待提交':'等待新数据',
     '已入队 '+num9(f.accepted)+' 帧 · 等待与写入中 '+num9(f.queued+f.writing)+' 帧','bolt',risk),
   metric('本机存储',obMethods[v.encoding],v.database+' · '+(local?'封存':'确认')+'后保留 '+v.retentionHours+' 小时','disk',v.capacity?.warning),
   metric('历史查询',!channels.length?'等待测点记录':channels.some(c=>c.device.project_id)?'按测点和时间查找':'按数据块导出',
      channels.length&&!channels.some(c=>c.device.project_id)?'当前模式没有固定测点标识。封块后可从下方下载原始记录。':'本机已提交的记录可查，未封存的日志也可读。','clock')
 );
 if(pc?.pending){
   const diff=Object.keys(obPolicyLabels).filter(k=>pc.current[k]!==pc.next[k]);
   path.append(efNote('已保存，下一次打开归档库时生效。'+diff.map(k=>obPolicyLabels[k].split('（')[0]+'改为'+obPolicyValue(k,pc.next[k])).join('，')+'。'))
 }
 if(historyLoss||c.interruptions||v.capacity?.warning)path.append(efNote([historyLoss?'累计确认未存档 '+num9(historyLoss)+' 帧。':'',c.interruptions?'发生过 '+c.interruptions+' 次异常退出，未提交的帧数未知。':'',v.capacity?.warning?v.capacity.summary:''].join('')));
 const queue=efBlock('本次服务运行','一帧可含多个测点');
 queue.append(efEl('panel',efKV('收到 / 入队 / 提交',[f.offered,f.accepted,f.committed].map(num9).join(' / ')+' 帧'),
   efKV('排队 / 写入中 / 峰值',[f.queued,f.writing,f.peak_queued].map(num9).join(' / ')+' 帧'),
   efKV('拒收 / 提交失败',f.rejected+' / '+f.failed+' 帧'),efKV('队列内存 / 预算',efSize(f.resident_bytes)+' / '+efSize(f.byte_budget)),
   efKV('最大批次',v.batch_frames+' 帧 · '+v.batch_ms+' ms'),efKV('提交耗时 P95 / P99',efMs(f.commit_lag_p95_us)+' / '+efMs(f.commit_lag_p99_us))));
 const size=efBlock('保留与容量',local?'仅本机':'未确认块优先保留');
 size.append(efEl('panel',efKV('当前配额',efSize(v.limit)),efKV('保留时间',v.retentionHours+' 小时'),
   efKV('已过期清理',num9(c.expired)+' 帧'),efKV('预计保留数据量',v.capacity?.projected_bytes!=null?efSize(v.capacity.projected_bytes):'样本不足'),
   efNote(v.capacity?.detail||'配额按压缩块和待封存日志计算。数据库文件还需要额外空间。','neutral')));
 $('obHealth').replaceChildren(queue,size)
}
function obPolicyDialog(){
 const v=obArchiveStatus,p=v?.policy;
 if(!p||page7!=='storage')return;
 const form=efEl('formgrid'),fields={},rules={hours:[1,8760],quota_mib:[1,1048576],level:[1,9],seconds:[1,3600]};
 const update=()=>{
   const packed=fields.encoding.value==='packed';
   fields.seconds.disabled=packed||p.locked.includes('seconds');
   fields.seconds.closest('label').hidden=packed
 };
 for(const [key,label] of Object.entries(obPolicyLabels)){
   const locked=p.locked.includes(key),bounds=rules[key];
   const element=key==='encoding'?efSelect(Object.entries(obMethods),p.next[key],update,label):efInput(String(p.next[key]),'','number');
   element.disabled=locked;element.setAttribute('aria-label',label);
   if(bounds){element.min=bounds[0];element.max=bounds[1];element.step=1;element.required=true}
   fields[key]=element;
   form.append(efFormItem(label,element,locked?'由启动配置锁定':bounds?bounds.join(' 至 '):'按批压缩可减少明文日志写入'))
 }
 update();
 const check=efBtn('预览变更',()=>{
   const changes={};
   for(const [k,el] of Object.entries(fields)){
     if(el.disabled)continue;
     const value=k==='encoding'?el.value:el.valueAsNumber;
     if(!el.checkValidity()||(k!=='encoding'&&!Number.isSafeInteger(value))){el.reportValidity();throw Error('请核对'+obPolicyLabels[k])}
     if(value!==p.next[k])changes[k]=value
   }
   const keys=Object.keys(changes);if(!keys.length)throw Error('还没有更改存储策略。');
   if(changes.quota_mib*1048576<v.cursor.stored+v.cursor.journal+4096)throw Error('请为已存数据预留空间，当前配额过小。');
   const shorten=changes.hours<p.next.hours;
   const ack=make('input');ack.type='checkbox';
   const risk=make('label',null,'ob-risk-check');risk.append(ack,efText('我已确认缩短保留时间可能永久清理旧记录。'));
   const save=efBtn('确认保存',async()=>{
     if(shorten&&!ack.checked)throw Error('请确认缩短保留时间的影响。');
     save.disabled=true;
     try{
       const r=await request('storage-policy',{confirmed:true,allow_shorter_retention:shorten&&ack.checked,edge:v.cursor.edge,
         active_since:v.cursor.active_since,local_only:v.cursor.local_only,revision:p.revision,changes},10000);
       if(!r.ok)throw Error('该工作区当前没有启用归档。');
       $('efDialog').close();toast('策略已保存，下一次打开归档库时生效。');await efPull(true)
     }finally{save.disabled=false}
   },'primary');
   efDialog('核对存储策略',efTable(['设置','当前生效','保存后将使用'],keys.map(k=>[obPolicyLabels[k],obPolicyValue(k,p.current[k]),obPolicyValue(k,changes[k])])),
     efNote('变更仅作用于当前归档库。正常重启或重新部署并打开该库后生效。不会立即重启或改动采集。','neutral'),
     shorten?risk:null,efEl('dialog-actions',efBtn('返回修改',editPolicy),save))
 },'primary','check');
 function editPolicy(){
   efDialog('存储策略',efNote((v.mode==='local'?'本机记录从封块起计时。':'从收到云端确认起计时，未确认的数据不会按时长删除。')+'容量不足时会报告漏存。','neutral'),
     form,efNote('顺序日志先写入再压缩。内存压缩按批落盘，提交前的记录在意外断电时可能丢失。','neutral'),
     efEl('dialog-actions',efBtn('取消',()=>$('efDialog').close()),check))
 }
 editPolicy()
}
