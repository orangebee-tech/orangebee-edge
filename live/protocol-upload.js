
// Device onboarding. All file state lives in this view. Browser-selected data
// is offered only to the local reader, the restricted proposer and replay API.
let obProtocolTask=null;
function obProtocolStop(){
 if(obProtocolTask)obProtocolTask.stop.abort();
 obProtocolTask=null
}
function obProtocolPicker(label,primary=false,load=obProtocolOpen,inputId='obProtocolInput'){
 const input=efInput('','','file');input.hidden=true;input.id=inputId;
 input.accept=obProtocolFiles.extensions.map(s=>'.'+s).join(',');
 input.setAttribute('aria-label','上传协议文件');
 const choose=efBtn(label,()=>input.click(),primary?'primary':'','import');
 input.onchange=()=>{const f=input.files[0];if(f)load(f);input.value=''};
 return efEl('buttons',input,choose)
}
function obProtocolStart(){
 const pick=obProtocolPicker('选择协议文件',true);
 const status=make('small','仅在本机解析，使用样本调试。不会自动连接设备。');
 const slot=efEl('protocol-start',efEl('protocol-drop',
    efEl('protocol-mark',efIcon('import',25)),
    efEl('identity',make('h2','上传协议文件'),make('p','拖入设备手册、点表或采集报文，自动生成协议并核对读数。'),
         make('small','PDF、Word（.docx）、Excel（.xlsx）、CSV、TXT、JSON、MD、TSV、LOG')),pick));
 const runDemo=kind=>{
    if(kind==='hydro')return obProtocolOpen(new File([obHydroExample],'水位计-公开报文和合成验收.txt',{type:'text/plain'}));
    const data=kind==='frame'?JSON.stringify(obProtocolFiles.sampleFrame,null,2):obProtocolFiles.sampleTable;
    obProtocolOpen(new File([data],kind==='frame'?'拧紧控制器.json':'液压检测仪.txt',{type:'text/plain'}))
 };
 const examples=efEl('protocol-examples',efText('试用示例'),efLink('Modbus 寄存器表',()=>runDemo('register')),efLink('TCP 定长报文',()=>runDemo('frame')),efLink('水文遥测 SL 651',()=>runDemo('hydro')),obStandardPicker());
 slot.append(efEl('protocol-below',status,examples));
 slot.addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='copy';slot.classList.add('dragging')});
 slot.addEventListener('dragleave',e=>{if(!slot.contains(e.relatedTarget))slot.classList.remove('dragging')});
 slot.addEventListener('drop',e=>{
    e.preventDefault();slot.classList.remove('dragging');
    if(e.dataTransfer.files.length!==1){efError(Error('一次请拖入一份协议文件。'));return}
    obProtocolOpen(e.dataTransfer.files[0])
 });
 return slot
}
async function obProtocolOpen(file,sheet=0){
 obProtocolStop();
 const stop=new AbortController(),root=efEl('protocol-work');
 const task={root,stop,file};
 obProtocolTask=task;efMode='protocol';efDraft=null;
 const current=()=>obProtocolTask===task&&!stop.signal.aborted&&page7==='onboard'&&!finished;
 const fileName=file.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim();
 const format=fileName.split('.').pop().toLowerCase();
 const head=efEl('protocol-head',efEl('identity',make('b',fileName),make('small',efSize(file.size)+' · 本机处理')),
    efEl('buttons',efLink('返回添加设备',()=>efAdd()),obProtocolPicker('更换文件')));
 if(obMarket.fromMarket(file))head.lastChild.prepend(obMarket.back());
 const progress=efEl('protocol-progress');progress.setAttribute('role','status');
 const status=(msg,style='neutral')=>{if(current())progress.replaceChildren(...(msg?[efNote(msg,style)]:[]))};
 const selectors=efEl('protocol-selects'),center=efEl('protocol-body');
 root.append(head,progress,selectors,center);
 write('efTitle','协议生成与调试');$('efContent').replaceChildren(root);$('efNotice').hidden=true;
 const call=async(path,data,ms=20000)=>{
    if(!current())throw Error('文件已更换');
    const v=await request(path,data,ms,stop.signal);
    if(!current())throw Error('文件已更换');
    return v
 };
 const explain=e=>e?.name==='TimeoutError'?'处理超时，请减少文件内容后重试。':e?.message||'未能解析协议，请核对文件。';
 let area=null;
 try{
   if(!obProtocolFiles.extensions.includes(format))throw Error('不支持这种文件。请上传 PDF、DOCX、XLSX、CSV、TXT、TSV、LOG、MD 或 JSON。');
   const limit=['pdf','xlsx','docx'].includes(format)?6:1;
   if(!file.size||file.size>limit*1048576)throw Error(!file.size?'文件为空，请重新选择。':'此格式最多 '+limit+' MiB。请截取协议章节再上传。');
   status('正在本机读取文件…');
   let doc;
   if(format==='pdf'){
       doc=await obProtocolFiles.pdf(file,stop.signal,status,sheet);
       if(crypto.subtle&&current()){
          const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
          doc.digest=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
       }
    }
   else{
      const data=await new Promise((resolve,reject)=>{
        const r=new FileReader();
        r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=()=>reject(Error('文件读取失败。'));r.onabort=()=>reject(Error('已取消'));
        stop.signal.addEventListener('abort',()=>{if(r.readyState===FileReader.LOADING)r.abort()},{once:true});
        r.readAsDataURL(file)
      });
      doc=await call('project/protocol-file',{format,data,sheet},30000)
   }
   if(!current())return;
   const sheetName=doc.sheets?.[sheet];
   head.querySelector('small').textContent=doc.encoding+'　·　'+efSize(file.size)+'　·　本机处理';
   if(format==='pdf' && doc.totalPages>120){
      const page=efInput(sheet||'','PDF 页码','number');page.min='1';page.max=String(doc.totalPages);page.step='1';
      page.setAttribute('aria-label','协议页码');
      const choose=efBtn('读取该页',()=>{
         const n=Number(page.value);
         if(!Number.isInteger(n)||n<1||n>doc.totalPages){status('请填写 1 至 '+doc.totalPages+' 之间的页码。','warn');return}
         return obProtocolOpen(file,n)
      },'primary','book');
      selectors.append(efFormItem('协议页码',page,'使用 PDF 页码，可能与正文印刷页码不同。'),choose);
      if(doc.needsPage){
         status('文档共 '+doc.totalPages+' 页。请选择包含报文说明或样例的页面，无需手动拆分 PDF。');
         return
      }
   }
   if(doc.sheets.length>1){
      const pick=efSelect(doc.sheets.map((s,i)=>[String(i),s]),String(sheet),()=>obProtocolOpen(file,+pick.value),'选择工作表');
      selectors.append(efFormItem('选择工作表',pick))
   }
   if(doc.sheet_issue)throw Error(doc.sheet_issue+'。可在上方切换其他工作表。');
   const source=fileName.slice(0,52)+(format==='pdf'&&sheet?' · 第 '+sheet+' 页':sheetName?' · '+sheetName.slice(0,18):'');
   area=make('details',null,'ob-details ef-protocol-text');
   const body=efTextArea('文件提取原文',doc.text);
   area.append(make('summary','查看或修正提取原文'),efText('修正后重新识别。修改只影响本次草案，原文件保持不变。'),body);
   const chooseTable=efEl('protocol-table-select');
   selectors.append(chooseTable);
   let context=0;
   function reset(){
      ++context;center.replaceChildren();chooseTable.replaceChildren();
   }
   const begin=edited=>{
     reset();status('');
     try{
       const list=obProtocolFiles.inspect(body.value,source+(edited?' · 修订':''),format);
       const open=i=>{
          const seq=++context,host=efEl('protocol-panel');
          const item=list[i];
          center.replaceChildren(host);
          const valid=()=>current()&&context===seq&&host.isConnected;
          const session={item,host,valid,call,source:item.where.slice(0,96),fileName,format,stop,documentHash:!edited?doc.digest:null};
          if(item.kind==='sl651')obHydroPanel(session);else if(item.kind==='national')obNationalPanel(session);else if(item.kind==='frame')obProtocolFrame(session);else obProtocolRegisters(session)
       };
       if(list.length>1){
          const select=efSelect(list.map((t,i)=>[String(i),t.where+' · 第 '+t.at+' 行 · '+(t.layout?'水文说明表':t.lines.length+' 项')]),'0',()=>open(+select.value),list[0].layout?'选择说明表':'选择寄存器表');
          chooseTable.append(efFormItem('检测到 '+list.length+' 张表，本次仅处理选中表',select))
       }
       if(list[0].alerts?.length)status('有 '+list[0].alerts.length+' 张表未能读取。'+list[0].alerts[0],'warn');
       area.open=false;open(0)
     }catch(e){status(explain(e),'warn');area.open=true}
   };
   body.addEventListener('input',()=>{reset();status('提取内容已修改，旧调试结果已失效。请重新识别。','warn')});
   area.append(efEl('buttons',efBtn('按修正内容重新识别',()=>begin(true),'primary','reload'),efBtn('恢复文件原文',()=>{body.value=doc.text;begin(false)})));
   root.append(area);begin(false)
 }catch(e){
    if(!current())return;
    status(explain(e),'warn');
    center.append(efEl('buttons',efBtn('重新读取',()=>obProtocolOpen(file,sheet),'','reload'),efBtn('粘贴寄存器表',()=>efAdd('manual'),'','book')))
 }
}

function obProtocolTrace(info){
 const box=make('details',null,'ob-details ef-protocol-trace');
 box.append(make('summary','查看试读报文与异常检查'));
 for(const [name,s] of [['只读请求',info.request],['样本响应',info.response]]){
    if(s)box.append(make('small',name),make('pre',s))
 }
 if(info.rejected?.length)box.append(efNote('已拒绝'+info.rejected.join('、')+'的测试报文。','ok'));
 return box
}
function obProtocolStatus(note,kind='neutral'){
 const box=efEl('protocol-result '+kind,efIcon(kind==='ok'?'check':'info',18),efText(note));box.setAttribute('role','status');return box
}
function obProtocolNext(status,card){
 const start=card.querySelector('input[placeholder="设备名称"]');
 const go=efLink('前往添加设备',()=>{
    card.scrollIntoView({block:'start',behavior:'instant'});start?.focus({preventScroll:true})
 });
 status.querySelector('.ef-protocol-result')?.append(go)
}
const obProtocolNumber=n=>Number.isFinite(n)?String(Number(n.toPrecision(12))):'—';
function obProtocolExport(ctx,details){
 const report={format:'orangebee.protocol-review/v1',created_at:new Date().toISOString(),file:ctx.source,
    ...(ctx.documentHash?{file_sha256:ctx.documentHash}:{}),scope:'本机离线解码与样本回放，未核对现场仪表。',...details};
 efSave('橙蜂-协议调试记录.json',report)
}
function obProtocolConnect(ctx,proto,period,create,valid,warning='',complete=true){
 const {item}=ctx,m=item.meta;
 const card=efEl('protocol-connect');
 let n=(efData.assets||0)+1;
 while(efData.rows.some(r=>[r.asset_id,r.source].includes('EQ'+String(n).padStart(2,'0'))||r.source==='SRC'+String(n).padStart(2,'0')))n++;
 const seq=String(n).padStart(2,'0');
 const name=efInput(ctx.frameName||m.name||ctx.fileName.replace(/\.[a-z]+$/i,'').slice(0,42),'设备名称');
 const rtu=proto==='modbus-rtu';
 const id=efInput('EQ'+seq),group=efInput('G'+String((efData.rows?.length||0)+1)),src=efInput('SRC'+seq);
 const addr=efInput(m.endpoint||'',rtu?'例如 COM3':'例如 192.168.1.20:502');
 const line=efInput('','车间或产线'),interval=efInput(period??1000,'','number');
 const more=make('details',null,'ob-details');
 more.append(make('summary','设备编号、产线与采集设置'),efEl('formgrid',efFormItem('设备 ID',id),efFormItem('连接 ID',src),efFormItem('采集组 ID',group),efFormItem('产线',line),efFormItem('周期（毫秒）',interval)));
 const baud=efInput(m.baud||'','','number');
 const parity=efSelect([['','请选择'],['even','偶校验'],['none','无校验'],['odd','奇校验']],m.parity||'',()=>{},'串口校验');
 const bits=efSelect([['','请选择'],['1','1'],['2','2']],m.stop_bits||'',()=>{},'停止位');
 const sign=efInput('','','checkbox');
 const label=make('label',null,'ef-check');
 label.append(sign,efText('我已对照原文件确认地址、单位、换算和读取范围。'+(warning||'')));
 const current=!!efData.project_id;
 const options=[['new','单独导出设备工程']];
 if(efData.demo&&complete&&current)options.unshift(['sample','添加为本机模拟设备']);
 if(!ctx.offlineOnly&&!efData.demo&&efData.mode==='site')options.unshift(current?['append','追加到当前工程']:['create','创建现场工程']);
 const action=efSelect(options,options[0][0],()=>{},'工程处理方式');
 const projectId=efInput('plant-01');
 const endpoints=efEl('formgrid',efFormItem('设备名称',name),efFormItem(rtu?'串口':'设备 IP 和端口',addr),efFormItem('添加方式',action));
 if(rtu)endpoints.append(efFormItem('波特率',baud),efFormItem('串口校验',parity),efFormItem('停止位',bits));
 endpoints.append(efFormItem('工程 ID',projectId));
 const memo={name,id,group,src,line,addr,interval,baud,parity,bits,action,projectId};
 if(ctx.settings?.protocol===proto)for(const [k,input] of Object.entries(memo)){
    if(Object.hasOwn(ctx.settings,k)&&!(k==='action'&&!options.some(([x])=>x===ctx.settings[k])))input.value=ctx.settings[k]
 }
 const feedback=efEl('protocol-status');
 const confirm=efBtn('预览设备工程',async()=>{
   feedback.replaceChildren();
   try{
    if(!sign.checked||!valid())return;
    const revision=epoch;
    const fresh=()=>valid()&&sign.checked&&epoch===revision;
    const sample=action.value==='sample';
    if(!sample&&!addr.value.trim()){addr.focus();throw Error(rtu?'请填写设备串口。':'请填写获授权的设备 IP 和端口。仅检查配置，不会连接。')}
    const adding=action.value==='append'||sample;
    const config=adding?await efBase():{schema:'orangebee.edge/v2',project_id:action.value==='create'?projectId.value.trim():('protocol-'+id.value.trim()).slice(0,40),revision:1,assets:[],connections:[],groups:[]};
    if(!fresh())return;
    const asset={id:id.value.trim(),name:name.value.trim(),line:line.value.trim(),...(sample?{model:'本机协议样本回放'}:{})};
    if(config.assets.some(a=>a.id===asset.id))throw Error('设备 ID 已使用，请在采集设置里换一个编号。');
    const connection={id:src.value.trim(),protocol:proto,endpoint:sample?'sample://'+src.value.trim():addr.value.trim(),route:sample?'sample':'direct',...(!sample&&rtu?{baud:+baud.value,parity:parity.value,stop_bits:+bits.value}:{})};
    const same=config.connections.find(c=>c.protocol===proto&&c.endpoint===connection.endpoint);
    if(same){
       if(sample)throw Error('回放连接编号已使用，请换一个编号。');
       if(proto==='tcp-frame'||rtu&&['baud','parity','stop_bits'].some(k=>same[k]!==connection[k]))throw Error('该地址已有不同的连接定义，请核对连接或单独导出。');
       connection.id=same.id
    }else{
       if(config.connections.some(c=>c.id===connection.id))throw Error('连接 ID 已使用，请修改连接编号。');
       config.connections.push(connection)
    }
    config.assets.push(asset);
    const generated=create(),parts=Array.isArray(generated)?generated:[generated];
    const groupName=group.value.trim();
    for(const [i,part] of parts.entries()){
       const suffix=parts.length>1?'-'+(i+1):'';
       const gid=groupName+suffix;
       if(config.groups.some(g=>g.id===gid))throw Error('采集组 '+gid+' 已使用，请在采集设置中更换编号。');
       config.groups.push({id:gid,...(sample?{name:'本机样本回放'+suffix}:{}),asset_id:asset.id,connection_id:connection.id,period_ms:+interval.value,...part})
    }
    confirm.disabled=true;
    try{await efPreview(config,null,fresh,action.value==='new')}finally{confirm.disabled=!sign.checked||!valid()}
   }catch(e){
      if(valid())feedback.replaceChildren(obProtocolStatus(e.message||'请核对工程设置后重试。','warn'))
   }
 },'primary','arrow');
 let epoch=0;
 confirm.disabled=true;
 card.addEventListener('input',e=>{
    epoch++;feedback.replaceChildren();if(e.target!==sign){
       sign.checked=false;
       ctx.settings={protocol:proto,...Object.fromEntries(Object.entries(memo).map(([k,input])=>[k,input.value]))}
    }
    confirm.disabled=!sign.checked||!valid()
 });
 const tip=make('small');
 const scope=()=>{
    const sample=action.value==='sample';
    for(const field of [addr,...(rtu?[baud,parity,bits]:[])])field.parentElement.hidden=sample;
    projectId.parentElement.hidden=action.value!=='create';
    tip.textContent=sample?'仅在本机模拟工作区回放已核对的原始字节。保留现有设备，无需填写地址，确认添加后再启动采集。':action.value==='create'?'将创建第一个现场工程，部署前仍须核对范围和读数。':action.value==='new'?'单独导出只包含此设备，不修改当前工程。':'保留原设备。同协议同地址的连接会复用，确认工程差异后才能部署。'};
 action.onchange=scope;scope();
 card.append(make('h2','添加设备'),endpoints,more,tip,label,feedback,efEl('buttons',confirm));
 return card
}


function obProtocolRegisters(ctx){
 const {host,item,valid,call}=ctx,m=item.meta;
 const names=obProtocolFiles.labels;
 const mode=efSelect([['modbus-tcp','Modbus TCP'],['modbus-rtu','Modbus RTU']],m.protocol||'modbus-tcp',()=>{},'通信协议');
 const fc=efSelect([['','请选择只读功能码'],['3','FC03 · 保持寄存器'],['4','FC04 · 输入寄存器'],['1','FC01 · 线圈状态'],['2','FC02 · 离散输入']],m.function||'',()=>{},'读取功能码');
 const base=efSelect([['','请确认起算方式'],['offset','从 0 起的偏移'],['one','从 1 起的序号'],['reference','五位参考地址']],m.addressing||'',()=>{},'寄存器地址基准');
 const station=efInput(m.station||1,'1','number');
 station.setAttribute('aria-label','试读站号');
 const top=efEl('protocol-key',make('h2',m.name||'Modbus 寄存器表'),efBadge(item.lines.length+' 项',''),efText('原表第 '+item.at+' 行起'));
 const settings=efEl('protocol-settings',efFormItem('通信协议',mode),efFormItem('试读站号',station),efFormItem('读取功能码',fc),efFormItem('地址基准',base));
 const status=efEl('protocol-status'),mapping=efEl('protocol-map'),rows=efEl('protocol-rows'),actions=efEl('protocol-ops'),next=efEl('protocol-next');
 host.append(top,settings);
 if(!m.station||!m.protocol)host.append(make('small','原表未指定'+[!m.protocol?'通信协议':'',!m.station?'站号':''].filter(Boolean).join('和')+'。上方预填值仅用于试算，请按设备资料核实。'));
 const fix=efEl('protocol-tools'),captured=efEl('protocol-tools');
 const finder=efEl('protocol-find'),extra=efEl('protocol-options',captured,mapping);
 host.append(status,fix,finder,rows,actions,extra,next);
 const say=(s,k)=>status.replaceChildren(obProtocolStatus(s,k));
 let generation=0,entries=[],proposal,report=null,changed=false,busy=false,columns=null;
 const same=t=>valid()&&t===generation;
 const btn=efBtn('重新调试',()=>debug(false),'','reload');
 const trial=efBtn('本机试读',()=>debug(true),'primary','run');
 const save=efBtn('导出调试记录',()=>{if(report)obProtocolExport(ctx,report)},'','download');
 const definition=efBtn('导出协议文件',()=>{
    if(!report||report.readings.some(t=>t.status==='failed'))return;
    const {protocol,station,function:fc,rows}=report;
    const points=rows.map(({point,raw,expected,tolerance})=>({
       ...point,...(raw?{raw}:{}),...(expected==null?{}:{expected,tolerance:tolerance??0})
    }));
    efSave('橙蜂-Modbus协议.json',{name:m.name||'Modbus 设备',protocol,station,function:fc,addressing:'offset',period_ms:Number(m.period_ms||1000),points})
 },'','download');
 const again=efBtn('生成协议并调试',()=>parse(false,columns),'primary','check');
 function invalidate(){
    ++generation;report=null;next.replaceChildren();busy=false;
    btn.disabled=false;definition.disabled=save.disabled=trial.disabled=true;
    if(!changed)for(const r of entries){r.trace.replaceChildren();r.paint(null)}
    finder.freeze?.();
    changed=true;say('测点或样本已修改，请重新调试。','warn')
 }
 function configure(p){
    const map=make('details',null,'ob-details');
    const cells=efEl('formgrid');
    const update=efBtn('按列对应重新生成',()=>parse(false,selects.map(s=>s.value)),'','check');
    const selects=p.labels.map((v,i)=>{
       const s=efSelect(p.choices.map(k=>[k,names[k]]),p.columns[i],()=>{
          invalidate();proposal=null;btn.disabled=true;finder.replaceChildren();finder.refresh=finder.freeze=null;fix.replaceChildren();captured.replaceChildren();rows.replaceChildren();actions.replaceChildren();say('列对应已修改，请按当前列重新生成。','warn')
       },v+' 对应的字段');
       cells.append(efFormItem((i+1)+' · '+v,s,p.suggested.includes(i)?'本机模型建议':''));return s
    });
    const ops=efEl('buttons',update);
    if(model6)ops.append(efBtn('用本机模型识别列',()=>parse(true,null),'','search'));
    const note=make('small',model6?'模型只读取列名和首行，协助识别未知列。改变列对应会按原表重新生成。':'可直接修改表头对应关系，重新生成将清除手工修改。');
    map.append(make('summary','核对表头与字段 · '+efExtraction(p.method)),note,cells,ops);mapping.replaceChildren(map)
 }
 function entry(r,i){
    const orig=r.point,ex=orig.origin.example;
    const v={...orig,raw:ex?.raw||'',expected:ex?.expected??null,tolerance:ex?.tolerance??0};
    const words=+fc.value>=3;
    const invalid=new Set(r.invalid||[]),blank=new Set(r.blank||[]),inputs={};
    for(const k of invalid)v[k]=null;
    const empty=k=>blank.has(k)&&!invalid.has(k)&&(v[k]==null||v[k]==='');
    const assign=(k,value)=>{v[k]=value;invalid.delete(k);if(inputs[k])inputs[k].value=value};
    if(!v.id&&!Object.hasOwn(orig.origin.fields,'id'))v.id='tag_'+String(i+1).padStart(3,'0');
    const d=make('details',null,'ef-protocol-row'),trace=efEl('protocol-wire'),head=make('summary'),body=efEl('protocol-edit');
    const before=make('small','第 '+r.line+' 行');
    d.append(head,body);let info=null,ready=false,orderInput;
    const required=['id','name','offset','type',...(words?['order']:[]),'unit','scale','semantic'];
    const changedKeys=['id','name','offset','type','unit','order','scale','bias','semantic','min','max'];
    const missing=()=>{
       const issues=required.filter(k=>v[k]==null||v[k]===''||typeof v[k]==='string'&&!v[k].trim());
       if(invalid.size)return '原表中的'+[...invalid].map(k=>names[k]).join('、')+'无法识别，请按手册填写有效数值。';
       if(v.scale===0)issues.push('scale');
       if(v.offset!=null&&(!Number.isInteger(v.offset)||v.offset<0||v.offset>65535))issues.push('offset');
       if(v.id&&!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/.test(v.id))issues.push('id');
       if(v.semantic==='pulse')return '短脉冲请在设备侧锁存或使用累计值。';
       if(v.expected!=null&&!v.raw.trim())return '请补充样本原始字节。';
       return issues.length?'请核对'+[...new Set(issues)].map(k=>names[k]).join('、'):''
    };
    const payload=()=>{
       const point={};
       for(const k of changedKeys)if(v[k]!=null&&v[k]!=='')point[k]=v[k];
       if(!words)delete point.order;
       return {point,raw:v.raw.trim(),expected:v.expected,tolerance:v.tolerance}
    };
    const reviewed=()=>{
       const p=payload(),origin={...orig.origin,corrected:changedKeys.filter(k=>v[k]!==orig[k]),reviewed:true};
       if(p.raw&&p.expected!=null){
          const sample={raw:p.raw.replace(/^0X/,'0x'),expected:p.expected,tolerance:p.tolerance??0};
          for(const k of ['raw','expected','tolerance'])if(sample[k]!==ex?.[k])origin.corrected.push(k);
          origin.example=sample
       }else delete origin.example;
       return {...p.point,origin}
    };
    const note=efEl('protocol-hint');
    function paint(result){
       info=result;
       const kind=info?.status||'dirty',unit=v.unit?' '+v.unit:'';
       const value=n=>n==null?'—':obProtocolNumber(n)+unit;
       const issue=info?.reason||'';
       head.replaceChildren(efEl('identity',make('b',v.name||'待补名称'),before),
          efEl('identity',make('b',r.address||'—'),make('small','偏移 '+(v.offset??'待核对'))),
          efEl('identity',make('b',[(v.type||'—').toUpperCase(),v.order].filter(Boolean).join(' · ')),make('small',v.scale==null?'待填倍率':'× '+v.scale+(v.bias?'　+ '+v.bias:''))),
          efEl('identity',make('b',value(info?.decoded)),make('small','参照 '+value(v.expected))),
          efBadge(({passed:'一致',failed:'需核对',waiting:'待补样本',dirty:'待调试'})[kind],kind==='passed'?'online':kind==='failed'?'offline':kind==='waiting'?'partial':''),
          efIcon('arrow'));
       d.dataset.status=kind;
       note.replaceChildren();
       if(info?.suggest_order){
          note.append(efNote(issue),efBtn('改用 '+info.suggest_order+' 并复测',async()=>{
             v.order=info.suggest_order;if(orderInput)orderInput.value=v.order;invalidate();await debug(false)
          },'','reload'))
       }else if(issue)note.append(efNote(issue,kind==='passed'?'ok':kind==='waiting'?'neutral':'warn'));
       trace.replaceChildren();if(info?.request)trace.append(obProtocolTrace(info));
    }
    d.addEventListener('toggle',()=>{
       if(!d.open||ready)return;
       ready=true;const form=efEl('formgrid'),samples=efEl('protocol-settings');
       const options={type:words?['u16','i16','u32','i32','f32','bool']:['bool'],order:['AB','BA','ABCD','CDAB','BADC','DCBA'],semantic:['gauge','state','counter']};
       const titles={gauge:'连续量',counter:'累计计数器',state:'状态'};
       for(const k of [...changedKeys,'raw','expected','tolerance']){
           if(!words&&k==='order')continue;
           const title=names[k]+' · 第 '+r.line+' 行';
           const number=['scale','offset','bias','min','max','expected','tolerance'].includes(k);
           const f=options[k]?efSelect([['','待确认'],...options[k].map(q=>[q,titles[q]||q])],v[k]||'',()=>{},title)
              :efInput(v[k]??'',k==='raw'?'例 04 D2':k==='bias'?'默认 0':['min','max'].includes(k)?'可选':'待填写',number?'number':'text');
           inputs[k]=f;f.setAttribute('aria-label',title);
           if(k==='order')orderInput=f;
           f.addEventListener('input',()=>{
              v[k]=number?f.value===''?null:Number(f.value):f.value.trim();
              if(f.validity.badInput||number&&v[k]!=null&&!Number.isFinite(v[k]))invalid.add(k);
              else if(v[k]!=null&&v[k]!=='')invalid.delete(k);
              invalidate();paint(null);note.replaceChildren()
           });
           (['raw','expected','tolerance'].includes(k)?samples:form).append(efFormItem(names[k],f))
       }
       samples.append(efBtn('复测读数',()=>debug(false),'','reload'));
       body.append(note,make('pre',orig.origin.excerpt),form,make('b','样本核对'),make('small','填写原始数据字节，不含帧头。参照值来自手册或仪表，允许偏差默认 0。'),samples,trace)
    });
    paint(null);
    return {d,trace,paint,missing,payload,reviewed,empty,assign,line:r.line,issue:()=>info?.status==='failed'}
 }
 function prepareFind(){
    finder.replaceChildren();
    if(entries.length<=8)return;
    const query=efInput('','搜索名称、地址或测点 ID','search');
    query.setAttribute('aria-label','搜索测点');
    const filter=efSelect([['all','全部测点'],['failed','需核对'],['waiting','待补样本'],['passed','一致']],'all',()=>refresh(),'按核对结果筛选');
    const count=make('small');count.setAttribute('role','status');
    const clear=efLink('重置筛选',()=>{query.value='';filter.value='all';refresh()});
    let frozen=false;
    function refresh(resetEmpty=false){
       frozen=false;filter.disabled=false;
       const term=query.value.trim().toLowerCase();
       let visible=0;
       for(const [index,t] of entries.entries()){
          const p=t.payload().point;
          const haystack=[p.name,p.id,p.offset,proposal.rows[index].address].join(' ').toLowerCase();
          t.d.hidden=!(haystack.includes(term)&&(filter.value==='all'||filter.value===t.d.dataset.status));
          if(!t.d.hidden)visible++
       }
       if(!visible&&resetEmpty===true){query.value='';filter.value='all';refresh();return}
       count.textContent=visible?'显示 '+visible+' / '+entries.length+' 项':'没有匹配的测点';
       clear.hidden=filter.value==='all'&&!term
    }
    finder.refresh=()=>refresh(true);
    finder.freeze=()=>{
       if(frozen)return;
       frozen=true;filter.disabled=true;
       count.textContent='复测后更新筛选结果'
    };
    query.addEventListener('input',()=>{
       if(frozen)filter.value='all';
       refresh()
    });
    finder.append(query,filter,count,clear);refresh()
 }
 function quickFill(){
    const options={
       type:(+fc.value>=3?['u16','i16','u32','i32','f32','bool']:['bool']).map(t=>[t,t.toUpperCase()]),
       order:[['BE','大端 · AB / ABCD'],['LE','小端 · BA / DCBA'],['CDAB','CDAB · 仅 32 位'],['BADC','BADC · 仅 32 位']],
       semantic:[['gauge','连续量'],['state','状态'],['counter','累计计数器']]
    };
    const keys=['type',...(+fc.value>=3?['order']:[]),'unit','scale','semantic'].filter(k=>entries.some(r=>r.empty(k)));
    fix.replaceChildren();
    if(!keys.length)return;
    const block=make('details',null,'ob-details ef-protocol-fill'),grid=efEl('protocol-settings'),fields={};
    block.open=true;
    for(const k of keys){
       const title='补齐缺失的'+names[k],count=entries.filter(r=>r.empty(k)).length;
       const field=options[k]?efSelect([['','保持不变'],...options[k]],'',()=>{},title):efInput('','保持不变',k==='scale'?'number':'text');
       field.setAttribute('aria-label',title);fields[k]=field;
       grid.append(efFormItem(names[k]+' · 缺 '+count+' 项',field))
    }
    const apply=efBtn('补齐空白并复测',async()=>{
       if(!valid()||busy)return;
       if(fields.scale&&(fields.scale.validity.badInput||fields.scale.value!==''&&(!Number.isFinite(+fields.scale.value)||+fields.scale.value===0)))throw Error('倍率需为非零数字。');
       let count=0;
       for(const entry of entries)for(const [k,f] of Object.entries(fields)){
          let value=f.value.trim();
          if(!value||!entry.empty(k))continue;
          if(k==='scale')value=Number(value);
          if(k==='order'){
             const type=entry.payload().point.type;
             if(!type)continue;
             const wide=type.endsWith('32');
             if(['BE','LE'].includes(value))value=value==='BE'?(wide?'ABCD':'AB'):(wide?'DCBA':'BA');
             else if(!wide)continue
          }
          entry.assign(k,value);count++
       }
       if(!count)throw Error('请选择适用的缺失项，已填写的内容会保留。');
       invalidate();quickFill();await debug(false)
    },'','check');
    block.append(make('summary','批量补齐手册缺项'),make('small','仅填写原表中的空白项。若各行取值不同，请在对应测点中分别填写。'),grid,efEl('buttons',apply));
    fix.append(block)
 }
 function captureTools(){
    const box=make('details',null,'ob-details ef-protocol-capture'),request=efTextArea('完整请求帧'),response=efTextArea('完整响应帧');
    const note=efEl('protocol-status');let captureId=0;
    const clear=()=>{captureId++;note.replaceChildren()};
    request.addEventListener('input',clear);response.addEventListener('input',clear);
    const check=efBtn('核对报文',async()=>{
       if(!valid()||busy)return;
       clear();const seq=captureId,token=generation;
       const fresh=()=>same(token)&&seq===captureId&&box.isConnected;
       if(!request.value.trim()||!response.value.trim()){note.append(efNote('请提供同一次读取的完整请求和响应。'));return}
       check.disabled=true;
       try{
          const data=await call('project/protocol-test',{protocol:mode.value,station:+station.value,function:+fc.value,
             rows:entries.map(r=>r.payload()),capture:{request:request.value.trim(),response:response.value.trim()}});
          if(!fresh())return;
          const changes=data.matches.map(({index,raw,offset})=>{
             const r=entries[index],{point,raw:old}=r.payload();
             return [point.name||'第 '+r.line+' 行',String(offset),old||'—',raw]
          });
          const apply=efBtn('填入这 '+changes.length+' 项并复测',async()=>{
             if(!fresh()){note.replaceChildren(efNote('测点或样本已变化，请重新核对报文。'));return}
             for(const {index,raw} of data.matches)entries[index].assign('raw',raw);
             clear();invalidate();box.open=false;await debug(false)
          },'','check');
          note.replaceChildren(efNote('已核对完整报文。仅替换下表的原始字节，保留原有参照值。','ok'),
             efTable(['测点','偏移','当前样本','报文样本'],changes),efEl('buttons',apply))
       }catch(e){if(fresh())note.replaceChildren(efNote(e.message))}
       finally{check.disabled=false}
    },'','search');
    box.append(make('summary','用现场报文调试'),make('small','粘贴获授权的只读请求和响应，按偏移匹配原始字节。TCP 包含消息头，RTU 包含 CRC。仅在本机复算。'),
        efEl('protocol-pair',efFormItem('请求 · 十六进制',request),efFormItem('响应 · 十六进制',response)),efEl('buttons',check),note);
    captured.replaceChildren(box)
 }
 async function parse(ai=false,override=null){
    if(!valid())return;
    const token=++generation;
    columns=override;entries=[];proposal=null;report=null;changed=false;busy=false;
    rows.replaceChildren();actions.replaceChildren();next.replaceChildren();mapping.replaceChildren();fix.replaceChildren();captured.replaceChildren();finder.replaceChildren();finder.refresh=finder.freeze=null;
    if(!base.value||!fc.value){
       const need=[!fc.value?'只读功能码':'',!base.value?'地址基准':''].filter(Boolean).join('和');
       say('已读到 '+item.lines.length+' 项，请确认'+need+'后生成。不会仅凭寄存器数字推断起点。','warn');
       actions.append(again);return
    }
    say(ai?'本机模型正在核对表头和第一行，可随时更换文件。':'正在生成协议并核对原始字节…');
    try{
       const p=await call('project/propose',{upload:true,document:ctx.source,manual:item.manual,lines:item.lines,addressing:base.value,function:+fc.value,model:ai,...(override?{columns:override}:{})},ai?145000:20000);
       if(!same(token))return;
       proposal=p;configure(p);
       entries=p.rows.map(entry);quickFill();captureTools();prepareFind();
       rows.replaceChildren(efEl('protocol-gridhead',...['测点 / 来源','原始地址','解码方式','样本读数','核对结果',''].map(s=>efText(s))),...entries.map(r=>r.d));
       actions.replaceChildren(btn,...(mode.value==='modbus-tcp'?[trial]:[]),save,definition);
       await debug(false)
    }catch(e){
       if(!same(token))return;
       say((ai?'模型未完成识别，可用本机规则重试。':'')+e.message,'warn');
       actions.append(again)
    }
 }
 async function debug(loopback){
    if(!valid()||busy||!proposal||!entries.length)return;
    const token=++generation,filtered=!!finder.querySelector('select:disabled');busy=true;
    next.replaceChildren();report=null;definition.disabled=save.disabled=btn.disabled=trial.disabled=true;
    const proto=mode.value;
    say(loopback?'正在用本机回环连接试读样本…':'正在使用采集解码器逐项核对…');
    const items=entries.map(r=>r.payload());
    const body={protocol:proto,function:+fc.value,station:+station.value,trial:loopback,rows:items};
    try{
       const result=await call('project/protocol-test',body);
       if(!same(token))return;
       const proof=result.rows.map((r,i)=>{
          const reason=entries[i].missing();
          return reason?{reason,status:'failed'}:r
       });
       const problems=proof.filter(r=>r.status==='failed').length;
       const passed=proof.filter(r=>r.status==='passed').length;
       const good=proof.filter(r=>r.loopback).length,waiting=entries.length-passed-problems;
       entries.forEach((row,i)=>row.paint(proof[i]));
       finder.refresh?.();
       if(problems&&fix.childElementCount===0){
          const issue=entries.find(r=>r.issue()&&!r.d.hidden);
          if(issue)issue.d.open=true
       }
       const message=problems?problems+' 项需核对。'+(fix.childElementCount?'可批量补齐缺项或逐项修改。':'展开相应行修正后复测。'):
           waiting?waiting+' 项还缺少独立样本，暂不能判断读数是否正确。':
           loopback?'本机 TCP 试读 '+good+' 项通过。未连接现场设备。':'已生成只读协议，全部样本与参照值一致。';
       say(passed+' / '+entries.length+' 项一致　'+message,problems||waiting?'warn':'ok');
       report={...body,source_lines:item.lines,columns:proposal.columns,labels:proposal.labels,method:proposal.method,readings:proof,rows:items,addressing:base.value};
       if(filtered)status.scrollIntoView({block:'center',behavior:'instant'});
       save.disabled=false;definition.disabled=!!problems;changed=false;
       trial.disabled=!!problems||!items.some(x=>x.raw);
       if(problems)return;
       const incomplete=items.some(t=>!!t.raw&&t.expected==null);
       if(incomplete){next.append(efNote('部分测点缺少参照值。请补充参照值，或清空对应原始字节后按未核对配置处理。'));return}
       const fresh=()=>same(token)&&!!report;
       const batches=obProtocolFiles.registerGroups(entries.map(t=>t.reviewed()));
       const build=()=>batches.map(points=>({station:+station.value,function:+fc.value,points}));
       const card=obProtocolConnect(ctx,proto,m.period_ms,build,fresh,waiting?'有 '+waiting+' 项没有样本，接入后仍需用仪表核对。':'',waiting===0);
       if(batches.length>1)card.firstChild.after(efNote('按地址分成 '+batches.length+' 个采集组，共 '+entries.length+' 项。只读取表内地址。请在预览中核对分组、周期与计划读取次数。','neutral'));
       next.append(card);obProtocolNext(status,card)
    }catch(e){
       if(!same(token))return;
       entries.forEach(r=>r.paint(null));say(e.message,'warn')
    }finally{if(same(token)){busy=false;btn.disabled=false}}
 }
 const change=()=>{parse(false,columns)};
 fc.onchange=base.onchange=change;
 mode.onchange=()=>{if(proposal){actions.replaceChildren(btn,...(mode.value==='modbus-tcp'?[trial]:[]),save,definition);invalidate()}};
 station.addEventListener('input',()=>{if(proposal)invalidate()});
 parse()
}


function obProtocolFrame(ctx){
 const {item,host,valid,call}=ctx,m=item.meta;
 const name=efInput(m.name||ctx.fileName.replace(/\.[a-z]+$/i,'').slice(0,44));
 const header=efInput(m.header||'','例如 A5 5A');
 const checksum=efSelect([['auto','自动识别 XOR8 / SUM8'],['xor8','XOR8'],['sum8','SUM8'],['none','明确无校验']],m.checksum||'auto',()=>{},'帧校验');
 const interval=efInput(m.period_ms||1000,'','number');
 const parameters=efEl('protocol-settings',efFormItem('协议名称',name),efFormItem('帧头（十六进制）',header),efFormItem('帧校验',checksum),efFormItem('周期（毫秒）',interval));
 const edit=make('details',null,'ob-details ef-protocol-spec');
 const defs=efTextArea('每行一个字段',item.definitions);
 const samples=efTextArea('每行一帧及对应数值',item.samples);
 edit.append(make('summary','字段定义与样本报文'),efEl('protocol-pair',
     efFormItem('名称,类型,单位,偏移,字节序,倍率',defs,'偏移、字节序、倍率可留空。支持 u8、i8、u16、i16、u32、i32、f32、bool。'),
     efFormItem('原始报文 | 读数 1, 读数 2, …',samples,'3–40 帧，各帧内容必须不同。最后一帧只用于验收。')));
 const status=efEl('protocol-status'),results=efEl('protocol-results'),next=efEl('protocol-next');
 let turn=0,data=null;
 const button=efBtn('生成并调试',()=>run(false),'','reload');
 const loop=efBtn('本机试读',()=>run(true),'primary','run');
 const exportFile=efBtn('导出调试记录',()=>{if(data)obProtocolExport(ctx,{profile:data.profile,rows:data.rows,repairs:data.repairs,tests:data.checks,loopback:!!data.loopback})},'','download');
 const exportCode=efBtn('下载 Rust 解码器',()=>{if(data)efSave('protocol_driver.rs',data.source,'text/plain;charset=utf-8')},'','download');
 const exportConfig=efBtn('导出协议文件',()=>{if(data)efSave('橙蜂-定长协议.json',{...input(),header:data.profile.header,checksum:data.profile.checksum,definitions:data.profile.points.map(p=>[p.name,p.type,p.unit,p.offset,p.order,p.scale].join(',')).join('\n')})},'','download');
 const controls=efEl('protocol-ops',button,loop,exportFile,exportCode,exportConfig);
 host.append(efEl('protocol-key',make('h2','TCP 定长报文'),efBadge('只收不发'),efText('每次连接接收一帧，不向设备发送数据。')),parameters,status,results,edit,controls,next);
 const say=(s,k)=>status.replaceChildren(obProtocolStatus(s,k));
 function reset(){
   turn++;data=null;results.replaceChildren();next.replaceChildren();
   button.disabled=false;loop.disabled=exportFile.disabled=exportCode.disabled=exportConfig.disabled=true
 }
 const input=()=>({name:name.value.trim(),protocol:'tcp-frame',header:header.value.trim(),checksum:checksum.value,period_ms:+interval.value,definitions:defs.value.trim(),samples:samples.value.trim()});
 for(const el of [name,header,checksum,interval,defs,samples])el.addEventListener('input',()=>{reset();say('定义已修改，请重新生成并调试。','warn')});
 async function run(trial){
   if(!valid())return;
   reset();const token=turn,fresh=()=>valid()&&turn===token;
   const params=input();
   if(!params.definitions||!params.header||!params.samples){
      edit.open=true;const fields=[!params.definitions?'字段定义':'',!params.header?'帧头':'',!params.samples?'3 至 40 组报文及对应读数':''];
      say('请补充'+fields.filter(Boolean).join('、')+'，然后生成并调试。','warn');return
   }
   button.disabled=true;say(trial?'正在本机试读验收帧…':'正在推断字段并逐帧验证…');
   try{
      const out=await call('project/protocol-test',{...params,trial},30000);
      if(!fresh())return;
      data=out;const p=out.profile;
      say('已生成 '+p.points.length+' 个字段　·　'+out.rows.length+' 帧全部匹配，包含 1 帧独立验收　·　'+(trial?'本机 TCP 试读通过':'已拒绝 '+out.checks.length+' 种异常帧'),'ok');
      results.append(efEl('protocol-key',make('b',p.size+' 字节'),efText('帧头 '+p.header),efText('校验 '+(p.checksum==='none'?'无':p.checksum.toUpperCase())),efText('最后一帧未参与推断')));
      if(out.repairs.length)results.append(efNote('样本与原定义有差异，请核对建议后再使用。'+out.repairs.join('，')));
      const fields=efTable(['字段','类型','字节偏移','字节序','倍率','单位','验收值'],p.points.map((f,i)=>[f.name,f.type.toUpperCase(),String(f.offset),f.order,String(f.scale),f.unit,obProtocolNumber(out.rows.at(-1).values[i])]));
      const replay=make('details',null,'ob-details');
      replay.append(make('summary','逐帧对照与异常检查'),efTable(['验证用途','原始报文',...p.points.map(f=>f.name)],out.rows.map(r=>[r.tag,make('code',r.raw),...r.values.map(obProtocolNumber)])),
         ...out.checks.map(c=>efNote(c.label+'已拒绝。'+c.detail,'ok')));
      const extra=efInput('','输入一帧十六进制报文，不含对照值'),proof=efEl('protocol-status');
      extra.setAttribute('aria-label','补充报文');let cycle=0;
      extra.addEventListener('input',()=>{++cycle;proof.replaceChildren()});
      const test=efBtn('解析新报文',async()=>{
         if(!fresh())return;
         const text=extra.value.trim(),seq=++cycle;
         if(!text){proof.replaceChildren(efNote('请填写完整的原始帧。'));return}
         test.disabled=true;
         try{
           const check=await call('project/protocol-test',{...params,additional:text});
           if(!fresh()||seq!==cycle)return;
           proof.replaceChildren(efNote('已解码，未与独立读数核对。'+p.points.map((f,i)=>f.name+' '+obProtocolNumber(check.additional.values[i])+' '+f.unit).join('　'),'neutral'))
         }catch(e){if(fresh()&&seq===cycle)proof.replaceChildren(efNote(e.message))}
         finally{test.disabled=false}
      },'','search');
      results.append(fields,replay,efEl('protocol-extra',extra,test),proof);
      loop.disabled=exportFile.disabled=exportCode.disabled=exportConfig.disabled=false;
      const create=()=>({frame:{document:ctx.source,size:p.size,header:p.header,checksum:p.checksum,samples:params.samples},points:p.points.map((point,i)=>({...point,id:'field_'+String(i+1).padStart(2,'0'),semantic:point.type==='bool'?'state':'gauge'}))});
      if(ctx.settings){
         if(ctx.frameName!==params.name)ctx.settings.name=params.name;
         if(ctx.framePeriod!==params.period_ms)ctx.settings.interval=String(params.period_ms)
      }
      ctx.frameName=params.name;ctx.framePeriod=params.period_ms;
      const group=obProtocolConnect(ctx,'tcp-frame',params.period_ms,create,fresh,(out.repairs.length?'已核对上方修正建议。':'')+'回放样本会随工程保存，已核实资料可用。');
      next.append(group);obProtocolNext(status,group)
   }catch(e){
      if(!fresh())return;
      say('协议未通过。'+e.message,'warn');edit.open=true
   }finally{if(fresh())button.disabled=false}
 }
 run(false)
}
