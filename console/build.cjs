const fs=require('node:fs'), {execFileSync}=require('node:child_process');
const path=require('node:path');
process.chdir(__dirname);
const wasm='../target/edge-web.wasm';
fs.mkdirSync('../target',{recursive:true});
execFileSync('rustc',['bridge.rs','--target','wasm32-unknown-unknown','--edition=2021','--crate-type=cdylib','-C','opt-level=s','-C','lto=yes','-C','strip=symbols','-C','panic=abort','-o',wasm],{stdio:'inherit'});
const file=p=>fs.readFileSync(p,'utf8');
const demo=Object.fromEntries(['before','after','example'].map(n=>[n,file('../'+n+'.txt')]));
const dest=process.argv[2]||'../target/OrangeBee-Edge.html';
const html=file('shell.html')
  .replace('/*LOGO*/',()=>fs.readFileSync('company.png').toString('base64'))
  .replace('<!--WORKSPACE-->',()=>file('workspace.html').replace('<!--EQUIPMENT-->',()=>file('equipment.svg')))
  .replace('<!--CELL-->',()=>file('cell.svg'))
  .replace('/*CSS*/',()=>file('ui.css')+'\n'+file('workspace.css'))
  .replace('/*ENGINE*/',()=> 'const samples='+JSON.stringify(demo)+', module64="'+fs.readFileSync(wasm).toString('base64')+'";')
  .replace('/*UI*/',()=>file('planner.js')+'\n'+file('ui.js')+'\n'+file('workspace.js'));
fs.writeFileSync(path.resolve(dest),html);
console.log('Built',path.resolve(dest),Buffer.byteLength(html),'bytes');
