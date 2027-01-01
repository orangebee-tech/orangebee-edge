;(()=>{
'use strict';
const el=id=>document.getElementById('ob'+id);
const live=document.getElementById('bot').dataset.mode==='live';
const newNode=(tag,text='',cls='')=>{const x=document.createElement(tag);x.className=cls;x.textContent=text;return x};
const feed=el('Feed'),input=el('Ask'), btn=el('Send');
const dayOf=at=>Math.floor((at+28800000)/86400000);
const clock=minutes=>[Math.floor(minutes/60),minutes%60].map(i=>String(i).padStart(2,'0')).join(':');
const time=at=>new Date(at+28800000).toISOString().slice(5,16).replace('T',' ');
const storageKey='orangebee.demo.bot.v1';
const preview=['中午要交付 40 台，预计还差 4 台。','仓库已备 28 台，焊装一线预计还能完成 8 台。','先确认仓库能否调拨 4 台，再决定是否加班。'];
const defaults=live?['生产进度怎么样？','谁在处理报警？','最近有重新采集吗？']:['查看各线进度','谁在跟进？','如果设备断线呢？'];
const bot=document.getElementById('bot');
const {icon,button}=obCards;
bot.querySelectorAll('[data-icon]').forEach(b=>b.prepend(icon(b.dataset.icon)));
function menu(show){
 bot.classList.toggle('obShow',show);el('Shade').hidden=!show;
 el('Menu').setAttribute('aria-expanded',String(show));
 if(show)el('Hide').focus()
}
el('Menu').onclick=()=>menu(true);
el('Shade').onclick=el('Hide').onclick=()=>menu(false);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!bot.hidden)menu(false)});
el('Rail').addEventListener('click',e=>{if(e.target.closest('button,a'))menu(false)});
const left=(parent,key,label,run)=>{
 const b=typeof run==='string'?newNode('a',label):button(label,run);
 if(typeof run==='string')b.href=run;
 b.prepend(icon(key));el(parent).append(b)
};
for(const [k,l,q] of (live?[['bars','生产进度','生产进度怎么样？'],['alert','未结报警','谁在处理报警？'],['pulse','设备状态','哪些设备异常？'],['history','采集复盘','最近有重新采集吗？']]:
 [['truck','订单交付','回到订单'],['bars','生产进度','查看各线进度'],['alert','未结报警','查看未结报警'],['pulse','信号中断演练','如果设备断线呢？']]))left('Queries',k,l,()=>ask(q));
if(!live){
 for(const [k,l,id] of [['grid','订单试算','demo'],['pulse','设备协议验证','engineering'],['folder','产品设计','spec'],['layers','研发任务','work']])left('Tools',k,l,()=>pane(id))
}
el('Env').textContent=live?'正在连接':'模拟数据';
function sending(on){
 el('Model').disabled=on;
 btn.setAttribute('aria-label',on?'停止':'发送');btn.title=on?'停止回答':'发送';
 btn.replaceChildren(icon(on?'stop':'send'));btn.classList.toggle('obCancel',on);
 bot.classList.toggle('obBusy',on)
}
let state={minute:480,enabled:true,messages:[]}, lastDay=-1,request,reading=false,forecast=8,scenario='order';
const scroll=()=>{feed.scrollTop=feed.scrollHeight};
const notify=text=>{el('Notice').textContent=text;el('Notice').hidden=!text};
function note(tag,at=Date.now(),daily=false){
 const row=newNode('div','','obMsg'+(daily?' obDaily':''));
 const face=newNode('div','','obFace');face.append(el('Logo').content.cloneNode(true));
 const body=newNode('div','','obBody'),header=newNode('div','','obBy'),text=newNode('div','','obText');
 const date=newNode('span',time(at));header.append(newNode('b','橙蜂助手'),newNode('em',tag),date);
 body.append(header,text);row.append(face,body);feed.append(row);return {row,body,text,date}
}
function links(box,blocks=[]){
 if(!live)return;
 const routes={Progress:['生产看板','production'],Incidents:['报警管理','alarms'],Replay:['采集复盘','quality'],Fleet:blocks.some(b=>b.kind==='Fleet'&&b.data.active===0)?['设备接入','edge']:['设备状态','watch']};
 for(const {kind} of blocks){
   if(!routes[kind])continue;
   const [label,path]=routes[kind],a=newNode('a',label,'obLink');
   a.href='/#'+path;a.append(icon('right'));box.append(a)
 }
}
function chart(body,num){
 const data={need:obSample.order.remaining,ready:obSample.allocations[0].qty,extra:num};
 obCards.draw(body,obCards.parse([{kind:'Delivery',data}],false),ask)
}
function content(n,lines,blocks){
 try{
  if(!blocks?.length)throw Error('text');
  obCards.draw(n.body,blocks,ask);
  if(blocks.some(b=>b.kind==='Fleet'&&b.data.active===0)){
    hostTip(n.body,blocks.find(b=>b.kind==='Fleet').data.total?'还没有实时读数。可在设备接入页确认范围后启动采集。':'请先在设备接入页添加设备。')
  }
  if(lines.length>1){
    const d=newNode('details','','obBasis obFull');
    const summary=newNode('summary','查看文字记录');summary.prepend(icon('chevron'));
    d.append(summary,...lines.slice(1).map(s=>newNode('p',s)));n.body.append(d)
  }
 }catch{n.text.append(...lines.slice(1).map(s=>newNode('p',s)))}
}
function hostTip(host,text){
 const next=newNode('p',text,'obNext');next.prepend(icon('query'));host.append(next)
}
function suggestions(labels=defaults){
 el('Suggestions').replaceChildren(...labels.map(q=>{const b=newNode('button',q);b.onclick=()=>ask(q);return b}))
}
function present(m,example=false){
 const initial=!feed.querySelector('.obMsg,.obMine');
 const n=note(example?'交付演练':live?'每日简报 · 本机快照':'每日简报',m.at,true);
 if(live){
  n.text.append(newNode('p',m.lines[0]));
  let blocks=[];try{if(m.blocks?.length)blocks=obCards.parse(m.blocks,true)}catch{}
  content(n,m.lines,blocks);
  n.body.append(newNode('span','生成时的只读快照。向模型提问时会重新读取。','obFoot'));
  links(n.body,blocks);
  const details=newNode('details','','obReport');
  const summary=newNode('summary');summary.append(icon('paper'),newNode('strong','每日生产简报'),newNode('small',time(m.at)+'　历史快照'),icon('chevron'));
  details.append(summary,n.body);n.row.replaceChildren(details);
  details.open=!initial
 }else{
  n.text.append(newNode('p',preview[0]),newNode('p',preview[1]));
  try{chart(n.body,8)}catch{n.text.append(newNode('p','订单测算暂不可用。'))}
  hostTip(n.body,preview[2])
 }
 if(!example)lastDay=m.day;
 if(initial){if(!live)el('Today').classList.add('obCurrent');feed.scrollTop=0}else scroll()
}
el('Today').onclick=()=>{
 overview?.talk();
 const daily=[...feed.querySelectorAll('.obDaily')].at(-1);
 if(daily){const fold=daily.querySelector('details.obReport');if(fold)fold.open=true;daily.scrollIntoView({block:'start'})}
 else{
  const today=state.messages.find(m=>m.day===dayOf(Date.now()));
  if(today){present(today);const fold=feed.querySelector('.obReport');if(fold)fold.open=true;scroll()}
  else if(live){note('每日简报').text.append(newNode('p',state.enabled?'今天的简报将在北京时间 '+clock(state.minute)+' 送达。':'每日简报已暂停。'));scroll()}
  else ask('回到订单')
 }
 el('Today').classList.add('obCurrent')
};
function demoFeed(save){
 let data=state;
 try{const raw=JSON.parse(localStorage.getItem(storageKey));if(raw&&Array.isArray(raw.messages)&&Number.isInteger(raw.minute))data=raw}catch{}
 if(save)Object.assign(data,save);
 const t=Date.now(),day=dayOf(t),min=(Math.floor(t/60000)+480)%1440;
 data.messages=data.messages.filter(m=>m.day>day-7&&m.day<=day);
 const due=data.enabled&&min>=data.minute&&!data.messages.some(m=>m.day===day);
 if(due)data.messages.push({day,at:t,lines:preview});
 if(due||save){try{localStorage.setItem(storageKey,JSON.stringify(data))}catch{data.persistent=false}}
 return data
}
const post=async(path,body,signal=AbortSignal.timeout(10000))=>{
 const res=await fetch('/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Edge-Request':'manual'},body:JSON.stringify(body),signal});
 if(!res.ok)throw Error('本机服务未响应，请检查连接。');return res
};
async function refresh(save){
 if(!save&&(reading||bot.closest('[hidden]')))return;
 const ticket=++serial;reading=true;
 try{
  const data=live?await (await post('brief',save?{...save,save:true}:{})).json():demoFeed(save);
  if(ticket!==serial)return;
  if(data.error)throw Error(data.error);
  state=data;
  el('Source').textContent=live?(data.demo?'本机协议演示 · 只读':data.bench?'本机测试台 · 只读':'已配置设备 · 只读'):'焊装车间 · 模拟数据';
  el('Env').textContent=live?(data.demo?'本机协议演示':data.bench?'本机测试台':'只读采集'):'模拟数据';
  el('ClockLabel').textContent=data.enabled?'每日 '+clock(data.minute):'已暂停';
  notify(data.failed?'简报未写入，正在重试。':data.persistent===false?'目前只保存在内存中，重启后可能丢失。':'');
  const today=data.messages.find(m=>m.day===dayOf(Date.now()));
  if(!request&&today&&lastDay!==today.day)present(today);
  if(!feed.childElementCount&&!live)present({at:Date.now()},true);
  if(!feed.childElementCount&&!live){
    const box=note('工厂助手');
    box.text.append(newNode('p',data.enabled?'今天的简报将在北京时间 '+clock(data.minute)+' 送达。可以先问我生产进度或未结报警。':'每日简报已暂停，你仍可直接提问。'));
    links(box.body)
  }
 }catch(err){
  const msg=err instanceof TypeError?'连接已中断。先前消息仅作历史参考，请检查本机服务。':err.message;
  notify(msg);if(save)throw Error(msg);
 }finally{if(ticket===serial)reading=false}
}
/* DESIGN_CHAT */
let engine='off',turns=[];
const modelLabel=id=>id==='glm-5.3'?'GLM-5.3':id==='qwen3-local'?'Qwen3 · 本机':'连接模型';
async function configure(action='status',key=''){
 const r=await (await post('chat-model',{action,key})).json();
 if(r.error)throw Error(r.error);
 if(engine!==r.model)turns=[];
 engine=r.model;
 el('Model').hidden=false;
 el('Model').replaceChildren(icon('layers'),document.createTextNode(modelLabel(engine)),icon('chevron'));
 el('ModeHint').textContent=engine==='glm-5.3'?'智谱云端 · 只读':engine==='qwen3-local'?'本机离线 · 只读':'未连接';
 el('ModelState').textContent=engine==='off'?'尚未连接模型。配置后，首次发送问题时进行鉴权。':'正在使用 '+modelLabel(engine)+'，切换模型将清空追问上下文。';
 el('Local').hidden=!r.local||engine==='qwen3-local';
 el('GLM').hidden=!r.bench;el('Key').disabled=!r.bench;
 el('Forget').hidden=engine==='off'
}
function connect(){
 if(!live||request)return;
 el('Key').value='';el('ConnectError').textContent='';el('Connect').showModal()
}
async function switchTo(action){
 const key=el('Key').value.trim();el('Key').value='';
 try{await configure(action,key);el('Connect').close();input.focus()}
 catch(e){el('ConnectError').textContent=e.message}
}
el('Model').onclick=connect;
el('KeyForm').onsubmit=e=>{e.preventDefault();switchTo('glm')};
el('Dismiss').onclick=()=>el('Connect').close();
el('Connect').onclose=()=>{el('Key').value=''};
el('Forget').onclick=()=>switchTo('off');el('Local').onclick=()=>switchTo('local');
async function* stream(q,signal){
 const res=await post('chat-stream',{question:q,model:engine,history:turns},signal);
 const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();
 let buffer='';
 try{for(;;){
   const {value,done}=await reader.read();if(done)throw Error('模型回答未收全');
   buffer+=value;
   let ix;
   while((ix=buffer.indexOf('\n'))>=0){
    const record=JSON.parse(buffer.slice(0,ix));buffer=buffer.slice(ix+1);
    if(record.done)return;
    yield record
   }
 }}finally{reader.releaseLock()}
}
// The timestamp and values belong to this question, never to the generated prose.
function showEvidence(a,blocks,early){
 const label=newNode('div','提问时的记录','obEvidenceHead');
 label.prepend(icon('clock'));label.append(newNode('span',a.date.textContent));
 a.body.append(label);content(a,[],blocks);
 if(!early)return;
 const paths=newNode('div','','obReplyActions obEvidencePaths');
 links(paths,blocks);
 a.modelDetail=newNode('details','','obModelDetail');
 a.modelTitle=newNode('summary','模型正在解读…');
 a.modelDetail.append(a.modelTitle,a.text);
 a.body.append(paths,a.modelDetail);
 scroll()
}
async function ask(q){
 if(request||!q.trim())return;
 const settings=/(简报|推送|订阅)/.test(q)&&/(设置|改到|改为|调到|暂停|停止|取消|开启|关闭|\d{1,2}[:：点时])/.test(q);
 if(live&&!settings&&engine==='off'){input.value=q;connect();return}
 overview?.talk();
 const controller=new AbortController();request=controller;
 const prior={forecast,scenario};
 const signal=controller.signal;
 const timer=setTimeout(()=>controller.abort('timeout'),live?165000:40000);
 const mine=newNode('div','','obMine');mine.append(newNode('p',q));feed.append(mine);
 const a=note(settings?'简报设置':live?modelLabel(engine):'演示对话');a.row.classList.add('obActive');
 el('Today').classList.remove('obCurrent');sending(true);el('Suggestions').replaceChildren();scroll();
 let failure='',received='';
 try{
  if(settings){
   a.text.append(newNode('p','请核对每日简报的时间，保存后生效。'));openSettings(q);suggestions()
  }else if(live){
   let decoder=null,failed=false,blocks=[],chunks=0,first=0;
   const start=performance.now(),p=newNode('p','正在连接模型…','obGenerating');
   const text=document.createTextNode('');a.text.append(p);
   for await(const part of stream(q,signal)){
     if(part.at)a.date.textContent=time(part.at);
     if(part.error){failure=part.error;throw Error('model')}
     if(part.waiting&&!chunks)p.textContent='正在生成回答…';
     if(part.delta){
       const follow=feed.scrollHeight-feed.scrollTop-feed.clientHeight<90;
       if(!chunks++){first=performance.now()-start;p.className='';p.replaceChildren(text)}
       received+=part.delta;
       if(/(?:\*\*|^#{1,6} |^[-*] |\||^\d+[.)、] )/m.test(received)&&received.length<6500){
        a.text.classList.add('obRich');a.text.replaceChildren(obFormat(received))
       }else if(text.isConnected)text.appendData(part.delta);
       else{a.text.classList.remove('obRich');text.data=received;p.replaceChildren(text);a.text.replaceChildren(p)}
       if(follow)scroll()
     }
     if(part.openui&&!failed){
      try{
       decoder??=obCards.decoder(true);decoder.add(part.openui,part.block);
       if(part.snapshotReady&&!a.modelDetail){
        blocks=decoder.finish();decoder=null;
        if(blocks.length)showEvidence(a,blocks,true)
       }
      }catch{failed=true;decoder=null}
     }
   }
   signal.throwIfAborted();
   if(!received.trim())throw Error('没有结果');
   a.text.classList.add('obRich');a.text.replaceChildren(obFormat(received));
   if(decoder){
    try{if(!failed)blocks=decoder.finish()}catch{}
    if(blocks.length&&!a.modelDetail)showEvidence(a,blocks,false)
   }
   const placeholder=/^(?:空值|未知|无|null|none|undefined|N\/A|[—-]+)[。.!！\s]*$/i.test(received.trim());
   if(a.modelTitle)a.modelTitle.textContent=placeholder?'模型暂无有效解读':'模型解读 · 仅供参考';
   if(placeholder){
     a.text.replaceChildren(newNode('p','模型未能给出有效说明。请核对设备记录。','obAnswerNote'))
   }else{
    turns=[...turns,{user:q,assistant:received.slice(0,900)}].slice(-3)
   }
   const actions=newNode('div','','obReplyActions');
   const copy=button('复制',async()=>{
    try{await navigator.clipboard.writeText(received);copy.lastChild.textContent='已复制'}
    catch{copy.lastChild.textContent='请选中文字复制'}
   });
   copy.prepend(icon('copy'));
   const info=newNode('details','','obInference');
   info.append(newNode('summary','回答信息'),newNode('p','首段 '+(first/1000).toFixed(1)+' 秒 · 收到 '+chunks+' 个正文片段。回答基于提问时的数据，请核对采集证据。'));
   if(!placeholder)actions.append(copy);
   actions.append(info);
   if(a.modelDetail)a.modelDetail.append(actions);
   else{links(actions,blocks);a.body.append(actions)}
   suggestions(blocks.some(b=>b.kind==='Progress')?['同期差多少？','有影响产量的报警吗？','整理一份交班摘要']:blocks.some(b=>b.kind==='Incidents')?['还有哪些未接手？','哪些已恢复待复核？','查看生产进度']:defaults)
  }else{
   const answer=offline(q);
   for(const line of answer.lines)a.text.append(newNode('p',line));
   signal.throwIfAborted();
   if(answer.num!=null)chart(a.body,answer.num);
   if(answer.blocks)obCards.draw(a.body,obCards.parse(answer.blocks,false),ask);
   if(answer.floor){const f=newNode('div','','obFloor');f.append(el('Floor').content.cloneNode(true));a.body.append(f)}
   for(const panel of feed.querySelectorAll('.obTry')){
    panel.inert=scenario==='signal';panel.hidden=panel.inert
   }
   suggestions(answer.chips)
  }
 }catch{
  if(a.row.isConnected){scenario=prior.scenario;forecast=prior.forecast}
  if(a.modelTitle){
   a.modelTitle.textContent=signal.reason==='stop'?'模型解读已停止':'模型解读未完成';
   a.modelDetail.open=true
  }
  if(!received)a.text.replaceChildren();
  const reason=signal.reason==='stop'?'已停止回答。':signal.reason==='timeout'?'请求超时，请稍后重试。':failure||'连接中断，请检查本机服务。';
  a.text.append(newNode('p',reason+(received?' 以上内容未完成。':''),'obIncomplete'));
  if(live&&signal.reason!=='stop'){
    a.text.append(button('重试',()=>ask(q),'obInline'),button('模型设置',connect,'obInline'));
    configure().catch(()=>{})
  }
  suggestions()
 }finally{
   clearTimeout(timer);a.row.classList.remove('obActive');request=null;sending(false);
   if(!a.row.isConnected)return;
   if(a.row.offsetHeight<feed.clientHeight)scroll();else a.row.scrollIntoView({block:'start'});refresh()
 }
}
function openSettings(q=''){
 const match=q.match(/(\d{1,2})(?:[:：点时](\d{1,2})?)?/);
 let minute=state.minute;
 if(match&&+match[1]<24&&+(match[2]||0)<60){
   let hour=+match[1];if(/下午|晚上/.test(q)&&hour<12)hour+=12;
   minute=hour*60+ +(match[2]||0)
 }
 el('Enabled').checked=q?!/停|取消|不要|关闭/.test(q):state.enabled;
 el('Time').value=clock(minute);el('SaveError').textContent='';el('Settings').showModal()
}
el('Clock').onclick=()=>openSettings();
el('Cancel').onclick=()=>el('Settings').close();
el('Save').onsubmit=async e=>{
 e.preventDefault();const [h,m]=el('Time').value.split(':').map(Number);
 try{
   await refresh({minute:h*60+m,enabled:el('Enabled').checked});
   el('Settings').close();
   note('推送设置').text.append(newNode('p',state.enabled?'已设置每天 '+clock(state.minute)+'（北京时间）发送生产简报。':'每日推送已暂停。'));scroll()
 }catch(err){el('SaveError').textContent=err.message}
};
el('History').onclick=()=>{
 const list=el('Records');list.replaceChildren();
 for(const m of [...state.messages].reverse().filter(m=>m.day>dayOf(Date.now())-7)){
   const box=newNode('details');box.append(newNode('summary',time(m.at)+' 生成'),...m.lines.map(s=>newNode('p',s)));list.append(box)
 }
 if(!list.childElementCount)list.append(newNode('p','最近 7 天还没有简报。'));
 el('Older').showModal()
};
el('Done').onclick=()=>el('Older').close();
el('Clear').onclick=()=>{
 turns=[];
 if(request)request.abort('stop');
 feed.replaceChildren();overview?.show();overview?.refresh();scenario='order';forecast=8;suggestions();el('Today').classList.remove('obCurrent');
 if(live){input.value='';input.style.height='';input.focus();return}
 const n=note('新对话');n.text.append(newNode('p','今天想先了解什么？'),newNode('p',live?'可以查询设备状态、生产进度或报警负责人。':'可以试算交付数量，或查看早班下线进度。'));
 input.value='';input.style.height='';input.focus()
};
el('Form').onsubmit=e=>{
 e.preventDefault();if(request){request.abort('stop');return}
 const q=input.value.trim();if(!q)return;input.value='';input.style.height='';ask(q)
};
input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!request)el('Form').requestSubmit()}};
input.oninput=()=>{input.style.height='auto';input.style.height=Math.min(input.scrollHeight,118)+'px'};
if(live){
 el('Model').hidden=false;el('Model').textContent='模型设置';
 configure().catch(()=>notify('无法读取模型设置，请检查服务版本。'))
}else{el('ModeHint').textContent='本地演练 · 未连接现场';el('ModeHint').prepend(icon('layers'))}
el('About').textContent=live?'本机服务运行时自动生成，即使页面关闭也会保留。只发到当前工作区，不发到微信或手机。':'此文件仅用模拟数据。页面打开时自动生成，关闭期间的消息在当天再次打开时补发。';
let serial=0;
const overview=live?obOverview({el,node:newNode,post,icon,button,ask,menu}):null;
if(live){
 const goHome=()=>{overview.show();overview.refresh();el('Today').classList.remove('obCurrent')};
 const home=button('实时概览',goHome);
 home.id='obOverview';home.prepend(icon('grid'));el('Rail').querySelector('.obBrand').after(home);
 const back=button('实时概览',goHome,'obBackHome');back.prepend(icon('grid'));el('Env').after(back);
}
if(live)window.addEventListener('ob-screen',e=>{
 if(e.detail==='assistant'){
   refresh();overview.refresh();
   if(window.obOpenModelOnEntry){window.obOpenModelOnEntry=false;connect()}
 }
 else{menu(false);el('Key').value=''}
});
suggestions();refresh();
setInterval(()=>refresh(),15000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
})();
