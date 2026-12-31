"""Read-only history A/B on two copies of one closed, simulated source.

Usage: python check_series.py BASE_EXE NEW_EXE NEW_RESULT.json --seconds 360 --runs 3
App snapshots and source ledgers are local to a temporary directory. Binaries
are matched by digest. The result contains timings and hashes, no raw data.
"""
from collections import Counter
from pathlib import Path
from contextlib import ExitStack
import argparse, hashlib, json, math, shutil, socket, statistics, tempfile, threading, time
import psutil
from check_limits import app
from check_site import Edge, until
from lab import TCP, HOST, ms
from shift_soak import Line, readings, BUSES, WIDTH, GROUPS, store_json

PORT=18379
OPTIONS=dict(OB_LOCAL_ONLY="1",OB_KEEP_HOURS="24",OB_QUOTA_MIB="768",OB_ARCHIVE_MODE="packed",
             OB_QUEUE_FRAMES="12288",OB_QUEUE_MIB="16",OB_BATCH_FRAMES="512")

def sha(p):
    with p.open("rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()

def assert_room(root,minimum=1024):
    if shutil.disk_usage(root).free//2**20 < minimum:
        raise RuntimeError("Insufficient space in isolated test volume")

def collect(root,exe,duration):
    """One shared 10000 point source, with all test values independently computable."""
    with ExitStack()as stack:
        devices=[]
        for bus in range(BUSES):
            server=stack.enter_context(TCP((HOST,0),Line))
            server.bus=bus
            server.violations=server.connections=0
            server.counts=Counter()
            server.prev={}
            server.gaps=Counter()
            threading.Thread(target=server.serve_forever,daemon=True).start()
            stack.callback(server.shutdown)
            devices.append(server)
        config=app(devices,GROUPS,100,WIDTH)
        config["project_id"]="series-qa"
        for link in config["connections"]:link.update(route="gateway",max_reads_per_sec=325)
        path=root/"input.json"
        path.write_text(json.dumps(config,ensure_ascii=False),encoding="utf8")
        e=Edge(exe,root,port=PORT,**OPTIONS)
        stack.callback(e.log.close)
        stack.callback(e.close)
        initial=e.start(["--config",str(path)])
        assert not initial["running"] and initial["assets"]==100
        since=ms()-1
        e.select("start")
        until(lambda:e.post("/edge")["good"]==10000,20,"all stations established")
        t0=time.monotonic()
        while True:
            time.sleep(max(0,min(5,t0+duration-time.monotonic())))
            now=time.monotonic()
            state=e.post("/edge")
            assert_room(root)
            assert state["good"]==10000 and not state["storage"]["missed"]
            print("collect",round(now-t0,1),state["storage"]["cursor"]["last"],flush=True)
            if now>=t0+duration:break
        e.select("stop")
        e.post("/flush")
        last=ms()+1
        state=e.post("/edge")
        ledger={int(row["asset_id"][1:])+1:row["seq"] for row in state["rows"]}
        source=sum((s.counts for s in devices),Counter())
        assert len(ledger)==len(source)==100
        assert all(0<=source[k]-v<=1 for k,v in ledger.items())
        assert 0<=sum(source.values())-sum(ledger.values())<=len(devices)
        st=state["storage"]
        frames=sum(ledger.values())
        assert st["cursor"]["last"]==st["flow"]["committed"]==st["flow"]["offered"]==frames
        assert not (st["missed"] or st["flow"]["uncommitted"] or st["cursor"]["expired"] or
                    any(s.violations for s in devices))
        facts=dict(requested_s=duration,duration_s=round(now-t0,3),frames=frames,source_requests=sum(source.values()),
                   inflight_on_stop=sum(source.values())-frames,committed=st["cursor"]["last"],
                   storage_missed=st["missed"],skipped=sum(r["overruns"]for r in state["rows"]),
                   source_violations=sum(s.violations for s in devices),
                   source_connections=sum(s.connections for s in devices),
                   min_frames_per_station=min(ledger.values()),max_frames_per_station=max(ledger.values()),
                   raw_bytes=st["cursor"]["raw"],packed_bytes=st["cursor"]["stored"])
    return since,last,ledger,facts

def scan(edge,proc,row,tag,take,begin,end,length,watermark,project="series-qa",period=100):
    station=int(row["asset_id"][1:])+1
    body=dict(channel=row["channel"],fingerprint=row["fingerprint"],tag=f"T{tag}",
              take=take,since=begin,until=end)
    digest=hashlib.sha256()
    pages=[]
    values=[]
    scanned=0
    cpu=sum(proc.cpu_times()[:2])
    started=time.perf_counter()
    for _ in range(16384):
        t=time.perf_counter()
        v=edge.post("/project/series",body)
        pages.append((time.perf_counter()-t)*1000)
        assert v["watermark"]==watermark and not(v["aged_out"]or v["expired"]or v["missed"]or v["interruptions"])
        assert v["asset"]==row["asset_id"] and v["project"]==project and v["tag"]==body["tag"]
        assert len(v["rows"])<=take
        values.extend(v["rows"])
        scanned+=v["scanned"]
        # Includes each page's cursor, bounds, quality, timestamps and raw evidence.
        digest.update(json.dumps(v,sort_keys=True,ensure_ascii=False,allow_nan=False,separators=(",",":")).encode("utf8")+b"\n")
        if not v["more"]:break
        assert v["before"]<body.get("before",watermark+1)
        body.update({k:v[k]for k in ("before","floor","watermark")})
    elapsed=round((time.perf_counter()-started)*1000,2)
    http=round(sum(pages),2)
    server_cpu=round((sum(proc.cpu_times()[:2])-cpu)*1000,2)
    assert not v["more"]
    if length is not None:
        assert len(values)==length and [r["seq"]for r in values]==list(range(length,0,-1))
        if length:assert scanned==watermark
    else:
        assert values and all(u["seq"]-1==w["seq"]for u,w in zip(values,values[1:]))
    assert all(u["id"]>w["id"] for u,w in zip(values,values[1:]))
    for item in values:
        assert item["group"]==row["group_id"] and item["unit"]=="mm" and item["quality"]=="good"
        assert begin<=item["time"]<end and item["revision"]==1 and item["period_ms"]==period
        assert item["value"]==readings(station,item["seq"])[tag]
    return dict(asset=row["asset_id"],tag=body["tag"],rows=len(values),pages=len(pages),scanned=scanned,
                digest=digest.hexdigest(),client_ms=elapsed,http_ms=http,cpu_ms=server_cpu,
                page_p95_ms=round(sorted(pages)[math.ceil(.95*len(pages))-1],3),
                page_p99_ms=round(sorted(pages)[math.ceil(.99*len(pages))-1],3),
                page_max_ms=round(max(pages),3),first_page_ms=round(pages[0],3),
                rss_end_mib=round(proc.memory_info().rss/2**20,2))

def compare(a,b,out,duration,runs):
    if not __debug__ or not (15<=duration<=600 and 1<=runs<=8) or out.exists():
        raise ValueError("Keep assertions enabled. Use 15..600 seconds, 1..8 runs and a new output file.")
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM)as probe:
        probe.bind((HOST,PORT))
    with ExitStack()as resources:
        root=Path(resources.enter_context(tempfile.TemporaryDirectory(prefix="ob-series-")))
        assert_room(root,4096)
        first,last,ledger,facts=collect(root,a,duration)
        orig=root/"input.orangebee"/"archive"/"local.redb"
        h=sha(orig)
        facts.update(cold_db_sha256=h,cold_db_bytes=orig.stat().st_size)
        print("fixture",facts,flush=True)
        report=dict(scope="Windows local loopback. 100 groups x 100 FC03 values. 4 connections at 100 ms. Offline copies queried over HTTP after capture.",
                    base=sha(a),candidate=sha(b),capture=facts,checks=[],complete=False)
        store_json(out,report)
        references={}
        # Alternating order. Cold-copy on every run, with no control of OS file cache.
        for turn in range(runs):
            order=[("base",a),("candidate",b)]
            if turn%2:order.reverse()
            for label,exe in order:
                assert_room(root,1024+orig.stat().st_size//2**20)
                with ExitStack()as sub:
                    clone=Path(sub.enter_context(tempfile.TemporaryDirectory(dir=root,prefix="copy-")))
                    file=clone/"input.json"
                    shutil.copyfile(root/"input.json",file)
                    dest=clone/"input.orangebee"/"archive"/"local.redb"
                    dest.parent.mkdir(parents=True)
                    shutil.copyfile(orig,dest)
                    assert sha(dest)==h
                    edge=Edge(exe,clone,port=PORT,**OPTIONS)
                    sub.callback(edge.log.close)
                    sub.callback(edge.close)
                    proc_state=edge.start(["--config",str(file)])
                    assert not proc_state["running"] and proc_state["storage"]["cursor"]["last"]==facts["frames"]
                    proc=psutil.Process(edge.proc.pid)
                    by_id={row["asset_id"]:row for row in proc_state["rows"]}
                    rec=dict(exe=label,iteration=turn+1,rss_start_mib=round(proc.memory_info().rss/2**20,2))
                    window=min(duration*300,15000)
                    for case,idx,tag,n,since,until,expected in [
                        ("full",1,33,750,first,last,ledger[2]),
                        ("recent",10,99,7,last-window,last,None),
                        ("early",99,0,13,first,first+window,None),
                        ("empty",0,1,1,last+1000,last+5000,0)]:
                        r=scan(edge,proc,by_id[f"A{idx}"],tag,n,since,until,expected,facts["frames"])
                        references.setdefault(case,r["digest"])
                        assert references[case]==r["digest"],(label,case,"Page content or cursor mismatch")
                        rec[case]=r
                        print(label,turn+1,case,r["rows"],r["pages"],r["http_ms"],flush=True)
                    assert not edge.post("/edge")["running"]
                report["checks"].append(rec)
                store_json(out,report)
        med=statistics.median
        for name in ("full","recent","early","empty"):
            values={label:round(med(v[name]["http_ms"] for v in report["checks"] if v["exe"]==label),2)
                    for label in ("base","candidate")}
            report[name]=dict(values,ratio=round(values["base"]/max(.01,values["candidate"]),3))
        report.update(complete=True,all_pages_equal=True,runs_per_exe=runs)
        store_json(out,report)
        print("PASS",report["full"],flush=True)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    for arg in ("base","candidate","output"):p.add_argument(arg,type=Path)
    p.add_argument("--seconds",type=int,default=30)
    p.add_argument("--runs",type=int,default=1)
    a=p.parse_args()
    compare(a.base.resolve(strict=True),a.candidate.resolve(strict=True),a.output.resolve(),a.seconds,a.runs)
