'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=name=>fs.readFileSync(path.resolve(__dirname,'..',name),'utf8');
const source=read('navigation.js');
const config=vm.runInNewContext(source.slice(0,source.indexOf('const nav7='))+
  '\n({groups7,routes7,details7,base7,needsDevices7})',{efPages:['edge','onboard','sources','assets','tags','strategy','diagnose','versions','watch','signals','inspect','device','trend','storage','preferences']});
const fixed={
  '设备接入':['设备管理','协议市场'],
  '实时监控':['设备状态','实时读数','趋势分析','生产看板'],
  '报警管理':['当前报警','历史记录','报警规则'],
  '数字孪生':['产线总览','装配设计','工位绑定','历史回放'],
  '系统设置':['数据存储','备份与恢复','工作台设置']
};
const details={
  edge:'onboard device engineering inspect sources assets tags strategy diagnose studio channel map audit monitor library live forge',
  watch:'quality'
};
test('only sixteen fixed destinations are tabs, including three global settings tabs, all existing deep links have one owner',()=>{
  const ids=new Set();
  for(const [group,name,tabs] of config.groups7){
    assert.deepEqual(Array.from(tabs,([,title])=>title),fixed[name]);
    for(const [tab] of tabs){
      assert.ok(!ids.has(tab));ids.add(tab);
      assert.equal(config.routes7.get(tab).group,group);
      assert.equal(config.routes7.get(tab).tab,tab);
    }
  }
  assert.equal(ids.size,16);
  for(const [owner,list] of Object.entries(details)){
    const expected=list.split(' ').sort();
    assert.deepEqual(Array.from(config.details7[owner],row=>row[0]).sort(),expected);
    for(const id of expected){
      const page=config.routes7.get(id);
      assert.ok(!ids.has(id));ids.add(id);
      assert.equal(page.group,config.routes7.get(owner).group);
      assert.equal(page.tab,owner);
    }
  }
  assert.equal(ids.size,config.routes7.size);
});
test('same module retains the exact DOM buttons and one keyboard stop on every tool and return',()=>{
  class Element {
    constructor(text,click){this.textContent=text;this.click=click;this.attributes={};this.dataset={};this.children=[];this.classList={toggle(){}}}
    setAttribute(name,value){this.attributes[name]=value}
    getAttribute(name){return this.attributes[name]}
    replaceChildren(...buttons){this.children=buttons}
    matches(s){return s==='[role=tab]'&&this.attributes.role==='tab'}
    focus(){this.focused=true}
  }
  const ids=Object.fromEntries(['tabs7','panel7','return7','returnLabel7'].map(id=>[id,Object.assign(new Element(),{id})]));
  const location={hash:'',pathname:'/'},history={visits:[],pushState(state,_,hash){this.visits.push(hash);this.state=state;location.hash=hash},replaceState(state,_,hash){this.state=state;location.hash=hash}};
  const ctx={document:{body:new Element()},location,history,window:{addEventListener(){}},channels:[],efPages:[],
    $:id=>ids[id],all:()=>[],action:(label,fn)=>new Element(label,fn),write:(id,label)=>ids[id].textContent=label};
  const api=vm.runInNewContext(source.slice(0,source.indexOf('function inline7')).replace('placeDraftTools7();','')+
    '\n({show:setTabs7,menu:menu7})',ctx);
  ctx.go=api.show;
  for(const [,name,tabs] of config.groups7){
    api.show(tabs[0][0]);const buttons=ids.tabs7.children;
    assert.deepEqual(Array.from(buttons,b=>b.textContent),fixed[name]);
    for(const [id] of tabs){
      for(const child of [id,...Array.from(config.details7[id]||[],r=>r[0]),id]){
        api.show(child);api.show(child);
        assert.equal(ids.tabs7.children,buttons);
        const selected=buttons.filter(b=>b.getAttribute('aria-selected')==='true');
        assert.equal(selected.length,1);assert.equal(selected[0].dataset.workTab,id);
        assert.equal(selected[0].id,ids.panel7.getAttribute('aria-labelledby'));
        assert.equal(selected[0].getAttribute('aria-controls'),'panel7');
        assert.equal(buttons.filter(b=>b.tabIndex===0).length,1);
        assert.equal(selected[0].tabIndex,0);
        assert.equal(ids.return7.hidden,id===child);
        assert.ok(buttons.every(b=>!b.hidden&&b.dataset.tab===undefined));
      }
    }
    const visits=history.visits.length;
    buttons.at(-1).click();api.menu();assert.equal(visits,history.visits.length);
    const key=(target,key)=>ids.tabs7.onkeydown({target,key,preventDefault(){}});
    key(buttons.at(-1),'ArrowRight');assert.equal(buttons[0].tabIndex,0);
    key(buttons[0],'ArrowLeft');assert.equal(buttons.at(-1).tabIndex,0);
    key(buttons.at(-1),'Home');assert.equal(buttons[0].tabIndex,0);
    key(buttons[0],'End');assert.equal(buttons.at(-1).tabIndex,0);
  }
  // Nested detail links retain a step-by-step browser history and a direct parent action.
  api.show('edge');api.show('studio');api.show('map');
  history.length=history.visits.length+1;
  let jump=0;history.go=distance=>{jump=distance};
  ids.return7.onclick();assert.equal(jump,-2);
  assert.equal(ids.return7.getAttribute('aria-label'),'返回设备管理');
  jump=0;ids.tabs7.children[0].click();assert.equal(jump,-2);
  // A standalone bookmark has no owned parent in the browser history.
  history.state=null;location.hash='#quality';api.menu();
  const depth=history.visits.length;
  ids.return7.onclick();
  assert.equal(location.hash,'#watch');assert.equal(history.visits.length,depth);
  location.hash='#unknown';api.menu();assert.equal(location.hash,'#edge');
});
test('no-device routes keep their section instead of jumping to onboarding',()=>{
  for(const id of ['trend','production','rules','mapping','replay','alarms','twin'])assert.ok(config.needsDevices7(id));
  for(const id of ['onboard','market','engineering','edge','watch','signals','studio','forge','map','versions','assembly'])assert.equal(config.needsDevices7(id),false);
  assert.match(read('live.js'),/needsDevices7\(target\)\?'empty7':base7\(target\)/);
  assert.doesNotMatch(read('live.js'),/target='onboard'/);
});
test('one local tab loads only the requested screen, without forcing a new window or persisting conversations',()=>{
  const allIds=new Set(),versions=new Set();
  for(const [name,key] of [['Live','workbench'],['Bot','assistant']]){
    const html=read('../target/OrangeBee-'+name+'.html');
    const parts=html.split('<script>/* ORANGEBEE_SCREEN */');
    assert.equal(parts.length,2);assert.doesNotMatch(parts[0],/sessionStorage|localStorage|window\.open\(/);
    const js=parts[1].split('</script>')[0];
    const entries=[];
    vm.runInNewContext(js,{window:{obShell7:{install:(...args)=>entries.push(args)}}});
    assert.equal(entries.length,1);
    const [screen,version,css,markup,init]=entries[0];
    assert.equal(screen,key);versions.add(version);
    assert.ok(css.includes(read('industrial.css')));assert.equal(typeof init,'function');
    assert.doesNotMatch(markup,/target="_blank"|<script/i);
    for(const [,id] of markup.matchAll(/<[^>]*\bid="([^"]+)"/g)){
      assert.ok(!allIds.has(id),'duplicate id '+id);allIds.add(id)
    }
    assert.equal(markup.includes('id="bot"'),key==='assistant');
    assert.equal(markup.includes('id="tabs7"'),key==='workbench')
  }
  assert.equal(versions.size,1);
  for(const f of ['modules.cjs','bot.js','overview.js','navigation.js','app-shell.js']){
    assert.doesNotMatch(read(f),/_blank|window\.open\(/);
  }
});
