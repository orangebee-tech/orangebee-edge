// A route belongs to one fixed tab. Tools are content, never extra tabs.
// Keep tab selectors separate from the offline editor's [data-tab] controls.
const groups7=[
 ['library','设备接入',[['edge','接入总览'],['onboard','添加设备'],['market','协议市场'],['engineering','设备工程']]],
 ['watch','实时监控',[['watch','设备状态'],['signals','实时读数'],['trend','趋势分析'],['production','生产看板']]],
 ['alarms','报警管理',[['alarms','当前报警'],['archive','历史记录'],['rules','报警规则']]],
 ['twin','数字孪生',[['twin','产线总览'],['assembly','装配设计'],['mapping','工位绑定'],['replay','历史回放']]]
];
const engineering7=[
 ['设备与测点','asset',[
   ['assets','设备资产','按设备查看位置和采集组'],
   ['sources','数据源','核对设备地址和通信协议'],
   ['tags','测点清单','核对地址、单位和读数'],
   ['strategy','采集策略','核对读取范围和采样周期']
 ]],
 ['诊断与部署','cable',[
   ['inspect','接入详情','查看采集情况和数据流向'],
   ['diagnose','联调诊断','定位异常，检查原始读数'],
   ['audit','复核记录','查看本次离线点表的复核结果'],
   ['versions','部署运维','管理工程版本、备份和回退']
 ]],
 ['离线设计与模拟','edit',[
   ['studio','接入方案','编辑工程草稿和数据流向'],
   ['map','点表管理','导入点表，核对变更'],
   ['channel','通道配置','设置模拟通道和采样周期'],
   ['monitor','模拟监测','演练断线和异常读数']
 ]]
];
const details7={
 engineering:engineering7.flatMap(([, ,tools])=>tools),
 onboard:[['library','设备模板'],['live','设备联调'],['forge','协议工坊']],
 watch:[['quality','采集复盘'],['storage','边云同步']]
};
const routes7=new Map();
for(const [group,,tabs] of groups7)for(const [tab,title] of tabs){
 routes7.set(tab,{group,tab,title});
 for(const [id,label] of details7[tab]||[])routes7.set(id,{group,tab,title:label})
}
const base7=id=>efPages.includes(id)?'fieldCenter':['production','storage','quality','trend','rules','archive','mapping','replay'].includes(id)?routes7.get(id).group:id;
const needsDevices7=id=>!efPages.includes(id)&&!['market','engineering','studio','forge','map','channel','audit','monitor'].includes(id);
const nav7=$('tabs7'),panel7=$('panel7'),back7=$('return7');
let ruleInitial7=false,page7='',section7='';
const emptyCopy7={
 trend:'接入设备并启动采集后，就可以查看读数变化。',
 production:'接入设备并配置下线计数后，就可以查看生产进度。',
 rules:'先接入设备，再选择要设置报警规则的测点。',
 alarms:'还没有设备，暂时无法判断报警状态。',
 archive:'接入设备后产生的报警会保存在这里。',
 twin:'接入设备并绑定工位后，就可以查看产线状态。',
 mapping:'先接入设备，再为工位选择数据源。',
 replay:'接入设备并保存采样后，就可以回放历史记录。',
 assembly:'先接入设备，再进行装配设计和数据绑定。',
 library:'还没有已配置的设备。可以先上传协议文件，或选择一种添加方式。',
 live:'请先添加要联调的设备。'
};
function emptyView7(id){
 write('emptyTitle7',routes7.get(id).title);
 write('emptyCopy7',emptyCopy7[id]||'还没有接入设备。添加设备后就可以查看采集记录。');
 write('core','');write('origin','尚未接入')
}
function placeDraftTools7(){
 const tools=make('div',null,'ob-draft-tools');
 tools.append($('create'),$('tree').parentElement,$('swapCase').parentElement);
 tools.addEventListener('click',e=>{
   if(e.target.closest('button'))$('projectFiles').close()
 },true);
 $('projectFiles').append(tools)
}
placeDraftTools7();
function openEngineering7(){
 const root=$('engineering');
 if(root.childElementCount)return;
 const row=make('div',null,'ob-project-groups');
 for(const [heading,icon,tools] of engineering7){
   const group=make('article'),title=make('h2',heading);
   title.prepend(efIcon(icon,19));group.append(title);
   for(const [id,name,hint] of tools){
     const link=action('',()=>go(id),'ob-project-link');
     link.dataset.tool=id;
     const copy=make('span'),label=make('strong',name);
     copy.append(label,make('small',hint));link.append(copy,efIcon('arrow',16));group.append(link)
   }
   row.append(group)
 }
 root.append(make('h1','设备工程'),row)
}
function setTabs7(id){
 const {group,tab,title}=routes7.get(id),before=page7;
 if(section7!==group){
   const [,name,entries]=groups7.find(([key])=>key===group);
   nav7.setAttribute('aria-label',name);
   nav7.replaceChildren(...entries.map(([target,label])=>{
     const b=action(label,()=>{
       if(page7===target)return;
       if(routes7.get(page7)?.tab===target)returnTab7();else go(target)
     });
     b.setAttribute('role','tab');b.dataset.workTab=target;b.id='tab-'+target;
     b.setAttribute('aria-controls',panel7.id);
     return b
   }));
   section7=group
 }
 page7=id;document.body.dataset.page=id;document.body.dataset.module=group;
 for(const n of all('#apps5 button')){
   const yes=n.dataset.view===group;n.classList.toggle('active',yes);n.setAttribute('aria-pressed',String(yes))
 }
 for(const b of nav7.children){
   const yes=b.dataset.workTab===tab;b.tabIndex=yes?0:-1;b.setAttribute('aria-selected',String(yes))
 }
 panel7.setAttribute('aria-labelledby','tab-'+tab);
 back7.hidden=id===tab;
 if(!back7.hidden){
   const label='返回'+routes7.get(tab).title;
   write('returnLabel7',label);back7.setAttribute('aria-label',label)
 }
 document.title=title+' · '+nav7.getAttribute('aria-label')+' · 橙蜂智能';
 const hash='#'+id;
 if(!location.hash)history.replaceState(null,'',hash);
 else if(location.hash!==hash){
   // Track only a continuous chain of details opened from its own landing page.
   // Browser Back can still go one step at a time, even across nested tools.
   const previous=history.state;
   const depth=id===tab||location.hash!=='#'+before?0:before===tab?1:
     previous?.tool===before&&previous?.owner===tab&&previous.depth>0?previous.depth+1:0;
   history.pushState(depth?{owner:tab,tool:id,depth}:null,'',hash)
 }
}
function returnTab7(){
 const {tab}=routes7.get(page7),state=history.state;
 if(state?.tool===page7&&state.owner===tab&&Number.isInteger(state.depth)&&state.depth>0&&state.depth<history.length){
   history.go(-state.depth);return
 }
 // Bookmarks, assistant links and cross-module shortcuts have no parent in history.
 history.replaceState(null,'','#'+tab);go(tab)
}
back7.onclick=returnTab7;
nav7.onkeydown=e=>{
 if(!e.target.matches('[role=tab]')||e.altKey||e.ctrlKey||e.metaKey)return;
 const a=[...nav7.children],i=a.indexOf(e.target),j={ArrowRight:(i+1)%a.length,ArrowLeft:(i+a.length-1)%a.length,Home:0,End:a.length-1}[e.key];
 if(Number.isInteger(j)){e.preventDefault();a[j].click();a[j].focus()}
};
function menu7(){
 if(location.pathname==='/bot')return;
 const id=location.hash.slice(1),target=routes7.has(id)?id:channels.length&&channels[0].device.bench?'watch':'edge';
 if(id!==target)history.replaceState(null,'','#'+target);
 if(target!==page7)go(target)
}
window.addEventListener('hashchange',menu7);
function inline7(id,el,back){
 const form=$(id);form.querySelector('[data-close]').onclick=()=>go(back);
 form.querySelector('[data-close]').textContent='返回'+routes7.get(back).title;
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
 if(id==='trend'){
   options5($('choose7'),channels.map(c=>[c.device.name,c.channel]),selected5)
 }
 if(id==='replay'&&moment5==null){cleanTime();write('timeTwin','暂无历史采样')}
 const route=routes7.get(id);
 const heading={watch:'watchTitle7',alarms:'alarmTitle7',twin:'twinTitle7'}[route.group];
 if(heading)write(heading,route.title);
}
$('choose7').onchange=e=>{selected5=+e.target.value;signal5=0;sync5()};
$('filter7').oninput=()=>{if(boards.length)list7()};
function list7(){
 const q=$('filter7').value.toLowerCase().trim();
 const rows=boards.flatMap(b=>channels[b.channel].device.points.flatMap((p,i)=>{
   if(!(b.name+' '+p.name).toLowerCase().includes(q))return [];
   const v=current5(b,i);
   const quality=v!=null?'有效':b.state==='partial'?'无效':b.state==='offline'||b.state==='stale'?'过期':'无数据';
   return [[b.name,action(p.name,()=>{selected5=b.channel;signal5=i;go('trend')},'link'),number5(v,p),label5(b),quality,b.latest?.epoch===b.generation?stamp(b.latest.time):'—']]
 }));
 write('count7',rows.length+' 个测点');
 $('points7').replaceChildren(rows.length?gridTable(['设备','测点','当前读数','通信','质量','最近采集尝试'],rows):make('p','没有匹配的测点。','hint5'))
}
function rules7(){
 const rows=boards.map(b=>{
   const c=channels[b.channel],r=b.rule,p=r&&c.device.points[r.point];
   return [action(b.name,()=>{$('ruleDevice').value=b.channel;setRule()},'link'),p?.name||'未设置',p?number5(r.high,p):'—',p?number5(r.clear,p):'—']
 });
 $('ruleList7').replaceChildren(gridTable(['设备','上限测点','触发值','恢复值'],rows))
}
