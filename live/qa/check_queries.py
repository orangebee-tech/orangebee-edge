"""Measure HTTP endpoints while 10,000 points are being polled. No browser timing is implied."""
from check_site import Edge,until,Lab,HOST,ms
from check_limits import app
from types import SimpleNamespace
from pathlib import Path
import psutil,time,json,hashlib,sys,tempfile,math

def dist(samples):
    s=sorted(samples)
    return {"n":len(s),**{k:round(s[max(0,math.ceil(p*len(s))-1)],3)for k,p in (("p50",.5),("p95",.95),("p99",.99),("max",1.))}}
def run(exe):
    report={"sha256":hashlib.sha256(Path(exe).read_bytes()).hexdigest(),
        "scope":"sequential loopback requests with client JSON parsing, no rendering, no model loaded"}
    def boot(e,args):
        t=time.monotonic();v=e.start(args)
        return v,round((time.monotonic()-t)*1000)
    def timing(e,path,payload,n=120,check=None):
        times=[]
        for i in range(n):
            body=payload(i);t=time.perf_counter()
            v=e.post(path,body)
            times.append((time.perf_counter()-t)*1000)
            if check:check(v)
            time.sleep(.015)
        return dist(times)
    with tempfile.TemporaryDirectory(prefix="edge-http-")as tmp:
        e=Edge(exe,tmp,port=17483)
        try:
            _,startup=boot(e,None)
            proc=psutil.Process(e.proc.pid)
            report["blank_workspace"]={"startup_upper_ms_including_400ms_probe_delay":startup,
                "rss_mib":round(proc.memory_info().rss/2**20,2),"dashboard_ms":timing(e,"/edge",lambda i:{},50)}
        finally:e.close();e.log.close()
    lab=Lab();lab.ports.update(mb=15247,http=18302);lab.start(False)
    with tempfile.TemporaryDirectory(prefix="edge-queries-")as tmp:
        e=Edge(exe,tmp,port=17483,OB_QUOTA_MIB="64",OB_ARCHIVE_MODE="packed")
        try:
            c=app([SimpleNamespace(server_address=(HOST,lab.ports["mb"]))],100,1000,100)
            c["connections"][0].update(route="gateway",max_reads_per_sec=130)
            file=Path(tmp)/"plant.json";file.write_text(json.dumps(c,ensure_ascii=False),"utf8")
            blank,t=boot(e,["--config",str(file)])
            assert blank["assets"]==100 and not lab.reads
            proc=psutil.Process(e.proc.pid)
            report["configured"]={"startup_upper_ms_including_400ms_probe_delay":t,"idle_rss_mib":round(proc.memory_info().rss/2**20,2)}
            first=ms();e.select("start")
            test=until(lambda:d if (d:=e.post("/edge"))["good"]==10000 else None,10)
            row=test["rows"][0]
            def valid(r):assert r["good"]==10000 and r["running"]==100
            timings={}
            for path,payload,n in [("/edge",lambda i:{"channel":i%100},180),("/plant",lambda i:{},90),
                    ("/snapshot",lambda i:{"channel":i%100,"after":0},120),("/storage",lambda i:{},100),
                    ("/project/delivery",lambda i:{"digest":test["digest"],"session":test["session"]},20)]:
                timings[path]=timing(e,path,payload,n,valid if path=="/edge" else None)
                print(path,timings[path],flush=True)
            while ms()-first<30000:time.sleep(.25)
            cutoff=ms();e.post("/flush")
            base={"channel":0,"fingerprint":row["fingerprint"],"tag":"T0","since":first,"until":cutoff,"take":200}
            path="/project/series"
            def whole(_):
                records=[];cursor={}
                for i in range(30):
                    v=e.post(path,{**base,**cursor})
                    records+=v["rows"]
                    if not v["more"]:break
                    cursor={k:v[k] for k in ("floor","watermark","before")}
                assert len(records)>=29 and i<29 and len({x["id"]for x in records})==len(records)
                assert all(x["value"]==301 and x["quality"]=="good" for x in records)
                return len(records),i+1
            timings[path+" (one page)"]=timing(e,path,lambda i:base,24)
            times=[]
            for _ in range(12):
                t=time.perf_counter();n,count=whole(_);times.append((time.perf_counter()-t)*1000)
            timings[path+" (all pages)"]=dist(times)
            print(path,timings[path+" (all pages)"],flush=True)
            report.update(query_duration_ms=cutoff-first,history_records=n,pages=count,timings_ms=timings,
                ending_rss_mib=round(proc.memory_info().rss/2**20,2))
            e.select("stop");e.post("/flush")
            after=e.post("/edge")
            report.update(overruns=sum(x["overruns"]for x in after["rows"]),missed=after["storage"]["missed"],
                committed=after["storage"]["flow"]["committed"],frames=sum(x["seq"]for x in after["rows"]))
            assert not report["missed"] and report["frames"]==report["committed"] and not lab.violations
        finally:e.close();e.log.close();lab.stop()
    return report
if __name__=="__main__":Path(sys.argv[2]).write_text(json.dumps(run(sys.argv[1]),indent=2),"utf8")
