const fs=require('node:fs');
const {performance}=require('node:perf_hooks');
const wasm=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(__dirname+'/../target/edge-web.wasm'))).exports;
function run(n){
 const make=prefix=>['asset,property,address,type,unit',...Array.from({length:n},(_,i)=>'GUN'+i+',temperature,PLC.'+prefix+i+',float,°C')].join('\n');
 const current=make('A'),next=make('B');
 const run=()=>{
    const left=Buffer.from(current),right=Buffer.from(next);
    const addr=wasm.reserve_input(left.length+right.length);
    const mem=new Uint8Array(wasm.memory.buffer);
    mem.set(left,addr);mem.set(right,addr+left.length);
    const len=wasm.inspect_maps(left.length,0);
    const output=Buffer.from(wasm.memory.buffer,wasm.output_ptr(),len).toString().trimEnd().split('\n');
    if(output.length!==n+1||!output[0].startsWith('OK'))throw Error(output[0]);
 };
 for(let i=0;i<30;i++)run();
 const times=Array.from({length:300},()=>{const t=performance.now();run();return performance.now()-t}).sort((a,b)=>a-b);
 console.log(n,'rows per table, ms: P50',times[149].toFixed(2),'P95',times[284].toFixed(2),'P99',times[296].toFixed(2),'linear memory bytes',wasm.memory.buffer.byteLength);
}
console.log(process.platform,process.arch,process.version);
[5,1000,5000].forEach(run);
