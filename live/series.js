// Use one query surface from diagnostics, the point list, alarms and the twin.
function efSeries(r,index=0){obOpenTrend(r.channel,index)}

// PI recorded values are external evidence. Compare by the original timestamp,
// never by a nearest-neighbor guess, sample index or interpolated timestamp.
function efPiHistory(r,index=0){
 const pts=efPick(r).points,result=efEl('quick');
 const local=n=>{const t=new Date(n);return new Date(n-t.getTimezoneOffset()*60000).toISOString().slice(0,19)};
 const start=efInput(local(Date.now()-300000),'','datetime-local');
 const end=efInput(local(Date.now()),'','datetime-local');start.step=end.step=1;
 const choose=efSelect(pts.map((pt,i)=>[i,pt.name+' · '+pt.id]),index,clear,'PI 测点');
 let version=0;
 function clear(){version++;result.replaceChildren()}
 start.onchange=end.onchange=clear;
 const run=efBtn('确认只读查询',async()=>{
    const point=pts[+choose.value],from=Date.parse(start.value),to=Date.parse(end.value),seq=++version;
    if(!Number.isFinite(from+to)||to<=from||to-from>86400000){result.replaceChildren(efNote('请选择不超过 24 小时的时段。'));return}
    run.disabled=true;result.replaceChildren(efText('正在按 WebId 请求 PI 原始历史…'));
    try{
      const common={channel:r.channel,fingerprint:r.fingerprint};
      const remote=await request('project/pi-history',{...common,...efSigned(),tag_id:point.id,from,to},12000);
      if(seq!==version||!result.isConnected)return;
      result.replaceChildren(efKV('PI 测点',remote.path||remote.name||point.key));
      const found=new Map(),seen=new Map();
      const issues=[];
      for(const row of remote.rows)seen.set(row.source_ms,(seen.get(row.source_ms)||0)+1);
      if(remote.may_be_truncated)issues.push('PI 返回达到上限或还有后续页面，请缩短时段。');
      let page=null;
      if(efData.storage?.enabled){
        try{
           for(let i=0;i<4;i++){
             const bounds=page?{before:page.before,floor:page.floor,watermark:page.watermark}:{};
             const data=await request('project/series',{...common,...bounds,tag:point.id,since:from,until:to+1,take:1000},20000);
             if(seq!==version||!result.isConnected)return;
             for(const row of data.rows)if(row.profile===r.fingerprint&&row.source_ms&&row.quality==='good'){
               const values=found.get(row.source_ms)||new Set();values.add(row.value);found.set(row.source_ms,values)
             }
             page=data;if(!page.more)break
           }
           if(page.more||page.aged_out||page.missed||page.rejected)issues.push('本机归档仅比对已读取的部分。')
        }catch(e){issues.push('本机归档读取中断。'+e.message)}
      }else issues.push('此实例未开启本机归档。');
      if(seq!==version||!result.isConnected)return;
      let same=0,diff=0;
      const rows=remote.rows.map(x=>{
         const set=found.get(x.source_ms);
         let label='无对应样本',status='';
         if(x.quality!=='good')label=efQuality[x.quality]||x.quality;
         else if(seen.get(x.source_ms)>1||set?.size>1)label='同毫秒多值';
         else if(set?.size===1){
            if(set.has(x.value)){same++;label='一致';status='online'}else{diff++;label='有差异';status='offline'}
         }
         return [efDate(x.source_ms,true),efNum(x.value)+' '+x.unit,set?.size===1?efNum([...set][0])+' '+point.unit:'—',efBadge(label,status)]
      });
      result.append(efNote('PI 共 '+rows.length+' 条，数值一致 '+same+' 条，有差异 '+diff+' 条，未比对 '+(rows.length-same-diff)+' 条。只核对当前配置、源时间同毫秒、质量有效的读数。采集快照与 PI 存档的记录频率可能不同。','neutral'));
      for(const issue of issues)result.append(efNote(issue));
      const grid=efEl('quick');
      function show(i){
         const nav=efEl('toolbar');
         if(i>0)nav.append(efBtn('上一页',()=>show(i-1)));
         if((i+1)*25<rows.length)nav.append(efBtn('下一页',()=>show(i+1)));
         nav.append(efText('第 '+(i+1)+' / '+Math.ceil(rows.length/25)+' 页'));
         grid.replaceChildren(efTable(['源时间','PI 原始历史','本机快照','结果'],rows.slice(i*25,i*25+25)),nav)
      }
      if(rows.length){show(0);result.append(grid)}
    }catch(e){if(seq===version)result.replaceChildren(efNote(e.message))}
    finally{run.disabled=false}
 },'primary','search');
 efDialog('比对 PI 原始历史',efNote(r.endpoint+' · 每次 1 个已授权 WebId，最多 24 小时、1,000 条。不会将 PI 历史补写到本机。','neutral'),
    efEl('formgrid',efFormItem('测点',choose),efFormItem('起始时间',start),efFormItem('结束时间',end)),efEl('toolbar',run),result)
}
