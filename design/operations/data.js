const lineNames=['全部产线',...morning.ledger.lines.map(row=>row.name)];
const devices=['PLC 控制器','焊装工作站','变频器','远程 I/O'];
const ids=['PLC','WELD','VFD','IO'];
const signals=['工位节拍','B 枪温度','输出频率','工件到位'];
const units=['s','°C','Hz',''];
// Keep the same receive clock for all grouping offsets. A missing device time stays null.
const raw=morning.events.map(row=>({...row,time:row.receivedAt.slice(11,23),
  ms:Date.parse(row.receivedAt)-Date.parse(morning.events[0].receivedAt)}));
const times=raw.filter(row=>row.event===1024).map(row=>row.ms);
function group(rows,changed=false){
  const first=rows[0];
  return rows.filter((r,i)=>core.candidate(first.line,first.node,r.line,changed&&i===3?4:r.node,r.ms-first.ms,r.type==='通信中断'?1:0,r.safety?1:0,Number(!r.badClock)));
}
const events=[
  {id:1024,line:1,p:1,title:'4 台设备通信中断',since:'09:42',owner:'',log:['09:42:00.000　PLC-01 首次心跳超时','09:42:00.780　其余 3 台设备先后中断'],done:false},
  {id:1025,line:3,p:2,title:'焊枪温度越限',since:'09:56',owner:'陈工',log:['09:56:00　B 枪温度 85.6 °C，超过上限','09:57:12　陈工接手'],done:false},
  {id:1018,line:2,p:2,title:'变频器通信中断',since:'08:16',owner:'周工',log:['08:16:00　VFD-02 心跳超时','08:16:25　周工接手','08:18:04　连续三帧有效','08:21:30　周工归档'],note:'通信已恢复，设备记录与下线计数已核对。',restored:'08:18:04',done:true}
];
const state={line:0,id:1024,q:'',hour:false,lost:false,elapsed:0,history:1018,limit:80,clear:75};
const ev=id=>events.find(v=>v.id===Number(id));
const inLine=n=>events.find(v=>v.line===n);
const open=()=>events.filter(v=>!v.done);
const selectEvent=()=>ev(state.id);
const device=(n,k)=>ids[k]+'-0'+n;
const linked=(n,k)=>!state.lost&&(n!==1||!!ev(1024).restored);
const warn=(n,k)=>n===3&&k===1&&!ev(1025).restored;
const adr=(n,k)=>device(n,k)+' · '+devices[k];
const pad=n=>String(n).padStart(2,'0');
const at=m=>pad(8+Math.floor(m/60))+':'+pad(m%60);
const now=()=>'10:'+pad(Math.floor(state.elapsed/60))+':'+pad(state.elapsed%60);
function tick(){state.elapsed++;return now()}
function readout(n,k){
  if(!linked(n,k))return '—';
  return [[60.1,59.8,60.4][n-1],warn(n,k)?'85.6':['68.4','70.2','73.8'][n-1],['49.9','50.0','49.8'][n-1],'是'][k]+' '+units[k];
}
function figures(line=state.line){
 const rows=morning.ledger.lines.filter(r=>!line||r.line===line);
 const plan=rows.every(r=>Number.isSafeInteger(r.target)&&r.target>0)?rows.reduce((sum,r)=>sum+r.target,0):0;
 const valid=rows.length===(line?1:3)&&morning.ledger.asOf===morning.cutoff&&
  ['line','lot','counter'].every(key=>new Set(rows.map(r=>r[key])).size===rows.length)&&
  rows.every(r=>r.lot&&r.counter&&Number.isSafeInteger(r.opening)&&Number.isSafeInteger(r.closing)&&r.opening>=0&&r.closing>=r.opening);
 const count=state.lost||!valid?-1:rows.reduce((sum,r)=>sum+r.closing-r.opening,0);
 const gap=core.gap(plan,count);
 return {plan,count,gap,pct:gap<0?'—':(100*count/plan).toFixed(1)+'%'};
}
function trial(limit,clear){
 let active=0;
 return [68,78,80,85.6,null,79,76,75,74,82,73].map((v,i)=>{
   const old=active;
   active=core.high_alarm(active,Number(v!==null),Math.round(10*v),Math.round(10*limit),Math.round(10*clear));
   return {v,active,when:'09:'+pad(45+i),text:v===null?'无效 · 保持':old===active?(active?'持续':'正常'):active?'触发':'恢复'};
 });
}
function mayClose(e,note){
 return !!core.can_close(Number(!!e.owner),Number(!!e.restored),Number(!state.lost),Array.from(note.trim()).length,Number(e.done));
}
function take(e,who){
 if(!who.trim()||e.owner||e.done||state.lost)return false;
 e.owner=who.trim();e.log.push(tick()+'　'+e.owner+'接手');return true;
}
function recover(e){
 if(e.done||e.restored||state.lost)return false;
 if(e.id===1024){
   let streak=0;
   for(const valid of [3,4,4,4]){
     streak=valid===4?streak+1:0;tick();
     if(core.recovered(valid,4,streak))e.restored=now();
   }
 }else{
   let active=1;
   for(const t of [790,760,738]){tick();active=core.high_alarm(active,1,t,800,750)}
   if(!active)e.restored=now();
 }
 if(e.restored)e.log.push(now()+(e.id===1024?'　4 台设备均连续三帧有效':'　B 枪温度回落至 73.8 °C'));
 return !!e.restored;
}
function closeCase(e,note){
 if(!mayClose(e,note))return false;
 e.note=note.trim();e.done=true;e.log.push(tick()+'　'+e.owner+'完成归档');state.history=e.id;return true;
}
function handover(){
 const f=figures(0);
 return ['焊装车间 · 早班交接（本机演练）','产量统计截至 10:00　事件记录截至 '+now(),
 state.lost?'当前数据源中断，产量和现场状态待核对。':f.gap<0?'计划或下线台账待核实，暂不计算差额。':'计划 '+f.plan+' 台，下线 '+f.count+' 台，差额 '+f.gap+' 台。\n'+morning.ledger.lines.map(r=>r.name+'（'+r.lot+'）'+figures(r.line).count+' / '+r.target+' 台').join('　'),
 '','未结事项 '+open().length+' 项',...open().map(e=>'#'+e.id+' '+lineNames[e.line]+' · '+e.title+' / '+(e.owner||'待接手')+' / '+(state.lost?'状态待核':e.restored?'已恢复，待归档':'异常持续')),
 '','核对事项',ev(1024).restored?'通信恢复后仍须核对新下线记录。':'#1024 的四条记录共享 SW-02，上游原因待查。','不以通信状态推断产线停机或复产。','来源　班次计划 S1 · 下线台账 C1 · R-6501 至 R-6505'].join('\n');
}
