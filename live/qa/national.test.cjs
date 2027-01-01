'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8')
const example=name=>read('examples/'+name+'.txt')
const files=vm.runInNewContext(read('protocol-files.js')+'\n;obProtocolFiles')
const parse=t=>files.inspect(t,'协议摘录.txt','txt')[0]
const plain=x=>JSON.parse(JSON.stringify(x))
const q='01 03 01 00 00 01 85 F6',r='01 03 02 02 F2 38 A1'
const ft=example('gb-remote-count').split('上行报文：')[1].split('\n')[0].trim()
const water=example('gb-meter-variable').split('上行报文：')[1].split('\n')[0].trim()
test('standards | raw pairs, TX/RX and full-width punctuation do not assume a unit',()=>{
  for(const text of [q+'\n'+r,'TX: '+q+'\nRX: '+r,'Command: '+q+'\nResponse: '+r,'发送码：'+q+'\n返回码：'+r,'请求：'+q+'\n响应：'+r]){
    const v=parse(text)
    assert.equal(v.protocol,'gb-modbus')
    assert.equal(v.transport,'auto')
    assert.deepEqual(plain(v.frames[0]),{line:1,responseLine:2,request:q.replaceAll(' ',''),raw:r.replaceAll(' ',''),fields:[],refs:[],holdout:false})
  }
})
test('standards | explicit 16-bit register, decimal factor and signed temperature',()=>{
  const v=parse('只读 | 0x 0 1 0 2 | 温度 | 有符号整型，16位 | 单位：0.1℃，响应时间100ms\n主机：01 03 01 02 00 01 24 36\n从机：01 03 02 01 2C B8 09\n说明：数值转换成十进制为30.0℃。')
  assert.deepEqual(plain(v.frames[0].fields),[{address:258,name:'温度',kind:'i16',decimals:1,unit:'℃'}])
  assert.deepEqual(plain(v.frames[0].refs),[{value:'30.0',unit:'℃'}])
  assert.equal(parse(example('gb-level-rtu')).frames[5].fields.length,0)
})
test('standards | TCP function 04, typed pairs, bit coils and labelled holdout',()=>{
  const v=parse(example('gb-pump-tcp'))
  assert.equal(v.transport,'tcp')
  assert.equal(v.frames[0].refs.length,10)
  assert.equal(v.frames[1].fields[2].kind,'f32cdab')
  assert.equal(v.frames[1].refs[1].unit,'m³')
  assert.equal(v.frames[3].refs[2].unit,'m³/h')
  assert.deepEqual(plain(v.frames.map(x=>x.holdout)),[false,false,true,true])
  const c=parse(example('gb-contact-rtu'))
  assert.equal(c.transport,'rtu')
  assert.deepEqual(plain(c.frames[0].refs),[{value:'0'},{value:'1'}])
})
test('standards | unknown 101 address widths remain unconfirmed',()=>{
  const v=parse(ft)
  assert.equal(v.protocol,'gb-ft12')
  assert.equal(v.widths,null)
  const x=parse('Link address = 2 octets, COT = 1 octet, ASDU address = 2 octets, IOA address = 2 octets\n'+ft)
  assert.deepEqual(plain(x.widths),[2,1,2,2])
  assert.deepEqual(plain(parse(example('gb-remote-count')).widths),[2,1,2,2])
  assert.throws(()=>parse('地址宽度：2,1,2,4\n'+ft),/宽度/)
  assert.throws(()=>parse('地址宽度：1,1,1,1\n'+example('gb-remote-count')),/冲突/)
})
test('standards | wired 72 and 73 water replies stay distinct from 101',()=>{
  for(const name of ['gb-meter-variable','gb-meter-fixed']){
    const v=parse(example(name))
    assert.equal(v.protocol,'gb-mbus')
    assert.equal(v.frames[1].holdout,true)
    assert.equal(parse(v.frames[0].raw).protocol,'gb-mbus')
  }
  assert.equal(parse('响应：'+water).protocol,'gb-mbus')
  assert.throws(()=>parse('协议：Wireless M-Bus\n'+water))
  assert.throws(()=>parse('协议：GB/T 36243-2017\n'+water),/年份/)
  assert.throws(()=>parse(water+'\n测点：1,测试,u16,0,L'),/覆盖/)
  assert.throws(()=>parse('地址宽度：2,1,2,2\n'+water),/宽度/)
})
test('standards | incomplete, oversized, mixed and unsupported definitions are rejected',()=>{
  for(const bad of [
    '请求：'+q,'请求：'+q+'\n请求：'+q+'\n响应：'+r,q+'\n'+r+'\n01030',
    q+'\n'+r+'\n参照：0/2',q+'\n'+r+'\n参照：1\n参照：2',
    q+'\n'+r+'\n验收请求：'+q+'\n响应：'+r+'\n'+q+'\n'+r,
    q+'\n'+r+'\n测点：256,处理距离,u16,7,mm',
    q+'\n'+r+'\n地址宽度：2,2,2,2',
    '协议：GB/T 19582.2-1999\n'+q+'\n'+r,
    '协议：Modbus ASCII\n'+q+'\n'+r,
    '协议：Modbus TCP RTU\n'+q+'\n'+r,
    '远动 101\n请求：'+q+'\n响应：'+r,
    (q+'\n'+r+'\n').repeat(41),'请求：'+q+'\n响应：01 Z3',
    '协议：Modbus RTU\n'+q+'\n'+r+'\n'+'A'.repeat(16400)
  ])assert.throws(()=>parse(bad),bad.substring(0,130))
})
test('standards | M21F preserves five minute rainfall, water level and voltage',()=>{
  const v=parse(example('sl651-m21f'))
  assert.equal(v.kind,'sl651')
  assert.equal(v.frames[0].refs.find(x=>x.code==='22').value,'4.0')
  assert.equal(v.frames[1].refs.find(x=>x.code==='22').unit,'mm')
  assert.equal(v.frames[1].holdout,true)
  assert.equal(v.frames[0].raw.slice(16,20),'0000')
  assert.equal(parse(files.sampleTable).kind,'modbus')
  assert.equal(parse(read('example.json')).kind,'frame')
})
test('standards | bad checksum demo keeps the original check byte',()=>{
  const v=parse(example('gb-remote-bad'))
  assert.equal(v.frames[0].raw.slice(-4),'8516')
  assert.equal(v.frames[0].raw.length,98)
})

test('standards | only an explicit 16-bit tag may declare a raw interval',()=>{
 const t=example('gb-transmitter-rtu')
 const v=parse(t),f=v.frames[0].fields[0]
 assert.deepEqual([f.rawMin,f.rawMax],[1,65534])
 assert.equal(v.frames[1].fields.length,0)
 for(const bad of ['1,1,65534','0,3,2','0,-1,200','0,1,65536','0,1.0,4','0,1,2\n原码范围：0,1,2']){
    assert.throws(()=>parse(t.replace('0,1,65534',bad)),/原码范围/)
 }
 assert.throws(()=>parse(t+'\n原码范围：0,1,2'),/原码范围/)
})
