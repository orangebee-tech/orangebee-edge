'use strict';
// Author the three stations once at build time. These are schematic labels for
// the existing line, independent of instantaneous machine state or telemetry.
module.exports=function stations(){
 const steel=['#f6fafc','#c4d3de','#9caebd'];
 const dark=['#607b8d','#405a6d','#2d485a'];
 const hot=['#ffaf72','#f9873b','#dc601e'];
 const light=['#fff','#e1eaf0','#c3d2dd'];
 const pt=(x,y,z)=>[+(108+.91*(x-y)).toFixed(2),+(92+.445*(x+y)-z).toFixed(2)].join(',');
 const poly=(vertices,fill,stroke='#6d8495',sw=.9)=>'<polygon points="'+vertices.map(v=>pt(...v)).join(' ')+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+sw+'"/>';
 const line=(a,b,stroke,sw=1)=>'<path d="M'+pt(...a)+'L'+pt(...b)+'" fill="none" stroke="'+stroke+'" stroke-width="'+sw+'"/>';
 function box(x,y,z,w,d,h,c=steel){
   const a=x+w,b=y+d,t=z+h,edge=c===hot?'#a95021':c===dark?'#344e62':'#71899a';
   return poly([[x,b,z],[a,b,z],[a,b,t],[x,b,t]],c[1],edge)+
     poly([[a,b,z],[a,y,z],[a,y,t],[a,b,t]],c[2],edge)+
     poly([[x,y,t],[a,y,t],[a,b,t],[x,b,t]],c[0],edge)
 }
 function belt(){
   let s=box(-57,-30,-4,114,60,4,steel);
   for(const x of [-46,36])for(const y of [-15,14])s+=box(x,y,0,7,6,12,dark);
   s+=box(-60,-17,11,120,38,6,dark);
   for(let x=-57;x<=57;x+=6){
     const ray=[[x,-15,17],[x,19,17]];
     s+=line(...ray,'#9eb4c4',3.6)+line(...ray,'#f7fbff',1.7)
   }
   s+=box(-59,20,11,118,2,7,steel);
   for(const x of [-49,23])s+=line([x,22,15],[x+18,22,15],'#e47330',2.6);
   return s
 }
 function pallet(x){
   return box(x,-11,19,29,25,3,light)+box(x+3,-9,22,23,19,5,steel)+box(x+5,-7,27,19,15,1,light)+
     line([x+6,8,29],[x+6,-7,29],'#ff8a40',2.2)+line([x+19,8,29],[x+19,-7,29],'#ff8a40',2.2)
 }
 function panel(x,y){
   return box(x,y,0,10,9,26,steel)+box(x-1,y,26,12,10,10,dark)+
     poly([[x+1,y+10,28],[x+8,y+10,28],[x+8,y+10,34],[x+1,y+10,34]],'#d1f0f3','#91a8b5')+
     line([x+8,y+4,36],[x+8,y+4,43],'#465e6b',2.2)+line([x+8,y+4,43],[x+8,y+4,47],'#f5833d',3.1)
 }
 function feed(){
   let s=belt();
   for(const x of [-44,-24,-4])s+=box(x,-9,18,17,21,3,light)+box(x+1,-8,21,15,19,2,steel);
   s+=box(-51,-14,21,70,2,4,hot);
   s+=box(-49,14,19,67,2,3,hot);
   s+=box(-52,14,0,7,7,35,dark)+box(-54,13,34,12,9,8,hot);
   s+=pallet(20)+panel(37,27);
   return s
 }
 function weld(){
   return belt()+pallet(-7)+box(-45,-31,0,22,16,13,dark)+
     '<g transform="translate(104,7) scale(1.14)"><use href="#obBindingArm"/></g>'+
     '<g transform="translate(51,25) scale(.96)"><use href="#obBindingArm"/></g>'+panel(34,26)
 }
 function inspect(){
   let s=belt()+pallet(0);
   for(const y of [-24,23])s+=box(-12,y,0,10,6,58,steel)+box(-14,y-1,0,14,8,5,dark);
   s+=box(-13,-24,56,14,53,8,light)+box(-12,-23,63,12,51,3,hot);
   s+=box(0,-5,52,12,12,8,dark)+box(4,-3,47,7,7,5,steel);
   s+=poly([[4,-2,47],[11,4,47],[27,9,29],[0,-8,29]],'#f688402d','#ea894f',.8);
   s+=line([0,-8,29],[27,9,29],'#e57535',1.6)+panel(32,27);
   return s
 }
 const mark=require('node:fs').readFileSync(__dirname+'/factory-mark.svg','utf8');
 const arm=mark.match(/<g id="obArm"[\s\S]*?<\/g>/)[0].replace('obArm','obBindingArm');
 return [feed,weld,inspect].map((draw,i)=>
   '<template id="binding-art-'+i+'"><svg viewBox="0 0 216 144" aria-hidden="true" focusable="false" fill="none" stroke-linejoin="round" stroke-linecap="round" xmlns="http://www.w3.org/2000/svg">'+
   (i===1?'<defs>'+arm+'</defs>':'')+
   poly([[-61,-34,-8],[61,-34,-8],[61,34,-8],[-61,34,-8]],'#1c415812','none')+draw()+'</svg></template>'
 ).join('\n')
};
