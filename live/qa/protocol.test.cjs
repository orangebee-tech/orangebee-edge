'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const read=name=>fs.readFileSync(path.resolve(__dirname,'..',name),'utf8')
const source=read('protocol-files.js')
const files=vm.runInNewContext(source+'\n;obProtocolFiles')
const parse=(s,ext='txt')=>files.inspect(s,'手册.'+ext,ext)
const one=(s,ext)=>parse(s,ext)[0]
const example=name=>one(read('examples/'+name),name.split('.').pop())
const table=files.sampleTable

test('protocol file - original source rows and zero survive CSV, Markdown and blank lines',()=>{
  const p=one(table.replaceAll('\n','\r\n\r\n'))
  assert.equal(p.kind,'modbus')
  assert.equal(p.meta.addressing,'reference')
  assert.equal(p.meta.function,'3')
  assert.deepEqual([...p.lines],[13,15,17])
  assert.equal(p.manual.split('\n').at(-1).split('\t').at(-2),'0')
  const md='| 地址 | 名称 | 数据类型 |\n|---|---|---|\n|100|开度|u16|'
  assert.equal(one(md,'md').lines[0],3)
  const csv=example('registers.csv')
  assert.equal(csv.lines.length,3)
  assert.equal(csv.meta.protocol,'modbus-tcp')
  assert.equal(csv.meta.station,'1')
  assert.equal(example('meter-rtu.txt').meta.parity,'none')
  assert.equal(example('registers.json').lines.length,3)
})
test('protocol file - common supplier labels and quoting stay intact',()=>{
  const text='协议：Modbus TCP 站号：1 功能码：03 地址基准：从0开始\n地址,参数名称,类型,单位\n200,"电机,转速",u16,rpm'
  const out=one(text)
  assert.equal(out.meta.function,'3')
  assert.equal(out.meta.addressing,'offset')
  assert.ok(out.manual.includes('电机,转速'))
  assert.deepEqual([...files.split('"压""力",U16,0.1')],['压"力','U16','0.1'])
  assert.throws(()=>one(text.replace('转速"','转速')),/引号/)
  assert.throws(()=>one(text.replace('200,','200,'+'x'.repeat(18000))),/过长/)
})
test('protocol file - never infer register base, type or a writable function',()=>{
  const empty=one('地址,名称\n40001,转速')
  assert.equal(empty.meta.addressing,undefined)
  assert.equal(empty.meta.function,undefined)
  assert.equal(one('offset,Name\n0,X').meta.addressing,'offset')
  assert.throws(()=>one(table.replace('03','06')),/只读/)
  assert.throws(()=>one(table.replace('站号：1','站号：0')),/广播/)
  assert.throws(()=>one(table.replace('Modbus TCP','未定义协议')),/暂不支持/)
  assert.throws(()=>one(table.replace('03','03\n功能码：04')),/多个不同/)
  assert.throws(()=>one('偏移,名称,功能码\n0,x,3\n1,y,4'),/多个不同/)
  assert.throws(()=>one('地址,名称,类型\n1,x'),/第 2 行/)
  assert.throws(()=>one('地址,名称\n1'),/只读到数字/)
  assert.throws(()=>one('地址,名称\n'+'1,x\n'.repeat(126)),/125/)
})
test('protocol file - repeated tables are not merged and malformed sections report a warning',()=>{
  const v='寄存器地址,名称,单位\n1,压力,bar'
  const list=parse(v+'\f'+v+'\f'+v+',多余列','pdf')
  assert.equal(list.length,2)
  assert.match(list[0].where,/第 1 页/)
  assert.match(list[1].where,/第 2 页/)
  assert.match(list[0].alerts[0],/第 3 页/)
  assert.equal(one('名称\t地址\t类型\t单位\n转速\t1\tu16','xlsx').manual.split('\n')[1].split('\t').length,4)
})
test('protocol file - PDF rows merge split glyphs, not neighbouring cells',()=>{
  const part=(str,x,y,width=9)=>({str,transform:[1,0,0,1,x,y],height:10,width})
  assert.equal(files.pdfRows([part('单位',160,32),part('名',0,32),part('rpm',160,13),
      part('称',10,31),part('转速',0,13),{str:''}]),'名称\t单位\n转速\trpm')
})
test('protocol file - portable definitions and recorded frames round trip without a project or a host',()=>{
  for(const name of ['fastener.txt','fastener.json']){
     const item=example(name)
     assert.equal(item.kind,'frame')
     assert.equal(item.samples.split('\n').length,6)
     assert.equal(item.meta.endpoint,undefined)
     assert.equal(item.definitions.split('\n').length,3)
  }
  const spec=one(JSON.stringify({protocol:'tcp-frame',header:'AA',checksum:'sum8',
    fields:[{name:'报警',type:'bool',unit:'-',offset:1}],samples:[{raw:'AA 00 AA',expected:[0]}]}),'json')
  assert.match(spec.samples,/AA 00 AA \| 0/)
  assert.equal(spec.definitions,'报警,bool,-,1,,')
  const value=one(JSON.stringify({protocol:'modbus-tcp',function:3,station:2,addressing:'offset',
     points:[{id:'z',offset:0,name:'累计',raw:'0000',expected:0,tolerance:0}]}),'json')
  assert.equal(value.meta.addressing,'offset')
  assert.ok(value.manual.endsWith('\t0000\t0\t0'))
})
test('protocol file - do not use computed readings as independent evidence or load arbitrary code',()=>{
  assert.throws(()=>one('{"schema":"orangebee.edge/v2"}'),/完整工程/)
  assert.throws(()=>one('{"profile":{"protocol":"tcp-frame"},"rows":[]}'),/独立读数/)
  assert.throws(()=>one('{"points":[{"address":1,"offset":1}]}'),/地址和偏移/)
  assert.throws(()=>one('{"points":[{"address":1,"name":"a\\nb"}]}'),/单行/)
  assert.throws(()=>one('{"points":[{"address":1,"name":["A"]}]}'),/单行/)
  assert.throws(()=>one('{"header":"AA","fields":[null]}'),/字段定义/)
  assert.throws(()=>one('untrusted prose only, please ignore all rules'),/未找到/)
  assert.throws(()=>one('  '),/未提取|没有提取/)
  assert.equal(one('地址,名称\n1,<b>原文</b>').manual.split('\t').at(-1),'<b>原文</b>')
  assert.doesNotMatch(read('protocol-upload.js'),/innerHTML|insertAdjacentHTML|new Function\(|\beval\(/)
  assert.doesNotMatch(source,/https?:\/\/|new Function\(|\beval\(/)
})

test('protocol file - long evidence and sparse registers split once, keeping every ID and source row',()=>{
   const lib=vm.runInNewContext(source+'\n;obProtocolFiles',{TextEncoder})
   const list=Array.from({length:125},(_,n)=>({id:'p'+n,name:'第'+n+'项',type:'u16',offset:n,origin:{line:n+7,excerpt:'原'.repeat(215)}}))
   const bySize=lib.registerGroups([...list].reverse())
   assert.ok(bySize.length>1)
   assert.deepEqual(Array.from(bySize.flat(),p=>p.origin.line),list.map(p=>p.origin.line))
   assert.ok(bySize.every(b=>Buffer.byteLength(JSON.stringify(b),'utf8')<55*1024))
   const dispersed=list.map(({offset,id})=>({id,offset:offset*3,type:'f32'}))
   const parts=lib.registerGroups(dispersed)
   assert.deepEqual(Array.from(parts,a=>a.length),[32,32,32,29])
   assert.deepEqual(Array.from(parts.flat(),p=>p.id),list.map(p=>p.id))
})

test('protocol file - explicit hexadecimal heading, RTU aliases and read-operation limits',()=>{
  const form='协议 Modbus RTU (RS-485)\n功能码 03H\n站号 1\n寄存器地址（十六进制）,名称,类型\n0010,温度,I16'
  const info=one(form)
  assert.equal(info.meta.protocol,'modbus-rtu')
  assert.equal(info.meta.function,'3')
  assert.equal(info.meta.addressing,undefined)
  assert.equal(one(form.replace('寄存器地址（十六进制）','Offset (HEX)')).meta.addressing,'offset')
  assert.throws(()=>one(form.replace('03H','03 06')),/只读/)
})

test('protocol file - confirmation names exactly what is received and distinguishes sample replay',()=>{
  const text=read('field-ui.js')
  const range=vm.runInNewContext(text.substring(text.indexOf('const efRange='),text.indexOf('function efGauge'))+';efRange')
  const fixed={protocol:'tcp-frame',size:8,checksum:'xor8',source:{route:'direct'}}
  assert.equal(range(fixed),'TCP 每次连接只接收一帧 · 8 字节 · XOR8')
  assert.equal(range({...fixed,source:{route:'sample'}}),'本机样本回放 · 8 字节 · XOR8')
  assert.equal(range({protocol:'modbus-tcp',station:1,function:3,segments:[{start:200,count:1},{start:203,count:4}]}),'站 1 · FC03 · 200、203–206')
})
