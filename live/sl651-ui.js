
// The serialized Rust profile is a download. Never compile user input inside Edge.
function obHydroPanel(ctx) {
 const {item,host,valid,call}=ctx;
 const heading=efEl('protocol-key',make('h2','水文遥测'),efBadge('SL/T 651-2014'),efText('上行单包 · 本机验证'));
 const state=efEl('protocol-status');
 const body=efEl('protocol-results');
 const tools=efEl('protocol-ops');
 const status=(s,kind='neutral')=>state.replaceChildren(obProtocolStatus(s,kind));
 const base={protocol:'sl651',frames:item.frames,extensions:item.extensions,layout:item.layout};
 const more=make('details',null,'ob-details');
 const raw=efTextArea(item.layout?'粘贴一条符合说明表的上行报文及参照读数':'粘贴同一测站的新报文，可在下一行填写独立参照读数','');
 raw.autocomplete='off';
 const sample=efText('示例格式：第一行粘贴一条完整上行 HEX 报文。换行填写“水位：1.234 m”，其他测点每行一项。只在本机核对，不会修改首帧规则。');
 let seq=0,report=null,selected=0;
 const test=efBtn(item.layout?'按说明表核对':'核对验收帧',()=>run(false),'primary','check');
 const clear=efLink('清除补充报文',()=>{raw.value='';selected=0;run(false)});
 const again=efBtn('重新生成',()=>run(false),'','reload');
 const loop=efBtn('本机 TCP 试读',()=>run(true),'primary','run');
 const exportCode=efBtn('下载 Rust 解码器',()=>{
    if(report?.driver)efSave('sl651_decoder.rs',report.driver,'text/plain;charset=utf-8')
 },'','download');
 const exportReport=efBtn('导出调试记录',()=>{
    if(!report)return;
    const {driver,...details}=report;
    obProtocolExport(ctx,{...details,ignored_downlinks:item.ignored,includes_extra:!!raw.value.trim()});
 },'','download');
 more.append(make('summary',item.layout?'补充完整的上行报文':'用另一条报文验收'),sample,raw,efEl('buttons',test,clear));
 const scope=efText('仅限样本中的站号、报种和要素组合。导出文件保留测站与样本读数，口令字节已清零。未部署到设备工程。');
 const actions=efEl('hydro-actions',tools,scope);
 tools.append(loop,exportCode,exportReport,again);
 host.append(heading,state,body,actions,more);
 const reset=()=>{
    report=null;body.replaceChildren();seq++;
    loop.disabled=exportCode.disabled=exportReport.disabled=true;
    test.disabled=again.disabled=false
 };
 raw.addEventListener('input',()=>{reset();status('补充报文已修改，请重新核对。','warn')});
 const verdict={matched:'与参照一致',unchecked:'无参照',mismatch:'与参照不符',unknown:'缺少定义',missing:'缺测'};
 const kind={matched:'ok',unchecked:'',mismatch:'warn',unknown:'warn',missing:'warn'};
 function paint(v){
    if(v.layout){
       const spec=v.layout;
       const draft=efEl('protocol-results',efEl('protocol-key',make('b','说明表 · '+spec.function+'H'),
          efText('测站类型 '+spec.class+'H'),efText('原文第 '+spec.line+' 行'),efText('仅作为字段约束')));
       if(spec.issues.length)draft.append(efNote(spec.issues.join('，')+'。表中示意数据不作为读数。'));
       if(item.unfinished)draft.append(efText('另有 '+item.unfinished+' 段不完整或不适用的表格，未参与生成。'));
       if(v.documentOnly){
          status('已提取 '+spec.fields.length+' 个要素定义。请补充同类测站的完整上行报文，再生成解码器。','warn');
          draft.append(efTable(['测点','标识','字节数','小数位','单位'],spec.fields.map(f=>[f.name,f.code+' '+f.def,String(f.bytes),String(f.decimals??'—'),f.unit||'待确认'])));
          body.append(draft);
          more.open=true;
          return
       }
       draft.append(efText('补充报文的功能码、测站类型、要素及精度符合说明表。数据与站号取自补充报文。'));
       body.append(draft)
    }
    const {rows,counts}=v;
    const fields=rows[0].fields;
    const ok=v.matched, total=fields.length*rows.length;
    const checked=counts.matched||0;
    const label=ok?checked+' 项读数与文件参照一致':checked+' / '+total+' 项已有匹配参照';
    const trial=v.loopback?'　·　TCP 双帧试读通过':'';
    if(v.blocked){
        const problem=[['unknown','项缺少定义'],['missing','项缺测'],['mismatch','项与参照不符']].filter(([k])=>counts[k]).map(([k,l])=>counts[k]+' '+l).join('，');
        status(problem+'。请核对下表，暂不导出解码器。','warn');
    }else{
        status((ok?'已生成解码器':'已生成解码草案')+'　·　'+label+(v.holdouts?'　·　'+v.holdouts+' 帧留出验收':'')+trial,ok?'ok':'neutral')
    }
    if(selected>=rows.length)selected=0;
    if(v.blocked)selected=rows.findIndex(r=>r.fields.some(f=>kind[f.verdict]==='warn'));
    const intro=efEl('protocol-key',make('b','测站 '+v.station),efText(v.kind+' '+v.function+'H'),efText(rows.length+' 帧'),efText(fields.length+' 个要素'),efText('CRC 全部通过'));
    const target=efEl('protocol-results');
    const caption=(r,i)=>(r.holdout?'验收':'样本')+' '+(i+1)+' · '+r.observed+' · 流水号 '+r.sequence;
    const show=()=>{
        const row=rows[selected],list=row.fields;
        const evidence=make('details',null,'ob-details');
        const decoded=list.filter(f=>f.value!=null);
        const cards=efEl('hydro-metrics',...decoded.slice(0,4).map(f=>{
           const label=efText(f.name);
           return efEl('hydro-metric '+(f.verdict==='mismatch'?'alarm':''),label,
               efEl('hydro-reading',make('strong',f.value),efText(f.unit==='HEX'?'状态字':f.unit)))
        }));
        const elements=efTable(['测点','标识','解析读数','文件参照','核对结果'],list.map(f=>[
           f.name+(f.custom?' · 厂家定义':''),make('code',f.code+' '+f.def),
           f.value==null?'—':f.value+' '+f.unit,f.reference==null?'—':f.reference+' '+f.unit,
           efBadge(verdict[f.verdict],kind[f.verdict])
        ]));
        evidence.append(make('summary','解码依据与异常检查 · '+v.checks.length+' 项已拦截'),
           efText('原文第 '+row.line+' 行　·　整帧 '+row.bytes+' 字节　·　正文 '+row.body+' 字节　·　CRC '+row.crc+'　·　发报 '+row.sent+'　·　分类 '+v.class+'H'),
           efTable(['标识','数据偏移（从 0 开始）','字节数','编码','小数位'],list.map(f=>[f.code,f.offset,f.bytes,f.encoding==='unknown'?'待确认':f.encoding,f.decimals??'—'])),
           efTable(['注入异常','拒绝原因'],v.checks.map(c=>[c.name,c.reason])));
        if(v.center===0)evidence.append(efNote('样本中心地址为 00，按厂家报文兼容解析。现场请核对中心地址配置。'));
        if(item.ignored)evidence.append(efText('另有 '+item.ignored+' 条明确标记的下行应答，未发送或用于生成。'));
        if(decoded.length)target.replaceChildren(cards,elements,evidence);
        else target.replaceChildren(elements,evidence);
    };
    if(rows.length>1){
       const pick=efSelect(rows.map((r,i)=>[String(i),caption(r,i)]),String(selected),()=>{selected=+pick.value;show()},'查看报文');
       intro.append(pick)
    }else intro.append(efText('观测 '+rows[0].observed));
    body.append(intro,target);show();
    if(counts.unknown)body.append(efNote('未知标识不会推算读数。请核对厂家手册。C0–EF 或 7A 的 BCD 扩展可按“扩展定义：C9,11,设备温度,℃,BCD”补充，勿套用示例。'));
    if(!v.blocked&&!ok)body.append(efText('报文校验通过只能说明传输校验一致。请在报文下一行补充仪表读数和单位，再核对数值。'));
    if(!v.blocked&&v.holdouts===0)body.append(efText(item.layout?'本次只有一条补充样本，尚无独立验收帧。':'尚无独立验收帧。可以在下方粘贴另一组工况的报文。'));
    loop.disabled=exportCode.disabled=v.blocked;
    exportReport.disabled=false
 }
 async function run(trial){
   if(!valid())return;
   reset();const id=seq,fresh=()=>valid()&&id===seq;
   test.disabled=again.disabled=true;
   status(trial?'正在本机回放两帧，核对边界与读数…':'正在解析报文并比对读数…');
   try{
     let params=base;
     if(raw.value.trim()){
       const rules=item.extensions.map(e=>['扩展定义：'+e.code,e.def,e.name,e.unit,e.encoding].join(',')+'\n').join('');
       const extra=obProtocolFiles.inspect('协议：SL/T 651-2014\n'+rules+raw.value.trim(),'补充验收.txt','txt')[0];
       if(extra?.kind!=='sl651'||extra.frames.length!==1||extra.extensions.length!==item.extensions.length||extra.ignored)throw Error('补充区只接受同一测站的一帧数据，不能更改要素定义。');
       params={...base,frames:base.frames.concat({...extra.frames[0],line:1,holdout:!item.layout})};
       selected=params.frames.length-1
     }
     const data=await call('project/protocol-test',{...params,trial},18000);
     if(!fresh())return;
     paint(data);report=data
   }catch(e){if(fresh())status('未通过。'+e.message,'warn')}
   finally{if(fresh())test.disabled=again.disabled=false}
 }
 run(false)
}
