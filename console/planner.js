'use strict';
const headerFields=['asset','property','address','type','unit'];
const propDefs={
 temperature:['温度','float','°C'],cycle_time:['节拍','float','s'],
 part_count:['累计件数','int','pcs'],running:['运行状态','bool','-']
};
const aliases=[['设备编号','设备','资产','设备标识'],['属性','点位','信号'],['地址','源地址','寄存器地址'],['类型','数据类型'],['单位']];
const propName=p=>Object.hasOwn(propDefs,p)?propDefs[p][0]:p;
function normaliseTable(source){
 if(source.length>500000)throw Error('单表最多 50 万字符。');
 const rows=source.replace(/^\uFEFF/,'').trimEnd().split(/\r\n?|\n/);
 if(rows.length>5001)throw Error('最多 5000 行数据。');
 if(source.includes('"'))throw Error('请使用没有引号和内嵌逗号的纯文本表。');
 const sep=rows[0].includes('\t')?'\t':',';
 const fields=rows.shift().split(sep).map(k=>k.trim().toLowerCase());
 const indexes=headerFields.map((f,i)=>fields.findIndex(k=>k===f||aliases[i].includes(k)));
 if(fields.length!==5||indexes.includes(-1))throw Error('需要设备编号、属性、源地址、类型、单位五列，不会自动丢弃其他列。');
 const props=new Map(Object.entries(propDefs).map(([k,v])=>[v[0],k]));
 props.set('产量','part_count');props.set('生产节拍','cycle_time');props.set('焊枪温度','temperature');
 const out=rows.map((line,i)=>{
  if(!line.trim())return '';
  const values=line.split(sep).map(v=>v.trim());
  if(values.length!==5)throw Error('第 '+(i+2)+' 行列数有误。');
  const row=indexes.map(j=>values[j]);
  row[1]=props.get(row[1])||row[1];row[3]=row[3].toLowerCase();
  if(row[4]==='℃')row[4]='°C';
  return row.join(',');
 });
 return [headerFields.join(','),...out].join('\n');
}
function parsePoints(s){
 const rows=[];
 for(const [i,line] of s.split('\n',5001).entries()){
  if(!i||!line.trim())continue;
  const [asset='',prop='',address='',type='',unit='']=line.split(',').map(x=>x.trim());
  rows.push({line:i+1,asset,prop,address,type,unit});
 }
 return rows;
}
function compareRows(base,rows){
 const key=r=>r.asset.toUpperCase()+'|'+r.prop, byKey=new Map(base.map(p=>[key(p),p]));
 const changes=[];
 for(const row of rows){
  const was=byKey.get(key(row));byKey.delete(key(row));
  if(!was||was.address.toUpperCase()!==row.address.toUpperCase())
   changes.push({kind:was?'换址':'新增',was,row});
 }
 for(const was of byKey.values())changes.push({kind:'移除',was});
 return changes;
}
function findSwap(changes){
 const byOld=new Map(changes.filter(c=>c.kind==='换址').map(c=>[c.was.address.toUpperCase(),c]));
 for(const a of byOld.values()){
  const b=byOld.get(a.row.address.toUpperCase());
  if(b&&b.row.address.toUpperCase()===a.was.address.toUpperCase())return [a,b];
 }
 return [];
}
function proposed(csv,edits){
 const lines=csv.split('\n');
 for(const {kind,was,row} of edits){
  if(kind!=='换址')throw Error('仅支持恢复已匹配点位的地址。');
  const cells=lines[row.line-1].split(',');
  if(cells[2]?.trim()!==row.address)throw Error('点表已变更，请重新检查。');
  cells[2]=was.address;lines[row.line-1]=cells.join(',');
 }
 return lines.join('\n');
}
function extractPlan(q){
 const num=q.match(/(\d+|[一二两三四五六七八九十])\s*台/)?.[1];
 const amount=num?Number(num)||'零一二三四五六七八九十'.indexOf(num.replace('两','二')):'';
 const period=q.match(/(?:每隔|每|周期为?|间隔为?)?\s*(\d+(?:\.\d+)?)\s*(毫秒|ms|秒|s\b)/i);
 const interval=period?Number(period[1])*(/^(秒|s)$/i.test(period[2])?1000:1):/每秒/.test(q)?1000:'';
 const vendor=q.match(/西门子\s*(?:S7[- ]?\d+)?|S7[- ]?\d+|Siemens|三菱|欧姆龙|施耐德|罗克韦尔|倍福|ABB/ig)?.join(' ')||'';
 const protocol=q.match(/OPC\s*UA|Modbus(?:\s*(?:TCP|RTU))?|MQTT|S7协议/i)?.[0]||'';
 const destination=q.match(/MES|SCADA|ERP|数据库|数据平台|生产看板|时序库/i)?.[0]||'';
 const props=Object.keys(propDefs).filter((p,i)=>[/温度/,/节拍|周期时间/,/件数|产量|计数/,/状态|运行/][i].test(q));
 return {vendor,amount,protocol,interval,destination,props,planName:(vendor||'设备')+'接入方案'};
}
function templateOf(plan){
 const out=[headerFields.join(',')];
 if(!Number.isInteger(+plan.amount)||+plan.amount<1||+plan.amount>5000||!plan.props.length||plan.amount*plan.props.length>5000)throw Error('请指定控制器数量与信号，单份模板最多 5000 行。');
 for(let i=1;i<=plan.amount;i++)for(const p of plan.props){
  out.push(['PLC'+String(i).padStart(2,'0'),p,'',...propDefs[p].slice(1)].join(','));
 }
 return out.join('\r\n');
}
function readDraft(text){
 const d=JSON.parse(text),p=d?.plan;
 const fail=()=>{throw Error('不支持的工程文件')};
 if(d?.schema!=='edge.draft/1'||typeof d.initial!=='boolean'||!p)fail();
 for(const field of [d.baseline,d.candidate])if(typeof field!=='string'||field.length>500000)fail();
 const result={};
 for(const [k,n] of Object.entries({planName:42,vendor:48,protocol:28,destination:35})){
  if(typeof p[k]!=='string'||p[k].length>n)fail();
  result[k]=p[k];
 }
 if(!result.planName.trim()||!Array.isArray(p.props)||p.props.length>4||p.props.some(k=>typeof k!=='string'||!Object.hasOwn(propDefs,k)))fail();
 for(const k of ['amount','interval']){
  if(!['string','number'].includes(typeof p[k])||p[k]!==''&&(!/^\d{1,8}$/.test(p[k])||+p[k]<1||+p[k]>(k==='amount'?5000:86400000)))fail();
  result[k]=p[k];
 }
 result.props=[...new Set(p.props)];
 return {plan:result,baseline:d.initial?'':d.baseline,candidate:d.candidate,initial:d.initial};
}
if(typeof module!=='undefined')module.exports={normaliseTable,parsePoints,compareRows,findSwap,proposed,extractPlan,templateOf,readDraft};
