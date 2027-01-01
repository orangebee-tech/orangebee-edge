// Isolated view of the frozen profile. Only a human click may start reading.
function liveView(){
 const request=async(path,data,timeout=4000,cancel)=>{
    if(['project/deploy','project/control','control'].includes(path)&&!data?.command_id&&window.crypto?.randomUUID)data={...data,command_id:crypto.randomUUID()};
    if(['control','shift','alarm','alarm-preview'].includes(path)){
      const profile=channels[data?.channel??0]?.device;
      if(profile?.fingerprint)data={...data,session:efBackend.session,fingerprint:profile.fingerprint}
    }
    const r=await fetch('/'+path,{method:'POST',headers:{'X-Edge-Request':'manual','Content-Type':'application/json'},body:JSON.stringify(data),signal:cancel?AbortSignal.any([cancel,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout)});
    if(!r.ok)throw Error('本机服务不可用');
    const out=await r.json();if(out.error&&path!=='snapshot')throw Object.assign(Error(out.error),{code:out.code});
    return out;
 };
 const status={stopped:'未启动',waiting:'等待首帧',online:'采集中',partial:'有坏值',offline:'已断线',stale:'已过期',lost:'服务不可用'};
 const colors={online:'q0',offline:'q3',partial:'q2',stale:'q2',lost:'q3'};
 let snap=null,d=null,samples=[],cursor=0,idx=0,session='',busy=false,finished=false,lastGraph='',lock=false,asking=false,answerAt='';
 const hasValues=()=>['online','partial'].includes(snap?.state)&&snap.latest?.epoch===snap.generation;
 const current=i=>hasValues()?snap.latest?.values[i]??null:null;
 const display=(i,v)=>{
    if(v==null)return '—';
    const p=d.points[i];return p.type==='bool'?(p.name==='运行状态'?(v?'运行':'停止'):(v?'是':'否')):Number(v.toPrecision(7))+(p.unit==='-'?'':' '+p.unit)
 };
 const write=(id,value)=>{if($(id).textContent!==String(value))$(id).textContent=value};
 /* library */
 const profileKey=()=>JSON.stringify(d);
 const stateMsg=()=>{
    if(!snap)return '本机服务未连接。';
    return ({stopped:'请核对读取范围。确认后才会向设备发出读取请求。',waiting:'正在等待设备响应。',lost:'无法确认服务状态，已隐藏实时值。',offline:(snap.error||'设备无响应')+'。历史值仅供参考。',partial:'部分读数不符合点位类型，已隔离无效值。',online:d?.fingerprint?'本轮点位通过协议解析和质量检查。':isWire(d)?'定长帧通过长度、帧头与配置的校验规则。':isWeb(d)?'收到 HTTP 200 响应，JSON 字段类型有效。':'有效响应已通过事务号、站号、功能码和长度校验。',stale:'上次响应已过期，请检查通信链路。'})[snap.state];
 };
 let pending=null;
 function review(x=d,epoch=snap.generation,id=focusId,fromLibrary=false){
    write('peerName',(x.bench?'本机模拟设备':'已配置设备')+' · '+x.name+'　'+x.endpoint);
    write('rangeText',driver(x)+'　'+scope(x)+'　每 '+x.period_ms+' ms 读取 '+x.points.length+' 个测点');
    const web=isWeb(x)||x.points.some(p=>!!p.key);
    $('checkTable').replaceChildren(gridTable(['点位',web?'字段':'偏移','类型',...(!web&&!isBit(x)?['字节序']:[]),'倍率','偏置','单位'],x.points.map(p=>[p.name,field(p),p.type,...(!web&&!isBit(x)?[p.order]:[]),p.scale,p.bias,p.unit])));
    $('approveStart').hidden=!fromLibrary&&(snap.running||snap.state==='lost');
    pending={id,x,epoch,fromLibrary};session=JSON.stringify(x)+'|'+epoch;
    $('liveConfirm').showModal();
 }
 function graph(){
    if(!d||active!=='live')return;
    const el=$('devPlot'),w=el.clientWidth||570,h=el.clientHeight||145;
    const key=[w,h,snap.seq,idx,snap.state,snap.generation].join('/');
    if(lastGraph===key)return;lastGraph=key;
    const p=d.points[idx],pts=samples.slice(-60),vals=pts.map(s=>s.values[idx]).filter(Number.isFinite);
    write('devSpan',pts.length?'最近 '+pts.length+' 次采集':'等待采样');
    const text=(x,y,label,anchor='middle')=>'<text font-family="Consolas,monospace" x="'+x+'" y="'+y+'" text-anchor="'+anchor+'" fill="#63665e" font-size="12">'+label+'</text>';
    if(!vals.length){
      el.innerHTML=text(w/2,h/2,snap.running?'尚无有效样本':'核对范围并启动后，趋势从第一帧开始记录');return;
    }
    let lo=Math.min(...vals),hi=Math.max(...vals);
    const step=p.type==='bool'?0:Math.max((hi-lo)/5,Math.abs(hi)*.002,0.01);
    lo=p.type==='bool'?0:lo-step;hi=p.type==='bool'?1:hi+step;
    const end=pts.at(-1).time,first=pts[0].time,t0=Math.min(first,end-d.period_ms*10);
    const left=65,right=w-18,top=12,bottom=h-27,xx=t=>left+(right-left)*(t-t0)/(end-t0);
    let out='',line='',prev=null,dot='';
    for(let i=0;i<=4;i++){
      const y=top+(bottom-top)*i/4;
      out+='<path d="M'+left+' '+y+'H'+right+'" stroke="#ddded7"/>'+text(left-7,y+4,Number((hi-(hi-lo)*i/4).toPrecision(5)),'end');
    }
    const ticks=w>510?4:2;
    for(let i=0;i<=ticks;i++){const t=t0+(end-t0)*i/ticks;out+=text(xx(t),h-5,stamp(t),!i?'start':i===ticks?'end':'middle')}
    for(const f of pts){
      const v=f.values[idx];
      if(!Number.isFinite(v)){prev=null;continue}
      const x=xx(f.time),y=top+(hi-v)/(hi-lo)*(bottom-top);
      const join=prev&&prev.epoch===f.epoch&&f.time>prev.time&&f.time-prev.time<d.period_ms*2+200;
      line+=(join?'L':'M')+x+' '+y;
      dot+='<circle cx="'+x+'" cy="'+y+'" r="'+(f===pts.at(-1)?3.4:1.7)+'" fill="#345e76"/>';prev=f;
    }
    el.innerHTML=out+'<path d="'+line+'" stroke="#345e76" stroke-width="2" fill="none"/>'+dot;
 }
 function fillTable(){
    const t=gridTable(['点位',d.points.some(p=>!!p.key)?'字段 / 节点':'零基偏移','当前值','质量','上次有效值','有效时间'],d.points.map((p,i)=>[
      action(p.name,()=>{idx=i;paint();},'link'),field(p),'','','','']));
    $('devTable').replaceChildren(t);
 }
 function paint(){
    if(!d)return;
    const state=snap.state;
    if(answerAt&&answerAt!==[snap.generation,state,idx].join('/')&&!asking){
       answerAt='';
       $('liveReply').replaceChildren(make('h3','采集上下文已更新'),make('p','上次回答对应的测点或采集状态已变化。可按当前快照重新提问。'));
    }
    const label=status[state]||'未知';
    write('devState',label);$('devState').className='dot '+(colors[state]||'');
    write('devStart',snap.running?'停止采集':'核对并启动');
    $('devStart').disabled=state==='lost'||lock;
    $('devStart').classList.toggle('primary',!snap.running);
    write('devGood',d.points.filter((_,i)=>current(i)!=null).length+' / '+d.points.length);
    write('devNumber',snap.seq);
    write('devTime',snap.latest?stamp(snap.latest.time):'—');
    write('devDelay',hasValues()?(snap.latest.ms===0?'< 1 ms':snap.latest.ms+' ms'):'—');
    write('devSignal',d.points[idx].name);
    write('devRead',display(idx,current(idx)));
    const t=$('devTable').querySelector('tbody');
    for(const [i,p] of d.points.entries()){
      const tr=t.rows[i],cells=tr.cells,good=current(i)!=null,last=snap.lastGood[i];
      const value=display(i,current(i)),quality=good?'良好':hasValues()?'坏值':label;
      tr.classList.toggle('picked',i===idx);
      cells[0].firstChild.setAttribute('aria-pressed',String(i===idx));
      for(const [j,s] of [[2,value],[3,quality],[4,display(i,last?.[1])],[5,last?stamp(last[0]):'—']]){
        if(cells[j].textContent!==s)cells[j].textContent=s;
      }
      cells[3].className='dot '+(good?'q0':hasValues()?'q1':colors[state]||'');
    }
    if($('devEvents').dataset.at!==JSON.stringify(snap.events)){
      $('devEvents').dataset.at=JSON.stringify(snap.events);
      $('devEvents').replaceChildren(...snap.events.map(e=>{
        const row=make('div');row.append(make('code',stamp(e.time)),make('span',e.text));return row
      }));
      if(!snap.events.length)$('devEvents').append(make('div','暂无采集记录'));
    }
    $('faults').hidden=!d.bench;document.querySelector('[data-test="invalid"]').hidden=isBit(d)||isWire(d);
    all('[data-test]').forEach(b=>b.disabled=!snap.running||lock||state==='lost'||['restore','disconnect','invalid'][snap.fault]===b.dataset.test);
    const context=$('devContext');
    const fact=d.points[idx].name+'　'+display(idx,current(idx));
    context.replaceChildren(make('small','当前测点　/　'+(d.points[idx]?.key?'字段 ':'偏移 ')+field(d.points[idx])),make('strong',fact),make('p',stateMsg()));
    context.className=state==='online'?'ok':state==='stopped'?'':'attention';
    $('devError').hidden=!['offline','lost','partial','stale'].includes(state);
    write('devError',stateMsg());
    graph();
 }
 function init(s){
    d=s.device;idx=0;lastGraph='';cursor=0;samples=[];
    write('devName',d.name);write('devAddress',d.endpoint);write('devSpeed','只读 · '+d.period_ms+' ms');
    write('devRegs',scope(d));write('pipeDriver',driver(d));
    $('peerArt').innerHTML=equipment(channels[focusId]?.meta.id);
    fillTable();
    write('engineKind',s.model?'Qwen3 · 本机':'本地规则');
    write('offlineTag',s.model?'本机离线模型':'本地规则');
    write('privacy',s.model?'本机模型识别查询，Rust 按采集快照计算结果。':'未安装模型包，当前仅提供规则核对。');
    $('liveQuestion').value='接入'+(d.bench?'本机测试台':'配置中的设备')+'，每 '+d.period_ms+' 毫秒读取'+d.points.slice(0,5).map(p=>p.name).join('、')+'。请核对读取方案。';
    const out=$('liveReply');out.replaceChildren(make('h3','从一条接入任务开始'),make('p','可直接发送下方任务，或先核对读取范围。模型只给建议，采集参数以本机配置为准。'));
    out.append(action('核对读取范围 →',()=>review(),'textAction'));
    if(!s.model){$('modelName').textContent='本地识别';$('gatewaySetup').replaceChildren(make('p','未安装离线模型包。'))}
 }
 function headerState(){
    if(!['live','library'].includes(active))return;
    write('origin',(d||channels[0]?.device)?.bench?'本机测试台':'固定设备配置');
    write('core','Rust · '+(active==='live'&&d?driver(d):'多设备')+' 只读');
 }
 let ticket=0;
 async function refresh(force=false){
    if(finished||(!force&&(busy||lock||active!=='live')))return;
    const n=++ticket;busy=true;
    try{
      const s=await request('snapshot',{channel:focusId,after:cursor});
      if(n!==ticket||finished)return;
      if(channels[focusId])Object.assign(channels[focusId],{running:s.running,state:s.state,generation:s.generation});
      if(!d||JSON.stringify(s.device)!==profileKey()||s.seq<cursor)init(s);
      snap=s;cursor=s.seq;samples.push(...s.samples);samples=samples.slice(-120);
      headerState();paint();
    }catch{
      if(n!==ticket)return;
      if(snap){snap.state='lost';paint()}else{write('devState','服务不可用');$('devError').hidden=false;write('devError','请从本机服务打开该页面。')}
    }finally{if(n===ticket)busy=false}
 }
 async function control(command){
    if(lock||!d)return;
    if(command==='start'&&session!==profileKey()+'|'+snap.generation)return toast('范围或状态已改变，请重新核对。');
    lock=true;ticket++;paint();
    try{
      const r=await request('control',{channel:focusId,action:command,confirmed:command==='start',generation:snap.generation,profile:d});
      if(r.error)throw Error(r.error);
    }catch(e){toast(e.message)}
    finally{lock=false;await refresh(true)}
 }
 async function infer(){
    const q=$('liveQuestion').value.trim();
    if(!q||!d||asking)return;
    const mk=$('liveReply'),state=snap.state,epoch=snap.generation,context=idx,seq=snap.seq;
    if(/接入|添加|新建/.test(q)&&channels[0]?.device.bench){
       const options=matchesTask(q).filter(c=>c.channel!==focusId);
       if(options.length&&!norm(q).includes(norm(channels[focusId].meta.title))&&options.some(c=>[c.meta.title,...c.meta.keywords.split(' ')].some(w=>w&&norm(q).includes(norm(w))))){
         mk.replaceChildren(make('h3','匹配设备模板'),make('p','当前通道将保持原状。选择模板后，请核对读取范围。'));
         for(const c of options.slice(0,4))mk.append(action(c.meta.title+' · '+driver(c.device),()=>selectChannel(c.channel,true),'textAction'));
         return
       }
    }
    const planWords=/接入|读取|核对|方案|采集周期/.test(q);
    const evidence=q;
    answerAt=[epoch,state,context].join('/');
    mk.replaceChildren(make('h3',planWords?'接入核对':'测点分析'),make('p',evidence,'fixedFact'));
    if(/写入|写寄存器|写线圈|下发|启停设备|强制输出|停止生产/.test(q)){
      mk.append(make('p','本通道只支持读取，无法执行设备控制。'));return;
    }
    const timing=q.match(/(?:每|周期)\s*(\d+(?:\.\d+)?)\s*(毫秒|ms|秒|s\b)/i);
    const conflict=(timing&&+timing[1]*(/^(秒|s)$/i.test(timing[2])?1000:1)!==d.period_ms)||(/每秒/.test(q)&&d.period_ms!==1000)||/OPC\s*UA|Modbus\s*RTU/i.test(q)||Array.from(q.matchAll(/(?:站号|从站地址)\s*(\d+)/g)).some(m=>+m[1]!==d.station);
    if(conflict)mk.append(make('p','任务与固定配置不一致。当前配置未修改，请先核对。','q2'));
    if(!conflict&&!snap.running)mk.append(action('核对并启动 →',()=>review(),'textAction'));

    if(state==='lost'){mk.append(make('small','服务失联，暂不调用模型'));return}
    const info=make('small','本机推理中，采集继续运行…');mk.append(info);
    asking=true;$('infer').disabled=true;
    try{
      const r=await request('ask',{channel:focusId,question:q,live:{generation:epoch,state,index:context}},140000);
      if(r.error)throw Error(r.error);
      const old=epoch!==snap.generation||state!==snap.state||idx!==context;
      info.textContent=r.model+'　'+(r.ms/1000).toFixed(1)+' s　'+(r.frame&&state!=='stopped'?'第 '+r.frame+' 帧':'未采集');
      if(old)mk.append(make('p','采集状态或测点已改变，请按最新快照重新提问。','q2'));
      else mk.append(make('p',r.text,'modelReply'));
      mk.append(make('small','以上为提问时的快照，实时值以点表为准。'));
      if($('liveQuestion').value.trim()===q)$('liveQuestion').value='';
    }catch(e){info.textContent='未获得模型回复。'+e.message}
    finally{asking=false;$('infer').disabled=false}
 }
 $('localAsk').onsubmit=e=>{e.preventDefault();infer()};
 $('liveQuestion').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();infer()}};
 for(const [id,fill] of [
  ['readTask',()=> '接入'+d.name+'，按配置读取 '+d.points.length+' 个测点。核对读取范围和采样周期。'],
  ['explainTask',()=> '解释'+d.points[idx].name+'的当前值、单位和有效性。只引用快照。'],
  ['faultTask',()=> '当前哪些信号无效？根据快照判断是单点异常还是通道故障，给出一条只读排查建议。']
 ])$(id).onclick=()=>{if(d){$('liveQuestion').value=fill();$('liveQuestion').focus()}};
 $('devProfile').onclick=()=>{if(d)review()};
 $('devStart').onclick=()=>snap.running?control('stop'):review();
 $('approveStart').onclick=async()=>{
    $('liveConfirm').close();
    const {id,x,epoch,fromLibrary}=pending;
    if(!fromLibrary)return control('start');
    if(lock||asking)return toast('请等待当前任务完成');
    lock=true;
    try{
      await request('control',{channel:id,action:'start',confirmed:true,profile:x,generation:epoch});
      lock=false;await selectChannel(id,false)
    }catch(e){toast(e.message);getFleet()}finally{lock=false}
 };
 all('[data-test]').forEach(b=>b.onclick=()=>control(b.dataset.test));
 const exit=action('退出服务',()=>$('liveExit').showModal());
 exit.id='obExit';exit.title='退出服务';exit.setAttribute('aria-label','退出服务');
 exit.replaceChildren(efIcon('power',18));
 document.querySelector('.modes').append(exit);
 $('endLive').onclick=async()=>{
    finished=true;
    try{await request('exit',{confirm:true});document.body.replaceChildren(make('p','本机服务已退出。可以关闭此页。'))}
    catch{finished=false;toast('无法确认服务状态，请检查本机进程。')}
 };
 /* navigation */
 const help=$('help'),helpHead=help.querySelector('.row'),originalTips=[...help.querySelectorAll('h3,p')];
  const topics={
    library:[
      ['设备管理','点「添加设备」填写连接信息、上传协议文件或导入点表。选择已有设备的「配置与调试」，查看连接参数和测点。'],
      ['协议市场','按设备类型或标准号寻找可用协议，先试读样例，再决定是否用于本机。'],
      ['配置工具','批量核对测点、地址与采集周期。需要恢复历史配置时，打开顶部的系统设置。']
    ],
    watch:[
      ['设备状态与实时读数','设备状态显示哪些读数正在更新。打开实时读数，按设备筛选测点，核对数值、单位与更新时间。'],
      ['趋势分析','选择测点和时间范围。时间段统计仅使用有效值，点击「查看原始值」可检查对应的采样时间与质量。'],
      ['生产看板','选择累计计数和目标，按班次检查进度。读数中断或计数回退时先核实记录。']
    ],
    alarms:[
      ['当前报警','先看触发时间、影响范围和触发快照。接手表示有人处理，恢复表示条件已解除，两者分开记录。'],
      ['历史记录','按时间、对象和处理状态查找事件。核对恢复情况后填写处置记录。'],
      ['报警规则','选择监测值并设置上限和恢复值。没有有效信号时，不能据此判断运行正常。']
    ],
    twin:[
      ['产线总览与历史回放','选择工位查看信号、关联报警与趋势。回放使用现有采样，断流区间留空，模型动作仅作示意。'],
      ['装配设计','可直接摆放标准件，也可在对话框描述尺寸和安装位置。核对三维预览后再应用，尚无实时信号也可以设计。'],
      ['工位绑定','为工位选择对应信号组，避免重复关联。工位绑定只保存在当前浏览器。']
    ],
    settings:[
      ['数据存储','区分已入队和已保存的记录。存储策略在下一次正常打开当前归档库时生效。'],
      ['备份与恢复','配置版本用于核对和恢复配置。完整离线备份还包含工作区内的历史与报警文件。'],
      ['工作台设置','在这里调整页面切换效果、查看运行版本和账户信息。']
    ]
  };
  // Keep the offline draft instructions local to the configuration tools.
  $('guide').addEventListener('click',()=>{
    const area=routes7.get(page7)?.group||'library';
    const extended=area==='library'&&engineering7.at(-1)[2].some(([id])=>id===page7);
    helpHead.querySelector('h2').textContent=(groups7.find(([key])=>key===area)?.[1]||'工作台')+'使用指南';
    const body=extended?originalTips:topics[area].flatMap(([h,p])=>[make('h3',h),make('p',p)]);
    help.replaceChildren(helpHead,...body);help.scrollTop=0
  },true);
  // The motion control has a single user-visible owner in Settings.
  const preference=$('obMotion').closest('.motion-settings');
  preference.hidden=true;document.body.append(preference);
  $('obNewDevice').onclick=()=>efAdd();
 $('obDeviceTools').onclick=()=>go('engineering');
 $('obGlobalSettings').onclick=()=>{if(routes7.get(page7)?.group!=='settings')go('storage')};
 window.addEventListener('ob-account',()=>{
    if(active==='fieldCenter'&&['edge','device','storage','preferences','versions'].includes(page7))efPull(true)
  });
  const oldGo=go;
 function renderDestination7(id,target){
    if(id==='empty7')return emptyView7(target);
    if(id==='market'){write('origin','本机目录');write('core','');return obMarket.open()}
    if(id==='engineering'){
      openEngineering7();write('core','');write('origin',efBackend.demo||channels[0]?.device.bench?'本机模拟':'只读工作区');return
    }
    during7(target);
    if(id==='fieldCenter')return efOpen(target);
    if(id==='assembly')return openAssembly6();
    if(ops.includes(id)){write('core','');return sync5()}
    if(id==='forge'){write('origin','离线调试');write('core','Rust · 协议生成');return}
    if(id==='live'){headerState();return refresh(true)}
    if(id==='library'){headerState();return getFleet()}
    write('core','Rust / WASM · 本机');
    if(id!=='studio')write('origin',id==='monitor'||id==='channel'?'模拟数据':'本地草稿')
 }
 go=target=>{
    if(!routes7.has(target))return;
    const before=page7;
    if(before==='trend')obTimelineLeave();
    if(target==='trend')efCurrent=selected5;
    if(before==='market'&&target!=='market')obMarket.leave();
    if(target!=='onboard')obMarket.clearLaunch();
    const id=!channels.length&&needsDevices7(target)?'empty7':base7(target);
    if(target!=='replay'){cleanTime();scene?.update([],false)}
    if(active==='fieldCenter'&&id!=='fieldCenter'){
      efTurn++;efLoading=false;obDrawToken++;obProtocolStop()
    }
    task5++;$('plantLost').hidden=true;
    oldGo(id);
    setTabs7(target);
    document.querySelector('.sectionName').textContent=nav7.getAttribute('aria-label');
    const work=renderDestination7(id,target);
    if(before!==target)window.obShell7.enter(panel7,work,!!before)
 };
 // The original navigation callbacks look up go on every click.
 window.addEventListener('resize',graph);setInterval(refresh,550);
 for(const button of all('#apps5 [data-view]')){
   const home=button.dataset.view==='library'?'edge':button.dataset.view;
   button.onclick=()=>{if(page7!==home)go(home)}
 }
 // Keep an unfinished draft in this tab while the assistant is open. Suspend
 // hidden polling and invalidate outstanding reads before showing another view.
 let suspended7=null;
 window.addEventListener('ob-screen',e=>{
    if(e.detail==='assistant'){
      if(page7==='trend')obTimelineLeave();
      suspended7=active;active='assistant';efTurn++;task5++;ticket++;
      efLoading=false;busy=false;scene?.update([],false);
      if(play5){clearInterval(play5);play5=null;write('playTwin','回放')}
      return
    }
    if(suspended7===null)return;
    active=suspended7;suspended7=null;
    if(!page7||location.hash!=='#'+page7){menu7();return}
    if(active==='fieldCenter'){
      if(obDailyPage(page7))$('efContent').classList.add('ob-paused');
      if(page7!=='onboard'||!$('efContent').querySelector(':not(.ef-loading)'))efPull(true)
    }else if(ops.includes(active))sync5();
    else if(active==='library')getFleet();
    else if(active==='live')refresh(true);
    else if(active==='assembly')openAssembly6()
 });
 reload5().then(menu7).catch(()=>{if(location.pathname!=='/bot')go('edge')});
}
if(core)liveView();
