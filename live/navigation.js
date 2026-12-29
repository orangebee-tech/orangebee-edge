// One route for each module tab. Keep the original collectors and scene instances alive.
const groups7=[
 ['library','设备接入',[['library','快速接入'],['studio','设备工程'],['forge','协议工坊'],['live','设备联调'],['channel','通道配置'],['map','点表管理'],['audit','复核记录'],['monitor','模拟监测']]],
 ['watch','实时监控',[['watch','设备总览'],['signals','全部测点'],['trend','趋势分析'],['quality','采集复盘'],['storage','边云同步']]],
 ['alarms','报警管理',[['alarms','当前报警'],['archive','历史记录'],['rules','报警规则']]],
 ['twin','数字孪生',[['twin','产线总览'],['assembly','装配设计'],['mapping','工位绑定'],['replay','历史回放']]]
];
const parent7=new Map(groups7.flatMap(([key,,items])=>items.map(([id])=>[id,key])));
const base7=id=>['storage','quality','signals','trend','rules','archive','mapping','replay'].includes(id)?parent7.get(id):id;
let ruleInitial7=false,page7='',section7='',nav7=$('tabs7');
function setTabs7(id){
 const group=parent7.get(id);
 if(section7!==group){
   const [,name,entries]=groups7.find(([key])=>key===group);
   $('engine7').append($('badge'));
   nav7.setAttribute('aria-label',name);
   nav7.replaceChildren(...entries.map(([target,label])=>{
     const b=action(label,()=>{if(page7!==target)go(target)});
     b.setAttribute('role','tab');b.dataset.tab=target;b.id='tab-'+target;b.setAttribute('aria-controls',base7(target));
     b.setAttribute('aria-label',label);if(target==='map')b.append($('badge'));
     return b
   }));
   section7=group
 }
 page7=id;document.body.dataset.page=id;document.body.dataset.module=group;
 for(const n of all('#apps5 button')){
   const yes=n.dataset.view===group;n.classList.toggle('active',yes);n.setAttribute('aria-pressed',String(yes))
 }
 for(const b of nav7.children){
   const yes=b.dataset.tab===id;b.tabIndex=yes?0:-1;b.setAttribute('aria-selected',String(yes));
   if(yes)nav7.scrollLeft=Math.max(0,b.offsetLeft+b.offsetWidth/2-nav7.clientWidth/2)
 }
 $(base7(id)).setAttribute('role','tabpanel');$(base7(id)).setAttribute('aria-labelledby','tab-'+id);
 document.body.classList.toggle('engineering7',['studio','map','channel','audit','monitor'].includes(id));
 if(!location.hash)history.replaceState(null,'','#'+id);else if(location.hash!=='#'+id)history.pushState(null,'','#'+id);
}
nav7.onkeydown=e=>{
 const a=[...nav7.children],i=a.indexOf(e.target),j={ArrowRight:(i+1)%a.length,ArrowLeft:(i+a.length-1)%a.length,Home:0,End:a.length-1}[e.key];
 if(j!=null){e.preventDefault();a[j].click();a[j].focus()}
};
function menu7(){
 const id=location.hash.slice(1);go(parent7.has(id)?id:'watch')
}
window.addEventListener('hashchange',menu7);
function inline7(id,el,back){
 const form=$(id);form.querySelector('[data-close]').onclick=()=>go(back);
 form.querySelector('[data-close]').textContent='返回总览';
 $(el).append(form)
}
inline7('rule5','rules7','alarms');inline7('bind5','map7','twin');
function during7(id){
 const arch=id==='archive',rule=id==='rules';
 if(['alarms','archive','rules'].includes(id)){
    const st=$('eventState');
    if(arch||!['open','active'].includes(st.value))st.value=arch?'all':'open';
    for(const opt of st.options)opt.hidden=arch?['active','open'].includes(opt.value):['all','closed'].includes(opt.value);
    if(rule){ruleInitial7=true;$('ruleDevice').value=incident()?.channel??($('alarmDevice').value==='all'?selected5:$('alarmDevice').value);setRule()}
 }
 if(id==='mapping')editBindings(awaiting5?.id);else awaiting5=null;
 if(id==='trend'||id==='signals'){
   options5($('choose7'),channels.map(c=>[c.device.name,c.channel]),selected5)
 }
 if(id==='replay'&&moment5==null){cleanTime();write('timeTwin','暂无历史采样')}
 if(id==='storage')write('watchTitle7','边云同步');
 if(id==='quality')write('watchTitle7','采集复盘');
 if(['watch','signals','trend'].includes(id))write('watchTitle7',id==='watch'?'实时监控':id==='signals'?'全部测点':'趋势分析');
 if(['alarms','archive'].includes(id))write('alarmTitle7',arch?'历史记录':'报警管理');
}
$('choose7').onchange=e=>{selected5=+e.target.value;signal5=0;sync5()};
$('filter7').oninput=()=>{if(boards.length)list7()};
function list7(){
 const q=$('filter7').value.toLowerCase().trim();
 const rows=boards.flatMap(b=>channels[b.channel].device.points.flatMap((p,i)=>{
   if(!(b.name+' '+p.name).toLowerCase().includes(q))return [];
   const v=current5(b,i);
   return [[b.name,action(p.name,()=>{selected5=b.channel;signal5=i;go('trend')},'link'),number5(v,p),label5(b),v==null?'无数据':'有效',b.latest?stamp(b.latest.time):'—']]
 }));
 write('count7',rows.length+' 个测点');
 $('points7').replaceChildren(rows.length?gridTable(['设备','测点','当前读数','通信','有效性','最近采样'],rows):make('p','没有匹配的测点。','hint5'))
}
function rules7(){
 const rows=boards.map(b=>{
   const c=channels[b.channel],r=b.rule,p=r&&c.device.points[r.point];
   return [action(b.name,()=>{$('ruleDevice').value=b.channel;setRule()},'link'),p?.name||'未设置',p?number5(r.high,p):'—',p?number5(r.clear,p):'—']
 });
 $('ruleList7').replaceChildren(gridTable(['设备','上限测点','触发值','恢复值'],rows))
}
