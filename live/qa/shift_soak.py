"""Long-running 4-bus loopback trial. See README for scope and measurement rules.
A short dry run exercises the protocol and the ledger. Only an uninterrupted
long run of the requested duration can produce a finished record.
"""
from collections import Counter
from pathlib import Path
import argparse, contextlib, hashlib, json, math, os, shutil, socket, socketserver
import struct, tempfile, threading, time
import psutil
from check_site import Edge, until
from check_limits import app
from lab import TCP, HOST, exact, ms

WIDTH=100
GROUPS=100
BUSES=4
PERIOD_MS=1000
MIN_FREE_MIB=1024
def readings(station, tick):
    # A unique station mark and source counter. 48 channels of small drift,
    # 25 slowly moving instruments and 25 discontinuous set points.
    t=tick%65536
    values=[station, t]
    for j in range(2,50):
        base=3500+(station*89+j*37)%1800
        ripple=((tick*31+j*3+station*7)^(tick>>2)^(j*tick))%41
        values.append(base+(tick//9)%120+ripple)
    values.extend(9000+(j*23+station*13+tick//(j-45))%950 for j in range(50,75))
    values.extend(400+((station+j+tick//90)%8)*100 for j in range(75,100))
    return values

class Line(socketserver.BaseRequestHandler):
    def handle(self):
        server=self.server
        self.request.setsockopt(socket.IPPROTO_TCP,socket.TCP_NODELAY,1)
        server.connections+=1
        try:
            while True:
                tx,proto,n,station,fc,addr,count=struct.unpack(">HHHBBHH",exact(self.request,12))
                if (proto,n,fc,addr,count)!=(0,6,3,0,WIDTH) or not 1<=station<=GROUPS or (station-1)%BUSES!=server.bus:
                    server.violations+=1
                    return
                t=time.monotonic_ns()
                if station in server.prev:
                    gap=(t-server.prev[station]+500000)//1000000
                    server.gaps[gap]+=1
                server.prev[station]=t
                tick=server.counts[station]+1
                vals=readings(station,tick)
                reply=struct.pack(">HHHBBB100H",tx,0,203,station,fc,200,*vals)
                self.request.sendall(reply)
                server.counts[station]=tick
        except (EOFError,OSError):return

def quantile(hist,percent):
    wanted=math.ceil(sum(hist.values())*percent/100)
    for key in sorted(hist):
        wanted-=hist[key]
        if wanted<=0:return key

def store_json(path,record):
    full=path.with_name(path.name+".tmp")
    full.write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding="utf-8")
    full.replace(path)

def benchmark(exe,out,duration,step,port=18376,retention=1,quota=320,verify=False):
    assert 15<=duration<=7*86400 and 2<=step<=60
    if not __debug__ or not(1024<=port<=65535 and 1<=retention<=8760 and 1<=quota<=1048576):
        raise ValueError("Enable assertions and select a permitted port and budget")
    if verify and duration+120>=retention*3600:
        raise ValueError("Do not use a full-history assertion on a rolling retention window")
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM)as probe:probe.bind((HOST,port))
    out.mkdir(parents=True,exist_ok=False)
    with contextlib.ExitStack() as resources:
        root=Path(resources.enter_context(tempfile.TemporaryDirectory(prefix="ob-shifts-")))
        free=lambda:shutil.disk_usage(root).free//(2**20)
        if free()<MIN_FREE_MIB+max(300,min(2*quota,math.ceil(.25*duration))):raise RuntimeError("Insufficient headroom for this isolated trial")
        servers=[]
        for k in range(BUSES):
            server=resources.enter_context(TCP((HOST,0),Line))
            server.bus=k
            server.counts=Counter()
            server.violations=server.connections=0
            server.prev={}
            server.gaps=Counter()
            threading.Thread(target=server.serve_forever,daemon=True).start()
            resources.callback(server.shutdown)
            servers.append(server)
        cfg=app(servers,GROUPS,PERIOD_MS,WIDTH)
        cfg["project_id"]="bench-shift"
        for c in cfg["connections"]:c.update(route="gateway",max_reads_per_sec=35)
        for g in cfg["groups"]:
            g["points"][0].update(name="台号",unit="1")
            g["points"][1].update(name="读序号",unit="1")
        config=root/"input.json"
        config.write_text(json.dumps(cfg,ensure_ascii=False),encoding="utf8")
        edge=Edge(exe,root,port=port,OB_LOCAL_ONLY="1",OB_QUOTA_MIB=str(quota),OB_ARCHIVE_MODE="packed",
                  OB_KEEP_HOURS=str(retention),OB_QUEUE_FRAMES="12288",OB_QUEUE_MIB="16",OB_BATCH_FRAMES="512")
        resources.callback(edge.log.close)
        resources.callback(edge.close)
        boot=edge.start(["--config",str(config)])
        assert boot["running"]==0 and boot["assets"]==GROUPS
        assert all(not s.counts for s in servers)
        meta={"scope":"Windows loopback, 4 TCP buses x 25 simulated stations, 100 FC03 words per station at 1Hz, variable deterministic values",
              "sha256":hashlib.sha256(edge.exe.read_bytes()).hexdigest(),"requested_seconds":duration,"sample_step":step,
              "start_ms":ms(),"host_cpu":os.environ.get("PROCESSOR_IDENTIFIER"),"logical_cpu":psutil.cpu_count(),
              "host_memory_mib":round(psutil.virtual_memory().total/2**20),"configured":{"retention_h":retention,"quota_mib":quota,"verify_history":verify,
                  "mode":"packed","queue":12288,"batch":512,"buffer_mib":16},"finished":False}
        store_json(out/"result.json",meta)
        def delivery(tag):
            v=edge.post("/project/delivery",{"digest":boot["digest"],"session":boot["session"]})
            assert v["automatic_approval"]==False and len(v["groups"])==GROUPS
            store_json(out/(tag+".json"),v)
        proc=psutil.Process(edge.proc.pid)
        before=proc.io_counters().write_bytes
        edge.select("start")
        initial=until(lambda:r if (r:=edge.post("/edge"))["good"]==10000 else None,12,"online")
        assert initial["storage"]["mode"]=="local"
        t0=time.monotonic()
        cpu0=sum(proc.cpu_times()[:2])
        delivery("opening")
        middle=False
        seen=0
        checkpoints=[]
        def stats():
            seq=Counter()
            gaps=Counter()
            for server in servers:
                seq.update(server.counts)
                gaps.update(server.gaps)
            return seq,gaps
        samples=resources.enter_context((out/"samples.jsonl").open("x",encoding="utf-8"))
        while True:
            delay=min(duration,(seen+1)*step)
            time.sleep(max(0,t0+delay-time.monotonic()))
            channel=seen%GROUPS
            v=edge.post("/edge",{"channel":channel})
            elapsed=time.monotonic()-t0
            row=v["rows"][channel]
            index=int(row["asset_id"][1:])+1
            packet=row.get("latest") or {}
            tick=row["seq"]
            match=packet.get("values")==readings(index,tick)
            archive=v["storage"]
            cursor=archive["cursor"]
            flow=archive["flow"]
            seen+=1
            info=dict(seconds=round(elapsed,3),good=v["good"],frames=sum(r["seq"]for r in v["rows"]),
                      alarm_errors=sum(r["alarm_storage"]=="error" for r in v["rows"]),sample_station=index,
                      sample_tick=tick,match=match,missed=archive["missed"],overruns=sum(r["overruns"] for r in v["rows"]),
                      max_gap_ms=max(r["longest_gap_ms"] or 0 for r in v["rows"]),max_interval_ms=max(r["max_interval_ms"] or 0 for r in v["rows"]),
                      last=cursor["last"],expired=cursor["expired"],uncommitted=flow["uncommitted"],
                      commit_p99_us=flow["commit_lag_p99_us"],rss_mib=round(proc.memory_info().rss/2**20,2),
                      cpu_seconds=round(sum(proc.cpu_times()[:2])-cpu0,4),write_bytes=proc.io_counters().write_bytes-before,
                      free_mib=free(),retained_compressed=cursor["stored"],retained_raw=cursor["raw"])
            cap=archive.get("capacity")or {}
            info.update(archive_file_bytes=(root/"input.orangebee"/"archive"/"local.redb").stat().st_size,
                        quota_state=cap.get("state"),estimated_bytes=cap.get("projected_bytes"),
                        estimated_rate=cap.get("bytes_per_second"),window_ms=cap.get("window_ms"),
                        window_bytes=cap.get("window_bytes"),warning=cap.get("warning"))
            samples.write(json.dumps(info,separators=(",",":"))+"\n")
            samples.flush()
            checkpoints.append(info)
            if seen==1 or seen%max(1,300//step)==0:print(info,flush=True)
            if info["free_mib"]<MIN_FREE_MIB:raise RuntimeError("Reached free space reserve, stopping.")
            if info["missed"] or any(s.violations for s in servers):
                raise AssertionError(info)
            if elapsed>=duration*.5 and not middle:
                delivery("middle")
                middle=True
            if elapsed>=duration:break
        delivery("closing")
        edge.select("stop")
        edge.post("/flush")
        final=edge.post("/edge")
        flow=final["storage"]["flow"]
        cursor=final["storage"]["cursor"]
        counts,gaps=stats()
        station={int(r["asset_id"][1:])+1:r["seq"] for r in final["rows"]}
        bad=[i for i in range(1,GROUPS+1) if counts[i]!=station.get(i)]
        frames=sum(station.values())
        def high(key):return max(r[key] or 0 for r in checkpoints)
        write=proc.io_counters().write_bytes-before
        counters=dict(violations=sum(s.violations for s in servers),connections=sum(s.connections for s in servers),
                      measured_intervals=sum(gaps.values()),interval_p50_ms=quantile(gaps,50),interval_p95_ms=quantile(gaps,95),
                      interval_p99_ms=quantile(gaps,99),max_interval_ms=max(gaps,default=None),
                      source_requests=sum(counts.values()),per_station=station,disagreements=bad)
        result=dict(end_ms=ms(),duration_seconds=round(elapsed,3),frames=frames,ledger=counters,register_values=frames*WIDTH,
                    committed=cursor["last"],expired=cursor["expired"],remaining=cursor["last"]-cursor["expired"],
                    raw_retained=cursor["raw"],compressed_retained=cursor["stored"],
                    flow=flow,missed=final["storage"]["missed"],overruns=sum(r["overruns"]for r in final["rows"]),
                    point_rate=round((frames-sum(r["seq"]for r in initial["rows"]))*WIDTH/elapsed,2),
                    checks=seen,snapshot_disagreements=sum(not c["match"] for c in checkpoints),
                    sampled_all_good=sum(c["good"]==10000 for c in checkpoints),
                    max_commit_p99_us=high("commit_p99_us"),max_alarm_storage_errors=high("alarm_errors"),
                    max_rss_mib=high("rss_mib"),min_free_mib=min(r["free_mib"]for r in checkpoints),
                    avg_one_core_cpu_pct=round((sum(proc.cpu_times()[:2])-cpu0)*100/elapsed,3),
                    process_write_bytes=write)
        ok=not (bad or result["missed"] or result["snapshot_disagreements"] or counters["violations"] or
                flow["uncommitted"] or result["max_alarm_storage_errors"])
        ok=ok and frames==flow["offered"]==flow["accepted"]==flow["committed"]==cursor["last"]==sum(counts.values())
        ok=ok and (duration<retention*3600+160 or cursor["expired"]>0)
        if duration+120<retention*3600:ok=ok and cursor["expired"]==0
        store_json(out/"result.json",dict(**meta,**result,ledger_agrees=ok,completed=True))
        assert ok,result
        if verify:
            from check_series import scan
            chosen=next(r for r in final["rows"]if r["asset_id"]=="A1")
            result["history"]=scan(edge,proc,chosen,33,750,meta["start_ms"]-1,ms()+1,
                station[2],frames,project=cfg["project_id"],period=PERIOD_MS)
            assert result["history"]["scanned"]==frames
            print("HISTORY",result["history"],flush=True)
        edge.close()
        store_json(out/"result.json",{**meta,**result,"ledger_agrees":ok,"finished":True})
        print("PASS",frames,elapsed,counters["interval_p99_ms"],result["max_rss_mib"],flush=True)

if __name__=="__main__":
    opts=argparse.ArgumentParser(description=__doc__)
    opts.add_argument("exe",type=Path)
    opts.add_argument("output",type=Path)
    opts.add_argument("--seconds",type=int,default=120)
    opts.add_argument("--step",type=int,default=15)
    opts.add_argument("--port",type=int,default=18376)
    opts.add_argument("--keep-hours",type=int,default=1)
    opts.add_argument("--quota-mib",type=int,default=320)
    opts.add_argument("--verify-history",action="store_true")
    a=opts.parse_args()
    benchmark(a.exe.resolve(),a.output.resolve(),a.seconds,a.step,a.port,a.keep_hours,a.quota_mib,a.verify_history)
