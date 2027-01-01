// Read-only time series. A query stays pinned to one archive watermark.
// Results from an obsolete request must never repaint a different selection.
function obEventPoint(event,device){
 if(!device?.points?.length||event.retired||event.mapping_changed)return null;
 let point;
 if(event.kind==='超过上限')point=event.rule?.point;
 else if(event.kind==='测点无效')point=event.sample?.values?.findIndex(v=>v===null);
 else if(event.kind==='通信中断')point=0;
 if(!Number.isInteger(point)||!device.points[point])return null;
 const original=event.origin?.tags?.[point]?.id;
 return original&&device.points[point].id!==original?null:point
}
// A canceled HTTP request can still be finishing its bounded server-side scan.
// Retry only this explicit condition. Never apply a stale or partial response.
async function obSeriesRead(payload,signal){
 for(let attempt=0;;attempt++){
   signal.throwIfAborted();
   try{return await request('project/series',payload,20000,signal)}
   catch(e){
     if(e.code!=='series_busy'||attempt>=8)throw e;
     signal.throwIfAborted();
     await new Promise((resolve,reject)=>{
       const abort=()=>{clearTimeout(timer);reject(signal.reason)};
       const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve()},Math.min(1000,60*2**attempt));
       signal.addEventListener('abort',abort,{once:true})
     })
   }
 }
}
function obMergeBuckets(table,rows){
 for(const row of rows){
   const key=JSON.stringify([row.time,row.until,row.revision,row.profile,row.group,row.unit]);
   const stored=table.get(key);
   if(!stored){table.set(key,{...row});continue}
   const valid=stored.valid+row.valid;
   if(row.valid){
     stored.min=stored.valid?Math.min(stored.min,row.min):row.min;
     stored.max=stored.valid?Math.max(stored.max,row.max):row.max;
     stored.mean=stored.valid?stored.mean*(stored.valid/valid)+row.mean*(row.valid/valid):row.mean
   }
   stored.first_ms=Math.min(stored.first_ms,row.first_ms);
   stored.last_ms=Math.max(stored.last_ms,row.last_ms);
   stored.total+=row.total;stored.valid=valid
 }
}
function obTimelineStats(rows,grouped){
 let total=0,valid=0,min=null,max=null,mean=null;
 for(const r of rows){
   const count=grouped?r.valid:(r.quality==='good'&&Number.isFinite(r.value)?1:0);
   total+=grouped?r.total:1;
   if(!count)continue;
   const low=grouped?r.min:r.value, high=grouped?r.max:r.value, avg=grouped?r.mean:r.value;
   min=valid?Math.min(min,low):low;max=valid?Math.max(max,high):high;
   mean=valid?mean*(valid/(valid+count))+avg*(count/(valid+count)):avg;
   valid+=count
 }
 return {valid,total,min,mean,max}
}
function obContinuous(a,b){
 return !!(a&&b&&a.runtime&&a.runtime===b.runtime&&a.profile===b.profile&&a.revision===b.revision&&
    a.group===b.group&&a.epoch===b.epoch&&a.seq+1===b.seq&&b.time>=a.time&&b.time-a.time<=2*b.period_ms)
}
const obValidSample=r=>r.quality==='good'&&Number.isFinite(r.value);
const obLocalInput=ms=>{const d=new Date(ms);return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,19)};
const obStamp=t=>Number.isFinite(t)&&t>0?efDate(t,true):'—';
const obTrendNumber=n=>Number.isFinite(n)&&n!==0&&Math.abs(n)<.0001?Number(n.toPrecision(7)).toString():efNum(n);
const obValueUnit=(value,unit)=>Number.isFinite(value)?obTrendNumber(value)+(unit&&unit!=='-'?' '+unit:''):'—';
const obStampShort=(ms,days)=>days?efDate(ms,true).slice(0,11):efDate(ms).slice(0,8);
function obSamplingStats(rows){
 const intervals=[],latency=[];let breaks=0;
 for(let i=0;i<rows.length;i++){
   const r=rows[i],a=rows[i-1];
   if(obValidSample(r)&&Number.isFinite(r.us))latency.push(r.us);
   if(!a)continue;
   if(a.runtime&&a.runtime===r.runtime&&a.epoch===r.epoch&&r.seq===a.seq+1&&r.time>=a.time){
     intervals.push(r.time-a.time)
   }
   if(!obContinuous(a,r))breaks++
 }
 const pct=values=>{
   values.sort((a,b)=>a-b);
   return [95,99].map(q=>values[Math.ceil(values.length*q/100)-1]??null)
 };
 return {interval:pct(intervals),latency:pct(latency),breaks}
}
function obGraph(rows,start,end,grouped,stats){
 const plot=make('div',null,'ob-ts-plot');
 if(!stats.valid){plot.append(efNote('这段时间没有有效读数，曲线留空。','neutral'));return plot}
 const ns='http://www.w3.org/2000/svg';
 const svg=document.createElementNS(ns,'svg');
 const w=1000,h=180;
 svg.setAttribute('viewBox','0 0 1000 194');svg.setAttribute('preserveAspectRatio','none');
 svg.setAttribute('role','img');svg.setAttribute('aria-label',(grouped?'均值和范围':'有效读数')+'，最小 '+efNum(stats.min)+'，最大 '+efNum(stats.max));
 const add=(d,cls)=>{
   if(!d)return;
   const node=document.createElementNS(ns,'path');node.setAttribute('d',d);node.setAttribute('class',cls);
   node.setAttribute('vector-effect','non-scaling-stroke');svg.append(node)
 };
 const scale=stats.max-stats.min;
 const y=v=>(scale?10+160*(1-(v-stats.min)/scale):90).toFixed(2);
 const center=r=>grouped?r.time+(r.until-r.time)/2:r.time;
 const x=r=>Math.max(1,Math.min(w-1,w*(center(r)-start)/(end-start))).toFixed(2);
 let line='',range='',invalid='',last=null,lone='';
 for(const r of rows){
   const px=x(r);
   if(grouped){
     if(r.valid<r.total)invalid+='M'+px+' 183v9';
     if(!r.valid)continue;
     range+='M'+px+' '+y(r.min)+'V'+y(r.max)+'v0.1';
     lone+='M'+px+' '+y(r.mean)+'h0.1';
   }else{
     if(!obValidSample(r)){invalid+='M'+px+' 183v9';last=null;continue}
     const cont=obContinuous(last,r),pos=px+' '+y(r.value);
     line+=(cont?'L':'M')+pos;
     if(!cont)lone+='M'+pos+'h0.1';
     last=r
   }
 }
 for(const v of [10,50,90,130,170])add('M0 '+v+'H1000','ts-grid');
 add(range,'ts-range');add(line,'ts-line');add(lone,'ts-single');add(invalid,'ts-invalid');
 const labels=make('div',null,'ob-ts-scale');
 for(const n of scale?[stats.max,stats.max/2+stats.min/2,stats.min]:[stats.min])labels.append(efText(obTrendNumber(n)));
 const canvas=make('div',null,'ob-ts-canvas');
 const cursor=make('i',null,'ob-ts-pointer'),bubble=make('div',null,'ob-ts-callout');
 cursor.hidden=bubble.hidden=true;
 const sorted=rows.slice().sort((a,b)=>a.time-b.time);
 canvas.onpointermove=e=>{
   const bounds=canvas.getBoundingClientRect(),percent=(e.clientX-bounds.left)/bounds.width;
   const time=start+percent*(end-start);let lo=0,hi=sorted.length-1;
   while(lo<hi){const mid=(lo+hi)>>1;if(center(sorted[mid])<time)lo=mid+1;else hi=mid}
   const r=lo>0&&Math.abs(center(sorted[lo-1])-time)<Math.abs(center(sorted[lo])-time)?sorted[lo-1]:sorted[lo];
   const at=(center(r)-start)/(end-start);
   if(Math.abs(percent-at)*bounds.width>35){cursor.hidden=bubble.hidden=true;return}
   cursor.hidden=bubble.hidden=false;
   cursor.style.left=(100*at)+'%';bubble.style.left=Math.min(100,Math.max(0,at*100))+'%';
   bubble.style.transform=at>.55?'translateX(-100%)':'none';
   const value=grouped?r.mean:obValidSample(r)?r.value:null;
   bubble.replaceChildren(make('small',obStamp(r.time)),make('b',(grouped?'均值 ':'')+obValueUnit(value,r.unit)),
     efText(grouped?r.valid+' / '+r.total+' 有效':efQuality[r.quality]||r.quality||'质量未知'))
 };
 canvas.onpointerleave=()=>{cursor.hidden=bubble.hidden=true};
 canvas.append(svg,cursor,bubble);
 const axis=make('div',null,'ob-ts-axis');
 for(const i of [0,.25,.5,.75,1])axis.append(efText(obStampShort(start+(end-start)*i,end-start>=86400000)));
 plot.append(labels,canvas,axis);return plot
}

let obTimelineStop=null,obTrendAnchor=null,obRangeChoice=null;
function obTimelineLeave(){
 if(obTimelineStop)obTimelineStop();obTimelineStop=null
}
function obOpenTrend(channel,index=0,time=null){
 if(!channels[channel])return;
 if($('efDialog').open)$('efDialog').close();
 selected5=channel;signal5=index;efCurrent=channel;
 obTrendAnchor=Number.isFinite(time)&&time>0?time:null;
 go('trend')
}
function obTimeline(s){
 obTimelineLeave();
 const root=$('efContent'),controls=make('div',null,'ob-ts-tools'),out=make('div',null,'ob-ts-output');
 const anchor=obTrendAnchor;obTrendAnchor=null;
 let current=null,tag=null,controller=null,timer=null,liveKey='',cursor=null,records=[],windows=new Map(),query=null,loading=false,page=0;
 const alive=()=>page7==='trend'&&root.contains(out)&&active==='fieldCenter';
 function stop(){
   controller?.abort();controller=null;clearTimeout(timer);timer=null;loading=false;
   run.disabled=false
 }
 obTimelineStop=stop;
 const assets=new Map();
 for(const r of s.rows){
   const asset=r.asset_id||'ch-'+r.channel;
   if(!assets.has(asset))assets.set(asset,{title:r.display_name||r.asset||r.name,rows:[]});
   assets.get(asset).rows.push(r)
 }
 const first=s.rows[selected5]||s.rows[0];
 if(!first){root.replaceChildren(emptyState7('trend'));return}
 const asset=efSelect([...assets].map(([k,v])=>[k,v.title]),first.asset_id||'ch-'+first.channel,()=>pickAsset(false),'设备');
 const point=efSelect([],0,()=>pickPoint(),'测点');
 const period=efSelect([['live','实时 · 最近采样'],['5','最近 5 分钟'],['60','最近 1 小时'],['1440','最近 24 小时'],['custom','自定义时间']],5,()=>{
   if(period.value!=='custom')assignRange();
   change(true)
 },'时间范围');
 const interval=efSelect([[0,'原始记录'],[1000,'每秒'],[60000,'每分钟'],[300000,'每 5 分钟'],[3600000,'每小时']],0,()=>change(false),'汇总粒度');
 const from=efInput('','','datetime-local'),to=efInput('','','datetime-local');
 from.step=to.step=1;from.setAttribute('aria-label','开始时间');to.setAttribute('aria-label','结束时间（不含）');
 const dates=make('div',null,'ob-ts-dates');
 dates.append(efFormItem('开始时间',from),efFormItem('结束时间（不含）',to));
 const run=efBtn('查询',()=>start(true),'primary','search'),cancel=efBtn('停止读取',()=>{stop();if(query&&cursor)render(true);else out.replaceChildren(efNote('已停止读取。','neutral'))});
 cancel.hidden=true;
 const granularity=efFormItem('汇总粒度',interval);
 const actions=efEl('buttons',run,cancel);
 controls.append(efFormItem('设备',asset),efFormItem('测点',point),efFormItem('时间范围',period),granularity,actions,dates);
 root.replaceChildren(controls,out);
 if(s.demo||s.mode==='bench')write('efKicker','本机模拟');
 else write('efKicker','');
 write('efScope',(s.demo||s.mode==='bench'?'本机模拟 · ':'')+'按边缘采集时间查询 · 本机时区');
 const historic=!!s.storage?.enabled&&!!s.project_id;
 function assignRange(){
   const edge=Math.ceil(Date.now()/1000)*1000;
   const mins=Number(period.value)||5;
   from.value=obLocalInput(edge-mins*60000);to.value=obLocalInput(edge);
   interval.value=mins>=1440?'300000':mins>=60?'60000':'0'
 }
 const saved=obRangeChoice?.project===s.project_id?obRangeChoice:null;
 if(!historic){
   period.value='live';period.disabled=true
 }else if(anchor){
   period.value='custom';from.value=obLocalInput(anchor-120000);to.value=obLocalInput(anchor+120000)
 }else if(saved){
   period.value=saved.period;interval.value=saved.interval;from.value=saved.from;to.value=saved.to
 }else assignRange();
 function pickAsset(initial){
   const rows=assets.get(asset.value).rows;
   const entries=rows.flatMap(r=>efPick(r).points.map((p,i)=>[r.channel+'/'+i,p.name+obUnit(p.unit)+(rows.length>1?' · '+r.name.split(' · ').at(-1):'')]));
   point.replaceChildren(...entries.map(([key,name])=>new Option(name,key)));
   const chosen=selected5+'/'+signal5;
   point.value=initial&&entries.some(([key])=>key===chosen)?chosen:entries[0]?.[0]||'';
   pickPoint()
 }
 function pickPoint(){
   const [ch,idx]=point.value.split('/').map(Number);current=s.rows[ch];tag=current&&efPick(current).points[idx];
   if(!tag){stop();out.replaceChildren(emptyState7('trend'));return}
   selected5=ch;efCurrent=ch;signal5=idx;
   if(!current.has_points||!tag.id){period.value='live';period.disabled=true}else period.disabled=!historic;
   change(false)
 }
 function layout(){
   dates.hidden=period.value!=='custom';granularity.hidden=period.value==='live';
   controls.classList.toggle('is-live',period.value==='live');
   run.hidden=period.value==='live';cancel.hidden=!loading||run.hidden
 }
 function change(wait){
   stop();layout();liveKey='';records=[];windows.clear();query=cursor=null;page=0;
   if(wait&&period.value==='custom'){out.replaceChildren(efNote('选择时间范围，再点查询。','neutral'));return}
   start(true)
 }
 from.oninput=to.oninput=()=>change(true);
 async function realtime(ctrl){
   if(ctrl.signal.aborted||!alive())return;
   try{
     if(!document.hidden){
       const v=await request('snapshot',{channel:current.channel,after:0},6000,ctrl.signal);
       if(ctrl.signal.aborted||!alive())return;
       if(!v.device||v.channel!==current.channel||v.device.fingerprint&&v.device.fingerprint!==current.fingerprint){
         out.replaceChildren(efNote('信号来源已经变化，请刷新后重新选择。'));return
       }
       write('efUpdated','更新于 '+obTime(v.now));
       const newKey=[v.channel,v.generation,v.seq,v.running,v.state,signal5].join(':');
       if(newKey!==liveKey){
         liveKey=newKey;
         const samples=v.samples.filter(m=>m.epoch===v.generation);
         const latest=samples.at(-1);
         const valid=v.running&&['online','partial'].includes(v.state)&&latest?.quality?.[signal5]==='good'&&Number.isFinite(latest?.values?.[signal5]);
         const host=efBlock(tag.name,'实时缓存 · 最多 120 帧',efBadge(valid?obValueUnit(latest.values[signal5],tag.unit):efState[v.state]||'暂无有效值',v.state));
         out.replaceChildren(host);
         if(period.disabled)host.append(efNote(s.storage?.error?'本机存储状态未知，当前仅显示实时缓存。':s.storage?.enabled?'当前信号仅支持实时缓存，历史查询需要稳定的测点标识。':'本机未启用历史保存。这里显示短时缓存，重启后不保留。','neutral'));
         if(!samples.length){
           host.append(efNote(v.running?'正在等待首条读数。':'当前没有可用的实时采样。','neutral'))
         }else{
           const rows=samples.map(m=>({seq:m.seq,time:m.time,value:m.values?.[signal5],quality:m.quality?.[signal5],
             epoch:m.epoch,runtime:'memory',period_ms:current.period_ms,unit:tag.unit}));
           const times=rows.map(r=>r.time),start=Math.min(...times),end=Math.max(start+1,...times);
           if(!valid)host.append(efNote('当前没有有效读数。曲线仅显示已收到的历史采样。'));
           host.append(obGraph(rows,start,end,false,obTimelineStats(rows,false)),
             make('p','最近 '+rows.length+' 帧 · 断流处留空，红色标记为无效读数。','ob-ts-caption'))
         }
       }
     }
   }catch(e){
     if(ctrl.signal.aborted||!alive())return;
     liveKey='';out.replaceChildren(efNote('暂时无法读取最新数据，已隐藏旧值。正在重试。'));write('efUpdated','更新中断')
   }
   if(!ctrl.signal.aborted&&alive())timer=setTimeout(()=>realtime(ctrl),1000)
 }
 async function start(fresh){
   if(!tag||loading||!alive())return;
   stop();controller=new AbortController();const ctrl=controller;
   const live=period.value==='live';
   if(!period.disabled&&!anchor)obRangeChoice={project:s.project_id,period:period.value,from:from.value,to:to.value,interval:interval.value};
   if(live){out.replaceChildren(efNote('正在读取最近的采样…','neutral'));return realtime(ctrl)}
   if(fresh){
     records=[];windows.clear();cursor=null;page=0;
     if(period.value!=='custom'){
       const now=Math.ceil(Date.now()/1000)*1000;
       from.value=obLocalInput(now-Number(period.value)*60000);to.value=obLocalInput(now)
     }
     const a=Date.parse(from.value),b=Date.parse(to.value);
     if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<0||b<=a||b-a>31*86400000){
       out.replaceChildren(efNote('起始时间须早于结束时间，单次查询最多 31 天。'));return
     }
     query={channel:current.channel,fingerprint:current.fingerprint,tag:tag.id,since:a,until:b,bucket_ms:+interval.value};
   }
   loading=true;run.disabled=true;layout();write('efUpdated','');
   const progress=efNote('正在读取本机已保存的数据…','neutral');out.replaceChildren(progress);
   let count=0;
   try{
     do{
       const grouped=query.bucket_ms>0;
       const left=12000-(grouped?windows.size:records.length);
       if(left<=0)break;
       const payload={...query,take:Math.min(1000,left)};
       if(cursor)Object.assign(payload,{before:cursor.before,watermark:cursor.watermark,floor:cursor.floor});
       const result=await obSeriesRead(payload,ctrl.signal);
       if(ctrl.signal.aborted||!alive())return;
       if(result.project!==s.project_id||result.asset!==current.asset_id||result.tag!==tag.id||
         result.since!==query.since||result.until!==query.until||result.bucket_ms!==query.bucket_ms||
         cursor&&(cursor.watermark!==result.watermark||cursor.floor!==result.floor||result.more&&cursor.before<=result.before)){
         throw Error('数据范围或来源发生变化，请重新查询。')
       }
       if(grouped)obMergeBuckets(windows,result.buckets);else records.push(...result.rows);
       cursor=result;count++;
       progress.lastChild.textContent='正在读取本机历史，已读 '+num9(grouped?windows.size:records.length)+(grouped?' 个时间段':' 条记录')+'…'
     }while(cursor.more&&count<(query.bucket_ms?24:6));
     render(false);write('efUpdated','查询于 '+obTime(Date.now()))
   }catch(e){
     if(!ctrl.signal.aborted&&alive())out.replaceChildren(efNote('查询未完成。'+e.message))
   }finally{if(!ctrl.signal.aborted&&alive()){loading=false;run.disabled=false;layout()}}
 }
 function render(stopped){
   const grouped=query.bucket_ms>0;
   const rows=grouped?[...windows.values()].sort((a,b)=>b.time-a.time):records;
   const partial=!!(cursor.more||cursor.aged_out||stopped);
   const controls=efEl('buttons');
   if(cursor.more&&rows.length<12000)controls.append(efBtn('继续读取',()=>start(false),'','clock'));
   if(rows.length)controls.append(efBtn('导出已读结果',()=>efSave('OrangeBee-'+current.asset_id+'-'+tag.id+'.json',{
     ...cursor,rows:grouped?[]:rows,buckets:grouped?rows:[],partial,range_basis:'edge_time_ms',
     valid_only_for_statistics:true,storage:'local',query_time:Date.now()
   }),'','download'));
   const title=make('div',null,'ob-ts-status');
   const short=ms=>obStamp(ms).replace(/\.000$/,'');
   const startText=short(query.since),endText=short(query.until);
   const untilText=startText.slice(0,5)===endText.slice(0,5)?endText.slice(6):endText;
   title.append(make('span',startText+' 至 '+untilText+' · 不含结束时刻'),controls);
   out.replaceChildren(title);
   const notes=[];
   if(partial)notes.push(stopped?'已停止读取，仅统计已读部分。':'仅统计已读部分。');
   if(cursor.more)notes.push(rows.length>=12000?'已达到 12,000 条页面上限，请缩短时段或增大汇总间隔。':'可继续读取更早的记录。');
   if(cursor.aged_out)notes.push('读取期间发生到期清理，数据可能不完整。');
   else if(cursor.expired)notes.push('本机曾清理到期数据，超出保留范围的记录可能不可查。');
   if(cursor.missed||cursor.rejected)notes.push('该工作区有漏存记录。');
   if(cursor.interruptions)notes.push('该工作区曾异常退出，未提交记录数量未知。');
   if(notes.length)out.append(efNote(notes.join(' ')));
   if(!rows.length){
     out.append(efNote(cursor.more?'已读部分暂时没有匹配记录。':'本机在这个时间段没有该测点的归档记录。可换个时段，或查看实时缓存。','neutral'));return
   }
   const profiles=new Map();
   for(const r of rows){
     const key=JSON.stringify([r.profile,r.revision,r.group,r.unit]);
     if(!profiles.has(key))profiles.set(key,[]);
     profiles.get(key).push(r)
   }
   const groups=[...profiles.values()];
   const chart=make('div',null,'ob-ts-chart');
   if(groups.length>1){
     const picker=efSelect(groups.map(([r],i)=>[i,'R'+r.revision+' · '+r.name+' · '+r.group+' · '+(r.unit||'无单位')]),0,id=>show(+id),'选择历史配置版本');
     out.append(efEl('toolbar',efText('不同配置分别统计'),picker))
   }
   out.append(chart);
   function show(n){
     const list=groups[n],first=list[0],stats=obTimelineStats(list,grouped);
     const head=efBlock(first.name,'R'+first.revision+' · '+(grouped?'时间段统计':'原始记录'),
       efBadge(num9(stats.valid)+' / '+num9(stats.total)+' 有效',stats.valid===stats.total?'online':'partial'));
     const summary=make('div',null,'ob-ts-summary');
     for(const [k,v] of [['最小值',stats.min],['平均值',stats.mean],['最大值',stats.max]]){
       const m=make('span');m.append(make('small',k),make('b',obValueUnit(v,first.unit)));summary.append(m)
     }
     const chronological=[...list].reverse();
     const hint=grouped?'圆点表示有效均值，竖线表示最小到最大值。无读数的时段留空。':'按采集顺序连线，重启、断流或时钟回退时断开。';
     head.append(summary,obGraph(chronological,query.since,query.until,grouped,stats),make('p',hint+' 红色短线标出无效采样，统计只使用有效值。','ob-ts-caption'));
     if(!grouped){
       const quality=make('details',null,'ob-ts-metrics');
       quality.append(make('summary','查看采样间隔与读取耗时'));
       quality.ontoggle=()=>{
         if(!quality.open||quality.childElementCount>1)return;
         const sample=obSamplingStats(chronological);
         quality.append(efEl('panel',
           efKV('采样间隔 P95 / P99',sample.interval.map(efSpan).join(' / ')),
           efKV('有效读取耗时 P95 / P99',sample.latency.map(efMs).join(' / ')),
           efKV('采样不连续',sample.breaks+' 处')),
           make('p','只统计本次读到的记录。间隔按同次运行的相邻序号计算，重启、跳号、时钟回退和超过两个采样周期都会标为不连续。','ob-ts-caption'))
       };
       head.append(quality)
     }
     const details=make('div',null,'ob-ts-details');
     chart.replaceChildren(head,details);
     function table(){
       page=Math.max(0,Math.min(page,Math.ceil(list.length/50)-1));
       const part=list.slice(page*50,page*50+50),controls=efEl('buttons');
       const previous=efBtn('上一页',()=>{page--;table()}),next=efBtn('下一页',()=>{page++;table()});
       previous.disabled=page===0;next.disabled=(page+1)*50>=list.length;
       if(list.length>50)controls.append(previous,efText((page+1)+' / '+Math.ceil(list.length/50)),next);
       const panel=efBlock(grouped?'汇总明细':'采样明细',num9(list.length)+' 条',controls);
       if(grouped){
         panel.append(efTable(['时间段开始','有效 / 总数','最小值','平均值','最大值',''],part.map(w=>[
           obStamp(w.time),num9(w.valid)+' / '+num9(w.total),obTrendNumber(w.min),obTrendNumber(w.mean),obTrendNumber(w.max),
           efLink('查看原始值',()=>{period.value='custom';from.value=obLocalInput(w.time);to.value=obLocalInput(w.until);interval.value='0';change(false);controlsTop()})
         ])))
       }else{
         panel.append(efTable(['边缘采集时间','工程值','质量','原始值','源时间','接收时间','序号'],part.map(r=>[
           obStamp(r.time),obValidSample(r)?obValueUnit(r.value,r.unit):'—',efQuality[r.quality]||r.quality||'未知',
           r.raw==null?'—':String(r.raw),obStamp(r.source_ms),obStamp(r.received_ms),'#'+r.id
         ])))
       }
       details.replaceChildren(panel)
     }
     page=0;table()
   }
   show(0)
 }
 function controlsTop(){controls.scrollIntoView({block:'start'})}
 pickAsset(true)
}
