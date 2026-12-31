// Client-only choice. No account details, device data or prompts are stored.
(()=>{
 const root=document.documentElement,key='ob/ui/motion',modes=['auto','smooth','off'];
 const select=document.getElementById('obMotion');
 if(!root.hasAttribute('data-motion')){
   let mode='auto';
   try{mode=localStorage.getItem(key)}catch{}
   root.dataset.motion=modes.includes(mode)?mode:'auto'
 }
 if(!select||select.onchange)return;
 const label=select.options[0],preference=window.matchMedia('(prefers-reduced-motion: reduce)');
 const reflect=()=>{label.textContent=preference.matches?'跟随系统 · 轻柔':'跟随系统 · 流畅'};
 reflect();preference.addEventListener?.('change',reflect);
 select.value=root.dataset.motion;
 select.onchange=()=>{
   root.dataset.motion=select.value;
   try{localStorage.setItem(key,select.value)}catch{}
   window.obShell7.preview(select.closest('.motion-settings'))
 }
})();
