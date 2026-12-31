// Shared by the device workspace and assistant. A current valid value is not a calibration.
function obProblem(r,q){
 if(!r.running||r.state==='stopped')return '未采集';
 if(r.state==='waiting')return '等待设备响应';
 if(r.state==='offline')return '设备未响应';
 if(r.state==='stale'||['expired','stale'].includes(q))return '数据未更新';
 if(['unit_mismatch','bad_unit'].includes(q))return '单位不一致';
 if(q==='out_of_range')return '超出量程';
 if(q==='counter_reset')return '计数发生回退';
 if(['future','out_of_order','clock_rollback','time_reversed','missing_time','future_time','bad_time','time_conflict'].includes(q))return '设备时间异常';
 if(['bad_source','uncertain','bad_status','substituted'].includes(q))return '设备标记为异常';
 return '读数不可用'
}
function obPointStatus(r,index){
 const frame=r.latest, q=frame?.quality?.[index], v=frame?.values?.[index];
 const active=!!(r.running&&['online','partial'].includes(r.state)&&frame&&Number.isFinite(frame.time)&&frame.time>0&&Number.isInteger(r.generation)&&frame.epoch===r.generation);
 const valid=active&&Number.isFinite(v)&&q==='good';
 const proof=r.checks?.[index];
 const checked=valid&&r.has_points&&proof&&Number.isFinite(proof.at)&&proof.at>0&&
   Number.isFinite(proof.value)&&Number.isFinite(proof.reference)&&Number.isFinite(proof.tolerance)&&
   proof.tolerance>=0&&typeof proof.verified==='boolean'&&Number.isInteger(proof.seq)&&proof.seq>0&&proof.seq<=r.seq;
 const mismatch=checked&&(!proof.verified||Math.abs(proof.value-proof.reference)>proof.tolerance);
 const kind=!valid?(!r.running||r.state==='stopped'?'off':r.state==='waiting'?'waiting':'issue'):mismatch?'mismatch':checked?'matched':'unchecked';
 return {kind,valid,value:valid?v:null,at:valid?frame.time:null,proof:checked?proof:null,
     label:!valid?obProblem(r,q):mismatch?'上次核对有偏差':checked?'上次核对一致':'未核对'}
}
const obNumber=n=>Number.isInteger(n)?String(n):String(Number(n.toPrecision(15)));
const obValue=item=>!item.valid?'—':item.p.type==='bool'?(item.p.name==='运行状态'?(item.value?'运行':'停止'):(item.value?'是':'否')):obNumber(item.value)+(item.p.unit&&item.p.unit!=='-'?' '+item.p.unit:'');
