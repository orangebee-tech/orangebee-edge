'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path');
const model=require('../market-model.js');
const data=require('../market-data.json');
const rows=model.index(data),lookup=new Map(rows.map(r=>[r.code,r]));
const select=(patch={})=>model.select(rows,{...model.defaults(),...patch});
const current=q=>select({q})[0];

test('market | each edition and official source is unique and independently typed',()=>{
  assert.ok(data.rows.length>1000);
  assert.ok(data.candidates>=data.rows.length);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  assert.equal(new Set(rows.map(r=>r.code)).size,rows.length);
  assert.equal(data.terms,require('./market-terms.json').length);
  assert.equal(select({state:''}).length,rows.length);
  assert.ok(select().every(r=>r.state==='现行'));
  for(const r of rows){
    assert.ok(['std.samr.gov.cn','www.mee.gov.cn'].includes(new URL(r.url).host));
    assert.equal(r.standard,/^GB(\/T)? /.test(r.code));
    if(r.state!=='现行')assert.ok(!r.cap,r.code);
  }
  assert.equal(lookup.get('GB/T 28181-2022').id,'F159DFC2A98A47EFE05397BE0A0AF334');
  assert.equal(lookup.get('GB/T 27930-2023').id,'053404E3EF398F91E06397BE0A0A9209');
  assert.equal(lookup.get('GB/T 32960.3-2025').id,'33D40F1160B75D92E06397BE0A0A5B93');
  for(const r of data.topics)assert.ok(select({topic:r}).length>0,r);
  const national=select({type:'national',state:''});
  assert.ok(!national.some(r=>/SL\/T|CJ\/T|DL\/T|GB\/Z|HJ |JT\/T/.test(r.code)));
  assert.ok(select({type:'industry'}).every(r=>r.type==='行业标准'));
  assert.equal(select({type:'HJ'})[0].code,'HJ 212-2025');
});
test('market | reject missing, malformed, repeated and outdated action definitions before packaging',()=>{
  const change=patch=>({ ...data,rows:[{...data.rows[0],...patch},...data.rows.slice(1)]});
  for(const patch of [{id:'data:text/html'}, {name:'<input>'},{state:'有效'},{topic:'未知'},{issue:'2026-02-31'},{id:data.rows[1].id},{code:data.rows[1].code}]){
    assert.throws(()=>model.index(change(patch)))
  }
  const r=rows.find(r=>r.cap);
  assert.throws(()=>model.index({...data,rows:data.rows.filter(s=>s.code!==r.code)}));
  assert.throws(()=>model.index({...data,rows:data.rows.map(s=>s.code===r.code?{...s,state:'废止'}:s)}));
});
test('market | normalized codes, industrial aliases, legacy devices and omitted entries',()=>{
  for(const [q,code] of [
    ['GB28181','GB/T 28181-2022'],['ＧＢ／Ｔ　２８１８１—２０２２','GB/T 28181-2022'],
    ['GB/T32960.3','GB/T 32960.3-2025'],['OPC UA','GB/T 33863.8-2017'],
    ['RS-485','GB/T 19582.2-2008'],['modbus tcp','GB/T 19582.3-2008'],
    ['水表','GB/T 36243-2018'],['SL651','SL/T 651-2014'],['IEC104','DL/T 634.5104-2009'],
    ['充电桩','GB/T 27930-2023'],['摄像头','GB/T 28181-2022'],['DL645','DL/T 645-2007'],
    ['EtherCAT','GB/T 31230.4-2014'],['HART','GB/T 29910.4-2013'],['楼控','GB/T 28847.5-2021']
  ])assert.equal(current(q)?.code,code,q);
  // Year is preserved. A stale protocol never inherits the current action.
  assert.equal(select({q:'GB/T 28181-2016'}).length,0);
  assert.equal(select({q:'GB/T 28181—2016',state:''})[0].state,'废止');
  assert.equal(select({q:'GB/T 28181—2016',state:'',level:'use'}).length,0);
  assert.equal(select({q:'GB/T 27930.2-2024'})[0].level,'reference');
  for(const t of ['GB/T 41868-2022','GB/T 32960.3-2016','GB/T 26875.8-2015','GB/T 29910.3-2013','GB/T 18657.2-2002','DL/T 634.5104-2009'])assert.equal(lookup.get(t).level,'reference',t);
  for(const term of ['内扣式消防接口','电子邮件地址','基金业务数据','几何视图交换协议'])assert.equal(select({state:'',q:term}).length,0);
});
test('market | national protocol shortcut excludes guidance and references without losing user filters',()=>{
  const p={...model.defaults(),q:'电力',topic:'电力与计量',level:'use',state:''};
  const only=model.toggleNational(p);
  assert.ok(model.nationalProtocols(only));
  const match=select(only);
  assert.ok(match.length>0);
  assert.ok(match.every(r=>r.standard&&r.group==='协议与接口'&&r.topic===p.topic&&r.cap));
  assert.deepEqual(model.toggleNational(only),p);
  const current=select(model.toggleNational(model.defaults()));
  assert.ok(current.length>400&&current.every(r=>r.standard&&r.state==='现行'&&r.group==='协议与接口'));
  assert.deepEqual(current.filter(r=>r.cap).map(r=>r.code),select({type:'national',level:'use'}).map(r=>r.code));
});
test('market | suggest hidden titles without silently changing the active selection or export',()=>{
  const params=model.toggleNational({...model.defaults(),q:'GB/T 33863.1'});
  const original={...params};
  assert.equal(select(params).length,0);
  assert.deepEqual(model.outsideFilters(rows,params).map(r=>r.code),['GB/T 33863.1-2017']);
  assert.deepEqual(model.outsideFilters(rows,{...params,q:'SL651'}).map(r=>r.code),['SL/T 651-2014']);
  assert.deepEqual(model.outsideFilters(rows,{...params,q:'GB/T 99999.91-2021'}),[]);
  assert.deepEqual(model.outsideFilters(rows,{...params,q:''}),[]);
  assert.deepEqual(params,original);
  assert.equal(select(params).length,0);
});
test('market | retain neighboring parts of device series and keep unrelated titles out',()=>{
  const terms=require('./market-terms.json');
  assert.equal(data.numericQueries,terms.filter(x=>/^\d{4,5}$/.test(x)).length);
  assert.equal(terms.length,new Set(terms).size);
  for (const [query,expected] of [
    ['智能水表','GB/T 36243-2018'],['无线抄读','GB/T 26831.4-2017'],['楼宇控制系统','GB/T 20965-2025'],
    ['CANopen','GB/T 28029.11-2020'],['Sercos','GB/T 38002.2-2022'],['IO-Link','GB/T 15969.9-2021'],
    ['ACKF','GB/T 33863.6-2017'],['FT1.2','GB/T 18657.1-2002'],['GB/T 15969.5','GB/T 15969.5-2002'],
    ['DALI','GB/T 30104.101-2025'],['KNX','GB/T 20965-2025'],['智能电表','DL/T 645-2007']
  ])assert.ok(select({q:query}).some(r=>r.code===expected),query);
  for(const term of ['财务审计','财经信息技术','节能自愿协议','路面损坏视频','管道接口','插头插座','电子文件交换'])assert.equal(select({q:term,state:''}).length,0,term);
  for(const [prefix,family,count] of [['GB/T','19582',3],['GB/T','26831',6],['GB/T','28029',16],['GB/T','30104',33],['GB/T','33863',12]]){
    const familyRows=select({q:prefix+' '+family,state:''});
    assert.ok(familyRows.length>=count,family);
    assert.ok(familyRows.every(r=>r.prefix===prefix&&r.family===family));
  }
  assert.equal(select({q:'GB/T 33863.1',state:''}).length,1); // excludes parts .10, .11, .13
  assert.equal(select({q:'GB/Z 19582.3-2004',state:''})[0]?.level,'reference');
  assert.equal(select({q:'GB/T 19582.3-2004',state:''}).length,0);
  assert.equal(select({q:'GB/T 33863.6-2017',level:'form'}).length,0);
});
test('market | every full standard number resolves to itself; no trial on adjacent editions',()=>{
  for(const row of rows){
    const matches=model.select(rows,{q:row.code});
    assert.equal(matches[0]?.code,row.code);
    assert.ok(!matches.slice(1).some(r=>r.cap&&r.part===row.part&&r.prefix===row.prefix&&r.code!==row.code));
  }
});
test('market | capability and source filters intersect without inflating driver counts',()=>{
  assert.equal(select({level:'use'}).length,Object.keys(model.usable).length);
  assert.deepEqual(select({level:'form'}).map(r=>r.cap.form).sort(),['modbus-rtu','modbus-tcp','opc-ua']);
  assert.equal(select({level:'replay'}).length,5);
  assert.ok(select({level:'decode'}).length>=9);
  assert.ok(select({level:'reference'}).every(r=>r.cap===null));
  assert.deepEqual(select({level:'use',topic:'水利水务',type:'national'}).map(r=>r.code),['GB/T 36243-2018']);
  for(const [key,list] of Object.entries(model.related)){
    assert.ok(lookup.has(key));for(const code of list)assert.ok(lookup.get(code)?.cap);
  }
  const cases=select({level:'use'}).flatMap(r=>r.cap.trials||[]).sort();
  assert.deepEqual(cases,Object.keys(model.trials).sort());
  for(const r of select({level:'replay'}))for(const id of r.cap.examples)assert.ok(fs.statSync(path.resolve(__dirname,'../examples',id+'.txt')).size>0);
});
test('market | raw frame identification needs structure and is never a pass/fail verdict',()=>{
  for(const [kind,t] of Object.entries(model.trials)){
    const expected=['vehicle','bcs'].includes(kind)?'':kind;
    assert.equal(model.candidate(t.sample),expected,kind);
  }
  for(const v of ['0001020304','A0 0F B8 0B 02','<Notify></Notify>','厂家资料\\n01 03 00 00 00','01 03 01 00 00 01 85 F6','0'.repeat(8500)])
    assert.equal(model.candidate(v),'');
  assert.equal(model.candidate('06 80 01 07 00 00 20 41 C8 00 00 28'),'hart');
  assert.equal(model.candidate('68 0E 0E 68 08 01 02 68 91 08 33 33 34 33 AB 89 67 45 2A 16'),'');
  assert.equal(model.candidate('68 0F 0F 68 08 0C 00 0F 01 03 0C 00 81 30 DA 16 00 00 07 DB 16'),'ft12');
});
test('market | only official numbers leave in explicit external links; safe spreadsheet output',()=>{
  for(const q of ['工厂甲','172.16.0.2:502','<svg>','user@host','GB/T 12345 生产线','a/b?station=A'])assert.equal(model.directory(q),'https://std.samr.gov.cn/gb/gbQuery');
  assert.equal(model.directory('GB/T 32960.3-2025'),'https://std.samr.gov.cn/search/stdPage?q=32960.3');
  const visible=select({topic:'汽车与充电',level:'use'});
  const csv=model.csv(visible);
  assert.ok(csv.startsWith('\uFEFF'));assert.equal(csv.trimEnd().split('\r\n').length,visible.length+1);
  assert.ok(visible.every(r=>csv.includes(r.code)&&csv.includes(r.url)));
  assert.ok(!csv.includes('DL/T 645'));
  assert.ok(model.csv([{...rows[0],name:' =CMD(""a"")\na'}]).includes('"\' =CMD'));
});
test('market | build ships compressed local metadata without inserting the directory into the entry page',()=>{
  const target=path.resolve(__dirname,'../../target');
  const payload=fs.readFileSync(path.join(target,'market-index.json.gz'));
  assert.ok(payload.length<100*1024);
  assert.deepEqual(JSON.parse(require('node:zlib').gunzipSync(payload)),data);
  const html=fs.readFileSync(path.join(target,'OrangeBee-Live.html'),'utf8');
  assert.ok(html.includes('id="market"')&&html.includes('market-index.json'));
  assert.ok(!html.includes(data.rows[0].id));
  assert.ok(!fs.readFileSync(path.join(__dirname,'../market.js'),'utf8').includes('innerHTML'));
});
