"""Isolated input to the archive queue only, independent of PLC, HTTP and UI timing."""
from pathlib import Path
import sys,os,json,tempfile,hashlib,time,threading,psutil
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from write_load import run
def track(path,done,samples):
    proc=None
    while not done.wait(.18):
        try:
            if proc is None:
                proc=next((p for p in psutil.Process().children() if Path(p.exe()).resolve()==path),None)
            if proc is None:continue
            cpu=proc.cpu_times()
            samples.append((int(proc.memory_info().rss),round(cpu.user+cpu.system,3),int(proc.io_counters().write_bytes)))
        except (psutil.Error,OSError):pass
def campaigns(test,app,out):
    for key in list(os.environ):
        if key.startswith(("OB_","LOAD_")):del os.environ[key]
    results=[]
    plan=["2500:4:5","10000:4:5","10000:4:5:burst","10000:4:5:burst:deep","10000:4:5:burst:deep:large",
        "10000:4:5:burst:reserve:large","25000:4:5","50000:4:4","31250:32:2"]
    plan+=["10000:4:5","10000:4:5:burst","10000:4:5:burst:reserve:large"]*2
    for mode in ("journal","packed"):
        os.environ["OB_ARCHIVE_MODE"]=mode
        for i,spec in enumerate(plan):
            with tempfile.TemporaryDirectory(prefix="edge-injected-")as tmp:
                done=threading.Event()
                stats=[]
                monitor=threading.Thread(target=track,args=(test,done,stats),daemon=True);monitor.start()
                try:run(test,app,Path(tmp),spec)
                except Exception:
                    for log in Path(tmp).glob("*/test.log"):print(log.read_text("utf8",errors="replace")[-500:])
                    raise
                finally:done.set();monitor.join()
                d=json.loads(next(Path(tmp).glob("*/result.json")).read_text("utf8"))
                observed={"rss_bytes":max((s[0] for s in stats),default=None),"cpu_seconds":max((s[1]for s in stats),default=None),
                      "process_write_bytes":max((s[2]for s in stats),default=None),"sample_count":len(stats)}
                assert d["sent"]==d["kept"]+d["lost"] and d["kept"]==d["checkedRows"]==d["ack"]
                assert d["verified"]==d["blocks"] and d["stages"]["uncommitted"]==0
                results.append({"mode":mode,"trial":1+plan[:i].count(spec),"probe_with_verifier":observed,**d})
                out.write_text(json.dumps({"scope":"archive queue injection with test binary, four producers, loopback cloud; process stats include end verification","results":results},indent=2),"utf8")
if __name__=="__main__":
    campaigns(Path(sys.argv[1]).resolve(),Path(sys.argv[2]).resolve(),Path(sys.argv[3]))
