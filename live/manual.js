// Manual table review lives entirely in the local Edge application.
function efExtraction(mode){return ({'local-model':'本机模型辅助',rules:'规则识别',manual:'手工对应'})[mode]||'待核对'}
function efManual(func){
 const example=['ID|Description|Register No.|Format|字序|单位|Multiplier|用途|原始字节|样例读数|允许偏差',
 'oil|油压|40201|UINT16|AB|MPa|0.01|模拟量|04D2|12.34|0.001',
 'flow|流量|40204|FLOAT32|CDAB|L/min|1|模拟量|00004130|11|0'].join('\n');
 const source=efInput('','如 压力表说明书 V2，第 8 页');
 const method=efSelect([['rules','本机规则'],['model','本机大模型 + 规则']],model6?'model':'rules',()=>{},'提取方式');
 const base=efSelect([['','请选择地址基准'],['offset','从 0 起的偏移'],['one','从 1 起的序号'],['reference','五位参考地址 · 40001 等']],'',()=>{},'地址基准');
 const wrap=efEl('quick'),text=efTextArea('粘贴手册中的一张寄存器表，包括第一行列名');
 const output=efEl('quick'),notice=make('small','一次处理一个站号与功能码。支持制表符、逗号、空格和竖线分隔。');
 const names={id:'测点 ID',name:'名称',address:'寄存器',offset:'零基偏移',type:'类型',order:'字序',unit:'单位',scale:'倍率',bias:'偏置',semantic:'用途',min:'下限',max:'上限',raw:'原始字节',expected:'示例读数',tolerance:'偏差',ignore:'忽略此列'};
 let editors=[],reviewed=null,stamp='',pending=false;
 const getInput=()=>({document:source.value.trim(),manual:text.value,addressing:base.value,function:+func.value,model:method.value==='model'});
 const invalidate=()=>{stamp='';reviewed=null;editors=[];output.replaceChildren()};
 for(const el of [source,text,base,method,func])el.addEventListener('input',invalidate);
 function fill(){
    invalidate();source.value='本机压力表 V1 · 第 8 页';base.value='reference';func.value='3';
    text.value=method.value==='model'?example:example.replace('Description','名称').replace('Register No.','地址').replace('Format','类型').replace('Multiplier','倍率')
 }
 const run=efValidateButton(()=>extract(),'生成测点草案');
 async function extract(columns){
   if(pending)return;
   const body=getInput(),sig=JSON.stringify(body);
   if(!body.manual.trim()||!body.document)throw Error('请填写手册来源并粘贴寄存器表');
   pending=true;invalidate();
   output.append(efNote(body.model&&!columns?'本机模型正在识别表头。仅向本机推理进程提供列名和首行。':'正在核对地址、类型和样本…','neutral'));
   let proposal;
   try{proposal=await request('project/propose',{...body,columns},145000)}
   catch(e){invalidate();throw e}
   finally{pending=false}
   if(sig!==JSON.stringify(getInput())){invalidate();return}
   stamp=sig;
   const issues=proposal.rows.filter(r=>r.issues.length).length;
   const summary=efNote(efExtraction(proposal.method)+' · '+proposal.rows.length+' 行。'+(issues?issues+' 行有未决项，请修改再校验。':'地址和已提供样本通过初检，请逐行核对。')+(proposal.suggested.length?' 其中 '+proposal.suggested.length+' 列由本机模型建议。':''),issues?'warn':'ok');
   const mapping=make('details',null,'ef-manual-map');
   mapping.open=!!issues||!!proposal.suggested.length;
   const adjust=efEl('formgrid');
   const selectors=proposal.labels.map((label,i)=>{
     const select=efSelect(proposal.choices.map(k=>[k,names[k]]),proposal.columns[i],()=>{
       stamp='';if(reviewed){reviewed.checked=false;reviewed.disabled=true}
     },label+' 对应的字段');
     adjust.append(efFormItem((i+1)+' · '+label,select,proposal.suggested.includes(i)?'本机模型建议':''));
     return select
   });
   mapping.append(make('summary','核对原表列名与字段'),adjust,efValidateButton(()=>extract(selectors.map(s=>s.value)),'按当前列对应重新生成'));
   const rows=efEl('manual-rows');
   reviewed=efInput('','','checkbox');
   const sign=make('label',null,'ef-check');sign.append(reviewed,efText('我已对照原手册核实地址、用途、单位、量程和换算。草案仍需通过工程校验。'));
   const reset=()=>{reviewed.checked=false};
   for(const [index,r] of proposal.rows.entries()){
      const p=r.point,d=make('details',null,'ef-manual-row'),fields=efEl('formgrid'),edits={};
      d.open=!!r.issues.length||index===0;
      const summary=make('summary');
      summary.append(make('strong','第 '+r.line+' 行　'+(p.name||'待补名称')),efText('地址 '+(r.address||'?')+' → 偏移 '+(p.offset??'待确认')),efBadge(r.issues.length?'待补充':r.decoded==null?'待复核':'样本 '+efNum(r.decoded)+' '+p.unit,r.issues.length?'partial':'online'));
      d.append(summary,make('pre',p.origin.excerpt));
      if(r.issues.length)d.append(efNote('初检提示　'+r.issues.join('、')+'。修正后请重新校验。'));
      for(const k of ['id','name','offset','type','order','unit','scale','bias','semantic','min','max']){
        if(k==='order'&&body.function<3)continue;
        const options=k==='type'?['u16','i16','u32','i32','f32','bool']:k==='order'?['AB','BA','ABCD','CDAB','BADC','DCBA']:k==='semantic'?['gauge','state','counter']:null;
        const numeric=['offset','scale','bias','min','max'].includes(k);
        const title=names[k]+' · 第 '+r.line+' 行';
        const el=options?efSelect([['','待确认'],...options.map(key=>[key,({gauge:'连续量',counter:'累计计数器',state:'状态'})[key]||key])],p[k]||'',reset,title):efInput(p[k],['min','max'].includes(k)?'未指定':k==='bias'?'默认 0':'待确认',numeric?'number':'text');
        el.setAttribute('aria-label',title);el.addEventListener('input',reset);
        fields.append(efFormItem(names[k],el));
        edits[k]=()=>el.value===''?undefined:numeric?+el.value:el.value.trim();
      }
      d.append(fields);
      if(p.origin.example){
        const ex=p.origin.example;
        d.append(efNote('样本字节 '+(ex.raw||'未给出')+'　参照 '+(ex.expected??'未给出')+' ± '+(ex.tolerance??'未给出')+'。有误时请更正原表，校验会用实际采集解码器复算。','neutral'))
      }
      const entry=()=>{
        const next={...p,origin:{...p.origin,corrected:[],reviewed:true}};
        for(const [k,get]of Object.entries(edits)){
          const val=get();
          if(val==null&&!['min','max','bias'].includes(k))throw Error('手册第 '+r.line+' 行，请补充'+names[k]);
          if(val!==p[k])next.origin.corrected.push(k);
          if(val===undefined)delete next[k];else next[k]=val
        }
        return next
      };
      editors.push(entry);
      d.append(efLink('从草案移除此行',()=>{d.remove();editors=editors.filter(fn=>fn!==entry);reset()}));
      rows.append(d)
   }
   output.replaceChildren(summary,mapping,rows,sign)
 }
 wrap.append(efEl('subhead',make('b','Modbus 手册提取'),efLink('填入手册示例',fill)),
   efEl('formgrid',efFormItem('手册名称与页码',source),efFormItem('地址基准',base),efFormItem('提取方式',method)),
   notice,text,efEl('buttons',run),output);
 if(!model6)wrap.insertBefore(efNote('未发现离线模型包。规则识别、手工对应和样本复算均可使用。','neutral'),notice);
 return {wrap,points(){
    if(!base.value)throw Error('请确认地址基准后重新生成草案。不会根据 40001 自动猜测。');
    if(!stamp||stamp!==JSON.stringify(getInput()))throw Error('请先生成或重新生成草案，再核对字段');
    if(!reviewed?.checked)throw Error('请对照原文核实各行后勾选确认');
    return editors.map(get=>get())
 }}
}
