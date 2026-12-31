"""Local manual extraction. Optional fourth argument is a local model directory."""
import copy,hashlib,json,sys,tempfile,time
from pathlib import Path
from check_site import Edge
from lab import ms,example
MANUAL="""ID|名称|寄存器地址|类型|字序|单位|倍率|用途|原始字节|样例读数|允许偏差
oil|油压|40201|UINT16|AB|MPa|0.01|模拟量|04D2|12.34|0.001
flow|流量|40204|FLOAT32|CDAB|L/min|1|模拟量|00004130|11|0"""
def check(e,result,model=False):
    e.start()
    p=e.post
    doc={"function":3,"document":"本机压力仪 v1 p.8","manual":MANUAL,"addressing":"reference"}
    bad=p("/project/propose",{**doc,"addressing":"unknown"})
    assert bad["rows"][0]["point"]["offset"] is None and "地址基准或功能码" in bad["rows"][0]["issues"]
    data=p("/project/propose",doc)
    assert data["method"]=="rules" and not any(r["issues"] for r in data["rows"]),data
    assert [r["decoded"] for r in data["rows"]]==[12.34,11.0]
    assert [r["point"]["offset"] for r in data["rows"]]==[200,203]
    cfg=example()
    cfg["groups"][0]["points"]=[r["point"] for r in data["rows"]]
    p("/project/preview",{"config":cfg},negative=True)
    for t in cfg["groups"][0]["points"]:t["origin"]["reviewed"]=True
    assert p("/project/preview",{"config":cfg})["ok"]
    wrong=copy.deepcopy(cfg)
    wrong["groups"][0]["points"][1]["order"]="ABCD"
    rejection=p("/project/preview",{"config":wrong},negative=True)
    assert "样本算得" in rejection["error"],rejection
    result["evidence"]={"rejected_order":rejection["error"],"decoded":[r["decoded"] for r in data["rows"]],"unresolved_without_base":bad["rows"][0]["issues"]}
    if model:
        test=MANUAL.replace("寄存器地址","Register No.").replace("名称","Description").replace("倍率","Multiplier").replace("类型","Format")
        ts=time.monotonic()
        ai=p("/project/propose",{**doc,"manual":test,"model":True})
        result["model"]={"latency_ms":round((time.monotonic()-ts)*1000),**{k:ai[k]for k in ("method","labels","columns","suggested")},"unresolved":[r["issues"] for r in ai["rows"]]}
        assert ai["method"]=="local-model" and all(not r["point"]["origin"]["reviewed"] for r in ai["rows"])
        assert ai["suggested"],ai["columns"]
        fixed=p("/project/propose",{**doc,"manual":test,"columns":data["columns"]})
        assert fixed["method"]=="manual" and not any(r["issues"]for r in fixed["rows"])
    assert not p("/edge")["running"] and not p("/edge")["rows"]
    result["ok"]=True
def main():
    exe=Path(sys.argv[1]).resolve()
    out=Path(sys.argv[2])
    result={"sha256":hashlib.sha256(exe.read_bytes()).hexdigest(),"start":ms(),"ok":False}
    model=len(sys.argv)>3
    opts={"OB_MODEL_DIR":str(Path(sys.argv[3]).resolve())} if model else {}
    with tempfile.TemporaryDirectory(prefix="ob-manual-")as tmp:
        edge=Edge(exe,tmp,17454,**opts)
        try:check(edge,result,model)
        finally:
            try:edge.close()
            finally:
                edge.log.close();result["end"]=ms()
                out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
                print(json.dumps(result,ensure_ascii=False))
if __name__=="__main__":main()
