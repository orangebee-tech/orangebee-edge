// Same-tab navigation. The other screen is loaded from this service on demand.
// Retain the DOM (including unsent questions) in memory, never in storage or URLs.
window.obShell7=(()=>{
 'use strict';
 const screens=new Map(),pending=new Map();
 const route=()=>location.pathname==='/bot'?'assistant':'workbench';
 const note=document.getElementById('obScreenNotice');
 let current='',ticket=0;
 // A selection takes effect synchronously. A new selection supersedes the previous
 // animation and busy marker. No page snapshots or timers participate in navigation.
 const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
 let motion=null,loadingNode=null,turn=0;
 function stopMotion(){
   if(motion)motion.cancel();
   motion=null
 }
 reduced.addEventListener?.('change',stopMotion);
 function enter(node,work,animate=true){
   const token=++turn;
   stopMotion();
   if(loadingNode)loadingNode.removeAttribute('aria-busy');
   loadingNode=null;
   if(!node)return;
   if(work&&typeof work.then==='function'){
     loadingNode=node;node.setAttribute('aria-busy','true');
     const ready=()=>{
       if(turn!==token)return;
       node.removeAttribute('aria-busy');loadingNode=null
     };
     work.then(ready,ready)
   }
   play(node,animate)
 }
 // Changing the local preference in the guide may interrupt motion, never data loading.
 function preview(node){stopMotion();play(node,true)}
 function play(node,animate){
   const choice=document.documentElement.dataset.motion;
   if(!node||!animate||document.hidden||choice==='off'||!node.animate)return;
   const calm=!smooth();
   const animation=node.animate(calm?[{opacity:.78},{opacity:1}]:[
     {opacity:.72,translate:'0 5px'},
     {opacity:1,translate:'0 0'}
   ],{duration:calm?115:185,easing:'cubic-bezier(.22,.8,.25,1)'});
   motion=animation;
   animation.onfinish=()=>{if(motion===animation)motion=null}
 }
 function activate(key){
   const entry=screens.get(key);
   if(!entry||current===key)return;
   const prev=screens.get(current);
   if(prev){
     for(const dialog of prev.root.querySelectorAll('dialog[open]'))dialog.close();
     prev.title=document.title;
     prev.root.hidden=true;prev.root.style.display='none';prev.style.media='not all'
   }
   current=key;
   document.body.className='ob-'+key;
   entry.style.media='all';entry.root.hidden=false;entry.root.style.display='contents';
   document.title=entry.title;
   window.scrollTo(0,0);
   if(entry.init){
     const init=entry.init;entry.init=null;init()
   }
   if(prev){
     enter(entry.root.querySelector(key==='assistant'?'.obStage':'#panel7'));
     window.dispatchEvent(new CustomEvent('ob-screen',{detail:key}))
   }
 }
 function install(key,version,css,markup,init){
   if(version!=='@@SHELL_VERSION@@'||screens.has(key))return;
   const style=document.createElement('style'),root=document.createElement('div');
   style.media='not all';style.textContent=css;document.head.append(style);
   root.hidden=true;root.style.display='none';root.id='ob-screen-'+key;
   // Markup is a build-time literal from the bundled templates. No API or file input.
   root.innerHTML=markup;
   document.body.append(root);
   screens.set(key,{style,root,init,title:key==='assistant'?'橙蜂智能 · 工厂助手':'OrangeBee Industrial AI OS'});
   if(!current)activate(key)
 }
 function load(key){
   if(screens.has(key))return Promise.resolve();
   if(!pending.has(key)){
     pending.set(key,new Promise((resolve,reject)=>{
       const s=document.createElement('script');
       s.src=key==='assistant'?'/ui/assistant.js':'/ui/workbench.js';
       s.onload=s.onerror=()=>{
         s.remove();pending.delete(key);
         if(screens.has(key))resolve();else reject(Error('无法载入页面，请检查本机服务或刷新后重试。'))
       };
       document.head.append(s)
     }))
   }
   return pending.get(key)
 }
 async function change(key,href){
   const id=++ticket;
   note.hidden=true;
   if(key===current)return;
   try{
     await load(key);
     if(id!==ticket)return;
     if(href)history.pushState(null,'',href);
     activate(key)
   }catch(e){
     if(id!==ticket)return;
     if(!href){location.reload();return}
     note.textContent=e.message;note.hidden=false
   }
 }
 document.addEventListener('click',e=>{
   const a=e.target.closest?.('a[href]');
   if(!a||a.target||a.hasAttribute('download')||e.defaultPrevented||e.button!==0||e.altKey||e.shiftKey||e.metaKey||e.ctrlKey)return;
   const href=a.getAttribute('href');
   if(href!=='/bot'&&!/^\/#[a-z]+$/.test(href))return;
   const key=href==='/bot'?'assistant':'workbench';
   if(key===current)return;
   e.preventDefault();change(key,href)
 });
 window.addEventListener('popstate',()=>change(route()));
 // A workbench action can overtake a cold assistant script load.
 document.addEventListener('click',e=>{
   if(pending.size&&e.target.closest?.('#apps5 button,#tabs7 button,#panel7 button'))ticket++
 },true);
 function smooth(){
   const mode=document.documentElement.dataset.motion;
   return mode==='smooth'||(mode!=='off'&&!reduced.matches)
 }
 return {install,enter,preview,smooth}
})();
