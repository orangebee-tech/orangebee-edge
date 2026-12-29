//! Small local nearest-neighbour intent model. Synthetic labelled examples only.
//! Similarity is not a probability. Unfamiliar requests abstain.
use std::collections::HashMap;
const CORPUS: &[&[&str]] = &[
    &["检查点表", "分析点表", "分析候选表的问题", "哪些点位有变化", "排查地址冲突", "比较两版差异", "核对换址记录", "看看异常点位", "两个地址互换了吗", "帮我找出问题","检查点表风险","为什么温度反了","哪几行改了","这两个信号接反了吗","校验映射"],
    &["接入设备","接入三台西门子PLC","帮我新建接入工程","生成接入方案","新建点表","创建采集计划","采集温度和产量","连接一台控制器","采集节拍发到MES","新增生产线","配置采样周期","给我一份模板","我要把数据传到MES","接入规划","做一个设备接入计划"],
    &["诊断断线原因","通信为什么中断","查看采集状态","设备离线","数据过期","多久没收到数据","排查坏值","查看温度趋势","监测运行情况","数据不更新","连接状态","实时数据","通道诊断"],
    &["解释这个点位","这个设备有什么信号","查看当前设备","数据流向哪里","解释当前节点","网关做什么","说明当前选中对象","当前点位的单位","这个点来自哪里","查看点位详情"],
    &["怎么修复","生成修订建议","恢复基准地址","如何修改点表","修正换址","撤回地址修改","回退到旧地址","改回原来的地址","给出修改建议","还原映射","怎么解决"],
    &["如何导出配置","导出只读配置","准备复核","如何验收","审核要什么证据","能不能发布","如何确认变更","复核清单","下一步做什么","交付前检查"],
];
fn features(text: &str) -> HashMap<(char,char),f32> {
    let mut f=HashMap::new();
    let mut prev=None;
    for c in text.chars().filter(|c| c.is_alphanumeric()).map(|c|c.to_ascii_lowercase()){
        f.insert(('\0',c),0.6);
        if let Some(p)=prev { f.insert((p,c),1.5); }
        prev=Some(c);
    }
    let norm=f.values().map(|x|x*x).sum::<f32>().sqrt();
    for x in f.values_mut(){*x/=norm}
    f
}
pub fn predict(text:&str)->u32 {
    let domain=["设备","点位","通道","换址","地址","接入","导出","复核","验收","采集","诊断","数据","温度","控制器","采样","模板","节拍","信号","配置","异常","坏值","运行","离线","断线","对象","来源","通信","网关","节点","单位","变更","差异","冲突","修订","基准","映射","点表","候选表","撤回","修改","接反","互换","修复","下一步","发布","重连","草稿"];
    if !domain.iter().any(|word|text.contains(word)){return 0}
    let q=features(text);
    let (mut best,mut second,mut label)=(0.0f32,0.0f32,0);
    for (i,examples) in CORPUS.iter().enumerate(){
        let score=examples.iter().map(|s|{
            features(s).iter().map(|(k,v)|v*q.get(k).copied().unwrap_or(0.)).sum::<f32>()
        }).fold(0.0,f32::max);
        if score>best {second=best;best=score;label=i as u32+1}
        else {second=second.max(score)}
    }
    if best<0.22 || best-second<0.026 {0} else {label}
}
