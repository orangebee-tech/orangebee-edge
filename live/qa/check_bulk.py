"""Import and export a 100-station deployment in an empty site. No staff time is inferred."""
from check_site import Edge,until,file_data
from pathlib import Path
import tempfile,hashlib,time,json,base64,sys
def run(exe,templates):
    report={"sha256":hashlib.sha256(Path(exe).read_bytes()).hexdigest(),"scope":"automated API validation only"}
    with tempfile.TemporaryDirectory(prefix="ob-scale-")as tmp:
        edge=Edge(exe,tmp,17478)
        try:
            edge.start();p=edge.post
            def imp(t):
                b=(templates/("points."+t)).read_bytes()
                return p("/project/import",{"format":t,"project_id":"plant-01","revision":1,"data":b.decode("utf-8-sig") if t=="csv" else base64.b64encode(b).decode("ascii")})
            csv=imp("csv");assert csv==imp("xlsx") and csv["count"]==3
            print("PASS bundled csv and xlsx",flush=True)
            for name in ["interfaces-preview","assembly"]:
                doc=json.loads((templates/(name+".json")).read_text("utf8"))
                v=p("/project/preview",{"config":doc})
                assert len(v["rows"])==len(doc["groups"])
                report[name]=v["points"]
                print("PASS offline",name,len(v["rows"]),flush=True)
            head=["设备ID","设备名称","连接ID","接入方式","协议","连接地址","每秒读取上限","采集组ID","周期ms","站号","功能码","测点ID","测点","单位","零基偏移","类型","倍率","语义"]
            data=[head]+[[f"A{i}",f"压力站{i}","S","gateway","modbus-tcp","127.0.0.1:15032",115,f"G{i}",1000,i+1,3,f"T{j}",f"压力{j}","kPa",j,"u16",1,"gauge"]for i in range(100)for j in range(100)]
            files=[file_data(t,data)for t in ["csv","xlsx"]]
            t0=time.monotonic();a=p("/project/import",files[0]);t1=time.monotonic()
            b=p("/project/import",files[1]);t2=time.monotonic()
            assert a==b and a["count"]==10000
            cur=edge.deploy(a["config"]);t3=time.monotonic()
            assert not cur["running"] and cur["points"]==10000 and cur["assets"]==100
            restored=p("/project/current")["config"]
            preview=p("/project/preview",{"config":restored});t4=time.monotonic()
            assert preview["digest"]==cur["digest"] and preview["rates"]["S"]==100
            hand=p("/project/delivery",{"session":cur["session"],"digest":cur["digest"]})
            assert hand["evidence_pending"]==10100 and len(hand["groups"])==100
            assert all(r["seq"]==0 and not r["resume"]for r in cur["rows"])
            report.update(assets=100,groups=100,points=10000,connections=1,reads_per_second=100,started=0,
                csv_import_ms=round(1000*(t1-t0)),xlsx_import_ms=round(1000*(t2-t1)),preview_deploy_ms=round(1000*(t3-t2)),
                reexport_verify_ms=round(1000*(t4-t3)),elapsed_ms=round(1000*(t4-t0)),digest=cur["digest"])
            print("PASS bulk",report,flush=True)
        finally:edge.close();edge.log.close()
    return report
if __name__=="__main__":
    templates=Path(sys.argv[3])if len(sys.argv)>3 else Path(sys.argv[1]).resolve().parent/"examples"
    Path(sys.argv[2]).write_text(json.dumps(run(sys.argv[1],templates),indent=2),"utf8")
