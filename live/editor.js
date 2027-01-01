function startEditor6(){
 const A=Assembly,storage='OrangeBee.Assembly.v1',copy=structuredClone;
 let doc=A.sample(),sel=14,view,tab=0,waiting=false,pending=null,preview=false,history=[],future=[],draftId=0;
 const current=()=>A.find(doc,sel),guard=()=>!pending&&!waiting&&!preview;
 const hint=t=>write('status6',t);
 const showGestures=()=>hint(matchMedia('(pointer:coarse),(max-width:850px)').matches?
   '拖动零件可移动 · 拖动空白处可旋转':'拖动零件可移动 · 拖动空白处可旋转 · 右键平移');
 try{const raw=localStorage.getItem(storage);if(raw){doc=A.validate(JSON.parse(raw));sel=doc.objects.at(-1)?.id||0}}catch{toast('本地装配未能读取，已打开示例。')}
 const update=()=>{try{localStorage.setItem(storage,JSON.stringify(doc));write('autosave6','已保存到本机')}catch{write('autosave6','无法自动保存，请导出')}}
 const say=(s,role='')=>{
   const el=make('p',s,role);$('talk6').append(el);$('talk6').scrollTop=$('talk6').scrollHeight;return el
 };
 say('描述零件，或选中一个零件告诉我装到哪里。尺寸默认用毫米。');
 function record(s,id){
   try{A.validate(s)}catch(e){toast(e.message);refresh();return}
   history.push({doc,sel});if(history.length>45)history.shift();future=[];doc=s;sel=id;update();refresh()
 }
 function change(fn,forceFit=false){
   if(!guard())return toast('请先结束预览或应用当前方案');
   const s=copy(doc);
   try{const id=fn(s,A.find(s,sel));record(s,id??sel);if(forceFit)view.fit()}catch(e){toast(e.message)}
 }
 function undo(from,to){
   if(!guard()||!from.length)return;
   to.push({doc,sel});({doc,sel}=from.pop());update();refresh();view.fit()
 }
 function select(id){
    if(waiting||pending)return;
    sel=id;refresh();if(preview)inspectData()
 }
 function add(code,place){
    const [kind,key]=code.split(':');
    if(!guard()||!view)return;
    const template=kind==='part'&&Object.hasOwn(A.catalog,key)?A.part(key,0):kind==='lib'?doc.library[+key]:null;
    if(!template)return;
    change(s=>{
      const o=A.fromTemplate(s,template);
      if(place)place(s,o);
      else if(s.objects.length>1)o.z=Math.max(...s.objects.slice(0,-1).map(p=>A.world(s,p).z+p.d/2))+o.d/2+125;
      return o.id
    },!place)
 }
 function shelf(){
    const root=$('parts6'),q=$('search6').value.trim().toLowerCase();
    ['standard6','mine6','tree6'].forEach((id,i)=>$(id).setAttribute('aria-pressed',i===tab));
    root.className=tab===2?'treeList6':'';root.replaceChildren();
    if(tab===2){
      const folder=(id,depth)=>{
        for(const o of doc.objects.filter(t=>t.parent===id)){
          if(!q||o.n.toLowerCase().includes(q)){
            const b=action((depth?'└ ':'')+o.n,()=>{select(o.id);view.fit(o.id,true)});
            b.style.paddingLeft=(8+Math.min(depth,7)*11)+'px';b.classList.toggle('chosen6',o.id===sel);root.append(b);
          }
          folder(o.id,depth+1)
        }
      };folder(0,0)
    }else{
      const items=tab===0?Object.keys(A.catalog).filter(k=>k!=='custom').map(k=>['part:'+k,A.part(k,0,{n:A.catalog[k][0]})]):doc.library.map((o,i)=>['lib:'+i,o]);
      for(const [key,o] of items){
        if(q&&!(o.n+A.catalog[o.t][5]).toLowerCase().includes(q))continue;
        const b=action('',()=>add(key),'aTile');b.setAttribute('aria-label','添加'+o.n);
        const pic=make('img');pic.src=view.thumb(o);pic.draggable=false;pic.alt='';
        b.append(pic,make('span',o.n));b.draggable=true;b.title=o.n+' · '+[o.w,o.d,o.h].join(' × ')+' mm';
        b.ondragstart=e=>{if(!guard())return e.preventDefault();e.dataTransfer.setData('text/plain',key);e.dataTransfer.effectAllowed='copy';hint('放到零件上自动吸附，按 Shift 放在地面')};
        b.ondragend=()=>showGestures();root.append(b)
      }
    }
    if(!root.children.length)root.append(make('p',tab===1?'对话创建的自定义零件会保存在这里。':'没有匹配的零件。'))
 }
 function setTab(i){tab=i;$('search6').value='';shelf()}
 ;['standard6','mine6','tree6'].forEach((id,i)=>$(id).onclick=()=>setTab(i));$('search6').oninput=shelf;
 for(const [id,label] of [['w','长'],['d','宽'],['h','高'],['x','X'],['y','Y'],['z','Z']]){
   const box=make('label',label),input=make('input');input.type='number';input.step='any';input.setAttribute('aria-label',label+'（mm）');input.id='prop6'+id;box.append(input);$('wdh'.includes(id)?'sizes6':'xyz6').append(box)
 }
 const fields=['w','d','h','x','y','z'];
 function inspector(){
   const p=current();$('nothing6').hidden=!!p;$('inspector6').hidden=!p;$('keep6').disabled=!p||!guard();$('inspector6').disabled=!guard();
   write('prop6',p?'属性　#'+p.id:'零件属性');
   if(!p)return;
   $('pName6').value=p.n;$('pColor6').value=p.color;
   for(const k of fields)$('prop6'+k).value=+(p[k].toFixed(2));
   $('shape6').hidden=p.t!=='custom';
   if(p.t==='custom')all('#shape6 select').forEach((el,i)=>options5(el,[['disk','block','none'],['post','rod','beam'],['cap','ring','ball','beam','none']][i].map(k=>[A.forms[k],k]),p.form[i]));
   $('thick6').hidden=!['bracket','tube'].includes(p.t);
   $('angle6').value=p.a;$('wall6').value=p.th;
   options5($('parent6'),[['自由放置',0],...doc.objects.filter(t=>!A.descendant(doc,t,p.id)).map(t=>['#'+t.id+' '+t.n,t.id])],p.parent);
   options5($('side6'),Object.entries(A.sides).filter(([k])=>k!=='free').map(([k,v])=>[v,k]),p.side==='free'?'top':p.side);
   $('side6').disabled=!p.parent;
   $('bind6').hidden=!channels.length&&!p.bind;
   write('bind6',p.bind?'已绑定':'绑定数据')
 }
 $('parent6').onchange=()=>{
    $('side6').disabled=!+$('parent6').value;
    for(const k of ['x','y','z'])$('prop6'+k).value=0
 };
 $('apply6').onclick=()=>change((s,o)=>{
   const parent=+$('parent6').value;
   if(!parent&&o.parent)A.detach(s,o);
   else{
     if(parent)A.mount(s,o,A.find(s,parent),$('side6').value);
     for(const k of ['x','y','z'])o[k]=$('prop6'+k).valueAsNumber
   }
   for(const k of ['w','d','h'])o[k]=$('prop6'+k).valueAsNumber;
   if(o.t==='custom')o.form=Array.from(all('#shape6 select'),el=>el.value);
   Object.assign(o,{a:$('angle6').valueAsNumber,th:$('wall6').valueAsNumber,n:$('pName6').value.trim(),color:$('pColor6').value});
   if(parent===0&&current().parent)o.a=A.world(doc,current()).a
 },true);
 $('keep6').onclick=()=>{change((s,p)=>{A.keep(s,p)});setTab(1)};
 $('copy6').onclick=()=>change((s,p)=>{const v=A.fromTemplate(s,p);Object.assign(v,A.world(s,p));v.x+=p.w+100;return v.id},true);
 $('delete6').onclick=()=>change((s,p)=>{A.remove(s,p.id);return 0});
 $('undo6').onclick=()=>undo(history,future);$('redo6').onclick=()=>undo(future,history);
 function replace(s){
   if(!guard())return toast('请先结束预览');
   $('confirm6').onclick=()=>{$('replace6').close();record(s,s.objects.at(-1)?.id||0);setTab(0);view.pose(false);$('talk6').replaceChildren();say('已切换装配项目。')};$('replace6').showModal()
 }
 $('sample6').onclick=()=>replace(A.sample());
 $('new6').onclick=()=>replace({version:1,next:1,objects:[],library:copy(doc.library)});
 $('out6').onclick=()=>save5('OrangeBee-装配项目.json',doc);
 $('open6').onclick=()=>$('file6').click();
 $('file6').onchange=async e=>{
   try{const f=e.target.files[0];if(!f)return;if(f.size>180000)throw Error('项目文件超过 180 KB');
   replace(A.validate(JSON.parse(await f.text())))}catch(err){toast(err.message)}finally{e.target.value=''}
 };
 function refresh(){
   const shown=pending?.doc||doc,id=pending?.id??sel,p=A.find(shown,id);
   $('proposal6').hidden=!pending;write('selected6',p?p.n:'');
   write('count6',shown.objects.length+' 个实例 · mm');write('mode6',waiting?'正在解析…':pending?'请核对方案':'先预览，后应用');
   $('undo6').disabled=!guard()||!history.length;$('redo6').disabled=!guard()||!future.length;
   $('ask6').disabled=!guard();$('question6').disabled=waiting||pending!=null;
   $('chat6').hidden=preview;$('running6').hidden=!preview;$('propPanel6').hidden=preview;
   $('focus6').disabled=!p;$('run6').disabled=waiting||!!pending;
   write('run6',preview?'返回编辑':'运行预览');
   if(preview)hint('仅显示绑定数据 · 退出运行预览后继续编辑');
   else showGestures();
   inspector();shelf();view.sync(shown,id,!!pending,preview)
 }
 $('focus6').onclick=()=>view.fit(pending?.id||sel,true);$('iso6').onclick=()=>view.pose(false,true);$('top6').onclick=()=>view.pose(true,true);
 $('fit6').onclick=()=>view.fit(null,true);$('plus6').onclick=()=>view.zoomBy(1.25);$('minus6').onclick=()=>view.zoomBy(.8);
 $('send6').onsubmit=async e=>{
   e.preventDefault();if(!guard())return;
   const q=$('question6').value.trim();if(!q)return;
   const ref=current(),revision=++draftId;
   waiting=true;say(q,'q6');$('question6').value='';refresh();
   let source='本地规则',proposal='';
   try{
     if(model6)try{
       const context='选中：'+(ref?.n||'无')+'，零件：'+doc.objects.map(p=>p.n).join('、')+'。最近操作：'+[...$('talk6').children].slice(-4,-1).map(p=>p.textContent).join('；');
       const result=await request('design',{question:q,context},80000);
       proposal=result.text;source='本机 Qwen3 · '+(result.ms/1000).toFixed(1)+' s'
     }catch{source='模型未响应 · 本地规则'}
     if(revision!==draftId)return;
     const plan=A.plan(doc,sel,q,proposal);
     pending=plan;write('planTitle6',plan.title);write('detail6',plan.summary);
     say(plan.title+'。'+plan.summary+'。');
     const meta=say(source,'source6');meta.title=proposal;
     view.sync(plan.doc,plan.id,true);view.fit()
   }catch(err){say(err.message);$('question6').value=q}
   finally{waiting=false;refresh()}
 };
 $('question6').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('send6').requestSubmit()}};
 const examples=['做一个蓝色 L 型支架，长 420 宽 280 高 380 厚 20，命名为“蓝色支座”','把它安装到工作台顶部','创建一个自定义检测塔，长 320 宽 320 高 900，方形底座、方立柱、顶部圆环，命名为“检测塔”'];
 all('#prompts6 button').forEach((b,i)=>b.onclick=()=>{if(guard()){$('question6').value=examples[i];$('question6').focus()}});
 $('accept6').onclick=()=>{const plan=pending;pending=null;record(plan.doc,plan.id);say('已应用 · 当前选中 '+current().n,'source6');if(plan.doc.library.length>history.at(-1).doc.library.length)setTab(1)};
 $('reject6').onclick=()=>{pending=null;refresh();view.fit();say('已取消本次修改。','source6')};
 $('bind6').onclick=async()=>{
   const p=current();if(!p||!guard())return;
   try{await reload5()}catch{return toast('暂时无法读取测点列表')}
   for(const id of ['device6','point6','saveBind6'])$(id).hidden=!channels.length;
   $('unbind6').hidden=!p.bind;
   if(!channels.length){
     write('bindName6',p.n+' · 暂无实时信号，仍可修改装配。');
     if(p.bind)$('bindDialog6').showModal();else toast('暂时没有可用的实时信号');
     return
   }
   write('bindName6',p.n+' · 仅显示数据，不下发控制');
   options5($('device6'),channels.map(c=>[c.device.name,c.channel]),Math.max(0,channels.findIndex(c=>c.device.name===p.bind?.device)));
   $('device6').onchange=()=>{
     const points=channels[+$('device6').value].device.points;
     options5($('point6'),points.map((r,i)=>[r.name+'　'+r.unit,i]),Math.max(0,points.findIndex(r=>r.name===p.bind?.point)))
   };$('device6').onchange();$('bindDialog6').showModal()
 };
 $('saveBind6').onclick=()=>{const x=channels[+$('device6').value].device;
   change((s,p)=>{p.bind={device:x.name,point:x.points[+$('point6').value].name}});$('bindDialog6').close();toast('已保存绑定，可在运行预览查看')};
 $('unbind6').onclick=()=>{change((s,p)=>{p.bind=null});$('bindDialog6').close()};
 let serial=0;
 async function inspectData(){
   if(!preview||active!=='assembly')return;
   const at=++serial,box=$('telemetry6'),list=doc.objects.filter(o=>o.bind);
   try{
     const {rows}=await request('plant',{});
     if(at!==serial||!preview)return;
     box.replaceChildren();
     const p=current();if(p)box.append(make('h3',p.n),make('p',p.bind?p.bind.device+' / '+p.bind.point:'此零件未绑定测点。'));
     if(!list.length)box.append(make('p',channels.length?'返回编辑，选择零件后点击「绑定数据」。':'当前是静态预览，可旋转、缩放和查看装配布局。'));
     for(const o of list){
       const b=rows.find(r=>r.name===o.bind.device),c=channels[b?.channel]?.device;
       const index=c?.points.findIndex(r=>r.name===o.bind.point)??-1;
       const value=index>=0?current5(b,index):null;
       const item=action('',()=>{select(o.id);view.fit(o.id,true)},'tele6');
       item.append(make('span',o.n+' · '+o.bind.point),make('b',value==null?'—':number5(value,c.points[index]),value==null?'q2':'q0'),make('small',index<0?'未匹配':status[b.state]+'　'+(b.latest?stamp(b.latest.time):'')));box.append(item)
     }
     box.append(action('打开实时监控',()=>go('watch'),'link'))
   }catch{box.replaceChildren(make('p','数据服务未响应，当前值已隐藏。'))}
 }
 $('run6').onclick=()=>{preview=!preview;if(preview)setTab(2);else setTab(0);refresh();if(preview)inspectData()};
 setInterval(inspectData,1000);
 window.addEventListener('keydown',e=>{
   if(active!=='assembly'||e.target.matches('input,textarea,select'))return;
   if(e.key==='Escape'&&pending)$('reject6').click();
   if(e.ctrlKey&&e.key.toLowerCase()==='z'){e.preventDefault();$('undo6').click()}
   if(e.ctrlKey&&e.key.toLowerCase()==='y'){e.preventDefault();$('redo6').click()}
 });
 view=assemblyView(THREE,$('space6'),{add,move:(s,id)=>{if(guard())record(s,id);else refresh()},refresh,select,hint});
 refresh();view.pose(false);
 return ()=>{refresh();view.draw();if(preview)inspectData()}
}
let editor6=null,model6=false,loading6;
function sceneLib(){
 if(window.THREE&&window.buildScene)return Promise.resolve();
 if(!loading6)loading6=new Promise((resolve,reject)=>{
   const js=make('script');js.src='/scene.js';js.onload=resolve;js.onerror=()=>{loading6=null;reject(Error('三维库不可用'))};document.head.append(js)
 });
 return loading6
}
async function openAssembly6(){
 write('origin','本机装配');write('core','三维编辑 · mm');write('engine6',model6?'Qwen3 · 本机':'本地规则');
 try{await sceneLib();if(active!=='assembly')return;if(!editor6)editor6=startEditor6();else editor6()}
 catch(e){console.error(e);write('status6','三维工作台无法启动，请检查 WebGL 支持。')}
}
