// Included only for workspaces whose policy requires individual login.
// The short-lived session stays in this tab, scoped to this origin and port.
(()=>{
 window.obProtected=true;
 const original=window.fetch.bind(window);
 const key='orangebee.session';
 function leave(){
   sessionStorage.removeItem(key);
   sessionStorage.setItem('orangebee.return',location.pathname+location.hash);
   location.replace('/signin')
 }
 const token=sessionStorage.getItem(key);
 if(!token){leave();return}
 window.fetch=async (target,init={})=>{
   const url=new URL(target instanceof Request?target.url:target,location.href);
   if(url.origin!==location.origin)throw Error('操作只允许当前本机工作区');
   const headers=new Headers(init.headers||(target instanceof Request?target.headers:{}));
   headers.set('X-OrangeBee-Session',token);
   const response=await original(target,{...init,headers,redirect:'error'});
   if(response.status===401){leave();throw Error('请重新登录')}
   return response
 };
 const identity=async action=>(await fetch('/access/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Edge-Request':'manual'},body:'{}'})).json();
 window.addEventListener('DOMContentLoaded',async()=>{
   try{
     const account=await identity('me');
     window.obAccount=Object.freeze(account);
     const button=document.createElement('button');
     document.body.dataset.role=account.role;
     button.id='obLogout';
     const name=document.createElement('span');name.textContent=account.id;
     button.append(name,document.createTextNode('退出账户'));
     button.setAttribute('aria-label',account.id+' · 退出账户');
     button.type='button';button.title=({owner:'负责人',engineer:'设备工程师',operator:'班组成员',viewer:'查看人员'})[account.role];
     button.title=account.id+' · '+button.title;
     button.style.cssText='color:#fff;font-size:12px;line-height:1.5;cursor:pointer;max-width:185px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis';
     const place=()=>{
       const parent=document.querySelector(location.pathname==='/bot'?'#bot .obActions':'header .modes');
       const assistant=location.pathname==='/bot';
       name.hidden=assistant;
       button.style.background=assistant?'#293f50':'';
       button.style.borderRadius='9px';
       (parent||document.body).append(button)
     };
     place();window.addEventListener('ob-screen',place);
     window.dispatchEvent(new Event('ob-account'));
     button.onclick=async()=>{try{await identity('logout')}finally{leave()}}
   }catch{leave()}
 })
})();
