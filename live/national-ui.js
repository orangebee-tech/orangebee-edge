// Local equipment traces. Never send a site request or execute the exported code.
const obStandardNames=[
 ['gb-level-rtu','液位传感器 · RTU','厂家示例及合成验收'],
 ['gb-contact-rtu','双路开关 · RTU','厂家示例及合成验收'],
 ['gb-transmitter-rtu','模拟量变送器 · RTU','两条厂家示例'],
 ['gb-pump-tcp','泵站采集柜 · TCP','全组合成'],
 ['gb-meter-variable','水表流量 · M-Bus','公开示例及合成验收'],
 ['gb-meter-fixed','水表双计数 · M-Bus','公开示例及合成验收'],
 ['gb-remote-count','远动累计量 · 101','厂家示例及合成验收'],
 ['gb-remote-station','远动测控站 · 101','全组合成'],
 ['sl651-m21f','雨量水位计 · M21F','公开示例脱敏及合成验收'],
 ['gb-remote-bad','校验异常 · 101','公开原帧校验不符']
];
function obStandardPicker(){
 const pick=efSelect([['','国标与水利设备示例'],...obStandardNames],'',key=>{
   if(!key)return;
   const [,label,origin]=obStandardNames.find(([id])=>id===key);
   pick.value='';
   obProtocolOpen(new File([obStandardExamples[key]],label+'（'+origin+'）.txt',{type:'text/plain'}))
 },'国标与水利设备示例');
 pick.className='ob-national-picker';
 return pick
}
function obNationalPanel(ctx){
 const {item,host,valid,call}=ctx;
 const ft=item.protocol==='gb-ft12',meter=item.protocol==='gb-mbus',uplink=ft||meter;
 const heading=efEl('protocol-key');
 const results=efEl('protocol-results'),state=efEl('protocol-status'),tools=efEl('protocol-ops');
 const status=(msg,kind='neutral')=>state.replaceChildren(obProtocolStatus(msg,kind));
 const more=make('details',null,'ob-details');
 const raw=efTextArea(uplink?'上行报文：完整 HEX 数据帧\n参照：逐项填写读数':'请求：完整 HEX 请求\n响应：完整 HEX 响应\n参照：逐项填写读数','');
 raw.setAttribute('aria-label','补充验收报文');
 raw.autocomplete='off';raw.spellcheck=false;
 let seq=0,report=null,widths=item.widths,selected='sample';
 const rerun=efBtn('重新生成',()=>run(false),'','reload');
 const test=efBtn('核对新报文',()=>{selected='holdout';return run(false)},'primary','check');
 const clear=efLink('清除补充报文',()=>{raw.value='';selected='sample';return run(false)});
 const replay=efBtn('本机回放',()=>run(true),'primary','run');
 const save=efBtn('下载 Rust 解码器',()=>{
   if(report?.driver)efSave((meter?'mbus_water':ft?'ft12_101':report.family.endsWith('TCP')?'modbus_tcp':'modbus_rtu')+'_decoder.rs',report.driver,'text/plain;charset=utf-8')
 },'','download');
 const exportReport=efBtn('导出调试记录',()=>{
    if(!report)return;
    const {driver,scope,...data}=report;
    obProtocolExport(ctx,{...data,read_scope:scope,includes_extra:!!raw.value.trim(),widths_confirmed:!!widths&&!item.widths})
 },'','download');
 more.append(make('summary','用另一组报文验收'),efText((uplink?'每条上行报文占一行。':'先粘贴请求，换行粘贴对应的响应。')+' 在下一行用“参照：”填写读数。多项按'+(meter?'记录顺序':'地址递增')+'填写，用逗号分隔。新报文只用于验收。'),raw,efEl('buttons',test,clear));
 tools.append(replay,save,exportReport,rerun);
 const note=efText();
 const actions=efEl('hydro-actions',tools,note);
 const next=efEl('protocol-results');
 host.append(heading,state,results,actions,more,next);
 function reset(){
    seq++;report=null;results.replaceChildren();next.replaceChildren();
    heading.replaceChildren(make('h2',meter?'有线水表 M-Bus':ft?'远动 101':'Modbus 只读报文'),efBadge('本机验证'));
    actions.hidden=false;more.hidden=false;
    note.textContent='只验证文件内的报文。未连接设备，未保存到工程。';
    replay.disabled=save.disabled=exportReport.disabled=true;
    rerun.disabled=test.disabled=false
 }
 raw.addEventListener('input',()=>{reset();status('补充内容已修改，请重新核对。','warn')});
 function chooseWidths(v){
    actions.hidden=true;more.hidden=true;
    status('请先核对地址宽度。首帧有 '+v.candidates.length+' 种可能的组合，确认后再显示读数。','warn');
    const options=v.candidates.map(t=>[t.join(','),'链路 '+t[0]+'　原因 '+t[1]+'　公共地址 '+t[2]+'　对象 '+t[3]]);
    const pick=efSelect([['','按设备手册选择'],...options],'',key=>{ok.disabled=!key},'101 地址宽度');
    const ok=efBtn('确认宽度并核对',()=>{if(!pick.value)return;widths=pick.value.split(',').map(Number);return run(false)},'primary','check');
    ok.disabled=true;
    results.append(efText('依次为链路地址、传送原因、公共地址、信息对象地址占用的字节数。也可在下方原文中补充“地址宽度：”及四个数字再识别。'),efEl('protocol-key national-widths',pick,ok))
 }
 const verdict={matched:'一致',unchecked:'无参照',mismatch:'数值不符',unit:'单位不符'};
 const tone={matched:'ok',unchecked:'',mismatch:'warn',unit:'warn'};
 const fmt=x=>x.value+(x.unit?' '+x.unit:'');
 function paint(v){
   if(v.needsWidths){chooseWidths(v);return}
   const {rows,blocked,matched,holdouts}=v;
   const prefix=meter?'表号 '+v.meter+'　主地址 '+v.station:ft?'链路 '+v.station+'　公共地址 '+v.common:'站号 '+v.station;
   const init=rows.length-holdouts;
   heading.replaceChildren(make('h2',v.family),efBadge(prefix),efText(v.version));
   const checked=v.total-v.unchecked-v.mismatch;
   const summary=checked+' / '+v.total+' 项读数与参照一致';
   if(blocked){
      const problem=rows.find(r=>r.fields.some(f=>tone[f.verdict]==='warn'));
      selected=problem?.holdout?'holdout':'sample';
      status(v.mismatch+' 项读数或单位不符，请核对下表。已暂停回放和解码器下载。','warn')
   }else{
      status((matched?'已生成解码器':'已生成草案')+'　·　'+summary+(v.loopback?'　·　本机双帧回放通过':''),matched?'ok':'neutral')
   }
   const intro=efEl('protocol-key',make('b',v.groups+' 组测点'),efText(init+' 组样本　·　'+holdouts+' 组验收'),efText(v.faults+' 次异常检查通过'));
   const panel=efEl('protocol-results');
   if(!holdouts)selected='sample';
   function show(){
      const list=rows.filter(r=>r.holdout===(selected==='holdout'));
      const data=list.flatMap(r=>r.fields.map(f=>({r,f})));
      const highlight=data.slice().sort((a,b)=>rank(b)-rank(a)).slice(0,4);
      function rank({f,r}){return (tone[f.verdict]==='warn'?10:0)+(r.explicit?3:0)+(!['Bit','Dpi'].includes(f.format)?1:0)}
      const cards=efEl('hydro-metrics',...highlight.map(({f})=>
        efEl('hydro-metric '+(tone[f.verdict]==='warn'?'alarm':''),efText(f.name),efEl('hydro-reading',make('strong',f.value),efText(f.unit)))));
      const table=efTable(['测点',meter?'记录号':'地址','解析读数','参照读数','结果','原文行'],data.map(({r,f})=>[
        f.name,make('code',String(f.address)),fmt(f),f.reference==null?'—':f.reference+(f.referenceUnit?' '+f.referenceUnit:''),
        efBadge(verdict[f.verdict],tone[f.verdict]),String(r.responseLine)
      ]));
      const detail=make('details',null,'ob-details');
      detail.append(make('summary','查看报文、字段定义与异常检查'),
        efText(meter?'按表内记录顺序核对，验收报文不参与生成。历史示值和最大流量不作为当前用量。':(v.widths?'地址宽度 '+v.widths.join(' / ')+' 字节。':ft?'信息对象地址使用十进制。':'地址使用报文的零基偏移。')+' 按地址递增核对。验收帧不参与生成代码。'),
        efTable(['原文行','类型',meter?'首条记录':'起始地址','数量','响应字节',meter?'访问号':ft?'传送原因':'事务号'],list.map(r=>[
           String(r.line),r.kind+'（'+(meter?r.function.toString(16)+'H':String(r.function).padStart(2,'0'))+'）',String(r.start),String(r.count),String(r.bytes),String((meter?r.fields[0].sequence:ft?r.cause:r.transaction)??'—')
        ])),
        efTable(['测点','类型','小数位','定义来源',meter?'访问号':'累计序号'],data.map(({r,f})=>[
           f.name,({MeterBcd:'小端 BCD',MeterInt:'小端整数'})[f.format]||f.format,String(f.decimals),meter?'表内编码':r.explicit?'文件定义':'协议原值',String(f.sequence??'—')
        ])),efText('每组报文均注入以下异常。表内为首组拦截原因。'),
        efTable(['异常','拦截原因'],v.checks.map(c=>[c.name,c.reason])));
      panel.replaceChildren(cards,table,detail)
   }
   if(holdouts)intro.append(efSelect([['sample','查看样本读数'],['holdout','查看验收读数']],selected,k=>{selected=k;show()},'查看样本或验收读数'));
   results.append(intro,panel);show();
   const ranges=rows.filter(r=>!r.holdout).flatMap(r=>r.fields.filter(f=>f.rawRange).map(f=>f.name+' 有效原码 '+f.rawRange.join('–')));
   if(ranges.length)results.append(efText([...new Set(ranges)].join('，')+'。超出范围时停止输出该报文，工程采集时标记为超量程。'));
   if(meter)results.append(efText('当前示值和历史示值来自不同记录。存储的最大流量不代表当前流量。'));
   else if(rows.some(r=>!r.explicit))results.append(efText('未定义的测点显示协议原值。触点的 0、1 和累计计数需要结合设备手册解释。'));
   if(!ft&&!meter&&v.family.endsWith('RTU'))results.append(efText('RTU 响应不携带起始地址。请按实际收发顺序配对，避免把同站同长度的响应关联到其他测点。'));
   if(!blocked&&v.unchecked)results.append(efNote(v.unchecked+' 项没有参照。可在原文对应响应或上行帧后另起一行，填写“参照：”及读数和单位。'));
   if(!blocked&&!holdouts)results.append(efText('尚无独立验收报文。可在下方粘贴另一种工况。'));
   save.lastChild.textContent=matched?'下载 Rust 解码器':'下载 Rust 草案';
   note.textContent=v.scope+' 回放仅在本机模拟连续字节流。导出的源码含样本和地址，请妥善保管。';
   save.disabled=replay.disabled=blocked;exportReport.disabled=false;
   report=v;
   if(v.collectionNote)next.append(efNote(v.collectionNote));
   if(v.collection?.length){
      const token=seq;
      const checked=()=>valid()&&seq===token&&report===v;
      const build=()=>v.collection.map(g=>({...g,points:g.points.map(p=>({...p,origin:{...p.origin,document:ctx.source,reviewed:true}}))}));
      const local={...ctx,offlineOnly:true,item:{...ctx.item,meta:{name:ctx.fileName.split(/[·（.]/)[0].trim().slice(0,32)||'Modbus'}}};
      const group=obProtocolConnect(local,v.family.endsWith('TCP')?'modbus-tcp':'modbus-rtu',1000,build,checked,' 工程将保留每组首条样本及文件名。');
      group.firstChild.textContent='生成设备工程';
      const count=v.collection.reduce((n,g)=>n+g.points.length,0);
      group.firstChild.after(efText('现有采集器已逐组复算并核对请求。共 '+v.collection.length+' 组、'+count+' 个测点。可预览并单独导出工程。'));
      const mapping=make('details',null,'ob-details');
      mapping.append(make('summary','查看采集点表 · '+count+' 项'),efTable(['功能码','地址','测点','数据类型','字序','倍率','单位'],
         v.collection.flatMap(g=>g.points.map(p=>[String(g.function).padStart(2,'0'),String(p.offset),p.name,p.type,p.type==='bool'?'按位':p.order,String(p.scale),p.unit]))));
      group.firstChild.nextSibling.after(mapping);
      next.append(group);
      const link=efLink('预览点表',()=>{mapping.open=true;group.scrollIntoView({block:'start',behavior:'instant'});mapping.firstChild.focus({preventScroll:true})});
      state.querySelector('.ef-protocol-result')?.append(link)
   }
 }
 async function run(trial){
    if(!valid())return;
    reset();const id=seq,fresh=()=>valid()&&id===seq;
    rerun.disabled=test.disabled=true;
    status(trial?'正在本机回放并核对两帧数据…':'正在核对数据与文件参照…');
    try{
       let frames=item.frames;
       if(raw.value.trim()){
          const extra=obProtocolFiles.inspect(raw.value.trim(),'补充验收.txt','txt')[0];
          if(extra?.protocol!==item.protocol||extra.widths||extra.frames.some(f=>f.fields.length))throw Error('请使用相同协议，只补充新报文与参照读数。');
          frames=frames.concat(extra.frames.map(f=>({...f,holdout:true})))
       }
       const result=await call('project/protocol-test',{protocol:item.protocol,transport:item.transport,widths,frames,trial},18000);
       if(fresh())paint(result)
    }catch(e){if(fresh())status('未通过。'+e.message,'warn')}
    finally{if(fresh())rerun.disabled=test.disabled=false}
 }
 run(false)
}
