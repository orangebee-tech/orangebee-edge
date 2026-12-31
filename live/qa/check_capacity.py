"""Windows loopback capacity warnings. Writes only to a new synthetic workspace.

Run with an unpacked Windows executable, e.g.
python check_capacity.py Windows/OrangeBee.exe new-result.json
"""
from collections import Counter
from contextlib import ExitStack
from pathlib import Path
import hashlib,json,math,shutil,socket,sys,tempfile,threading,time
from check_site import Edge,until
from check_limits import app
from lab import HOST,TCP
from shift_soak import Line,BUSES,WIDTH,GROUPS,store_json
PORT=18381
MIB=1<<20

def case(exe,mode,quota,max_seconds):
    with ExitStack()as stack:
        root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="ob-budget-")))
        if shutil.disk_usage(root).free < 1280*MIB:
            raise RuntimeError("Not enough free space for the isolated trial")
        servers=[]
        for i in range(BUSES):
            s=stack.enter_context(TCP((HOST,0),Line))
            s.bus=i;s.connections=s.violations=0;s.prev={};s.gaps=Counter();s.counts=Counter()
            threading.Thread(target=s.serve_forever,daemon=True).start()
            stack.callback(s.shutdown)
            servers.append(s)
        cfg=app(servers,GROUPS,1000,WIDTH)
        for row in cfg["connections"]:row.update(route="gateway",max_reads_per_sec=35)
        path=root/"input.json"
        path.write_text(json.dumps(cfg,ensure_ascii=False),encoding="utf8")
        e=Edge(exe,root,PORT,OB_LOCAL_ONLY="1",OB_QUOTA_MIB=str(quota),OB_ARCHIVE_MODE=mode,
               OB_QUEUE_MIB="16",OB_QUEUE_FRAMES="12288",OB_BATCH_FRAMES="512")
        stack.callback(e.log.close);stack.callback(e.close)
        args=["--config",str(path)]
        initial=e.start(args)
        assert not initial["running"] and initial["storage"]["retentionHours"]==24
        assert initial["storage"]["capacity"]["state"]=="measuring"
        def handover():
            d=e.post("/edge")
            v=e.post("/project/delivery",dict(session=d["session"],digest=d["digest"]))
            check=next(x for x in v["checks"] if x["id"]=="capacity")
            cap=v["storage"]["capacity"]
            assert not v["automatic_approval"] and check["target"]=="versions"
            assert check["level"]==("block" if cap["state"]=="unreliable" else "review" if cap["warning"] else "info")
            return dict(title=check["title"],level=check["level"],evidence=cap)
        start_record=handover()
        assert start_record["evidence"]["projected_bytes"] is None
        e.select("start")
        until(lambda:e.post("/edge")["good"]==10000,18,"all stations healthy")
        start=time.monotonic()
        snapshots=[]
        selected={}
        prior=None
        while True:
            elapsed=time.monotonic()-start
            time.sleep(min(1.0,max(0,max_seconds-elapsed)))
            edge=e.post("/edge")
            assert edge["good"]==10000
            st=edge["storage"]
            cap=st["capacity"]
            assert cap["quota_bytes"]==st["limit"]==quota*MIB
            assert cap["used_bytes"]==st["cursor"]["stored"]+st["cursor"]["journal"]
            assert cap["high_usage"]==(cap["used_bytes"]*100>=st["limit"]*85)
            age=round(time.monotonic()-start,3)
            if cap["projected_bytes"] is not None:
                assert cap["window_ms"]>=60000 and cap["sample_seconds"]>=3
                expected=math.ceil(cap["window_bytes"]*86400000/cap["window_ms"])
                assert cap["projected_bytes"]==expected and cap["scope"]=="compressed_payload_only"
                assert cap["warning"]==(cap["high_usage"] or expected*100>=quota*MIB*85)
            info=dict(seconds=age,state=cap["state"],warning=cap["warning"],high=cap["high_usage"],
                      used=cap["used_bytes"],missed=st["missed"],committed=st["cursor"]["last"],
                      estimate=cap["projected_bytes"],window_ms=cap["window_ms"])
            snapshots.append(info)
            key=(info["state"],info["high"])
            if key!=prior:
                print(mode,quota,info,flush=True)
                selected[info["state"]+("-high" if info["high"] else "")]=handover()
                prior=key
            assert shutil.disk_usage(root).free > 1024*MIB
            if age>=max_seconds or info["missed"]:break
        e.select("stop")
        e.post("/flush")
        after=e.post("/edge")
        ack=after["storage"]
        assert not ack["flow"]["uncommitted"] and not any(s.violations for s in servers)
        assert not ack["cursor"]["expired"]
        before_loss=None
        if quota==8:
            first=next(x for x in snapshots if x["state"]=="short" and not x["high"])
            late=next(x for x in snapshots if x["high"] and not x["missed"])
            loss=next(x for x in snapshots if x["missed"])
            assert first["seconds"]<late["seconds"]<loss["seconds"]
            assert first["warning"] and not first["missed"] and first["estimate"]>quota*MIB
            assert loss["state"]=="unreliable" and loss["estimate"]is None
            before_loss=round(loss["seconds"]-first["seconds"],3)
        else:
            assert ack["capacity"]["state"]=="estimate"
            assert not ack["capacity"]["warning"] and not ack["missed"]
        final_record=handover()
        e.close()
        boot=e.start(args)
        reset=boot["storage"]["capacity"]
        assert not boot["running"] and reset["sample_seconds"]==0
        assert reset["projected_bytes"]is None and reset["bytes_per_second"]is None
        assert boot["storage"]["cursor"]["last"]==ack["cursor"]["last"]
        if quota==8:assert reset["warning"]and reset["state"]=="high"
        return dict(mode=mode,quota_mib=quota,target_h=24,period_ms=1000,opening=start_record,
                    evidence=selected,closing=final_record,after_restart=reset,
                    first_warning_lead_seconds=before_loss,confirmed_missed=ack["missed"],
                    violations=sum(s.violations for s in servers),samples=snapshots)
if __name__=="__main__":
    if not __debug__ or len(sys.argv)!=3:raise SystemExit(__doc__)
    exe=Path(sys.argv[1]).resolve(strict=True)
    out=Path(sys.argv[2])
    if out.exists():raise SystemExit("Use a new output path")
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM)as probe:probe.bind((HOST,PORT))
    r=dict(sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),scope="simulated Modbus TCP, Windows loopback, no real disk fill",cases=[],complete=False)
    for args in (("packed",8,175),("journal",8192,78)):
        r["cases"].append(case(exe,*args))
        store_json(out,r)
    r["complete"]=True
    store_json(out,r)
    print("PASS two scenarios")
