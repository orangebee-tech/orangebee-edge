'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=n=>fs.readFileSync(path.join(__dirname,'..',n),'utf8');
const css=read('industrial.css');
const script=read('reading.js')+'\n'+read('overview.js').split('const obOverview=')[0];
const {obAssetView,obPointStatus,obValue}=vm.runInNewContext(script+'\n({obAssetView,obPointStatus,obValue})');
function source(channel,asset_id,state='online',value=0,quality='good'){
 return {channel,asset_id,asset_name:'冲压机',name:'冲压机 · '+channel,generation:7,state,running:state!=='stopped',
   latest:{values:[value],quality:[quality],epoch:7,time:123456}};
}
test('overview counts devices, keeps distinct assets with identical names, never guesses missing ids',()=>{
 const groups=obAssetView([source(0,'a'),source(1,'a'),source(2,'b'),source(3,''),source(4,''),source(5,'channel:3')]);
 assert.equal(groups.length,5);assert.equal(groups[0].rows.length,2);assert.equal(groups[0].name,'冲压机');
 assert.equal(groups[0].state,'online');assert.equal(new Set(groups.map(x=>x.id)).size,5);
});
test('one stopped or invalid channel never paints a device normal',()=>{
 const main=source(0,'a');
 for(const other of [source(1,'a','stopped'),source(1,'a','offline'),source(1,'a','online',0,'bad_source'),
        source(1,'a','online',1,'out_of_range'),source(1,'a','online',Infinity),{...main,latest:null},
        {...main,generation:8},{...main,latest:{...main.latest,values:[]}}]){
   assert.equal(obAssetView([main,other])[0].state,'partial')
 }
 assert.equal(obAssetView([source(0,'a','stopped'),source(1,'a','stopped')])[0].state,'stopped');
 for(const state of ['offline','stale','waiting'])assert.equal(obAssetView([source(0,'a',state)])[0].state,state)
});
test('assistant and workbench use the same unit, precision, true zero and quality checks',()=>{
 const format=(r,p={unit:'MPa'})=>obValue({...obPointStatus(r,0),p});
 const first=source(1,'a');assert.equal(format(first),'0 MPa');assert.equal(obPointStatus(first,0).kind,'unchecked');
 assert.equal(format(source(2,'a','online',1.234567891)),'1.234567891 MPa');
 assert.equal(format(first,{type:'bool',name:'运行状态'}),'停止');
 assert.equal(format({...first,generation:9}),'—');
 assert.equal(format(source(1,'a','online',99,'out_of_range')),'—');
 assert.equal(format(source(1,'a','offline')),'—');
 assert.equal(format(source(1,'a','stale')),'—');
 assert.equal(format(source(1,'a','stopped')),'—');
 assert.equal(format({...first,latest:{...first.latest,quality:[]}}),'—');
});
test('normal, warning, fault and neutral states carry accessible text contrast',()=>{
 const tokens=new Map([...css.matchAll(/--ob-([\w-]+):\s*(#[0-9a-f]{3,6})/gi)].map(m=>[m[1],m[2]]));
 const luminance=name=>{
   const hex=tokens.get(name).slice(1);
   const rgb=(hex.length===3?hex.replace(/./g,x=>x+x):hex).match(/../g).map(s=>parseInt(s,16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
   return rgb.reduce((n,c,i)=>n+c*[.2126,.7152,.0722][i],0)
 };
 for(const [text,bg] of [['ink','canvas'],['muted','surface'],['link','surface'],['surface','action'],['dim','rail'],['inverse','raised'],['signal','rail'],
   ...['ok','warn','bad','rest'].map(t=>[t,t+'-bg'])]){
   const [a,b]=[luminance(text),luminance(bg)].sort((x,y)=>y-x);
   assert.ok((a+.05)/(b+.05)>=4.5,text+' on '+bg)
 }
});
test('all built pages use the same CSS, focus, reduced motion and hidden safeguards',()=>{
 for(const name of ['Bot','Live','SignIn','Components']){
  const html=read('../target/OrangeBee-'+name+'.html');
  assert.equal(html.split(css).length,2,name);
  assert.doesNotMatch(html,/@@(LOGO|VERSION|MODE)@@|\/\* SHARED \*\//);
  assert.doesNotMatch(html,/<link[^>]+stylesheet|<script[^>]+src=/);
 }
 assert.match(css,/\[hidden\]\s*\{display:none!important/);
 for(const rule of [':focus-visible','prefers-reduced-motion','forced-colors','--ob-control:36px','--ob-control:40px'])assert.ok(css.includes(rule));
 const cssFiles=css+read('industrial-workbench.css')+read('industrial-assistant.css');
 for(const [,name] of cssFiles.matchAll(/var\((--ob-[\w-]+)/g))assert.ok(css.includes(name+':'),name)
});
test('four module labels, destinations and line icons stay in sync',()=>{
 const {navigation}=require('../modules.cjs');
 const assistant=navigation(true),workbench=navigation(false);
 for(const [group,id,name] of [['library','edge','设备接入'],['watch','watch','实时监控'],['alarms','alarms','报警管理'],['twin','twin','数字孪生']]){
   assert.ok(assistant.includes('href="/#'+id+'"'));assert.ok(workbench.includes('data-view="'+group+'"'));
   for(const h of [assistant,workbench])assert.ok(h.includes('<span>'+name+'</span>'))
 }
 for(const [kind,nav] of [['Bot',assistant],['Live',workbench]]){
   const html=read('../target/OrangeBee-'+kind+'.html');
   assert.ok(html.includes(nav));assert.equal((nav.match(/class="obNavIcon"/g)||[]).length,kind==='Bot'?5:4);
   if(kind==='Bot')assert.ok(nav.includes('href="/#storage"'));
   else{
     assert.doesNotMatch(nav,/系统设置/);
     assert.equal((html.match(/id="obGlobalSettings"/g)||[]).length,1)
   }
   assert.equal(html.split('function obPointStatus(').length,2);
   assert.equal(html.split('const obValue=').length,2)
 }
});
test('offline component guide has no service actions and builds with the real design system',()=>{
 const html=read('../target/OrangeBee-Components.html'),body=html.split('<script>')[1].split('</script>')[0];
 assert.doesNotMatch(body,/fetch\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|document\.cookie/);
 assert.ok(html.includes('工业界面组件规范'));new vm.Script(body);
 for(const f of ['overview.js','reading.js','daily.js','field-ui.js','suite.js','bot.js'])new vm.Script(read(f).replace('/* EXAMPLE */',()=>read('example.json')),{filename:f})
});
