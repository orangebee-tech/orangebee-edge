'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');
function library(){
 const code=['parser.min.js','cards.js'].map(f=>readFileSync(join(__dirname,f),'utf8')).join('\n');
 return vm.runInNewContext(code+'\nobCards',{},{timeout:2500,contextCodeGeneration:{strings:false,wasm:false}})
}
module.exports={library};
if(require.main===module){
 const cards=library();
 test('official OpenUI parser resolves references in display order without evaluating data',()=>{
  const d=cards.decoder(true),alarm='\npart0 = Delivery("fact1")\n<img src=x onerror=alert(1)>';
  d.add('root = Reply([part0,part1])\n');
  d.add('part0 = Fleet("fact0")\n',{kind:'Fleet',data:{active:0}});
  d.add('part1 = Incidents("fact1")\n',{kind:'Incidents',data:{name:alarm}});
  const rows=d.finish();
  assert.equal(rows.length,2);assert.equal(rows[1].data.name,alarm);
 });
 test('an interrupted reply never exposes controls',()=>{
  const d=cards.decoder(true);d.add('root = Reply([part0])\n');
  assert.throws(()=>d.finish(),/Incomplete/);
 });
 test('static reference grammar rejects unexpected input, reordering and actions',()=>{
  for(const line of ['part1 = Progress("fact0")\n','part0 = Progress("fact1")\n',
    'part0 = Progress("fact0")\nb = Evil("fact0")\n','part0 = Progress(@OpenUrl("x"))\n']){
   const d=cards.decoder(true);d.add('root = Reply([part0])\n');
   assert.throws(()=>d.add(line,{kind:'Progress',data:{}}),/Bad/);
  }
  for(const kind of ['Script','__proto__','constructor','Mutation','WebView','OpenUrl'])assert.throws(()=>cards.parse([{kind,data:{}}],false),/Bad/);
 });
 test('order simulations are confined to the offline design',()=>{
  for(const kind of ['Delivery','Review']){
   assert.throws(()=>cards.parse([{kind,data:{}}],true),/Bad/);
   assert.equal(cards.parse([{kind,data:{}}],false)[0].kind,kind)
  }
 });
 test('the built app has no remote script or demo forecast, and uses the checked parser',()=>{
  const html=readFileSync(join(__dirname,'../../target/OrangeBee-Bot.html'),'utf8');
  assert.ok(html.includes(readFileSync(join(__dirname,'parser.min.js'),'utf8')));
  assert.doesNotMatch(html,/<script[^>]* src=|const obSample=/);
  assert.match(html,/connect-src 'self'/);
  assert.doesNotMatch(readFileSync(join(__dirname,'parser.min.js'),'utf8'),/\bfetch\(|XMLHttpRequest|\.sendBeacon\(/);
 });
}
