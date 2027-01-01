// One permanent tab. Selecting a result changes its details in place.
const obMarket=(()=>{
 const model=obMarketModel,perPage=12;
 const root=()=>$('market'),narrow=window.matchMedia('(max-width: 920px)'),mobile=()=>narrow.matches;
 const box=(cls,...children)=>{const n=make('div',null,'pm-'+cls);n.append(...children.filter(Boolean));return n};
 const small=t=>make('small',t),text=t=>make('span',t);
 const official=(label,url)=>{
   const a=make('a',label+' ↗','pm-source');a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.referrerPolicy='no-referrer';return a
 };
 const link=(label,fn)=>action(label,fn,'pm-link');
 const fileSet=new WeakSet();
 let data=null,rows=[],byCode,turn=0,loading=null,launch=null,page=0,selected='',params=model.defaults(),result=[],reportStop=null;
 let list,detail,summary,footer,filters,search,exportList,clear,layout,caller,filterButton,bar,national;
 let advanced=false,readToken=0,localMessage=null;
 narrow.addEventListener('change',()=>{if(!bar)return;updateFilters();if(!mobile())layout.classList.remove('pm-read')});
 const resetReport=()=>{reportStop?.abort();reportStop=null};
 function leave(){
   readToken++;turn++;loading?.abort();loading=null;resetReport();
   // Remove pasted text and the file control from the hidden view.
   root().replaceChildren();localMessage=detail=list=summary=footer=filters=search=exportList=clear=layout=caller=filterButton=national=bar=null
 }
 function start(file,protocol){
   if(page7!=='market')return;
   readToken++;
   if(file)fileSet.add(file);
   launch={file,protocol};
   efAdd(protocol?'form':'choose')
 }
 function example(id){
   if(id==='sl651-level')return start(new File([obHydroExample],'水位计-公开报文和合成验收.txt',{type:'text/plain'}));
   const [,name,source]=obStandardNames.find(([key])=>key===id);
   start(new File([obStandardExamples[id]],name+'（'+source+'）.txt',{type:'text/plain'}))
 }
 async function sampleText(file){
   if(!file.size||file.size>8192)throw Error('请选一条不超过 8 KiB 的脱敏文本报文。');
   let s;
   try{s=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).trim()}catch{throw Error('请另存为 UTF-8 文本。')}
   if(!s||s.includes('\0'))throw Error('请选择非空的 UTF-8 文本报文。');
   return s
 }
 function fileError(message){
   localMessage.textContent=message;localMessage.hidden=false;
   if(mobile())layout.classList.remove('pm-read');
   localMessage.scrollIntoView({block:'nearest'})
 }
 async function importFile(file){
   if(page7!=='market')return;
   // Retire past values and pending reads as soon as a new file is chosen.
   // This includes unknown files and failed reads, not just a successful match.
   const old=detail?.querySelector('textarea');
   if(old){old.value='';old.dispatchEvent(new Event('input'))}
   const version=++readToken,strict=/\.(xml|hex)$/i.test(file.name);
   localMessage.hidden=true;
   if(strict||(/\.(txt|log)$/i.test(file.name)&&file.size<=8192)){
     let sample;
     try{sample=await sampleText(file)}
     catch(e){if(strict&&version===readToken){fileError(e.message);return}}
     if(page7!=='market'||version!==readToken||location.pathname==='/bot')return;
     const kind=sample?model.candidate(sample):'';
     if(kind){
       const r=rows.find(row=>row.cap?.trials?.includes(kind));
       if(r){
         exact(r.code);
         const input=detail.querySelector('textarea');
         input.value=sample;input.dispatchEvent(new Event('input'));
         detail.querySelector('.pm-sample-source').textContent='文件报文 · 请确认类型';
         input.focus({preventScroll:true});input.scrollIntoView({block:'nearest'});
         return
       }
     }
     if(strict){
       fileError('无法仅凭这段报文确定协议。选中对应标准后，在“本机报文核对”中导入或粘贴。');return
     }
   }
   if(version===readToken)start(file)
 }
 function searchControls(){
   const pick=obProtocolPicker('上传协议文件',true,importFile,'pmFile');
   pick.querySelector('input').accept+=',.xml,.hex';
   localMessage=make('p','','pm-error');localMessage.hidden=true;localMessage.setAttribute('role','alert');
   exportList=efBtn('导出清单',()=>efSave('橙蜂协议市场-'+data.asOf+'.csv',model.csv(result),'text/csv;charset=utf-8'),'','download');
   exportList.title='按当前筛选导出全部结果';
   const total=rows.filter(r=>r.standard).length;
   const primary=rows.filter(r=>r.standard&&r.group==='协议与接口').length;
   const head=box('head',box('title',make('h1','协议市场'),
       make('p','国标协议与接口 '+efNum(primary)+' 条 · 国标配套资料 '+efNum(total-primary)+' 条 · 其他 '+efNum(rows.length-total)+' 条（含历史版本）')),
       box('buttons',exportList,pick));
   search=make('input');search.type='search';search.value=params.q;search.autocomplete='off';search.maxLength=120;
   search.placeholder='搜索设备、协议或标准号';search.setAttribute('aria-label',search.placeholder);
   search.oninput=e=>{if(!e.isComposing)apply('q',search.value)};
   search.oncompositionend=()=>apply('q',search.value);
   search.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter'&&result.length){e.preventDefault();focusResult()}};
   const find=box('find',efIcon('search',20),search);
   filters=new Map();
   function pickOne(k,items,label){
     const n=efSelect(items,params[k],v=>apply(k,v),label);filters.set(k,n);return n
   }
   const area=pickOne('topic',[['','全部领域'],...data.topics.map(t=>[t,t])],'应用领域');
   const level=pickOne('level',Object.entries(model.levels),'支持能力');
   const type=pickOne('type',Object.entries(model.types),'标准来源');
   const state=pickOne('state',[['','全部版本'],...model.states.map(s=>[s,s==='现行'?'现行版本':s])],'标准状态');
   const group=pickOne('group',[['','全部内容'],['协议与接口','协议与接口'],['配套资料','配套资料']],'资料类型');
   filterButton=action('筛选',()=>{advanced=!advanced;updateFilters()},'pm-toggle');
   bar=box('filters',find,filterButton,area,level,state,type,group);
   updateFilters();
   clear=link('重置筛选',reset);
   national=link('只看国标协议',()=>{
      params=model.toggleNational(params);refreshFilters()
   });
   national.classList.add('pm-national');
   national.title='仅查看 GB 和 GB/T 中的协议与接口，保留当前版本、领域与搜索词';
   const quick=box('quick',national,
       ...['Modbus','OPC UA','水表','水文','充电桩','摄像头'].map(q=>link(q,()=>{params.q=q;refreshFilters()})));
   const scope=make('details',null,'pm-info');
   scope.append(make('summary','收录范围'),make('p','本机目录更新于 '+data.asOf+'。共收录 '+efNum(total)+' 条 GB 和 GB/T，另有 '+efNum(rows.length-total)+' 条其他资料。通过全国标准信息公共服务平台的公开题录，按关键词和标准号交叉核对。按完整编号和年份计数，同一协议可能对应多项标准。'),
     make('p','目录未覆盖所有设备或全部版本。GB/Z 是指导性技术文件，SL、DL、JT、CJ 属于行业标准，HJ 单列为生态环境标准。试用范围以详情为准，未做全标准一致性认证。'),
     official('前往全国标准信息公共服务平台','https://std.samr.gov.cn/gb/gbQuery'));
   return [head,localMessage,box('toolbar ob-surface',bar,box('under',quick,box('buttons',clear,scope)))]
 }
 function updateFilters(){
   const keys=mobile()?['topic','level','state','type','group']:['type','group'];
   const on=model.nationalProtocols(params);
   if(national)national.setAttribute('aria-pressed',String(on));
   const count=keys.filter(k=>params[k]!==model.defaults()[k]).length;
   filterButton.textContent=(advanced?'收起筛选':mobile()?'筛选':'更多筛选')+(count?' ('+count+')':'');
   filterButton.setAttribute('aria-expanded',String(advanced));bar.classList.toggle('pm-advanced',advanced)
 }
 function refreshFilters(){
   search.value=params.q;for(const [key,n] of filters)n.value=params[key];
   page=0;selected='';render()
 }
 function reset(){advanced=false;params=model.defaults();refreshFilters();search.focus({preventScroll:true})}
 function apply(key,value){
   if(params[key]===value)return;
   params[key]=value;page=0;selected='';render()
 }
 function exact(code){
   params={...model.defaults(),state:'',q:code};refreshFilters();
   const row=byCode.get(code);if(row)selectRow(row,true)
 }
 function selectRow(row,explicit=false){
   if(!row)return;
   const changed=row.code!==selected||!detail.firstChild;
   selected=row.code;
   if(changed){readToken++;localMessage.hidden=true;describe(row)}
   for(const n of list.children)n.setAttribute('aria-pressed',String(n.dataset.standard===selected));
   if(explicit){
      caller=[...list.children].find(b=>b.dataset.standard===selected);
      if(mobile()){
         layout.classList.add('pm-read');detail.scrollIntoView({block:'start',behavior:'instant'});
         detail.focus({preventScroll:true})
      }else if(detail.getBoundingClientRect().bottom<200||detail.getBoundingClientRect().top>window.innerHeight-130){
         detail.scrollIntoView({block:'start',behavior:'instant'})
      }
   }
 }
 function focusResult(){list.querySelector('button')?.focus()}
 function backList(){
   layout.classList.remove('pm-read');(caller?.isConnected?caller:list.firstChild)?.focus({preventScroll:true});
   (caller?.isConnected?caller:layout).scrollIntoView({block:'nearest',behavior:'instant'})
 }
 function move(n){
   if(n<0||n>=Math.ceil(result.length/perPage))return;
   page=n;selected='';render();layout.scrollIntoView({block:'start',behavior:'instant'});focusResult()
 }
 function badge(r){
   const role=r.state!=='现行'?'past':r.cap?r.level:'reference';
   const tag=make('span',r.state!=='现行'?r.state:r.ability,'pm-badge pm-'+role);
   if(r.cap?.form&&r.cap?.examples){tag.replaceChildren(text('可配置'),text(' · 可回放'));tag.title=r.ability}
   return tag
 }
 function line(r){
   const b=action('',()=>selectRow(r,true),'pm-result');
   b.dataset.standard=r.code;b.setAttribute('aria-controls','pmDetails');
   const title=r.cap?.title||r.name;
   b.title=r.code+'  '+r.name;
   b.append(box('identity',make('strong',title),small(r.code+'  ·  '+r.topic)),badge(r));
   return b
 }
 function render(){
   resetReport();readToken++;localMessage.hidden=true;layout.classList.remove('pm-read');caller=null;
   updateFilters();
   const defaults=model.defaults();
   clear.hidden=Object.keys(params).every(k=>params[k]===defaults[k]);
   result=model.select(rows,params);
   const pages=Math.ceil(result.length/perPage);
   page=Math.min(page,Math.max(0,pages-1));
   const shown=result.slice(page*perPage,(page+1)*perPage);
   exportList.disabled=!result.length;
   const supported=result.filter(r=>r.cap).length;
   summary.replaceChildren(make('strong',efNum(result.length)+' 条'+(params.state?' · '+params.state:'结果')));
   if(!params.level&&supported>0)summary.append(link('可试用 '+supported+' 条',()=>{params.level='use';refreshFilters()}));
   else if(params.level)summary.append(link(model.levels[params.level]+' ×',()=>{params.level='';refreshFilters()}));
   const alt=params.state==='现行'&&params.q.trim()?model.select(rows,{...params,state:''}).filter(r=>r.state!=='现行'):[];
   if(alt.length&&result.length)summary.append(link('其他版本 '+alt.length+' 条',()=>{params.state='';refreshFilters()}));
   list.replaceChildren(...shown.map(line));footer.replaceChildren();
   if(!shown.length){
     detail.replaceChildren();layout.classList.add('pm-empty');
     const hidden=alt.length?[]:model.outsideFilters(rows,params);
     const msg=hidden.length?box('empty-state',efIcon('search',28),
        make('h2','当前筛选隐藏了 '+efNum(hidden.length)+' 条匹配结果'),
        make('p',hidden.slice(0,3).map(r=>r.code+'（'+r.state+' · '+r.group+'）').join('、')),
        box('buttons',efBtn('查看匹配结果',()=>{params={...model.defaults(),q:params.q,state:''};advanced=false;refreshFilters()},'primary'),
            efBtn('清空搜索与筛选',reset))):
        alt.length?box('empty-state',efIcon('clock',28),make('h2','未匹配现行版本，找到 '+alt.length+' 条其他版本'),
        make('p',alt.slice(0,3).map(r=>r.code+'（'+r.state+'）').join('、')),
        box('buttons',efBtn('显示其他版本',()=>{params.state='';refreshFilters()},'primary'),efBtn('清空筛选',reset))):
        box('empty-state',efIcon('search',28),make('h2','本机目录中暂无匹配项'),
        make('p','可尝试更短的标准号或切换版本。也可以上传设备资料，在本机检查支持的格式。'),
        box('buttons',efBtn('清空筛选',reset),official('查官方目录',model.directory(params.q))));
     list.append(msg);return
   }
   layout.classList.remove('pm-empty');
   if(pages>1){
     const prev=action('上一页',()=>move(page-1)),next=action('下一页',()=>move(page+1));
     prev.disabled=page===0;next.disabled=page+1===pages;
     const jump=efSelect(Array.from({length:pages},(_,i)=>[String(i),'第 '+(i+1)+' / '+pages+' 页']),String(page),v=>move(Number(v)),'转到结果页');
     footer.append(prev,jump,next)
   }
   selectRow(shown.find(r=>r.code===selected)||shown[0])
 }
 function exampleArea(r){
   const a=r.cap,buttons=box('buttons');
   if(a.form)buttons.append(efBtn('配置接入',()=>start(null,a.form),'primary','plus'));
   if(a.examples){
     const items=a.examples.map(id=>[id,id==='sl651-level'?'水位计 · 常规上报':obStandardNames.find(([key])=>key===id)[1]]);
     const chooser=efSelect(items,items[0][0],()=>{},'选择设备样例');
     if(items.length>1)buttons.append(chooser);
     buttons.append(efBtn('打开样例',()=>example(chooser.value),a.form?'':'primary','run'))
   }
   return box('start',buttons,small('在「添加设备」中继续。不会自动连接、写入设备或启动采集。'))
 }
 function sourceInfo(r){
   const title=box('line',make('h3','标准资料'),official('官方详情',r.url));
   const facts=make('dl');
   for(const [k,v] of [['标准号',r.code],['来源',r.type],['所属领域',r.topic+' · '+r.group],['版本状态',r.state],
                           ['发布日期',r.issue],['实施日期',r.active||'目录未提供']])facts.append(make('dt',k),make('dd',v));
   const info=box('facts',title,r.cap?make('p',r.name):null,facts);
   const alternatives=rows.filter(x=>x.part===r.part&&x.prefix===r.prefix&&x.code!==r.code);
   if(alternatives.length)info.append(box('other',small('同号其他版本'),...alternatives.map(x=>link(x.code+' · '+x.state,()=>exact(x.code)))));
   if(r.prefix!=='GB'){
     const key=r.prefix+' '+r.family;
     const others=rows.filter(x=>x.prefix===r.prefix&&x.family===r.family&&x.part!==r.part);
     if(others.length)info.append(box('other',small('同系列分册'),link('查看 '+key+' 全部版本',()=>{
       params={...model.defaults(),state:'',q:key};refreshFilters();layout.scrollIntoView({block:'start',behavior:'instant'});focusResult()
     })))
   }
   const related=(model.related[r.code]||[]).map(code=>byCode.get(code)).filter(Boolean);
   if(related.length)info.append(box('other',small('相关试用 · 适用范围另见详情'),...related.map(x=>link(x.cap.title,()=>exact(x.code)))));
   return info
 }
 function requestSheet(r){
   const note=[r.code+'  '+r.name,'官方详情  '+r.url,'目录状态  '+r.state+'（核对日期 '+data.asOf+'）','',
     '设备协议适配资料','设备厂家、型号、固件版本','物理接口、链路参数、站号或地址规则','支持的协议版本与偏离标准的内容',
     '需要读取的测点、数据单位、有效范围、缩放与字节序','一组正常报文和人工核对值','另一工况的独立验收报文和人工核对值',
     '断线、超量程、无效值的标识及设备说明','',
     '请先去除密码、令牌、人员信息和真实站点标识。填写此清单不会发送申请或安装驱动。'];
   efSave('协议适配资料-'+r.code.replace(/\//g,'-')+'.txt','\uFEFF'+note.join('\r\n'),'text/plain;charset=utf-8')
 }
 function describe(r){
   resetReport();
   const back=link('← 返回结果列表',backList);back.classList.add('pm-back');
   const heading=box('detail-head',box('line',make('code',r.code),badge(r)),make('h2',r.cap?.title||r.name));
   detail.replaceChildren(back,heading);
   if(r.cap){
     heading.append(make('p',r.cap.scope));
     if(r.cap.trials)detail.append(trialArea(r));else detail.append(exampleArea(r))
   }else{
     const msg=r.state==='废止'?'此版本已废止，仅供旧设备查号。请核对实际设备版本。':
        r.state!=='现行'?'此版本尚未实施。请以官方最新状态为准。':'当前仅收录标准资料，尚无对应驱动。可先整理报文、点表和设备说明。';
     detail.append(box('start',make('p',msg),efBtn('下载适配资料清单',()=>requestSheet(r),'','download')))
   }
   detail.append(sourceInfo(r));detail.scrollTop=0
 }

 function trialArea(r){
   const keys=r.cap.trials,container=box('trial'),form=box('form');
   let kind=keys[0],seq=0;
   const choose=efSelect(keys.map(k=>[k,model.trials[k].label]),kind,v=>{kind=v;mount()},'报文类型');
   container.append(box('line',make('h3','本机报文核对'),keys.length>1?choose:small(model.trials[kind].label)),form);
   function mount(){
     readToken++;resetReport();const info=model.trials[kind];
     const input=make('textarea'),output=box('output'),origin=small('合成样例');
     origin.classList.add('pm-sample-source');
     output.setAttribute('role','status');input.rows=kind==='keepalive'?6:3;input.spellcheck=false;
     input.setAttribute('aria-label','待核对报文');input.autocomplete='off';input.value=info.sample;
     const invalidate=()=>{readToken++;if(localMessage)localMessage.hidden=true;seq++;resetReport();output.replaceChildren();run.disabled=!input.value.trim()};
     const reset=()=>{invalidate();origin.textContent=input.value.trim()?'自填报文':'尚未输入'};
     input.oninput=reset;
     const restore=link('恢复样例',()=>{input.value=info.sample;invalidate();origin.textContent='合成样例'});
     const sourceFile=make('input');sourceFile.type='file';sourceFile.hidden=true;
     sourceFile.accept='.txt,.log,.xml,.hex';sourceFile.setAttribute('aria-label','选择脱敏报文文件');
     const importSample=link('导入报文',()=>sourceFile.click());
     sourceFile.onchange=async()=>{
       const f=sourceFile.files[0];sourceFile.value='';if(!f)return;
       input.value='';reset();const token=seq,version=readToken;
       try{
         const raw=await sampleText(f);
         if(token!==seq||version!==readToken||!input.isConnected||page7!=='market'||location.pathname==='/bot')return;
         input.value=raw;reset();origin.textContent='文件报文'
       }catch(e){if(token===seq&&version===readToken&&input.isConnected)output.replaceChildren(make('p',e.message,'pm-error'))}
     };
     const run=efBtn('核对报文',async()=>{
        invalidate();const token=seq,k=kind,sample=input.value.trim();
        const source=origin.textContent.startsWith('文件报文')?'文件报文':origin.textContent;
        origin.textContent=source;
        if(new TextEncoder().encode(sample).length>8192){output.append(make('p','文本超过 8 KiB，请只粘贴一条报文。','pm-error'));return}
        const req=new AbortController();reportStop=req;run.disabled=true;
        const current=()=>!req.signal.aborted&&token===seq&&selected===r.code&&page7==='market'&&form.isConnected;
        output.append(small('正在本机核对…'));
        try{
           const v=await request('project/market-read',{kind:k,sample},6000,req.signal);
           if(!current())return;
           if(v.standard!==r.code||!Array.isArray(v.fields)||!v.fields.length)throw Error('返回的标准版本不匹配，请刷新后重试。');
           const fields=box('fields');
           for(const [name,value,note] of v.fields)fields.append(box('reading',text(name),make('strong',value),small(note)));
           const save=link('导出结果',()=>{if(current())efSave('协议核对-'+k+'.json',{source,mode:'offline',...v})});
           output.replaceChildren(box('line',make('strong',v.anomaly?'已解析 · 请注意异常状态':'已解析 · '+v.section,v.anomaly?'pm-error':'pm-success'),save),fields,small(v.note))
        }catch(e){if(current())output.replaceChildren(make('p','未通过核对。'+e.message,'pm-error'))}
        finally{if(current())run.disabled=false}
     },'primary','check');
     form.replaceChildren(make('p',info.hint),input,sourceFile,box('line',box('buttons',origin,restore,importSample),run),output,small('仅在本机核对，不会发送到模型。切换结果会清空自填报文。'))
   }
   mount();return container
 }
 function mount(){
   list=box('list');list.setAttribute('role','group');list.setAttribute('aria-label','协议结果');
   summary=box('summary');summary.setAttribute('role','status');footer=box('pages');
   detail=make('article',null,'pm-detail ob-surface');detail.id='pmDetails';detail.tabIndex=-1;detail.setAttribute('aria-label','协议详情');
   detail.onkeydown=e=>{if(e.key==='Escape'&&mobile()){e.preventDefault();backList()}};
   layout=box('layout',box('choices ob-surface',summary,list,footer),detail);
   root().replaceChildren(...searchControls(),layout);render()
 }
 async function open(){
   if(rows.length){mount();return}
   const token=++turn;
   loading?.abort();const controller=new AbortController();loading=controller;
   root().replaceChildren(make('h1','协议市场'),make('p','正在读取本机协议目录…'));
   const current=()=>token===turn&&page7==='market'&&!controller.signal.aborted;
   try{
      const res=await fetch('/market-index.json',{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]),cache:'no-store'});
      if(!res.ok)throw Error();
      const received=await res.json();if(!current())return;
      const entries=model.index(received);
      data=received;rows=entries;byCode=new Map(rows.map(r=>[r.code,r]));
      mount()
   }catch(e){
      if(current()){
        data=null;rows=[];
        root().replaceChildren(make('h1','协议市场'),box('empty-state ob-surface',make('p','本机协议目录暂时不可用，请确认工作台与服务版本一致。'),action('重新加载',open)))
      }
   }finally{if(token===turn)loading=null}
 }
 return {open,leave,clearLaunch(){launch=null},consumeLaunch(){const next=launch;launch=null;return next},
    fromMarket:file=>fileSet.has(file),back:()=>efLink('返回协议市场',()=>go('market'))}
})();
