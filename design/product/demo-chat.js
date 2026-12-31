function offline(q){
 const more=q.match(/(?:再|新增|多做|产出|下线|完成|生产|如果|改成|只有|只做)\D{0,5}(\d{1,4})\s*台/);
 if(/帮我调拨|下发|修改阈值|关闭报警|开始采集/.test(q))return {lines:['这是只读演示，没有发送任何指令。可以问我如何安排调拨或复核报警。']};
 if(/生产进度|各线进度|分线|产线进度|早班|产量差额/.test(q)){
  const rows=obSample.ledger.lines.map(x=>({name:x.name,actual:x.closing-x.opening,target:x.target,unit:obSample.unit,device:x.lot}));
  const total=key=>rows.reduce((n,r)=>n+r[key],0);
  return {lines:['早班下线 '+total('actual')+' / '+total('target')+' 台，达成率 '+(total('actual')*100/total('target')).toFixed(1)+'%。','独立台账截至 10:00，计划差额为 '+(total('target')-total('actual'))+' 台。'],blocks:[{kind:'Progress',data:{rows,demo:true}}],chips:['查看未结报警','回到订单']}
 }
 if(/未结报警|报警列表|谁在处理报警/.test(q))return {lines:['早班有 2 项未结报警，一线通信中断待接手。'],blocks:[{kind:'Incidents',data:{total:2,rows:[
  {name:'焊装一线',owner:'待接手',kind:'通信中断',status:'09:42 · 4 条原始记录'},
  {name:'焊装三线',owner:'陈工',kind:'焊枪温度越限',status:'09:56 · 已接手'}
 ]}}],chips:['查看各线进度','如果设备断线呢？']};
 if(/断线|中断|异常|停机|掉线|报警|故障|在哪|定位|现场图/.test(q)&&!/恢复/.test(q)){
  scenario='signal';return {floor:true,blocks:[{kind:'Review',data:{restored:false}}],lines:['假设焊装一线的计数器断线，能确认的仍只有已备的 28 台。','橙色框标出需要核对的位置。断线不能证明停机，原来的新增量预测应暂停。请班长核实现场实物和终检记录。'],chips:['谁去核实？','信号恢复后呢？','回到订单']}
 }
 if(/恢复|复产|再上线/.test(q)){
  scenario='signal';return {blocks:[{kind:'Review',data:{restored:true}}],lines:['收到连续三帧有效信号，只能说明通信恢复。','请班长核对断流前后的实物、终检和批号。若另有 8 台确认合格，本单才可记为 36 台。'],chips:['谁去核实？','回到订单']}
 }
 if(/谁|负责|跟进/.test(q))return {lines:[scenario==='signal'?'请班长安排值班工程师检查一线末端计数器，班长核对实物和终检记录。':'建议计划员核对提货批次，仓管员查可调库存，班长确认预计下线数量。','演示数据没有签收记录，无法确认具体接手人。'],chips:['如果设备断线呢？','要加班吗？','回到订单']};
 if(/接入|ai|怎么用|怎么建|能做什么/i.test(q))return {lines:['先准备设备手册和读数样本。设计中由 AI 起草测点、看板和报警，独立程序核对，工程师确认后只读接入。','当前页面演示规则计算，没有调用大模型。打开菜单中的“设备协议验证”，可以试一下错误报文。']};
 if(/回到订单|原始|简报|日报|早报/.test(q)){scenario='order';forecast=8;return {lines:preview,num:8}}
 if(scenario==='signal')return {lines:['刚才假设计数中断，当前能确认的只有 28 台。不能继续沿用先前预测。'],chips:['信号恢复后呢？','回到订单']};
 if(more){forecast=+more[1];scenario='trial'}
 const gap=Math.max(0,40-28-forecast);
 if(/加班|调拨|补救|怎么办|建议|安排/.test(q))return {lines:[gap?'先让仓库确认有没有 '+gap+' 台可调的合格品。调拨未到货不能记为已备。':'按这个假设暂时不缺货，先核实终检和装车时间。','还缺加班产能、调拨耗时和成本，暂时无法判断哪种更合算。没有实际派单。'],chips:['如果再做 12 台呢？','谁在跟进？','回到订单']};
 if(more||/差|缺|依据|为什么|算|库存|风险|交|计划|产量|进度|怎么|台|订单/.test(q))return {num:forecast,lines:[(scenario==='trial'?'按你的假设，':'')+(gap?'提货前预计还差 '+gap+' 台。':'预计能备齐这批货。'),'实际备货仍是 28 台，预计新增的 '+forecast+' 台须通过终检后才能计入。'],chips:['要加班吗？',gap?'如果再做 12 台呢？':'如果设备断线呢？','回到订单']};
 return {lines:['这份演示只覆盖中午的订单、计数中断和接入流程。暂时没有足够资料回答这个问题。'],chips:['订单能交吗？','如果设备断线呢？','怎么接入设备？']}
}
