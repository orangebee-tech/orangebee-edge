function buildScene(onSelect){
const T=THREE, el=document.querySelector('#model'),scene=new T.Scene(),cam=new T.OrthographicCamera(-10,10,5,-5,.1,150);
const renderer=new T.WebGLRenderer({alpha:true,antialias:true,powerPreference:'high-performance'});
renderer.setPixelRatio(Math.min(1.7,devicePixelRatio));el.append(renderer.domElement);
const PI=Math.PI,V=(x,y,z)=>new T.Vector3(x,y,z),side=[-1,1],cache={},cells=[],cars=[],bots=[],lights=[],labels=document.querySelector('#tags');
const cube=new T.BoxGeometry(),drum=new T.CylinderGeometry(1,1,1,20),bolt=new T.CylinderGeometry(1,1,1,8);
function group(parent,x=0,y=0,z=0){const g=new T.Group();parent.add(g);g.position.set(x,y,z);return g}
function mat(c){if(typeof c!='string')return c;return cache[c]??=(c.startsWith('!')?new T.MeshBasicMaterial({color:c.slice(1)}):new T.MeshPhongMaterial({color:c,shininess:32,specular:0x27282b,side:T.DoubleSide}))}
function mesh(g,geo,c,x,y,z){let o=new T.Mesh(geo,mat(c));g.add(o);o.position.set(x,y,z);return o}
function box(g,c,x,y,z,a,b,d){const m=mesh(g,cube,c,x,y,z);m.scale.set(a,b,d);return m}
function cyl(g,c,x,y,z,r,l,axis='y',s=drum){let m=mesh(g,s,c,x,y,z);m.scale.set(r,l,r);if(axis=='x')m.rotation.z=PI/2;if(axis=='z')m.rotation.x=PI/2;return m}
function rod(g,c,a,b,r,w){let p=V(...a),q=V(...b),v=q.clone().sub(p),mid=p.lerp(q,.5),m=w?box(g,c,...mid.toArray(),r,v.length(),w):cyl(g,c,...mid.toArray(),r,v.length(),'y',bolt);m.quaternion.setFromUnitVectors(V(0,1,0),v.normalize());return m}
function tube(g,c,p,r){return mesh(g,new T.TubeGeometry(new T.CatmullRomCurve3(p.map(a=>V(...a))),24,r,7,false),c,0,0,0)}
function skin(g,c,...vs){let f=new T.BufferGeometry(),pos=[];for(let i=1;i<vs.length-1;i++)pos.push(...vs[0],...vs[i],...vs[i+1]);f.setAttribute('position',new T.Float32BufferAttribute(pos,3));f.computeVertexNormals();return mesh(g,f,c,0,0,0)}
// Batch repeating components within each rigid assembly.
function batch(g){
 g.updateWorldMatrix(true,true);let inv=g.matrixWorld.clone().invert(),sets=new Map();
 g.traverse(m=>{if(m.parent!==g||!m.isMesh||m.isInstancedMesh||![cube,drum,bolt].includes(m.geometry))return;
 let k=m.geometry.uuid+m.material.uuid;if(!sets.has(k))sets.set(k,[]);sets.get(k).push(m)});
 for(let arr of sets.values()){if(arr.length<3)continue;let m=new T.InstancedMesh(arr[0].geometry,arr[0].material,arr.length);arr.forEach((a,i)=>{m.setMatrixAt(i,new T.Matrix4().multiplyMatrices(inv,a.matrixWorld));a.removeFromParent()});g.add(m)}
}
const dark='#212936',black='#0c1016',iron='#485364',steel='#8593a2',light='#bfcad3',silver='#d7dde1',orange='#fb650b',edge='#ff8722',yellow='#ffa318',rubber='#111721',blue='#276188';
let sun=new T.DirectionalLight(0xfff2dd,1.97);sun.position.set(-6,11,5);scene.add(sun,new T.HemisphereLight(0xe6f2ff,0x404956,1.27));
let rim=new T.DirectionalLight(0xc1defe,1.63);rim.position.set(3,4,-6);scene.add(rim);
function tex(size,draw){let cv=document.createElement('canvas');cv.width=cv.height=size;draw(cv.getContext('2d'),size);let t=new T.CanvasTexture(cv);t.colorSpace=T.SRGBColorSpace;return t}
const fade=tex(128,(c,s)=>{let g=c.createRadialGradient(64,64,0,64,64,64);g.addColorStop(0,'white');g.addColorStop(.5,'#ffffff9a');g.addColorStop(1,'#ffffff00');c.fillStyle=g;c.fillRect(0,0,s,s)});
function shadow(g,x,y,z,w,h,opacity=.85,color=0x010309){
 let m=mesh(g,new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map:fade,color,transparent:true,opacity,depthWrite:false}),x,y,z);m.rotation.x=-PI/2;return m
}
let grid=new T.GridHelper(90,90,0x536073,0x536073);grid.position.y=-.09;grid.material.transparent=true;grid.material.opacity=.21;scene.add(grid);
scene.fog=new T.FogExp2(0x1c222c,.0001);
const base=group(scene);shadow(base,0,-.065,0,30,13,.96);shadow(base,0,-.055,0,27,10,.94);
function conveyor(){
 for(let j=-1;j<=1;j++){
 let x=j*6.45;
 shadow(base,x,-.04,0,12,10);
 box(base,black,x,.005,0,6.44,.14,6.65);
 box(base,iron,x,.09,0,6.39,.09,6.57);
 for(let i=-2;i<=2;i++)for(let z of side)box(base,'#35404b',x+i*1.276,.143,z*1.64,1.257,.025,3.26);
 for(let z of side){
 box(base,'#e4a530',x,.165,z*3.13,6.3,.015,.044);
 box(base,dark,x,.22,z*3.27,6.42,.15,.07);
 for(let i=-4;i<=4;i++)box(base,steel,x+i*.71,.215,z*3.315,.065,.066,.03);
 for(let i of [-2.88,2.88]){box(base,yellow,x+i,.167,z*2.26,.043,.02,1.74)}
 // service panels and barriers
 for(let i of [-2.57,2.57]){
 let u=x+i;box(base,black,u,.26,z*2.14,.45,.24,.77);box(base,steel,u,.56,z*2.14,.4,.53,.69);
 box(base,iron,u,.57,z*2.49,.35,.47,.02);
 for(let h=0;h<4;h++) box(base,black,u,.44+h*.045,z*2.51,.24,.018,.02);
 }
 for(let i of [-2.85,-1.81,1.81,2.85]){let u=x+i;box(base,dark,u,.68,z*3,.067,1.1,.067);box(base,edge,u,1.21,z*3,.09,.09,.09);box(base,black,u,.24,z*3,.18,.14,.18)}
 for(let i of side){for(let y of [1.16,.42])box(base,y===1.16?yellow:iron,x+i*2.33,y,z*3,1.05,.054,.054);
 for(let k=0;k<10;k++)box(base,iron,x+i*2.33+.09*(k-4.5),.78,z*3,.013,.68,.013)}
 }
 }
 for(let d of side){shadow(base,0,.173,d*1.18,34,1.28,.75)}box(base,black,0,.24,0,20.75,.35,2.2);
 for(let i=-40;i<=40;i++){let x=i*.25;cyl(base,i%4?iron:steel,x,.43,0,.086,2.15,'z',bolt)}
 for(let z of side){
 for(let d of [.57,1.11]){
 box(base,dark,0,.43,z*d,20.85,.29,.151);
 box(base,steel,0,.59,z*d,20.86,.04,.142);
 box(base,light,0,.615,z*d,20.86,.015,.05);
 }
 for(let i=-19;i<=19;i++){
 box(base,iron,i*.53,.43,z*1.19,.3,.2,.055);
 cyl(base,light,i*.53,.44,z*1.23,.041,.04,'z',bolt);
 }
 for(let u of [-9.4,-3.22,3.22,9.4])for(let k=-3;k<=3;k++){box(base,yellow,u+k*.075,.47,z*1.235,.035,.18,.03).rotation.z=-.35}
 }
 batch(base)
}
conveyor();
// Parametric fastback styling study. Dimensions and panels are illustrative.
const studio=tex(512,(c,s)=>{
 const grad=c.createLinearGradient(0,0,0,s);
 [[0,'#7698c2'],[.23,'#b1dcff'],[.34,'#5e87a5'],[.46,'#1d2f45'],[.5,'#0d1524'],[.54,'#7592aa'],[.69,'#26354a'],[1,'#070c14']].forEach(([t,k])=>grad.addColorStop(t,k));
 c.fillStyle=grad;c.fillRect(0,0,s,s);
 for(let x=0;x<510;x+=127){c.fillStyle='#f0fbff';c.fillRect(x,130,110,20);c.fillRect(x,156,110,4);c.fillRect(x+50,220,65,4)}
});
studio.mapping=T.EquirectangularReflectionMapping;
const paint=new T.MeshPhongMaterial({color:0x0092b5,specular:0x88c8ed,shininess:76,side:T.DoubleSide,envMap:studio,combine:T.MixOperation,reflectivity:.24});
const tint=new T.MeshPhongMaterial({color:0x061427,specular:0x395270,shininess:105,side:T.DoubleSide,envMap:studio,combine:T.MixOperation,reflectivity:.16});
const sedan=group(scene);sedan.visible=false;
let finish,bodyOnly;
function su7(g,complete){
 function soften(){
   g.traverse(o=>{
    if(!o.isMesh||o.isInstancedMesh||o.geometry===cube||o.geometry===drum||o.geometry===bolt)return;
    let a=o.geometry.attributes.position;
    for(let i=0;i<a.count;i++){
     const x=a.getX(i),y=a.getY(i),z=Math.abs(a.getZ(i));
     if(Math.abs(x)<2.05)continue;
     const edge=Math.min(1,(Math.abs(x)-2.05)/.41);
     const bend=Math.sign(x)*edge*edge*(.165*Math.pow(Math.min(1,z/.795),4)+.051*Math.pow(Math.min(1,Math.abs(y-.404)/.31),3));
     a.setX(i,x-bend)
    }
    o.geometry.computeVertexNormals()
   })
 }
 const color=complete?paint:mat('#aebfce'), trim=complete?black:iron;
 function surface(c,nu,nv,p){
  let pos=[],idx=[];
  for(let i=0;i<=nu;i++)for(let j=0;j<=nv;j++){
   pos.push(...p(i/nu,j/nv));let a=i*(nv+1)+j,b=a+nv+1;
   if(i<nu&&j<nv)idx.push(a,b,a+1,b,b+1,a+1)
  }
  const f=new T.BufferGeometry();f.setAttribute('position',new T.Float32BufferAttribute(pos,3));f.setIndex(idx);f.computeVertexNormals();
  return mesh(g,f,c,0,0,0)
 }
 function line(c,f,r=.008,count=16){tube(g,c,Array.from({length:count+1},(_,i)=>f(i/count)),r)}
 function oval(c,x,y,z,a,b,d){const m=mesh(g,new T.SphereGeometry(1,28,16),c,x,y,z);m.scale.set(a,b,d);return m}
 const mix=(a,b,t)=>a+(b-a)*t,pow=(x,n)=>Math.pow(x,n),sq=x=>x*x,bump=(x,u,w)=>Math.exp(-sq((x-u)/w));
 const width=x=>.945+.041*bump(x,1.52,.48)+.025*bump(x,-1.49,.48)-.17*pow(Math.abs(x)/2.49,12);
 const belt=x=>.855+.047*x+.068*bump(x,-1.5,.48)-.16*pow(Math.max(0,-x)/2.49,8)-.051*pow(Math.max(0,x)/2.49,8);
 const topY=x=>.91+.042*x-.21*pow(Math.max(0,-x)/2.49,5)-.066*pow(Math.max(x,0)/2.49,9);
 const wheelcut=x=>Math.abs(Math.abs(x)-1.5);
 function lower(x){const d=wheelcut(x);return .155+Math.sqrt(Math.max(0,.414*.414-d*d))+.196*Math.min(1,Math.max(0,(.445-d)*35))}
 const zside=(x,y)=>width(x)-.052*sq((y-.62)/.54)-.035*bump(y,.34,.125)*bump(x,0,1.15)+.013*bump(y,.68,.052);
 function top(x,t,s){let u=Math.abs(t);return [x, mix(topY(x),belt(x),pow(u,4))+.051*bump(u,.827,.153)*bump(x,-1.5,.9)+.032*bump(u,.84,.14)*bump(x,1.5,.7),s*t*zside(x,belt(x))]}
 for(let [a,b] of [[-2.46,-1.132],[1.958,2.46]])surface(color,42,40,(u,v)=>top(mix(a,b,u),2*v-1,1));
 if(complete)surface(tint,32,20,(u,v)=>top(mix(-1.132,1.958,u),2*v-1,1));
 for(let s of side){
  function flank(x,v){let y=mix(lower(x),belt(x),v);return [x,y,s*zside(x,y)]}
  surface(color,280,14,(a,b)=>flank(mix(-2.46,2.46,a),b));
  surface(trim,225,1,(a,b)=>{let [x,y,z]=flank(mix(-2.46,2.46,a),0);return [x,y,z*(1-b)]});
  for(let x of [-1.5,1.5]){
   line(color,t=>{let a=t*PI;return flank(x+.414*Math.cos(a),0)},.017,36);
   if(complete)cyl(g,black,x,.354,s*.805,.368,.19,'z');
   if(!complete){cyl(g,iron,x,.35,s*.705,.26,.06,'z');continue}
   const wh=group(g,x,.367,s*.868);
   let tire=mesh(wh,new T.TorusGeometry(.315,.061,14,52),rubber,0,0,0);tire.scale.z=1.77;
   cyl(wh,black,0,0,0,.311,.194,'z');cyl(wh,iron,0,0,s*.099,.24,.015,'z');
   cyl(wh,dark,0,0,s*.11,.094,.02,'z');box(wh,yellow,.172,0,s*.119,.076,.224,.039);
   for(let j=0;j<10;j++){
    let a=j*PI/5;let p=(r,da,z)=>[r*Math.cos(a+da),r*Math.sin(a+da),s*z];
    rod(wh,steel,p(.049,0,.148),p(.282,.167,.13),.036,.035);
    rod(wh,light,p(.056,.056,.16),p(.28,.225,.145),.008);
   }
   cyl(wh,black,0,0,s*.156,.06,.026,'z');
   mesh(wh,new T.TorusGeometry(.279,.009,7,54),light,0,0,s*.14);
   batch(wh)
  }
  rod(g,trim,[-1.068,.149,s*.919],[1.07,.149,s*.919],.035,.064);
  for(let x of [-1.035,.09,1.048])line(iron,t=>{let p=flank(x+.024*Math.sin(t*PI),t);p[2]+=.003*s;return p},.004);
  for(let x of [-.095,.901])box(g,trim,x,.739,s*(zside(x,.739)+.003),.157,.025,.014);
  line(trim,t=>top(-2.32+1.24*t,.54+t*.15,s),.004);
  const arc=(a,t)=>{
   const x=-1.132+3.09*a,k=Math.pow(Math.sin(PI*a),1.08);
   let h=belt(x)+.532*k*(1.15-.48*a);
   return [x,mix(belt(x)-.001,h,t),s*mix(zside(x,belt(x)),.91-.228*k,t)]
  };
  if(complete)surface(tint,60,8,arc);
  line(color,a=>arc(a,1),.034,40);
  line(trim,a=>arc(a,0),.013,35);
  for(let q of [.43,.787])surface(trim,3,9,(a,t)=>{const pt=arc(q+.022*(a-.5)-.032*(1-t),t);pt[2]+=s*.006;return pt});
  if(complete){
   rod(g,black,[-.78,.878,s*.923],[-.739,.977,s*1.049],.022);
   oval(black,-.757,.988,s*1.034,.098,.05,.137);
   oval(paint,-.776,1.011,s*1.037,.085,.033,.129);
   box(g,black,-1.002,.61,s*(zside(-1.002,.61)+.006),.14,.062,.019)
  }
 }
 const canopy=(u,v)=>{
  let a=u,x=-1.132+3.09*a,k=pow(Math.sin(PI*a),1.08);
  let h=belt(x)+.532*k*(1.15-.48*a);
  return [x,h+(.044+.021*k)*(1-v*v),v*(.91-.228*k)]
 };
 const cross=(a,c,r)=>line(c,v=>canopy(a,v*2-1),r);
 for(const [a,b,roof] of [[0,.321,false],[.321,.672,true],[.672,1,false]]){
  if(complete||roof)surface(complete?tint:color,35,18,(u,v)=>canopy(mix(a,b,u),2*v-1));
  cross(a,roof?color:trim,.017);cross(b,trim,.012)
 }
 if(complete)oval(tint,-.194,1.413,0,.113,.044,.123);
 for(let s of side){
  surface(color,45,12,(u,v)=>{
   let x=2.46*s,t=2*u-1,pt=top(x,t,1),y=mix(.155,pt[1],v);
   return [x+s*.046*(1-t*t)*Math.sin(PI*v),y,t*zside(x,y)]
  });
 }
 if(!complete){
  box(g,iron,0,.175,0,4.22,.08,1.34);
  for(let x=-.96;x<=1.4;x+=.4)box(g,steel,x,.245,0,.096,.07,1.67);
  soften();batch(g);return
 }
 // Water-drop lamps follow the front fenders.
 for(let s of side){
  function lamp(u,v,dy=.014){
   let t=.552+.412*u;
   let x=-2.45+.412*pow(u,1.48)+(.014+.266*Math.sin(PI*u)**.58)*v;
   let p=top(x,t,s);p[1]+=dy;return p
  }
  surface(mat('#0c1e32'),35,8,lamp);line('!#e6fcff',t=>lamp(.05+.905*t,.46,.025),.014);
  line('!#def7ff',t=>lamp(.568,t,.026),.011);
  skin(g,black,[-2.481,.18,.706*s],[-2.478,.444,.66*s],[-2.474,.48,.752*s],[-2.474,.323,.776*s]);
  surface(black,22,8,(t,u)=>[-2.515,.16+u*(.23-.031*t),(.616-.10*u)*s*t]);
  for(let i=0;i<3;i++)line(iron,t=>[-2.52,.201+i*.049,(.564-i*.024)*s*t],.007);
  line('!#ff293f',t=>[2.524-.038*pow(t,5),.752+.069*pow(t,4),s*.786*t],.018);
  line('!#f82135',t=>[2.51-.024*pow(t,5),.711+.095*pow(t,4),s*.781*t],.009);
  line(black,t=>[2.504,.214,s*.72*t],.029);
 }
 line(black,t=>[-2.494+.117*pow(2*t-1,4),.151,(2*t-1)*.786],.025);

 oval(light,-2.214,topY(-2.214)+.008,0,.052,.01,.049);soften();
 batch(g)
}


function car(cell,stage){
 const g=group(cell,0,.88,0);cars.push(g);
 shadow(cell,0,.635,0,6.6,3.65,.95);
 box(g,dark,0,-.195,0,4.96,.13,1.75);box(g,iron,0,-.1,0,4.83,.09,1.67);
 for(let k=-5;k<=5;k++)box(g,steel,k*.44,-.052,0,.095,.04,1.63);
 for(let d of side){
 box(g,blue,0,-.13,d*.92,4.95,.16,.12);
 if(!stage)for(let q of [-1.85,-.78,.78,1.85]){box(g,yellow,q,-.03,d*.96,.21,.18,.14);box(g,black,q,.06,d*.96,.1,.1,.09)}
 if(stage)continue;box(g,steel,0,.09,d*.78,4.42,.19,.14);box(g,light,0,.2,d*.78,4.22,.04,.18)
 }
 if(stage){
    const root=group(g,0,-.028,0);
    su7(root,stage===2);
    if(stage===2){
      finish=root;bodyOnly=group(g,0,-.028,0);su7(bodyOnly,false);bodyOnly.visible=false;
      const clone=root.clone();clone.position.y=0;sedan.add(clone);
      shadow(sedan,0,.002,0,7.2,3.5,.98);shadow(sedan,0,.005,0,6,2.75,.97);
      for(let x of [-1.5,1.5])for(let z of side)shadow(sedan,x,.015,.882*z,.91,.65,.98);
    }
    return
 }
 box(g,steel,0,.05,0,4.17,.12,1.52);box(g,light,0,.145,0,3.8,.08,.3);
 for(let k=-3;k<=3;k++)box(g,light,k*.51,.18,0,.09,.065,1.45);
 for(let d of side)for(let q of side){
 let x=q*1.52;
 let last;
 for(let j=0;j<=12;j++){
 let a=j*PI/12,pt=[x+.45*Math.cos(a),.115+Math.sin(a)*.47,d*.89];
 if(last){rod(g,light,last,pt,.042,.18);rod(g,steel,[last[0],last[1]-.055,d*.82],[pt[0],pt[1]-.055,d*.82],.05,.16)}last=pt;
 }
 cyl(g,iron,x,.31,d*.67,.19,.12,'z');cyl(g,light,x,.31,d*.75,.105,.06,'z');
 }
 // Formed structural members, open wheel arches and door apertures
 for(let d of side){
 let pt=(x,y,z=.91)=>[x,y,d*z];
 for(let q of side){
 let x=q*1.52;
 box(g,steel,x,.46,d*.58,.5,.41,.33);
 cyl(g,silver,x,.686,d*.58,.165,.045);
 cyl(g,iron,x,.712,d*.58,.095,.015);
 box(g,light,q*2.06,.33,d*.7,.43,.18,.14);
 }
 box(g,light,0,.175,d*.911,2.26,.17,.075);
 box(g,silver,0,.254,d*.91,2.21,.03,.11);
 if(stage===0){
 rod(g,light,pt(-1.08,.14),pt(-.99,.79,.81),.105,.1);
 rod(g,light,pt(1.08,.14),pt(1.01,.72,.82),.105,.1);
 box(g,silver,0,.3,d*.83,1.95,.083,.11);
 continue
 }
 let A=pt(-1.17,.75,.89),B=pt(-.5,1.36,.7),C=pt(.12,1.42,.71),D=pt(.89,1.37,.68),E=pt(1.67,.87,.86),F=pt(.18,.19),H=pt(1.12,.22);
 for(let [a,b,r] of [[A,B,.083],[B,C,.083],[C,D,.083],[D,E,.13],[F,C,.095],[H,pt(1.05,1.25,.73),.085],[A,pt(-1.06,.18),.125]]){
 rod(g,silver,a,b,r,.095);rod(g,steel,[a[0],a[1],a[2]-.06*d],[b[0],b[1],b[2]-.06*d],r*1.15,.04)}
 for(let q of side){
 for(let j=0;j<12;j++){
 let a=j*PI/12,b=a+PI/12,x=q*1.52,arch=t=>pt(x+.45*Math.cos(t),.115+.47*Math.sin(t),.92),high=t=>pt(x+.45*Math.cos(t),.768+q*.045+.045*Math.sin(t),.9);
 skin(g,light,arch(a),arch(b),high(b),high(a))
 }
 let tail=pt(q*2.28,.58,.78);
 skin(g,light,pt(q*1.96,.115,.92),pt(q*2.27,.24,.81),tail,pt(q*1.96,.768+q*.045,.9));
 rod(g,silver,pt(q*1.05,.76+.05*q),pt(q*1.99,.76+.05*q),.065,.09);
 }
 skin(g,silver,D,E,pt(2,.81),pt(1.05,.82),pt(1.05,1.22,.735));
 rod(g,silver,pt(1.04,.81),pt(2.03,.79),.077,.12);
 for(let i=-5;i<=5;i++)cyl(g,iron,i*.18,.185,d*.953,.016,.01,'z',bolt);
 rod(g,light,pt(-2.23,.615,.73),pt(-1.03,.76,.78),.095,.22);
 rod(g,light,pt(-1.11,.76,.89),pt(-.51,1.39,.69),.061,.14);
 }
 for(let q of side){box(g,light,q*2.24,.31,0,.097,.115,1.63);box(g,steel,q*2.23,.47,0,.11,.06,1.48);box(g,light,q*2.185,.59,0,.16,.053,1.54);
 for(let z of side)box(g,iron,q*2.23,.44,.61*z,.14,.28,.083)}
 box(g,steel,-1.015,.5,0,.098,.48,1.44);box(g,silver,-1.035,.77,0,.205,.055,1.74);
 box(g,steel,1.19,.48,0,.15,.5,1.42);box(g,light,1.4,.739,0,.54,.063,1.52);
 if(stage>0){
 const strips=[[-.54,1.36,.7],[-.4,1.414,.731],[.08,1.45,.74],[.75,1.435,.715],[.97,1.381,.69]];
 for(let j=1;j<strips.length;j++){
 let [x,y,w]=strips[j-1],[X,Y,W]=strips[j];
 for(let d of side){
 skin(g,silver,[x,y+.04,0],[x,y,d*w],[X,Y,d*W],[X,Y+.04,0]);rod(g,light,[x,y+.012,d*(w-.057)],[X,Y+.012,d*(W-.057)],.013)
 }}
 for(let x of [-.51,.96])box(g,light,x,1.36,0,.09,.07,1.4);
 for(let z of side)rod(g,light,[.96,1.36,z*.694],[1.78,.82,z*.82],.087,.1);
 box(g,silver,1.87,.79,0,.55,.085,1.62);
 if(stage===2){
 for(let d of side){
 let p=(x,y,z)=>[x,y,z*d];
 skin(g,silver,p(-1.09,.215,.91),p(-1.1,.769,.89),p(1.06,.819,.89),p(1.08,.216,.91));
 for(let x of [.16,1.04,-1.08])rod(g,iron,p(x,.22,.923),p(x,.792,.911),.01);
 rod(g,light,p(-1.08,.69,.92),p(1.06,.73,.92),.016);
 for(let x of [0,.9])box(g,iron,x,.626,d*.929,.137,.036,.019);
 skin(g,silver,p(-2.24,.626,0),p(-2.24,.615,.74),p(-1.119,.79,.78),p(-1.119,.808,0));
 }
 }
 }
 batch(g)
}
function robot(cell,x,d,yaw,stage){
 let z=d*2.14;
 const g=group(cell,x,.16,z);g.rotation.y=d*PI/2+yaw;
 shadow(g,0,.022,0,3.35,2.7);shadow(g,-.18,.025,0,1.98,1.87,.95);box(g,black,0,.08,0,1.04,.16,1.02);box(g,iron,0,.196,0,.98,.085,.95);
 for(let a of side)for(let b of side)cyl(g,light,a*.414,.25,b*.391,.04,.032,'y',bolt);
 cyl(g,black,0,.308,0,.437,.12);cyl(g,orange,0,.41,0,.412,.12);cyl(g,orange,0,.53,0,.36,.16);cyl(g,dark,0,.61,0,.364,.046);
 const turret=group(g,0,.63,0);box(turret,orange,-.07,.145,0,.56,.27,.52);
 box(turret,orange,-.23,.3,.015,.29,.36,.42);box(turret,rubber,-.425,.26,0,.175,.31,.36);
 function pivot(body,x,y,r,w){cyl(body,orange,x,y,0,r,w,'z');for(let s of side){
 cyl(body,dark,x,y,s*(w/2+.02),r*.82,.052,'z');cyl(body,iron,x,y,s*(w/2+.054),r*.62,.024,'z');
 cyl(body,black,x,y,s*(w/2+.07),r*.48,.03,'z');
 for(let i=0;i<6;i++)cyl(body,light,x+r*.65*Math.sin(i*PI/3),y+r*.65*Math.cos(i*PI/3),s*(w/2+.072),.015,.024,'z',bolt)
 }}
 pivot(turret,0,.33,.298,.60);
 const arm=group(turret,0,.33,0);
 function link(g,l,w,h){box(g,orange,0,l*.49,0,w*.86,l,h);box(g,orange,0,l*.41,0,w,l*.64,h*.97);
 for(let s of side){box(g,edge,s*w*.42,l*.49,0,.022,l*.86,h*.86);box(g,orange,0,l*.5,s*h*.5,w*.67,l*.74,.042)}
 }
 link(arm,1.46,.34,.34);box(arm,black,0,.67,.2,.178,.35,.015);
 for(let k=0;k<4;k++)box(arm,steel,0,.59+k*.05,.211,.111,.012,.012);
 for(let s of side){rod(arm,black,[-.24,.03,.19*s],[-.24,.88,.19*s],.068);rod(arm,light,[-.24,.84,.19*s],[-.12,1.31,.19*s],.035)}
 tube(arm,black,[[-.32,.05,.06],[-.43,.68,.1],[-.32,1.48,.08],[.06,1.74,.09],[.34,1.5,.08]],.054);
 pivot(arm,0,1.46,.257,.44);
 const fore=group(arm,0,1.46,0);link(fore,1.54,.271,.273);
 box(fore,dark,0,-.302,0,.293,.31,.298);box(fore,orange,0,-.469,0,.274,.055,.27);
 cyl(fore,black,0,1.284,0,.198,.157);cyl(fore,orange,0,1.43,0,.183,.174);
 for(let s of side)tube(fore,rubber,[[-.15,-.18,.08*s],[-.26,.3,.13*s],[-.218,1.3,.141*s],[0,1.63,.11*s]],.037);
 pivot(fore,0,1.535,.175,.325);
 let tool=group(fore,0,1.535,0);
 cyl(tool,orange,0,.17,0,.134,.198);cyl(tool,black,0,.301,0,.149,.099);cyl(tool,steel,0,.397,0,.087,.1);
 box(tool,iron,0,.486,0,.248,.13,.17);
 for(let s of side){rod(tool,steel,[s*.104,.482,0],[s*.14,.687,0],.052);rod(tool,'#ca895a',[s*.14,.686,0],[s*.023,.79,0],.031)}
 tube(tool,black,[[.09,.022,.078],[.21,.273,.07],[.205,.513,.082],[.09,.61,.062]],.024);
 let flame=group(tool,0,.79,0);
 let sprite=new T.Sprite(new T.SpriteMaterial({map:fade,color:0x72ccff,transparent:true,blending:T.AdditiveBlending,depthWrite:false}));sprite.scale.set(1.14,1.14,1);flame.add(sprite);
 let core=sprite.clone();core.scale.set(.42,.42,1);core.material=sprite.material.clone();core.material.color.set(0xffffff);flame.add(core);
 let rays=[];for(let i=0;i<37;i++){let p=V(Math.random()-.5,Math.random()-.56,Math.random()-.5).multiplyScalar(.26+Math.random()*.74);rays.push(...p.toArray(),...p.multiplyScalar(1.42).toArray())}
 const rayGeo=new T.BufferGeometry();rayGeo.setAttribute('position',new T.Float32BufferAttribute(rays,3));flame.add(new T.LineSegments(rayGeo,new T.LineBasicMaterial({color:0xffb345,transparent:true,opacity:.96})));
 batch(tool);batch(fore);batch(arm);batch(turret);bots.push({index:bots.filter(b=>b.stage===stage).length,arm,fore,tool,turret,flame,stage,offset:bots.length*2.76,d});
}
for(let i=0;i<3;i++){
 let cell=group(scene,(i-1)*6.45,0,0);cells.push(cell);car(cell,i);
 let extra=group(cell);
 for(let d of side){
 for(let q of side){
 if(d===1&&((i===0&&q===1)||(i===2&&q===-1)))continue;
 robot(cell,q*1.56,d,q*d*.33,i);
 }
 box(extra,black,-2.52,.89,d*2.12,.36,.055,.66);
 }
 let pole=group(extra,2.52,.88,-2.12);
 cyl(pole,steel,0,.48,0,.032,.96);
 cyl(pole,black,0,1,0,.083,.14);
 let beacon=cyl(pole,'!#51ffce',0,1.175,0,.073,.238);lights.push(beacon);
 cyl(pole,black,0,1.307,0,.084,.035);
 for(let q of side){
 let stand=group(extra,q*2.48,.165,1.64);box(stand,iron,0,.43,0,.25,.86,.28);box(stand,black,0,.96,0,.44,.33,.14);box(stand,'!#418b9e',0,.966,.075,.36,.234,.012);
 for(let h of [0,1,2])box(stand,'!#9ae8f8',-.05,.9+h*.052,.085,.2,.014,.01);
 }
 if(i===2){
 let frame=group(extra,2.705,.16,0);
 for(let d of side){
 box(frame,dark,0,1.39,d*1.39,.23,2.78,.2);
 box(frame,steel,.04,1.39,d*1.39,.16,2.78,.223);
 box(frame,blue,0,.47,d*1.39,.314,.94,.346);
 box(frame,'!#74eaff',-.12,1.75,d*1.34,.033,1.84,.062);
 }
 box(frame,iron,0,2.8,0,.28,.25,3);box(frame,light,0,2.94,0,.24,.05,3);
 box(frame,'!#74dfff',-.148,2.74,0,.03,.046,2.74);
 }
 batch(extra)
}
let preview=false;let yaw=-.29,pitch=.51,zoom=1,focus=null,w,h,current=[],drag,clickId,live=true,topMode=false;
function layout(){
 if(!el.clientWidth||!el.clientHeight)return;w=el.clientWidth;h=el.clientHeight;renderer.setSize(w,h);
 place()
}
function place(){
 let narrow=w<761,ang=topMode?0:yaw,elev=topMode?1.569:pitch;
 if(narrow&&!topMode&&focus===null)ang*=2.85;
 let x=focus===null?0:cells[focus].position.x;
 let span=focus===null?Math.max(22.7,(topMode?10:9.66)*w/h):Math.max(9.75,6.1*w/h);
 if(narrow&&focus===null)span=topMode?22.1:21.9;
 if(preview){span=Math.max(6.1,3.18*w/h);ang=yaw;x=0}
 span/=zoom;
 cam.left=-span/2;cam.right=span/2;cam.top=span*h/w/2;cam.bottom=-cam.top;
 const y=preview?.72:topMode?0:1.48;
 cam.position.set(x+45*Math.sin(ang)*Math.cos(elev),y+45*Math.sin(elev),45*Math.cos(ang)*Math.cos(elev));cam.lookAt(x,y,0);cam.updateProjectionMatrix();cam.updateMatrixWorld();
 for(let [i,btn] of [...labels.children].entries()){
 let v=V(cells[i].position.x+.32,topMode?1:3.23,topMode?-2.4:-1.28).project(cam);
 let lx=(v.x+1)*w/2,ly=(1-v.y)*h/2;
 if(narrow&&!topMode){lx-=w*.094;ly+=4}
 let stem=Math.min(42,Math.max(15,h*.055));let ty=Math.max(narrow?95:65,ly-stem);lx=Math.min(w-58,Math.max(lx,58));

 if(el.closest('.lab')&&ty<93&&lx<340)ty=95;
 if(el.closest(".lab")&&w<580&&focus===null&&zoom===1&&Math.abs(yaw+.29)<.01){lx=w*(.18+i*.32);ty=115-(i-1)*13;ly=ty+19}
 btn.style.left=lx+'px';btn.style.top=ty+'px';btn.style.setProperty('--stem',Math.max(12,ly-ty)+'px');btn.hidden=preview||(focus!==null&&focus!==i)||lx<20||lx>w-20
 }
}
const ray=new T.Raycaster();
function hit(e){let r=el.getBoundingClientRect();ray.setFromCamera({x:2*(e.clientX-r.left)/w-1,y:1-2*(e.clientY-r.top)/h},cam);let obj=ray.intersectObjects(cells,true)[0]?.object;if(!obj)return -1;while(obj.parent!==scene)obj=obj.parent;return cells.indexOf(obj)}
el.onpointerdown=e=>{drag=[e.clientX,e.clientY,yaw,pitch];el.setPointerCapture(e.pointerId)};
el.onpointermove=e=>{if(!drag)return;let dx=e.clientX-drag[0],dy=e.clientY-drag[1];if(Math.abs(dx)+Math.abs(dy)>4){drag[4]=true;topMode=false;mark();yaw=drag[2]-dx*.006;pitch=Math.max(.12,Math.min(1.49,drag[3]+dy*.005));place()}};
el.onpointerup=e=>{if(drag&&!drag[4]&&!preview){let id=hit(e);if(id>=0)onSelect(id)}drag=null};el.onpointercancel=()=>drag=null;
function scale(f){zoom=Math.max(.6,Math.min(3.5,zoom*f));place()}
el.onwheel=e=>{if(el.closest('.lab')&&!e.ctrlKey)return;e.preventDefault();scale(Math.exp(-.001*e.deltaY))};
let by=id=>document.getElementById('scene_'+id);
function mark(){by('showCar').classList.toggle('chosen',preview);by('iso').classList.toggle('chosen',!topMode&&!preview);by('top').classList.toggle('chosen',topMode)}
function showroom(value){
   preview=value;sedan.visible=value;base.visible=!value;cells.forEach(c=>c.visible=!value);
   grid.position.y=value?-.017:-.09;by('showCar').setAttribute('aria-pressed',value);
   by('showCar').textContent=value?'返回产线':'SU7 外观';
   by('tag').disabled=value
 }
 by('showCar').onclick=()=>{if(preview){reset();return}
   showroom(true);yaw=-.78;pitch=.255;topMode=false;zoom=1;focus=null;mark();place()
 };
 function reset(id=null,top=false){showroom(false);focus=id;topMode=top;yaw=-.29;pitch=.51;zoom=1;mark();place()}
by('reset').onclick=by('iso').onclick=()=>reset();by('top').onclick=()=>reset(null,true);
by('plus').onclick=()=>scale(1.2);by('minus').onclick=()=>scale(1/1.2);by('tag').onclick=()=>{labels.hidden=!labels.hidden;by('tag').classList.toggle('chosen',!labels.hidden)};
new ResizeObserver(layout).observe(el);layout();
let prev=0,elapsed=[0,0,0];
function frame(now){
 requestAnimationFrame(frame);if(!el.offsetWidth||document.hidden||now-prev<55)return;const rect=el.getBoundingClientRect();if(rect.bottom<0||rect.top>innerHeight)return;let dt=Math.min(.1,(now-prev)/1000);prev=now;
 let moving=elapsed.map((t,i)=>live&&['run','warning'].includes(current[i]?.state));moving.forEach((m,i)=>{if(m)elapsed[i]+=dt});
 for(let b of bots){
 let {stage,offset}=b,t=elapsed[stage]*1.27+offset;
 let lift=Math.max(0,Math.sin(t)),low=stage===0?.26:0;
 let a=.34+.095*Math.sin(t*.81),theta=-1.76+.31*lift-low,phi=-2.64+.19*lift;
 b.turret.rotation.y=.135*Math.sin(t*.77);b.arm.rotation.z=a;b.fore.rotation.z=theta-a;b.tool.rotation.z=phi-theta;
 const pose=current[stage]?.robots?.[b.index];
 if(pose){
  const [base,shoulder,elbow,wrist]=pose.angles.map(v=>v*PI/180);
  b.turret.rotation.y=base;b.arm.rotation.z=shoulder;b.fore.rotation.z=elbow;b.tool.rotation.z=wrist
 }
 if(stage===2&&finish.visible){
  b.turret.rotation.y=.06*Math.sin(t);b.arm.rotation.z=.45;b.fore.rotation.z=-1.87+.09*Math.sin(t);b.tool.rotation.z=-.91;
  b.flame.visible=false;continue
 }
 b.flame.visible=moving[stage]&&(pose?pose.weld:lift<.04&&Math.sin(4*t)>-.4);
 b.flame.scale.setScalar(.65+Math.random()*.7);b.flame.rotation.y=t*16;
 }
 renderer.render(scene,cam)
}
requestAnimationFrame(frame);
return {reset,update(data,active){const showFinish=!!data[2]?.showFinish;finish.visible=showFinish;bodyOnly.visible=!showFinish;current=data;live=active;if(!data.length){cars.forEach(c=>c.position.x=0);lights.forEach(l=>l.material=mat('!#737c8a'))}current.forEach((s,i)=>{cars[i].position.x=s.offset??0;lights[i].material=mat('!'+(active?{run:'#52ffbc',warning:'#ffad30',fault:'#ff4040',idle:'#8b96a1'}[s.state]:'#737c8a'))});place()}}
}
