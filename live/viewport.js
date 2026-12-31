// Meshes share unit geometry and materials within the viewport.
function assemblyView(T,host,api){
 const A=Assembly, PI=Math.PI, vec=(...a)=>new T.Vector3(...a);
 const renderer=new T.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true,powerPreference:'low-power'});
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;renderer.setClearColor(0x000000,0);
 const cv=renderer.domElement;host.prepend(cv);
 const scene=new T.Scene(),cam=new T.OrthographicCamera(-1,1,1,-1,5,200000),geos=new Map(),mats=new Map();
 const cube=new T.BoxGeometry(),drum=new T.CylinderGeometry(.5,.5,1,36),ball=new T.SphereGeometry(.5,24,16);
 const dark='#25333b',grey='#546570',metal='#b7c4ca',pale='#dce2e3',black='#16242b',orange='#e77824',green='#3caa85',red='#cd4837';
 function lighting(s,shadow){
   s.add(new T.HemisphereLight(0xfffdf6,0x96a8ba,1.95));
   const l=new T.DirectionalLight(0xfff5de,2.25);l.position.set(-4300,8200,3200);s.add(l);
   l.castShadow=shadow;l.shadow.mapSize.set(1536,1536);Object.assign(l.shadow.camera,{left:-5300,right:5300,bottom:-5300,top:5300,near:20,far:22000});l.shadow.normalBias=3;l.shadow.bias=-.0002;
   const rear=new T.DirectionalLight(0xe2f3ff,1.0);rear.position.set(2,3,-5);s.add(rear)
 }
 lighting(scene,true);
 const material=c=>{if(!mats.has(c))mats.set(c,new T.MeshStandardMaterial({color:c,metalness:[grey,metal,dark].includes(c)?.38:.08,roughness:.58}));return mats.get(c)};
 function mesh(g,geo,c,x,y,z,w,h,d){
   const m=new T.Mesh(geo,material(c));m.position.set(x,y,z);m.scale.set(w,h,d);g.add(m);m.castShadow=m.receiveShadow=true;return m
 }
 function build(o){
   const g=new T.Group(),w=o.w,d=o.d,h=o.h,m=o.color,th=o.th;
   const b=(...a)=>mesh(g,cube,...a);
   function cy(c,x,y,z,diam,len,axis='y'){
      const a=mesh(g,drum,c,x,y,z,diam,len,diam);
      if(axis==='x')a.rotation.z=PI/2;if(axis==='z')a.rotation.x=PI/2;return a
   }
   const signs=[-1,1];
   function beam(c,p,q,r,t){
      const v=vec(...p),u=vec(...q),a=b(c,...v.clone().lerp(u,.5).toArray(),r,u.distanceTo(v),t);
      a.quaternion.setFromUnitVectors(vec(0,1,0),u.sub(v).normalize());return a
   }
   function cut(name,c,ww,dd,hh,y,wall){
      const key=[name,ww,dd,hh,wall].join('/');
      if(!geos.has(key)){
        const sh=new T.Shape();
        if(name==='plate'){sh.moveTo(-ww/2,-dd/2);sh.lineTo(ww/2,-dd/2);sh.lineTo(ww/2,dd/2);sh.lineTo(-ww/2,dd/2);sh.closePath()}
        else sh.absellipse(0,0,ww/2,dd/2,0,PI*2,false,0);
        function hole(x,z,rx,rz=rx){const p=new T.Path();p.absellipse(x,z,rx,rz,0,PI*2,true,0);sh.holes.push(p)}
        if(name==='tube')hole(0,0,ww/2-wall,dd/2-wall);
        if(name==='plate')for(const i of signs)for(const j of signs)hole(i*ww*.37,j*dd*.34,Math.min(ww,dd)*.056);
        if(name==='flange'){
          hole(0,0,ww*.24,dd*.24);
          for(let i=0;i<8;i++)hole(ww*.38*Math.cos(PI*i/4),dd*.38*Math.sin(PI*i/4),Math.min(ww,dd)*.045)
        }
        const geo=new T.ExtrudeGeometry(sh,{depth:hh,bevelEnabled:false,curveSegments:20});geo.rotateX(-PI/2);geos.set(key,geo)
      }
      mesh(g,geos.get(key),c,0,y,0,1,1,1);
   }
   function bolts(y,dx,dz,diam){for(const i of signs)for(const j of signs)cy(grey,dx*i,y,dz*j,diam,diam*.35)}
   switch(o.t){
   case 'belt':{
     const n=Math.max(5,Math.min(36,Math.round(w/130)));
     for(let i=0;i<n;i++){const x=w*(i+.5)/n-w/2;cy(i%3?metal:'#a1b2bc',x,h*.93,0,Math.min(h*.14,w/n*.91),d*.91,'z')}
     for(const j of signs){
       b(m,0,h*.84,j*d*.467,w,.25*h,d*.066);b(metal,0,h*.973,j*d*.467,w,.025*h,d*.071);
       b(dark,0,h*.82,j*d*.505,w*.99,h*.025,6);
       for(const t of [-.43,0,.43]){
        b(grey,w*t,h*.365,j*d*.406,85,h*.73,82);b(metal,w*t,h*.365,j*d*.457,50,h*.7,6);
        b(dark,w*t,18,j*d*.406,150,36,140);
        b(orange,w*t,h*.86,j*d*.51,120,.08*h,10)
       }
       b(grey,0,h*.28,j*d*.4,w*.87,57,58)
     }break}
   case 'robot':{
     const base=-.28*w;
     b(dark,base,50,0,w*.4,100,d*.85);cy(grey,base,147,0,545,95);cy(m,base,232,0,495,114);cy(dark,base,315,0,464,65);
     b(m,base,413,0,375,210,390);for(const i of signs)for(const j of signs)cy(grey,base+i*205,106,j*248,36,14);
     const pivots=[[base,510,0],[-w*.39,1480,0],[w*.28,1530,0],[w*.405,1120,0]];
     for(let i=0;i<3;i++){const p=pivots[i],q=pivots[i+1],r=[290,204,115][i];beam(m,p,q,r,r*1.12);beam(m,p.map((v,k)=>k===2?v+30:v),q.map((v,k)=>k===2?v+30:v),r*.58,r*1.21)}
     pivots.forEach(([x,y,z],i)=>{
       const r=[415,352,242,168][i];cy(m,x,y,z,r,r*1.17,'z');
       for(const s of signs){
         cy(dark,x,y,s*r*.61,r*.81,r*.13,'z');cy(grey,x,y,s*r*.69,r*.57,r*.07,'z');cy(black,x,y,s*r*.73,r*.31,r*.05,'z');
         for(let k=0;k<6;k++)cy(metal,x+Math.cos(k*PI/3)*r*.33,y+Math.sin(k*PI/3)*r*.33,s*r*.69,r*.05,8,'z')
       }
     });
     const x=pivots[3][0];cy(grey,x,988,0,112,145);cy(black,x,890,0,183,68);b(metal,x,825,0,209,78,110);
     for(const s of signs)b(dark,x+76*s,733,0,36,144,57);
     const cable=new T.CatmullRomCurve3([vec(base-117,370,-143),vec(-723,920,-190),vec(-602,1665,-146),vec(-70,1703,-108),vec(403,1660,-110),vec(x,1190,-82)]);
     const tube=new T.TubeGeometry(cable,32,21,8,false);tube.userData.unique=true;mesh(g,tube,black,0,0,0,1,1,1);
     const bounds=new T.Box3().setFromObject(g),scale=bounds.getSize(vec()),center=bounds.getCenter(vec());
     for(const obj of g.children){obj.position.x-=center.x;obj.position.z-=center.z}
     g.scale.set(w/scale.x,h/scale.y,d/scale.z);break}
   case 'table':
     for(const i of signs)for(const j of signs){
       const x=i*w*.43,z=j*d*.4;b(m,x,h*.45,z,75,h*.9,75);b(metal,x,h*.45,z+j*36,32,h*.86,6);cy(dark,x,h*.04,z,104,h*.08)
     }
     for(const i of signs){b(m,0,h*.82,i*d*.398,w*.91,h*.15,65);b(m,i*w*.43,h*.25,0,69,66,d*.81)}
     b(m,0,h*.25,-d*.4,w*.86,65,60);b(grey,0,h*.93,0,w,h*.07,d);b(pale,0,h*.982,0,w,.036*h,d);break;
   case 'portal':{
     const t=Math.min(w*.085,h*.12);
     for(const i of signs){
       b(m,i*(w/2-t*.66),h*.5,0,t,h,d*.54);b(metal,i*(w/2-t*.66),h*.49,d*.28,t*.42,h*.90,d*.03);
       b(dark,i*(w/2-t*.66),t*.15,0,t*1.33,t*.3,d);b(orange,i*(w/2-t*.66),h*.59,d*.3,t,t*.46,12)
     }
     b(m,0,h-t*.5,0,w,t,d*.59);b(metal,0,h-t*.55,d*.31,w*.93,t*.37,d*.05);
     b(dark,0,h-t*.5,d*.354,w*.24,t*.56,d*.05);break}
   case 'cabinet':
     b(dark,0,h*.045,0,w*.96,h*.09,d*.94);b(m,0,h*.542,0,w,h*.906,d*.95);b(grey,0,h*.54,d*.482,w*.93,h*.85,d*.02);
     b(m,0,h*.54,d*.495,w*.91,h*.84,d*.02);b(dark,0,h*.76,d*.52,w*.59,h*.185,20);b('#438591',0,h*.76,d*.545,w*.51,h*.149,14);
     for(let i=0;i<3;i++){b('#c5e7dc',-w*.08,h*(.8-i*.035),d*.56,w*(.28-i*.04),h*.011,7);cy([red,green,orange][i],w*(i-1)*.16,h*.605,d*.54,44,25,'z')}
     b(dark,w*.33,h*.48,d*.53,25,h*.132,23);
     for(let i=0;i<6;i++)b(grey,0,h*(.19+i*.019),d*.519,w*.5,9,8);break;
   case 'light':
     cy(dark,0,h*.055,0,w,h*.11);cy(metal,0,h*.27,0,w*.27,h*.34);
     cy(dark,0,h*.7,0,w*.79,h*.6);[green,'#ffb127',red].forEach((c,i)=>cy(c,0,h*(.51+i*.18),0,w*.8,h*.155));break;
   case 'camera':
     b(dark,0,h*.68,0,w,h*.64,d);b(m,0,h*.68,d*.5,w*.81,h*.5,9);
     cy(black,0,h*.23,0,Math.min(d,w)*.69,h*.46);cy(metal,0,h*.19,0,d*.73,h*.08);cy('#24597b',0,h*.025,0,d*.54,h*.05);
     for(let i=0;i<3;i++)b(black,w*(i-1)*.14,h*.69,d*.55,w*.05,h*.24,9);break;
   case 'tray':
     b(m,0,h*.36,0,w,h*.72,d);
     for(const i of signs){b(m,0,h*.83,i*d*.458,w,h*.34,d*.083);b(m,i*w*.47,h*.83,0,w*.06,h*.34,d)}break;
   case 'fence':
     for(const i of signs){b(m,(w-59)*i/2,h*.5,0,59,h,d*.85);b(dark,(w-70)*i/2,24,0,89,48,d);b(dark,0,h*(.52+.445*i),0,w*.96,46,46)}
     for(let i=-8;i<=8;i++)b(grey,i*w*.053,h*.52,0,7,h*.86,7);
     for(let i=1;i<12;i++)b(grey,0,h*(.08+i*.074),0,w*.95,7,7);break;
   case 'bracket':
     b(m,0,th/2,0,w,th,d);b(m,(th-w)/2,h/2,0,th,h,d);
     for(const i of signs)beam(m,[-w/2+th,h*.55,i*d*.33],[.082*w,th,i*d*.33],th*.79,th*.67);break;
   case 'plate':case 'flange':case 'tube':cut(o.t,m,w,d,h,0,th);break;
   case 'cylinder':mesh(g,drum,m,0,h/2,0,w,h,d);break;
   case 'custom':{
     const [foot,post,head]=o.form;
     const a=foot==='none'?0:.14*h,c=head==='none'?0:head==='ball'?.4*h:.22*h;
     if(a)mesh(g,foot==='disk'?drum:cube,grey,0,a/2,0,w,a,d);
     mesh(g,post==='rod'?drum:cube,m,0,(h+a-c)/2,0,w*(post==='beam'?.84:.29),h-a-c,d*.34);
     if(head==='ring')cut('tube',m,w,d,c,h-c,Math.min(w,d)*.16);
     else if(c)mesh(g,head==='ball'?ball:cube,head==='cap'?metal:m,0,h-c/2,0,w,c,d*(head==='beam'?.44:1));break}
   default:b(m,0,h*.5,0,w,h,d)
   }
   return g
 }
 const grid=new T.GridHelper(40000,160,0xa6b3b6,0xcad0d2);grid.position.y=-6;scene.add(grid);
 const floor=new T.Mesh(new T.PlaneGeometry(60000,60000),new T.ShadowMaterial({opacity:.20}));floor.rotation.x=-PI/2;floor.position.y=-2;floor.receiveShadow=true;scene.add(floor);
 const ray=new T.Raycaster(),plane=new T.Plane(vec(0,1,0),0),pointer=new T.Vector2(),models=new Map();
 const marker=new T.Box3Helper(new T.Box3(),0xcc551c);marker.material.depthTest=false;marker.renderOrder=9;scene.add(marker);
 let yaw=.48,tilt=.49,zoom=1,center=vec(),span=6800,drag=null,selected=0,doc,preview=false,running=false,frame=0;
 function drop(g){g.traverse(m=>{if(m.geometry?.userData.unique)m.geometry.dispose()});g.removeFromParent()}
 function sync(s,id,show=false,run=false){
   doc=s;selected=id;preview=show;running=run;
   const live=new Set(),keep=new Set();
   for(const o of doc.objects){
     live.add(o.id);
     const key=[o.t,o.w,o.h,o.d,o.th,o.color,o.form].join('/');
     let g=models.get(o.id);
     if(g?.userData.key!==key){
        if(g)drop(g);g=build(o);g.userData={key,id:o.id};models.set(o.id,g);scene.add(g)
     }
     g.traverse(m=>{if(m.geometry)keep.add(m.geometry);if(m.material)keep.add(m.material)});
     const p=A.world(s,o);g.position.set(p.x,p.y,p.z);g.rotation.y=p.a*PI/180
   }
   for(const [i,g] of models)if(!live.has(i)){drop(g);models.delete(i)}
   for(const [k,g] of geos)if(!keep.has(g)){g.dispose();geos.delete(k)}
   for(const [k,m] of mats)if(!keep.has(m)){m.dispose();mats.delete(k)}
   draw()
 }
 // Use the existing render loop only while the camera is moving. A drag or
 // wheel gesture takes over from the pose that was actually drawn.
 let flight=null;
 const cameraState=()=>({yaw,tilt,span,zoom,center:center.clone()});
 function setCamera(to){
   yaw=to.yaw;tilt=to.tilt;span=to.span;zoom=to.zoom;center.copy(to.center)
 }
 function aim(to,duration){
   flight=null;
   if(!duration||document.hidden||!window.obShell7.smooth()||!host.clientWidth){
     setCamera(to);draw();return
   }
   const from=cameraState();
   const angle=Math.atan2(Math.sin(to.yaw-yaw),Math.cos(to.yaw-yaw));
   if(Math.abs(angle)<1e-7&&tilt===to.tilt&&span===to.span&&zoom===to.zoom&&center.equals(to.center)){
     setCamera(to);draw();return
   }
   flight={from,to,angle,duration,start:performance.now()};
   draw()
 }
 function advance(now){
   if(!flight)return;
   const {from,to,angle,duration,start}=flight;
   const t=Math.max(0,(now-start)/duration);
   if(t>=1||document.hidden||!host.clientWidth||!window.obShell7.smooth()){
     flight=null;setCamera(to);return
   }
   const u=1-(1-t)**3;
   yaw=from.yaw+angle*u;
   tilt=from.tilt+(to.tilt-from.tilt)*u;
   span=from.span*(to.span/from.span)**u;
   zoom=from.zoom*(to.zoom/from.zoom)**u;
   center.copy(from.center).lerp(to.center,u)
 }
 function fit(id,animate=false,pose){
   const to=cameraState();
   if(pose){to.yaw=pose.yaw;to.tilt=pose.tilt}
   const bounds=new T.Box3();
   for(const [i,g] of models)if(!id||A.descendant(doc,A.find(doc,i),id))bounds.expandByObject(g);
   if(bounds.isEmpty()){to.center.set(0,360,0);to.span=5600}else{
     bounds.getCenter(to.center);const size=bounds.getSize(vec()),aspect=host.clientWidth/Math.max(1,host.clientHeight);
     to.span=Math.max(300,Math.hypot(size.x,size.z)*1.12,(size.y*.9+Math.hypot(size.x,size.z)*.54)*aspect*1.1)
   }
   to.zoom=1;aim(to,animate?255:0)
 }
 function pose(top,animate=false){fit(null,animate,{yaw:top?0:.48,tilt:top?1.569:.49})}
 function zoomBy(n){
   const to=flight?.to||cameraState();
   to.zoom=Math.max(.12,Math.min(14,to.zoom*n));
   aim(to,155)
 }
 function draw(){
   if(!host.clientWidth||frame)return;
   frame=requestAnimationFrame(now=>{frame=0;advance(now);render();if(flight)draw()})
 }
 function render(){
   const w=host.clientWidth,h=host.clientHeight;if(!w||!h)return;
   const ratio=Math.min(1.7,devicePixelRatio);
   if(cv.width!==Math.floor(w*ratio)||cv.height!==Math.floor(h*ratio)){renderer.setPixelRatio(ratio);renderer.setSize(w,h,false)}
   const dx=span/(2*zoom),dy=dx*h/w;
   Object.assign(cam,{left:-dx,right:dx,bottom:-dy,top:dy});
   cam.position.copy(center).addScaledVector(vec(Math.sin(yaw)*Math.cos(tilt),Math.sin(tilt),Math.cos(yaw)*Math.cos(tilt)),80000);
   cam.lookAt(center);cam.updateProjectionMatrix();cam.updateMatrixWorld();
   marker.visible=!running&&models.has(selected);
   if(marker.visible){
     marker.box.setFromObject(models.get(selected)).expandByScalar(15);
     marker.material.color.set(preview?0x157561:0xba4613)
   }
   renderer.render(scene,cam);
   const tag=$('selected6');tag.hidden=!marker.visible;
   if(marker.visible){
     const mid=marker.box.getCenter(vec());mid.y=marker.box.max.y;const v=mid.project(cam);
     tag.style.left=Math.max(67,Math.min(w-67,w*(v.x+1)/2))+'px';tag.style.top=Math.max(65,Math.min(h-46,h*(1-v.y)/2-12))+'px'
   }
   $('compass6').style.transform='rotate('+(-yaw*180/PI)+'deg)'
 }
 const thumbs=new Map();
 function thumb(o){
    const key=JSON.stringify([o.t,o.w,o.h,o.d,o.th,o.color,o.form]);
    if(thumbs.has(key))return thumbs.get(key);
    const temp=new T.Scene();lighting(temp,false);
    const g=build(o);temp.add(g);
    const camera=new T.OrthographicCamera(-1,1,1,-1,1,180000);camera.position.set(29500,27500,55000);camera.lookAt(0,0,0);camera.updateMatrixWorld();
    g.updateMatrixWorld(true);
    const bounds=new T.Box3();
    g.traverse(m=>{if(m.isMesh){if(!m.geometry.boundingBox)m.geometry.computeBoundingBox();bounds.union(m.geometry.boundingBox.clone().applyMatrix4(new T.Matrix4().multiplyMatrices(camera.matrixWorldInverse,m.matrixWorld)))}});
    const sz=bounds.getSize(vec()),ctr=bounds.getCenter(vec()),dy=Math.max(sz.y,sz.x/1.38)*.53;
    Object.assign(camera,{left:ctr.x-dy*1.38,right:ctr.x+dy*1.38,top:ctr.y+dy,bottom:ctr.y-dy});camera.updateProjectionMatrix();
    renderer.setPixelRatio(1);renderer.setSize(192,139,false);renderer.render(temp,camera);
    const data=cv.toDataURL();drop(g);thumbs.set(key,data);if(thumbs.size>100)thumbs.delete(thumbs.keys().next().value);draw();return data
 }
 function hit(e,ignore=0){
   const rect=cv.getBoundingClientRect();pointer.set(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height);
   ray.setFromCamera(pointer,cam);
   const list=[...models.values()].filter(g=>!ignore||!A.descendant(doc,A.find(doc,g.userData.id),ignore));
   const point=ray.intersectObjects(list,true)[0];if(!point)return null;
   let t=point.object;while(t.parent!==scene)t=t.parent;
   return {id:t.userData.id,point:point.point}
 }
 function project(y=0){plane.constant=-y;return ray.ray.intersectPlane(plane,vec())}
 function place(e,s,o,delta){
    const over=hit(e,o.id),target=over&&A.find(s,over.id);
    if(target&&$('snap6').checked&&!e.shiftKey){
       const p=A.world(s,target),[u,v]=A.turn(over.point.x-p.x,over.point.z-p.z,-p.a);
       const nx=u/target.w,nz=v/target.d,ny=(over.point.y-p.y)/target.h;
       const side=(ny>.8||Math.max(Math.abs(nx),Math.abs(nz))<.36)?'top':Math.abs(nx)>Math.abs(nz)?nx<0?'left':'right':nz<0?'back':'front';
       A.mount(s,o,target,side);return target.n+' · '+A.sides[side]
    }
    const q=project(delta?.y||0);if(!q)return '';
    const step=$('grid6').checked?50:1;
    Object.assign(o,{x:Math.round((q.x-(delta?.x||0))/step)*step,z:Math.round((q.z-(delta?.z||0))/step)*step,y:0,parent:0,side:'free'});
    return '地面　X '+o.x+'　Z '+o.z
 }
 cv.oncontextmenu=e=>e.preventDefault();
 cv.onpointerdown=e=>{
   if(drag||e.button>2)return;
   flight=null;
   const obj=hit(e),id=obj?.id||0;
   const kind=e.button!==0||e.altKey?'pan':id&&!preview&&!running?'move':'orbit';
   drag={id,kind,x:e.clientX,y:e.clientY,yaw,tilt,center:center.clone(),token:e.pointerId,doc};
   if(id&&kind==='move'){
     const p=A.world(doc,A.find(doc,id)),q=project(0);if(q)drag.delta=vec(q.x-p.x,0,q.z-p.z)
   }
   cv.setPointerCapture(e.pointerId)
 };
 cv.onpointermove=e=>{
    if(!drag||e.pointerId!==drag.token)return;
    const x=e.clientX-drag.x,y=e.clientY-drag.y;
    if(!drag.moved&&Math.hypot(x,y)<5)return;
    drag.moved=true;
    if(drag.kind==='orbit'){yaw=drag.yaw-x*.007;tilt=Math.max(.15,Math.min(1.569,drag.tilt+y*.006))}
    else if(drag.kind==='pan'){
      const f=span/(zoom*host.clientWidth);center.copy(drag.center).addScaledVector(vec(1,0,0).applyQuaternion(cam.quaternion),-x*f).addScaledVector(vec(0,1,0).applyQuaternion(cam.quaternion),y*f)
    }else{
      const temp=structuredClone(drag.doc),o=A.find(temp,drag.id);A.detach(temp,o);
      const msg=place(e,temp,o,drag.delta);drag.changed=temp;sync(temp,drag.id);api.hint(msg)
    }
    draw()
 };
 cv.onpointerup=e=>{
    if(!drag||e.pointerId!==drag.token)return;
    const end=drag;drag=null;
    if(end.changed)api.move(end.changed,end.id);
    else if(!end.moved&&!preview&&end.kind!=='pan')api.select(end.id)
 };
 cv.onpointercancel=()=>{drag=null;api.refresh()};
 cv.onwheel=e=>{e.preventDefault();flight=null;zoom=Math.min(14,Math.max(.12,zoom*Math.exp(-.001*e.deltaY)));draw()};
 cv.ondragover=e=>{if(!preview&&!running){e.preventDefault();e.dataTransfer.dropEffect='copy'}};
 cv.ondrop=e=>{e.preventDefault();flight=null;if(!preview&&!running)api.add(e.dataTransfer.getData('text/plain'),(s,o)=>place(e,s,o))};
 const resize=new ResizeObserver(draw);resize.observe(host);
 return {sync,fit,thumb,draw,pose,zoomBy}
}
