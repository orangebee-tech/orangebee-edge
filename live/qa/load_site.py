"""Bounded 100 x 100 point loopback recording trial (not hardware certification)."""
from check_site import *
import psutil
def run(duration,out):
    interval=1000
    mode=sys.argv[4] if len(sys.argv)>4 else "journal"
    hours=sys.argv[5] if len(sys.argv)>5 else "24"
    queue=sys.argv[6] if len(sys.argv)>6 else "512"
    offset=int(sys.argv[7]) if len(sys.argv)>7 else 0
    layout=sys.argv[8] if len(sys.argv)>8 else "burst"
    batch=int(sys.argv[9]) if len(sys.argv)>9 else 128
    assert layout in ("burst","staggered") and mode in ("journal","packed") and 0<=offset<=5000
    lab=Lab();lab.ports.update(mb=15024+offset,http=18098+offset)
    count=100
    src=[{"id":"test","protocol":"modbus-tcp","endpoint":f"{HOST}:{15024+offset}"}]
    cfg={"schema":"orangebee.edge/v2","project_id":"load","revision":1,"connections":src,
        "assets":[{"id":f"plc{i}","name":f"测试工段 {i:03d}"} for i in range(count)],
        "groups":[{"id":f"g{i}","connection_id":"test","station":i+1,"function":3,"asset_id":f"plc{i}","period_ms":interval,
        "points":[{"id":f"ch{j}","offset":j,"name":f"压力 {j}","type":"u16","unit":"kPa"} for j in range(100)]} for i in range(count)]}
    lab.start(False)
    with tempfile.TemporaryDirectory(prefix="ob-load-")as tmp:
        f=Path(tmp)/"load.json";f.write_text(json.dumps(cfg,ensure_ascii=False),encoding="utf-8")
        edge=Edge(sys.argv[1],tmp,port=17479+offset,OB_QUOTA_MIB="256",OB_ARCHIVE_MODE=mode,OB_KEEP_HOURS=hours,OB_QUEUE_FRAMES=queue,OB_BATCH_FRAMES=str(batch))
        pid=0
        try:
            tboot=time.monotonic()
            boot=edge.start(["--config",str(f)])
            assert len(boot["rows"])==count
            assert boot["storage"]["batch_frames"]==batch and boot["storage"]["flow"]["capacity"]==int(queue)
            if layout=="burst":edge.select("start")
            else:
                start=time.monotonic()
                for i in range(10):
                    time.sleep(max(0,start+i/10-time.monotonic()))
                    edge.select("start",[f"g{j}"for j in range(i*10,(i+1)*10)])
            proc=psutil.Process(edge.proc.pid)
            v=until(lambda:(s if (s:=edge.post("/edge"))["good"]==count*100 else None),15,"all online")
            setup=round((time.monotonic()-tboot)*1000)
            proc.cpu_percent()
            write0=proc.io_counters().write_bytes
            t0=time.monotonic()
            timeline=[]
            while True:
                time.sleep(3)
                current=edge.post("/edge")
                rows=current["rows"]
                stat=current["storage"]
                sec=round(time.monotonic()-t0,3)
                entry=dict(seconds=sec,samples=sum(r["seq"] for r in rows),good=current["good"],
                    commit_p95_us=stat["flow"]["commit_lag_p95_us"],commit_p99_us=stat["flow"]["commit_lag_p99_us"],
                    uncommitted=stat["flow"]["uncommitted"],expired=stat["cursor"]["expired"],
                    missed=stat["missed"],stored=stat["cursor"]["last"],memory_mib=round(proc.memory_info().rss/2**20,1),cpu_one_core_percent=proc.cpu_percent(),
                    overrun=sum(r["overruns"] for r in rows),p95_max_us=max(r["p95_us"]or 0 for r in rows),
                    p99_max_us=max(r["p99_us"]or 0 for r in rows),lag_p95_max_us=max(r["p95_lag"]or 0 for r in rows))
                timeline.append(entry)
                if len(timeline)%10==1:print(entry,flush=True)
                if sec>=duration or stat["missed"]>0:break
            edge.select("stop")
            edge.post("/flush")
            state=edge.post("/edge")
            stat=state["storage"]
            cursor=stat["cursor"]
            scans=sum(row["seq"]for row in state["rows"])
            measured=(timeline[-1]["samples"]-sum(r["seq"]for r in v["rows"]))*100/sec
            flow=stat["flow"]
            bins={}
            for stamp,key in lab.timeline:
                if stamp>=t0:
                    i=int((stamp-t0)*10);bins[i]=bins.get(i,0)+1
            result={"batch_frames":batch,"layout":layout,"max_requests_per_100ms":max(bins.values(),default=0),"mode":mode,"retention_h":int(hours),"queue":int(queue),"sampled_seconds":3,"process_cpus":psutil.cpu_count(),"host_memory_mib":round(psutil.virtual_memory().total/2**20),"host_cpu_model":os.environ.get("PROCESSOR_IDENTIFIER",""),"os":sys.platform,"flow":flow,"expired":cursor["expired"],
                "process_write_bytes":proc.io_counters().write_bytes-write0,"ready_ms":setup,
                "max_commit_p95_us":max(r["commit_p95_us"]or 0 for r in timeline),"max_commit_p99_us":max(r["commit_p99_us"]or 0 for r in timeline),
                "sha256":hashlib.sha256(edge.exe.read_bytes()).hexdigest(),"source":"one loopback Modbus TCP server, one connection, 100 stations x 100 points, FC03, 1 Hz", "timeline":timeline,
                "duration":sec,"points_per_sec":round(measured,1),"frames":scans,"stored":cursor["last"],"missed":stat["missed"],"raw_bytes":cursor["raw"],"compressed_bytes":cursor["stored"],
                "max_memory_mib":max(r["memory_mib"] for r in timeline),"avg_cpu_one_core_pct":round(sum(r["cpu_one_core_percent"] for r in timeline)/len(timeline),2),
                "connections":lab.sessions,"overruns":sum(r["overruns"] for r in state["rows"]),"violations":lab.violations,
                "max_group_p99_us":max(r["p99_max_us"] for r in timeline),"max_group_p95_us":max(r["p95_max_us"] for r in timeline),"max_group_lag_p95_us":max(r["lag_p95_max_us"] for r in timeline)}
            out.write_text(json.dumps(result,indent=2),encoding="utf-8")
            print({k:v for k,v in result.items()if k!="timeline"})
            assert stat["missed"]==0 and scans==cursor["last"] and lab.violations==0
            assert flow["offered"]==flow["accepted"]==flow["committed"]==scans and not flow["uncommitted"]
            if duration>=int(hours)*3600+130:assert cursor["expired"]>0
        finally:
            edge.close()
            edge.log.close();lab.stop()
if __name__=="__main__":run(int(sys.argv[2]),Path(sys.argv[3]))
