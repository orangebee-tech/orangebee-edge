"""Reproducible loopback acquisition profiles. Use an empty output folder for every run."""
import sys,subprocess,pathlib,json,hashlib
def execute(exe,out,seconds=90,offset=200):
    out.mkdir(parents=True,exist_ok=False)
    digest=hashlib.sha256(exe.read_bytes()).hexdigest()
    profiles=[("journal","burst"),("journal","staggered"),("packed","staggered"),("packed","burst")]
    plan=[]
    for r in (1,2,3):
        for mode,layout in (profiles[::-1] if r==2 else profiles):
            plan.append((r,mode,layout,512))
    for mode in ("journal","packed"):
        plan.append((1,mode,"burst",8192))
    rows=[]
    for rep,mode,layout,q in plan:
        name=f"{mode}-{layout}-{q}-{rep}";dest=out/(name+".json")
        print("START",name,flush=True)
        with (out/(name+".log")).open("w",encoding="utf8")as log:
            cmd=[sys.executable,"-u","-X","utf8",str(pathlib.Path(__file__).with_name("load_site.py")),str(exe),str(seconds),str(dest),mode,"24",str(q),str(offset),layout]
            r=subprocess.run(cmd,stdout=log,stderr=subprocess.STDOUT)
        if not dest.exists():raise RuntimeError("Check log for "+name)
        d=json.loads(dest.read_text("utf8"))
        assert d["sha256"]==digest
        record={k:d[k]for k in ["layout","mode","queue","duration","points_per_sec","frames","stored","missed","overruns","avg_cpu_one_core_pct","max_commit_p99_us","max_memory_mib","process_write_bytes","max_requests_per_100ms","raw_bytes","compressed_bytes","max_group_p99_us","max_group_lag_p95_us"]}
        record.update(name=name,trial=rep,exit=r.returncode);rows.append(record)
        (out/"summary.json").write_text(json.dumps({"sha256":digest,"results":rows},indent=2),"utf8")
        print(record,flush=True)
    assert all(not r["exit"] for r in rows)
if __name__=="__main__":execute(pathlib.Path(sys.argv[1]).resolve(),pathlib.Path(sys.argv[2]).resolve(),*(int(n)for n in sys.argv[3:]))
