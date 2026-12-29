const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const file=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const before=file('before.txt'),after=file('after.txt'),bad=file('example.txt');
const binary=fs.readFileSync(path.join(__dirname,'../target/edge-web.wasm'));
const mod=new WebAssembly.Module(binary);
const wasm=new WebAssembly.Instance(mod).exports;
function inspect(a,b,first=false){
 const left=Buffer.from(a),right=Buffer.from(b);
 const input=Buffer.concat([left,right]);
 const addr=wasm.reserve_input(input.length);
 new Uint8Array(wasm.memory.buffer,addr,input.length).set(input);
 const len=wasm.inspect_maps(left.length,+first);
 return Buffer.from(wasm.memory.buffer,wasm.output_ptr(),len).toString('utf8').trimEnd().split('\n')
}
test('no host imports',()=>assert.deepEqual(WebAssembly.Module.imports(mod),[]));
test('a blank baseline is rejected by default',()=>assert.match(inspect('',before)[0],/^ERR/));
test('initial setup only by explicit opt-in',()=>assert.equal(inspect('',before,true)[0],'OK\t0\t5\t5'));
test('fail closed on missing candidate',()=>assert.match(inspect(before,'')[0],/^ERR/));
test('reports each conflict and blocks diff',()=>{
 const r=inspect(before,bad);
 assert.equal(r[0],'ERR\t0\t3');
 assert.match(r.join(' '),/第 4 行/);
});
test('swapped addresses ordered by source row',()=>{
 const r=inspect(before,after);
 assert.equal(r[0],'OK\t5\t5\t2');
 assert.match(r[1],/第 2 行.*GUN_A.*DBD0 → .*DBD4/);
 assert.match(r[2],/第 3 行.*GUN_B.*DBD4 → .*DBD0/);
});
test('renamed asset triggers removal and addition',()=>{
 const r=inspect(before,before.replace('GUN_A','GUN_C'));
 assert.equal(r[0],'OK\t5\t5\t2');
 assert.match(r.join(' '),/新增/); assert.match(r.join(' '),/移除/);
});
test('reordered rows unchanged',()=>{const [h,...rows]=before.trim().split('\n');assert.equal(inspect(before,[h,...rows.reverse()].join('\n'))[0],'OK\t5\t5\t0')});
test('malformed input guard',()=>{assert.equal(wasm.reserve_input(4000001),0);wasm.reserve_input(0);assert.equal(wasm.inspect_maps(1,0),0)});
test('staleness changes at TTL',()=>{
 assert.equal(wasm.quality(1,1,7999,8000),0);assert.equal(wasm.quality(1,1,8000,8000),2);
 assert.equal(wasm.quality(1,1,8001,8000),2);
});
test('lost link takes precedence over staleness, which overrides invalid',()=>{
 assert.equal(wasm.quality(0,0,9000,8000),3);assert.equal(wasm.quality(1,0,9000,8000),2);assert.equal(wasm.quality(1,0,1000,8000),1);
});
test('5000 rows and reuse after large payload',()=>{
 const header=before.split('\n')[0].trim();
 const table=(prefix,n)=>[header,...Array.from({length:n},(_,i)=>'GUN'+i+',temperature,'+prefix+i+',float,°C')].join('\n');
 assert.equal(inspect(table('PLC1.A',5000),table('PLC1.B',5000)).length,5001);
 assert.match(inspect('',table('PLC1.A',5001),true)[0],/^ERR/);
 assert.equal(inspect(before,after).length,3);
});
