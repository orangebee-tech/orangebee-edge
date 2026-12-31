'use strict';
const fs=require('node:fs'), path=require('node:path'),{execFileSync}=require('node:child_process');
process.chdir(__dirname);
const target=path.resolve('../../target');
fs.mkdirSync(target,{recursive:true});
const wasm=path.join(target,'view-alarm.wasm');
execFileSync('rustc',['core.rs','--edition=2021','--target','wasm32-unknown-unknown','--crate-type=cdylib','-C','opt-level=z','-C','strip=symbols','-C','panic=abort','-o',wasm],{stdio:'inherit'});
const source=name=>fs.readFileSync(name,'utf8'), b64=file=>fs.readFileSync(file).toString('base64');
const morning=JSON.stringify(JSON.parse(source('morning.json'))).replace(/</g,'\\u003c');
const doc=source('review.html').replace('/*style*/',()=>source('operations.css'))
.replace('LOGODATA',()=>b64('../../console/company.png'))
.replace('/*runtime*/',()=> 'const core=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(atob("'+b64(wasm)+'"),c=>c.charCodeAt(0)))).exports;\nconst morning='+morning+';\n'+source('data.js')+'\n'+source('app.js'));
const output=path.join(target,'OrangeBee-View-Alarm.html');
fs.writeFileSync(output,doc);
console.log('Offline review',Buffer.byteLength(doc),'bytes / Rust WASM',fs.statSync(wasm).size,'bytes');
