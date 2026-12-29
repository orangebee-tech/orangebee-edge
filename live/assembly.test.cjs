'use strict';
const A=require('./assembly.js'), assert=require('node:assert/strict'),test=require('node:test');
const propose=(s,sel,q)=>A.plan(s,sel,q,'BUILD box free disk rod ball');
test('explicit fields override conflicting model output and preserve original',()=>{
 const s=A.sample(),p=propose(s,14,'做一个蓝色 L 型支架，长 420 宽 280 高 380 厚 20，命名为「蓝色支座」');
 const t=A.find(p.doc,p.id);
 assert.deepEqual([t.t,t.n,t.w,t.d,t.h,t.th,t.color],['bracket','蓝色支座',420,280,380,20,'#2777af']);
 assert.equal(p.doc.library.length,1);assert.equal(s.objects.length,14);
 const q=propose(p.doc,t.id,'把它安装到工作台顶部');
 assert.equal(A.world(q.doc,A.find(q.doc,q.id)).y,800)
});
test('model builds a new compound part',()=>{
 const out=A.plan(A.sample(),1,'生成一个高度为950的落地圆灯','BUILD custom free disk rod ball');
 const t=A.find(out.doc,out.id);assert.equal(t.t,'custom');assert.deepEqual(t.form,['disk','rod','ball']);assert.equal(t.h,950)
});
test('attach existing camera to bracket',()=>{
 const r=propose(A.sample(),14,'把相机装到支架上方');
 assert.equal(r.id,5);assert.equal(A.find(r.doc,5).parent,14);
 assert.equal(A.world(r.doc,A.find(r.doc,5)).y,1260)
});
test('target comes first',()=>{
 const r=propose(A.sample(),14,'在控制柜顶部加一个三色灯');
 const p=A.find(r.doc,r.id);assert.equal(p.t,'light');assert.equal(p.parent,6);assert.equal(p.side,'top')
});
test('rotation, motion and detachment preserve geometry',()=>{
 const s=A.sample();const p=A.find(s,3),o=A.find(s,14);
 p.a=90;p.x+=150;const w=A.world(s,o);
 assert.equal(w.x,p.x);assert.equal(w.z,p.z+430);assert.equal(w.a,90);
 A.remove(s,3);assert.deepEqual(A.world(s,o),w)
});
test('cannot create cycles or negative dimensions',()=>{
 const s=A.sample();assert.throws(()=>A.mount(s,A.find(s,3),A.find(s,14)));A.find(s,3).parent=14;assert.throws(()=>A.validate(s));
 assert.throws(()=>propose(A.sample(),14,'做一个长0宽200高350的方块'))
});
test('round trip and unit conversion',()=>{
 const s=A.validate(JSON.parse(JSON.stringify(A.sample())));const r=propose(s,14,'做一个直径30cm高0.5米的圆柱');
 const p=A.find(r.doc,r.id);assert.deepEqual([p.w,p.d,p.h],[300,300,500]);
 const m=propose(r.doc,r.id,'把它向左移动 120 mm');assert.equal(A.find(m.doc,m.id).x,-120)
});
test('manual attachment follows parent side with rotated widths',()=>{
 const s=A.sample(),o=A.find(s,5),p=A.find(s,3);A.mount(s,o,p,'left');o.a=90;
 assert.equal(Math.round(A.world(s,o).x),p.x-p.w/2-o.d/2)
});
test('reject unknown mesh types and oversized files',()=>{
 const s=A.sample();s.objects[0].t='__proto__';assert.throws(()=>A.validate(s));
 s.objects.length=90;assert.throws(()=>A.validate(s))
})

test('explicit compound shapes override model defaults and internal direction',()=>{
 const r=propose(A.sample(),14,'新建自定义设备，高 900，方形底座、方立柱、顶部横梁，取名为检测杆');
 const p=A.find(r.doc,r.id);assert.equal(p.parent,0);assert.equal(p.t,'custom');assert.deepEqual(p.form,['block','post','beam']);assert.equal(p.n,'检测杆')
});

test('Chinese model proposal decides the shape of a new object',()=>{
 const r=A.plan(A.sample(),14,'做一盏落地灯','操作=新建；零件=组合件；安装面=自由；底座=圆盘；中段=圆杆；顶端=球头');
 const p=A.find(r.doc,r.id);assert.equal(p.t,'custom');assert.deepEqual(p.form,['disk','rod','ball'])
})
