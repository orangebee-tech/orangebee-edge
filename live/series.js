// A time axis is part of the evidence. Break the line across missing frames,
// clock jumps, application restarts, changes of generation and profile.
function efSeriesChart(rows,since,until){
 const valid=rows.filter(r=>r.quality==='good'&&Number.isFinite(r.value));
 if(!valid.length)return efNote('该版本在所选区间没有有效点。');
 let min=Infinity,max=-Infinity;
 for(const r of valid){min=Math.min(min,r.value);max=Math.max(max,r.value)}
 const ns='http://www.w3.org/2000/svg';
 const svg=document.createElementNS(ns,'svg');
 svg.setAttribute('viewBox','0 0 680 118');svg.setAttribute('class','ef-timeline');svg.setAttribute('preserveAspectRatio','none');
 svg.setAttribute('aria-label','已读取区间内有效读数，最小 '+efNum(min)+'，最大 '+efNum(max));
 function stroke(d,color,width){
    if(!d)return;
    const path=document.createElementNS(ns,'path');
    path.setAttribute('fill','none');path.setAttribute('stroke',color);path.setAttribute('stroke-width',width);
    path.setAttribute('vector-effect','non-scaling-stroke');path.setAttribute('d',d);svg.append(path)
 }
 for(const y of [8,55,102])stroke('M0 '+y+'H680','#d8e2e5',1);
 let path='',bad='',prior=null;
 for(const r of rows){
    const x=(680*(r.time-since)/(until-since)).toFixed(2);
    if(!Number.isFinite(r.value)||r.quality!=='good'){bad+='M'+x+' 108V117';prior=null;continue}
    const contiguous=prior&&r.time>=prior.time&&r.time-prior.time<=2*r.period_ms&&r.runtime&&prior.runtime===r.runtime&&prior.epoch===r.epoch&&prior.seq+1===r.seq;
    const y=(max===min?55:102-94*(r.value-min)/(max-min)).toFixed(2);
    path+=(contiguous?'L':'M')+x+' '+y+(contiguous?'':'h0.45');prior=r
 }
 stroke(path,'#11705f',1.9);stroke(bad,'#ba431f',1.8);
 return svg
}
function efSeries(r,index=0){
 const points=efPick(r).points;
 const datetime=ms=>{const d=new Date(ms);return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,19)};
 const until=efInput('','','datetime-local'),since=efInput('','','datetime-local');
 since.step=until.step=1;
 const data=efEl('quick'),nav=efEl('toolbar');
 const choose=efSelect(points.map((t,i)=>[i,t.name+' · '+t.id]),index,()=>reset(),'选择测点');
 const preset=efSelect([[1,'最近 1 分钟'],[5,'最近 5 分钟'],[60,'最近 1 小时'],[1440,'最近 24 小时'],['custom','自选区间']],5,n=>{
    if(n!=='custom')set(+n);reset()
 },'时间范围');
 function set(n){
    const end=Math.ceil(Date.now()/1000)*1000;since.value=datetime(end-n*60000);until.value=datetime(end)
 }
 set(5);
 let records=[],cursor=null,token=0,busy=false;
 function reset(){
    token++;busy=false;run.disabled=false;records=[];cursor=null;data.replaceChildren(efNote('条件已改变，点击查询读取归档。','neutral'))
 }
 since.onchange=until.onchange=()=>{preset.value='custom';reset()};
 const run=efBtn('查询',()=>query(true),'primary','search');
 const inputs=efEl('formgrid',efFormItem('测点',choose),efFormItem('区间',preset),efFormItem('起始时间',since),efFormItem('结束时间（不含）',until));
 async function query(fresh){
    if(busy)return;
    if(fresh&&preset.value!=='custom')set(+preset.value);
    const start=Date.parse(since.value),end=Date.parse(until.value),tag=points[+choose.value];
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start){efError(Error('请选择有效的起止时间'));return}
    if(fresh){records=[];cursor=null}
    const ticket=++token;busy=true;run.disabled=true;
    try{
      let pages=0;
      do{
        data.replaceChildren(efNote('正在读取本机归档，已取 '+records.length+' 条…','neutral'));
        const payload={channel:r.channel,fingerprint:r.fingerprint,tag:tag.id,since:start,until:end,take:750};
        if(cursor)Object.assign(payload,{watermark:cursor.watermark,before:cursor.before,floor:cursor.floor});
        const row=await request('project/series',payload,20000);
        if(token!==ticket||!data.isConnected)return;
        if(cursor&&row.before>=cursor.before&&row.more)throw Error('游标没有前移，请重新查询');
        cursor=row;records.push(...row.rows);pages++
      }while(cursor.more&&pages<8&&records.length<12000);
      render(start,end,tag)
    }catch(e){if(token===ticket)data.replaceChildren(efNote(e.message))}
    finally{if(token===ticket){busy=false;run.disabled=false}}
 }
 function render(start,end,tag){
   const groups=efGroups(records,'profile');
   const progress=cursor.more?'只统计已读部分 · 还有更早记录':'本次扫描已结束';
   data.replaceChildren(efNote(progress+'　共 '+efNum(records.length)+' 条，入库水位 #'+cursor.watermark+'。按边缘采集时间查询。不同配置分别统计，红色短线表示无效读数，断流处留空。',cursor.more?'warn':'neutral'));
   if(cursor.aged_out||cursor.expired)data.append(efNote(cursor.aged_out?'查询期间发生历史清理，结果可能不完整。':'本机曾到期清理历史，超出保留范围的数据可能不可查。'));
   if(cursor.interruptions)data.append(efNote('该工作区曾异常退出。退出前的未提交帧需要结合独立记录核实。'));
   if(cursor.rejected||cursor.missed)data.append(efNote('存在未归档记录。请同时核对存储告警和源端台账。'));
   if(!records.length&&!cursor.more)data.append(efNote('所选范围没有该测点的落盘记录。'));
   for(const list of groups.slice(0,12)){
      const rows=[...list].reverse(),head=rows[0];
      const values=rows.filter(t=>t.quality==='good'&&Number.isFinite(t.value)).map(t=>t.value);
      const intervals=[],times=rows.filter(t=>t.quality==='good').map(t=>t.us).filter(Number.isFinite);
      const pct=(list,q)=>list.length?list.sort((a,b)=>a-b)[Math.ceil(list.length*q/100)-1]:null;
      let resets=0;
      for(let i=1;i<rows.length;i++){
         const a=rows[i-1],b=rows[i];
         if(a.runtime===b.runtime&&a.epoch===b.epoch&&b.seq===a.seq+1&&a.time<=b.time)intervals.push(b.time-a.time);else resets++
      }
      const mean=values.reduce((sum,x,i)=>sum*(i/(i+1))+x/(i+1),0);
      const panel=efBlock('R'+head.revision+' · '+head.name,head.group+' / '+head.unit,efBadge(efNum(values.length)+' / '+efNum(rows.length)+' 有效',values.length===rows.length?'online':'partial'));
      const shape=efSeriesChart(rows,start,end);
      const summary=efEl('panel',shape,efKV(efDate(start,true),efDate(end,true)),
        efKV('最小 / 均值 / 最大',values.length?[Math.min(...values),mean,Math.max(...values)].map(efNum).join(' / ')+' '+head.unit:'—'),
        efKV('采集间隔 P95 / P99',efSpan(pct(intervals,95))+' / '+efSpan(pct(intervals,99))),
        efKV('有效读取耗时 P95 / P99',efMs(pct(times,95))+' / '+efMs(pct(times,99))),
        efKV('轮次、序号或时钟不连续',resets+' 处'));
      panel.append(summary);data.append(panel)
   }
   if(groups.length>12)data.append(efNote('仅绘制最近 12 个版本，请导出明细或缩小时间范围。'));
   const controls=efEl('buttons');
   if(cursor.more&&records.length<12000)controls.append(efBtn('加载更早记录',()=>query(false),'','clock'));
   if(cursor.more&&records.length>=12000)data.append(efNote('已达到页面 12,000 条上限。请缩小时间范围，或用只读分页接口读取。'));
   if(records.length){
     controls.append(efBtn('导出已读区间',()=>efSave('OrangeBee-'+r.asset_id+'-'+tag.id+'.json',{...cursor,partial:cursor.more||cursor.aged_out,rows:records}),'','download'));
     data.append(efTable(['入库序号','边缘时间','版本','原始值','工程值','质量'],records.slice(0,50).map(x=>[
       '#'+x.id,efDate(x.time,true),'R'+x.revision,x.raw??'—',x.value==null?'—':efNum(x.value)+' '+x.unit,efQuality[x.quality]||x.quality
     ])),make('small','明细显示最新 50 条，导出包含全部已读记录与原始时间戳。'))
   }
   data.append(controls)
 }
 nav.append(run,efLink('查看整组归档',()=>efShowHistory(r)));
 efDialog(r.asset+' · 测点历史',inputs,nav,data);
 query(true)
}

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
