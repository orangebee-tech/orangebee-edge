let channels=[],focusId=0,picked=0,group='全部',onlyRunning=false,fleetPending=false;
const isWire=x=>x.protocol==='tcp-frame';
const isWeb=x=>x.protocol==='http-json',isBit=x=>[1,2].includes(x.function);
const driver=x=>({'tcp-frame':'TCP 定长帧','http-json':'HTTP JSON','modbus-tcp':'Modbus TCP','modbus-rtu':'Modbus RTU','s7':'Siemens S7','mqtt-json':'MQTT JSON','opc-ua':'OPC UA','sparkplug-b':'Sparkplug B'})[x.protocol]||'Modbus TCP';
const scope=x=>x.fingerprint?efRange(x):isWire(x)?x.size+' 字节 · '+x.header+' · '+x.checksum.toUpperCase():isWeb(x)?'GET '+x.path:'站号 '+x.station+'　FC0'+x.function+'　偏移 '+x.start+'–'+(x.start+x.count-1);
const field=p=>p.key||p.offset;
const mode=x=>isWeb(x)?'HTTP GET':isBit(x)?'开关量':'寄存器';
const titleOf=c=>c.meta.title;
const norm=q=>q.toLowerCase().replace(/[\s/，、。]/g,'');
function matchesTask(q){
 const t=norm(q);
 if(!t)return channels;
 const rank=channels.map(c=>{
  const {meta:m,device:x}=c;
  const labels=[m.title,m.group,x.name,driver(x),...m.keywords.split(' '),...x.points.map(p=>p.name),'FC0'+x.function].filter(Boolean).map(norm);
  const score=Math.max(0,...labels.map(w=>t.includes(w)?w.length+2:w.includes(t)?1:0));
  return {c,score}
 }).filter(o=>o.score>0);
 return rank.sort((a,b)=>b.score-a.score).map(o=>o.c)
}
function showChannels(){
 const matches=matchesTask($('searchDevices').value).filter(c=>(!onlyRunning||c.running)&&(group==='全部'||group===c.meta.group)&&(!$('chooseDriver').value||driver(c.device)===$('chooseDriver').value));
 if(!matches.some(c=>c.channel===picked))picked=matches[0]?.channel??-1;
 write('libCount',matches.length+' / '+channels.length+' 台');
 $('groups').replaceChildren(...['全部',...new Set(channels.map(c=>c.meta.group))].map(k=>{
   const b=action(k,()=>{group=k;showChannels()});b.setAttribute('aria-pressed',k===group);return b;
 }));
 const list=$('tiles');list.replaceChildren();
 for(const c of matches){
   const x=c.device,id=c.channel;
   const b=action('',()=>{
     picked=id;showChannels();const el=$('tile'+id);el?.focus({preventScroll:true});
     if(innerWidth<=990)$('chosen').scrollIntoView({block:'start'})
   },'deviceTile');
   b.id='tile'+id;b.setAttribute('aria-pressed',picked===id);
   const icon=make('div',null,'tileIcon');icon.innerHTML=equipment(c.meta.id);
   const body=make('div');body.append(make('strong',titleOf(c)),make('small',driver(x)+(isWeb(x)||isWire(x)?'':' · FC0'+x.function)),make('span',x.points.length+' 点','shortCount'));
   const badge=make('small','','tileBadge');badge.id='badge'+id;body.append(badge);
   b.append(icon,body);list.append(b)
 }
 if(!matches.length){
    const tip=make('div','没有符合条件的设备。','emptyDevices');
    tip.append(action('显示全部设备',()=>resetLibrary()));list.append(tip)
 }
 $('chosen').hidden=picked<0;
 if(picked>=0){
    const c=channels[picked],x=c.device;
    write('driverTag',driver(x));
    $('devicePicture').innerHTML=equipment(c.meta.id);
    const box=$('pickText');box.replaceChildren(make('h2',x.name),make('p',scope(x)),make('small',x.endpoint+'　/　'+x.period_ms+' ms'));
    const points=gridTable(['测点',isWeb(x)?'字段':'偏移','单位'],x.points.map(p=>[p.name,field(p),p.unit]));
    const frame=make('div',null,'scroll');frame.append(points);box.append(frame);
    $('makeField').hidden=isWire(x);$('fieldBtn').disabled=isWire(x);
    write('pickNote',isWire(x)?(x.bench?'本机 TCP 样本回放。仅接收，不发送应用指令。':'固定地址，只接收首帧。'):x.bench?(isWeb(x)?'本机模拟接口。现场需设备或网关提供可读取的 JSON 数据。':'本机模拟从站。示例地址与倍率请按现场手册核对。'):'来自本机配置文件。确认读取范围后才会发出请求。')
 }
 labels()
}
function labels(){
 const n=channels.filter(c=>c.running).length;
 write('fleetBtn',onlyRunning?'查看全部设备':'采集中  '+n);
 for(const c of channels){
    const badge=$('badge'+c.channel);
    if(badge){badge.className='tileBadge '+(colors[c.state]||'');badge.textContent=c.running?'● '+status[c.state]:''}
 }
 if(channels[picked]){
    $('startChoice').disabled=false;
    write('startChoice',channels[picked].running?'查看实时数据':'核对并启动')
 }
}
async function getFleet(){
 if(fleetPending||finished||active!=='library')return;
 fleetPending=true;
 try{
    const full=!channels.length;
    const data=await request(full?'catalog':'fleet',{});
    if(!full&&data.rows.length!==channels.length){await reload5();return}
    if(full){
      channels=data.rows;
      write('libTitle',channels[0].device.bench?'快速接入':'现场设备');
      write('catalogNote',channels[0].device.bench?'本机测试台　·　各设备独立采集，可同时启动。未连接现场设备。':'已加载固定读取范围，切换设备不会停止其他通道。');
      headerState();showChannels()
    }else{
      const change=data.rows.some(r=>r.running!==channels[r.channel]?.running);
      data.rows.forEach(r=>Object.assign(channels[r.channel],r));
      if(onlyRunning&&change)showChannels();else labels()
    }
 }catch{write('catalogNote','无法获取服务状态，请确认本机程序已启动后刷新页面。');$('startChoice').disabled=true}
 finally{fleetPending=false}
}
function resetLibrary(q=''){
 group='全部';onlyRunning=false;$('searchDevices').value=q;$('chooseDriver').value='';showChannels()
}
$('fleetBtn').onclick=()=>{const flag=!onlyRunning;resetLibrary();onlyRunning=flag;showChannels()};
$('chooseDriver').onchange=showChannels;$('searchDevices').oninput=showChannels;
$('searchDevices').onkeydown=e=>{if(e.key==='Enter'&&picked>=0)$('startChoice').click()};
async function selectChannel(id,check){
 if(lock||asking||!channels[id])return toast('请等待当前任务完成');
 const c=channels[id];
 if(check&&!c.running){
    review(c.device,c.generation,id,true);return
 }
 focusId=id;snap=null;d=null;idx=0;samples=[];cursor=0;answerAt='';ticket++;busy=false;
 $('devTable').replaceChildren();$('devEvents').replaceChildren();$('devEvents').dataset.at='';
 $('devStart').disabled=true;$('liveReply').replaceChildren();$('devContext').replaceChildren();
 $('devPlot').replaceChildren();$('devError').hidden=true;
 for(const key of ['devGood','devRead','devDelay','devTime','devNumber','devSignal','devAddress','devRegs','devSpan'])write(key,'—');
 write('devName',c.device.name);write('devState','读取配置中');go('live')
}
$('startChoice').onclick=()=>selectChannel(picked,true);
$('backLib').onclick=()=>{picked=focusId;resetLibrary();go('library')};
$('makeField').onclick=$('fieldBtn').onclick=()=>{if(channels[picked]&&!isWire(channels[picked].device))openEditor(channels[picked].device);else toast('请先选择一台设备')};
setInterval(getFleet,1600);
let drafts=[],template,lines=[];
const errorText=t=>write('editError',t);
function openEditor(x){
 template=x;lines=structuredClone(x.points);
 $('assetName').value=x.name;$('assetAddr').value=x.bench?'':x.endpoint;$('assetPeriod').value=x.period_ms;
 $('assetUnit').hidden=isWeb(x);$('assetUrl').hidden=!isWeb(x);
 $('assetStation').value=x.station??1;$('assetPath').value=x.path??'/api/status';
 write('mapLabel',driver(x)+(isWeb(x)?' · 字段映射':' · FC0'+x.function+' · 零基偏移'));
 errorText('');pointEditor();listDrafts();$('profileEditor').showModal()
}
function pointEditor(){
 const web=isWeb(template),bit=isBit(template);
 function cell(p,k,options){
   const c=make(options?'select':'input');c.setAttribute('aria-label',k);
   if(options)for(const t of options)c.add(new Option(t,t));
   c.value=p[k]??'';
   c.oninput=()=>{p[k]=c.value;if(k==='type'){
     p.order=p.type.endsWith('32')?'ABCD':'AB';
     if(p.type==='bool'){p.scale=1;p.bias=0}
     pointEditor()
   }};return c
 }
 const table=gridTable(['测点',web?'JSON 指针':'偏移','类型',...(!web&&!bit?['字节序']:[]),'倍率','偏置','单位',''],lines.map((p,i)=>[
  cell(p,'name'),cell(p,web?'key':'offset'),cell(p,'type',web?['number','bool']:bit?['bool']:['u16','i16','bool','u32','i32','f32']),
  ...(!web&&!bit?[cell(p,'order',p.type.endsWith('32')?['ABCD','CDAB','BADC','DCBA']:['AB','BA'])]:[]),
  cell(p,'scale'),cell(p,'bias'),cell(p,'unit'),action('移除',()=>{lines.splice(i,1);pointEditor()},'link')
 ]));$('pointForm').replaceChildren(table)
}
$('morePoint').onclick=()=>{
 const last=lines.at(-1);
 lines.push({name:'',unit:'-',scale:1,bias:0,...(isWeb(template)?{type:'number',key:'/data/'}:{type:isBit(template)?'bool':'u16',offset:last?+last.offset+(last.type.endsWith('32')?2:1):template.start,order:'AB'})});pointEditor()
};
$('resetFields').onclick=()=>openEditor(template);
function listDrafts(){
 $('draftList').replaceChildren(...drafts.map((p,i)=>action(p.name+'　×',()=>{drafts.splice(i,1);listDrafts()})));
 $('saveFleet').disabled=!drafts.length;write('saveFleet','导出清单（'+drafts.length+' 台）')
}
async function acceptDrafts(data){
 await request('validate',{config:data});
 drafts=data;listDrafts();errorText('已通过格式校验。导出时仅包含清单中的设备。');
}
$('keepDraft').onclick=async()=>{
 try{
   const num=t=>{if(!String(t).trim()||!Number.isFinite(+t))throw Error('请填写有效数字');return +t};
   const web=isWeb(template);
   const points=lines.map(p=>({...p,scale:num(p.scale),bias:num(p.bias),...(!web?{offset:num(p.offset)}:{})}));
   if(!points.length)throw Error('请保留至少一个测点');
   const x={name:$('assetName').value.trim(),endpoint:$('assetAddr').value.trim(),period_ms:num($('assetPeriod').value),points};
   if(web)Object.assign(x,{protocol:'http-json',path:$('assetPath').value.trim()});
   else Object.assign(x,{function:template.function,station:num($('assetStation').value),start:Math.min(...points.map(p=>p.offset)),count:points.reduce((n,p)=>n+(p.type.endsWith('32')?2:1),0)});
   await acceptDrafts([...drafts,x])
 }catch(e){errorText(e.message)}
};
$('loadFleet').onclick=()=>$('fleetFile').click();
$('fleetFile').onchange=async e=>{
 try{const file=e.target.files[0];if(!file)return;if(file.size>30000)throw Error('导入文件需小于 30 KB');
 const input=JSON.parse(await file.text());await acceptDrafts(drafts.concat(input))}
 catch(e){errorText(e.message)}finally{e.target.value=''}
};
$('saveFleet').onclick=()=>{
 const url=URL.createObjectURL(new Blob([JSON.stringify(drafts)],{type:'application/json'}));
 const a=document.createElement('a');a.href=url;a.download='OrangeBee-devices.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000)
};
