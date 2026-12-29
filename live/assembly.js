// Parametric assembly document. Coordinates in mm, Y up. No generated code is executed.
const Assembly = (()=>{
const catalog={
 robot:['六轴机器人',1550,820,1760,'#e87020','机械臂|机器人|机械手'],
 belt:['滚筒输送线',3500,850,720,'#266979','滚筒输送线|输送线|传送带|输送带|滚筒线|辊道'],
 table:['工作台',1400,900,800,'#476d75','工作台|操作台|装配台|工装台'],
 cabinet:['控制柜',750,620,1560,'#c3cdc9','控制柜|电控柜|电气柜|配电箱'],
 camera:['工业相机',225,180,260,'#30798c','工业相机|相机|摄像头|视觉传感器'],
 light:['三色灯',115,115,490,'#47595c','三色灯|信号灯|指示灯|报警灯|警示灯'],
 portal:['龙门架',1480,360,1740,'#56818b','龙门架|门型架|门架|门形架|检测架'],
 fence:['安全围栏',1700,92,1650,'#e7a32b','安全围栏|护栏|围栏|防护网'],
 tray:['工件托盘',650,490,110,'#437994','工件托盘|托盘|料盘'],
 bracket:['L 型支架',420,300,460,'#397d98','L\\s*型支架|L\\s*形支架|L\\s*型角架|角码|角铁|直角支架|支架|角架'],
 plate:['四孔板',540,360,36,'#798a95','四孔板|开孔板|安装板|底板|连接板|孔板'],
 flange:['法兰',400,400,90,'#87989d','法兰盘|法兰'],
 tube:['空心管',180,180,600,'#748e91','空心管|圆管|钢管|套筒|管道'],
 cylinder:['圆柱',280,280,480,'#477a86','圆柱体|圆柱|立柱|圆棒'],
 box:['箱体',520,420,350,'#48778d','长方体|立方体|方块|方板|箱体|料箱|盒子|方箱|矩形块'],
 custom:['组合件',460,420,800,'#307a89','自定义件|组合件']
};
const sides={free:'自由放置',top:'顶部',bottom:'下方',left:'左侧',right:'右侧',front:'前方',back:'后方'};
const colors={红:'#c64234',橙:'#ec7224',黄:'#e5aa32',蓝:'#2777af',青:'#258783',绿:'#3b8866',紫:'#78649f',黑:'#2f393d',白:'#e5e7e3',灰:'#879496',银:'#a5b1b9'};
const own=(v,k)=>Object.prototype.hasOwnProperty.call(v,k);
function check(ok,msg){if(!ok)throw Error(msg)}
function part(t,id,props={}){
 const [label,w,d,h,color]=catalog[t];
 return {id,t,n:label+' '+String(id).padStart(2,'0'),w,d,h,color,th:20,x:0,y:0,z:0,a:0,parent:0,side:'free',form:['disk','post','cap'],bind:null,...props}
}
function sample(){
 const objects=[
 part('belt',1,{n:'主输送线',w:4150,z:720}),
 part('robot',2,{n:'搬运机器人',x:-1350,z:-450,a:-38}),
 part('table',3,{n:'工作台',x:1100,z:-810}),
 part('portal',4,{n:'视觉龙门架',x:520,z:720,a:90}),
 part('camera',5,{n:'检测相机',parent:4,side:'bottom'}),
 part('cabinet',6,{n:'控制柜',x:-2370,z:-910}),
 part('light',7,{n:'设备三色灯',parent:6,side:'top',x:230}),
 ...[-1620,120,1860].map((x,i)=>part('fence',8+i,{x,z:-1690,n:'安全网 '+(i+1)})),
 part('tray',11,{n:'上料托盘',parent:1,side:'top',x:-980}),
 part('tray',12,{n:'下料托盘',parent:1,side:'top',x:1310}),
 part('flange',13,{n:'待检法兰',parent:11,side:'top',w:365,d:365,h:115}),
 part('bracket',14,{n:'定位支架',parent:3,side:'top',x:-430,th:32})
 ];
 return {version:1,objects,library:[],next:15}
}
const find=(s,id)=>s.objects.find(o=>o.id===id);
const rad=a=>a*Math.PI/180;
function turn(x,z,a){
 const r=rad(a);return [x*Math.cos(r)+z*Math.sin(r),-x*Math.sin(r)+z*Math.cos(r)]
}
function relative(o,p){
 let {x,y,z}=o;
 if(p){
  const c=Math.abs(Math.cos(rad(o.a))),s=Math.abs(Math.sin(rad(o.a)));
  const dx=(p.w+o.w*c+o.d*s)/2,dz=(p.d+o.w*s+o.d*c)/2;
  if(o.side==='top'){y+=p.h;if(p.t==='bracket')x+=(-p.w+p.th)/2}
  if(o.side==='bottom')y+=(p.t==='portal'?p.h-Math.min(p.w*.085,p.h*.12):0)-o.h;
  if(o.side==='left')x-=dx;if(o.side==='right')x+=dx;
  if(o.side==='front')z+=dz;if(o.side==='back')z-=dz;
 }
 return {x,y,z}
}
function world(s,o){
 const p=find(s,o.parent);if(!p)return {x:o.x,y:o.y,z:o.z,a:o.a};
 const base=world(s,p),local=relative(o,p),[x,z]=turn(local.x,local.z,base.a);
 return {x:x+base.x,y:base.y+local.y,z:z+base.z,a:base.a+o.a}
}
function descendant(s,o,id){while(o){if(o.id===id)return true;o=find(s,o.parent)}return false}
function detach(s,o){
 const v=world(s,o);Object.assign(o,{...v,parent:0,side:'free',a:v.a%360})
}
function mount(s,o,p,side='top'){
 check(!!p&&!descendant(s,p,o.id),'不能安装到自身或自己的子件上。');
 Object.assign(o,{parent:p.id,side,x:0,y:0,z:0,a:0})
}
function validate(s){
 check(s?.version===1&&Array.isArray(s.objects)&&s.objects.length<=80&&Array.isArray(s.library)&&s.library.length<=48,'项目格式有误或超过容量（80 个实例、48 种自定义件）。');
 const ids=new Set();
 for(const p of [...s.objects,...s.library]){
  check(p&&own(catalog,p.t)&&typeof p.n==='string'&&p.n.trim()&&p.n.length<=45,'请检查零件类型或名称。');
  check(/^#[0-9a-f]{6}$/i.test(p.color),'颜色格式错误');
  check([p.w,p.d,p.h].every(n=>Number.isFinite(n)&&n>=5&&n<=20000),'尺寸范围为 5 至 20000 mm。');
  check(p.th>=1&&Number.isFinite(p.th)&&p.th<=5000,'厚度必须为 1 至 5000 mm。');
  if(['bracket','tube'].includes(p.t))check(p.th<Math.min(p.w,p.d,p.t==='tube'?Infinity:p.h)/2,'厚度过大，请减小壁厚。');
  check(Array.isArray(p.form)&&p.form.length===3&&p.form.every((v,i)=>[['disk','block','none'],['rod','post','beam'],['ball','ring','cap','beam','none']][i].includes(v)),'组合构件无效');
  check([p.x,p.y,p.z,p.a].every(n=>Number.isFinite(n)&&Math.abs(n)<=100000)&&own(sides,p.side),'位姿不合法');
  check(!p.bind||(typeof p.bind.device==='string'&&typeof p.bind.point==='string'&&p.bind.device.length<=100&&p.bind.point.length<=100),'测点绑定有误')
 }
 for(const p of s.objects){
  check(Number.isSafeInteger(p.id)&&p.id>0&&!ids.has(p.id),'实例编号重复');ids.add(p.id);
  let r=p,n=0;
  while(r.parent!==0){r=find(s,r.parent);check(r&&++n<=s.objects.length,'父件不存在或存在循环装配')}
 }
 check(Number.isSafeInteger(s.next)&&s.next>Math.max(0,...ids)&&s.next<1000000,'实例序号无效');
 return s
}
function fromTemplate(s,tpl){
 const id=s.next++;
 const o=part(tpl.t,id,{...structuredClone(tpl),id,n:tpl.n.replace(/ \d+$/,'').slice(0,38)+' '+String(id).padStart(2,'0'),x:0,y:0,z:0,a:0,parent:0,side:'free',bind:null});
 s.objects.push(o);return o
}
function keep(s,o,name=o.n){
 const copy={...structuredClone(o),id:0,n:name,parent:0,side:'free',x:0,y:0,z:0,a:0,bind:null};
 const i=s.library.findIndex(t=>t.n===name);
 if(i>=0)s.library[i]=copy;else s.library.push(copy);
}
function remove(s,id){for(const child of s.objects.filter(o=>o.parent===id))detach(s,child);s.objects=s.objects.filter(o=>o.id!==id)}
function dimension(v,unit){return Math.round(+v*({m:1000,'米':1000,cm:10,'厘米':10}[unit]||1)*1000)/1000}
function dims(q,o){
 const triple=q.match(/(\d+(?:\.\d+)?)\s*[*x×X]\s*(\d+(?:\.\d+)?)\s*[*x×X]\s*(\d+(?:\.\d+)?)\s*(毫米|厘米|mm|cm|米|m)?/);
 if(triple)[o.w,o.d,o.h]=triple.slice(1,4).map(n=>dimension(n,triple[4]));
 for(const m of q.matchAll(/(直径|长|宽|高|厚|深)(?:度|度为|为|改为|改成|度改为|度改成|设为|是)?\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(毫米|厘米|mm|cm|米|m)?/g)){
    const v=dimension(m[2],m[3]);
    if(m[1]==='直径')o.w=o.d=v;else o[({长:'w',宽:'d',深:'d',高:'h',厚:'th'})[m[1]]]=v
 }
 if(o.t==='plate'&&/厚/.test(q))o.h=o.th;
 if(['bracket','tube'].includes(o.t)&&!/厚/.test(q))o.th=Math.min(o.th,Math.min(o.w,o.d,o.h)*.2);
 const color=q.match(/#[0-9a-f]{6}/i)||q.match(/([红橙黄蓝青绿紫黑白灰银])色/);
 if(color)o.color=color[1]?colors[color[1]]:color[0];
 const rot=q.match(/(?:转动?|旋转|角度|转向)(?:到|为)?\s*(-?\d+(?:\.\d+)?)/);
 if(rot)o.a=(o.a+Number(rot[1]))%360
}
const forms={disk:'圆底座',block:'方底座',none:'无',post:'方立柱',rod:'圆柱',beam:'横梁',ring:'圆环',ball:'球头',cap:'盖板'};
function shape(q,o){
 if(o.t!=='custom')return;
 if(/圆形?底|圆盘/.test(q))o.form[0]='disk';
 if(/方形?底|矩形底|方座/.test(q))o.form[0]='block';
 if(/无底|不要底/.test(q))o.form[0]='none';
 if(/方立?柱|方杆/.test(q))o.form[1]='post';
 if(/圆立?柱|圆杆/.test(q))o.form[1]='rod';
 if(/横梁/.test(q))o.form[2]='beam';
 if(/球头|球体|圆球/.test(q))o.form[2]='ball';
 if(/圆环|环形顶/.test(q))o.form[2]='ring';
 if(/顶盖|盖板/.test(q))o.form[2]='cap';
 if(/无顶|不要顶/.test(q))o.form[2]='none'
}
const designTokens={"新建":"BUILD","安装":"MOUNT","修改":"EDIT","复制":"COPY","无关":"OTHER","组合件":"custom","机械臂":"robot","滚筒线":"belt","工作台":"table","围栏":"fence","控制柜":"cabinet","相机":"camera","三色灯":"light","托盘":"tray","支架":"bracket","龙门架":"portal","孔板":"plate","圆柱体":"cylinder","箱体":"box","空心管":"tube","法兰":"flange","自由":"free","顶部":"top","下方":"bottom","左侧":"left","右侧":"right","前方":"front","后方":"back","方底座":"block","圆盘":"disk","无":"none","圆杆":"rod","方立柱":"post","横梁":"beam","球头":"ball","圆环":"ring","盖板":"cap"};
function plan(doc,selected,query,proposal=''){
 const s=structuredClone(doc),q=query.trim().replace(/，/g,',');
 const [task,key,dir,...form]=proposal.startsWith('操作=')?proposal.split('；').map(v=>designTokens[v.split('=')[1]]):proposal.trim().split(/\s+/);
 const kinds=Object.keys(catalog);
 const current=find(s,selected);
 const candidates=[...s.objects.map(p=>({i:q.indexOf(p.n),n:p.n.length,o:p,t:p.t})),
 ...kinds.map(t=>{const m=q.match(new RegExp(catalog[t][5],'i'));return {i:m?.index??-1,n:m?.[0].length||0,t}}),
 ...Array.from(q.matchAll(/#(\d+)\b/g)).map(m=>({i:m.index,n:m[0].length,o:find(s,+m[1]),t:find(s,+m[1])?.t}))].filter(v=>v.i>=0&&v.t).sort((a,b)=>a.i-b.i||b.n-a.n);
 const hits=[];for(const v of candidates)if(!hits.length||v.i>=hits.at(-1).i+hits.at(-1).n)hits.push(v);
 const about=h=>h?.o||(h&&current?.t===h.t?current:s.objects.filter(o=>o.t===h?.t).at(-1));
 const side=[['left',/左边|左侧|左面|向左/],['right',/右边|右侧|右面|向右/],['bottom',/下方|底部|下面|底面|下侧|下端/],['back',/后侧|后面|后方/],['front',/前侧|前面|前方/],['top',/上方|顶部|顶端|上面|顶面|上侧|上部|台面|上安装|上放|上加|上装|上$/]].find(([,re])=>re.test(q))?.[0]||'';
 const location=/安装到|安装在|固定在|固定到|连接到|装配到|装在|装到|放在|放到|移到|移至|挂到|挂在|摆在|放置在|安装于|加到|拼到|接到/.test(q);
 const targetFirst=/^(请|帮我|再|先|把它)?在/.test(q)||/在.*(?:上|下|左侧|右侧|后方|前方).*(?:加|装|创建|放|做|建)/.test(q);
 const create=/做一|做个|搭一|制作|生成|设计|新建|创建|建一|新增|添加|增加|加一|放一|来一|造一|画一|定做|装一|自定义/.test(q);
 const copy=/复制|克隆|再来一个同样/.test(q);
 const edit=/改成|改为|修改|换成|调成|调整|旋转|设为|向[上下左右前后]|往[上下左右前后]|平移|变成|涂成/.test(q);
 const mounting=location||(/安装|装配|放置|组装|放到/.test(q)&&!!side);
 const compound=/组合件|自定义件/.test(q)||(/自定义|检测塔|检测杆/.test(q)&&/立柱|底座|方柱|圆柱|球头|横梁|顶盖|圆环/.test(q));
 const targetHit=mounting||(!compound&&side)||targetFirst?(targetFirst?hits[0]:hits.at(-1)):null;
 const subj=targetHit&&hits.length>1?(targetFirst?hits.at(-1):hits[0]):(targetHit&&(location||targetFirst)&&hits.length===1?null:hits[0]);
 let target=targetHit&&targetHit!==subj?about(targetHit):null;
 if(targetHit&&targetHit!==subj&&!target)throw Error('目标件尚未放入场景，请先添加'+catalog[targetHit.t][0]+'。');
 if((/选中|选定|它的|这个.*上|装在它|它上面/.test(q)||targetFirst&&!targetHit)&&!target)target=current;
 const model=own(catalog,key)&&['BUILD','MOUNT','EDIT','COPY'].includes(task);
 const act=copy?'COPY':create?'BUILD':mounting||target?'MOUNT':edit?'EDIT':model?task:subj?'BUILD':'OTHER';
 check(!/删除|清空|清除|移除|启动设备|写入|控制设备/.test(q)&&act!=='OTHER','请说明要创建或移动的零件。删除请使用属性栏的移除按钮。');
 let o=about(subj)||current;
 const prior=o?.n;
 let fresh=false,stored=false;
 if(act==='BUILD'||act==='COPY'||(act==='MOUNT'&&subj&&!about(subj))){
    const type=compound?'custom':subj?.t||((targetFirst||target)&&hits.length===1&&/它|当前|这个/.test(q)?null:(model?key:null));
    if(act==='COPY'){check(o,'请先选中想复制的零件。');o=fromTemplate(s,o)}
    else{
      check(type,'请指定新零件类型，如 L 型支架、空心管或龙门架。');
      const proto=part(type,0);
      if(type==='custom'&&model&&form.length===3&&form.every(Boolean))proto.form=form;
      o=fromTemplate(s,proto)
    }
    fresh=true;
    const name=q.match(/(?:命名为|取名为?|叫做?|名称为)\s*[「“"]?([\u4e00-\u9fa5a-zA-Z0-9_-]{1,26})/)||q.match(/[“「"]([^”」"]{1,26})[”」"]/);
    if(name)o.n=name[1];
    if(!target){o.x=0;o.z=s.objects.length===1?0:Math.max(...s.objects.filter(p=>p!==o).map(p=>world(s,p).z+p.d/2))+o.d/2+160}
 }
 check(o,'请先选中要装配的零件，或说明要创建的形状。');
 if(act==='MOUNT'&&!target)throw Error('请给出安装目标，例如“把它装到工作台顶部”。');
 if(target)mount(s,o,target,side||(own(sides,dir)&&dir!=='free'?dir:'top'));
 dims(q,o);shape(q,o);
 if(!fresh&&!target){
   const m=q.match(/(?:向|往)([上下左右前后])(?:平移|移动|移|挪)?\s*(\d+(?:\.\d+)?)\s*(毫米|厘米|mm|cm|米|m)?/);
   if(m){const [axis,sign]={上:['y',1],下:['y',-1],左:['x',-1],右:['x',1],前:['z',1],后:['z',-1]}[m[1]];o[axis]+=sign*dimension(m[2],m[3])}
 }
 if(fresh&&act!=='COPY'&&(kinds.indexOf(o.t)>=9||/尺寸|自定义|命名|取名|\d/.test(q))){keep(s,o);stored=true}
 check(fresh||JSON.stringify(s)!==JSON.stringify(doc),'没有识别出修改内容。试试“把它向右移动 200 mm”或“改成黄色”。');
 validate(s);
 return {doc:s,id:o.id,title:(fresh?(act==='COPY'?'复制':'创建'):'调整')+' '+o.n,summary:[o.t==='custom'?o.form.map(k=>forms[k]).join(' + '):'',o.w+' × '+o.d+' × '+o.h+' mm',target?'安装到 '+target.n+' · '+sides[o.side]:fresh?'放在空闲区':'更新 '+prior,stored?'加入自定义件库':''].filter(Boolean).join('　/　')}
}
return {part,world,find,validate,catalog,forms,sides,plan,sample,detach,mount,keep,remove,fromTemplate,descendant,turn}
})();
if(typeof module!=='undefined')module.exports=Assembly;
