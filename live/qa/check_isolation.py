"""Two independent local buses. Create real handover snapshots around a fault.
Only the fixture's own loopback connection is delayed or interrupted.
"""
import contextlib,hashlib,json,sys,tempfile,threading,time
from pathlib import Path
from check_limits import app
from check_site import Edge, until
from lab import TCP, HOST, Lab, Modbus

def trial(exe,dest):
    output=Path(dest)
    snapshots=output.parent/(output.stem+"-snapshots")
    snapshots.mkdir(exist_ok=False)
    with contextlib.ExitStack() as guard:
        labs=[Lab(),Lab()]
        servers=[]
        for lab in labs:
            local=guard.enter_context(TCP((HOST,0),Modbus))
            local.lab=lab
            threading.Thread(target=local.serve_forever,daemon=True).start()
            guard.callback(local.shutdown)
            servers.append(local)
        temp=Path(guard.enter_context(tempfile.TemporaryDirectory(prefix="ob-isolation-")))
        edge=Edge(exe,temp,port=18377,OB_LOCAL_ONLY="1")
        guard.callback(edge.log.close)
        guard.callback(edge.close)
        project=app(servers,4,100,4)
        project["project_id"]="isolation-lab"
        for i,asset in enumerate(project["assets"]):
            asset["name"]=["空压机 01","冷水机 01","空压机 02","冷水机 02"][i]
        for i,c in enumerate(project["connections"]):
            c.update(route="gateway",max_reads_per_sec=40)
        file=temp/"test.json"
        file.write_text(json.dumps(project,ensure_ascii=False),"utf-8")
        v=edge.start(["--config",str(file)])
        get=lambda:edge.post("/edge")
        def save(name):
            value=edge.post("/project/delivery",{"digest":v["digest"],"session":v["session"]})
            assert not value["automatic_approval"]
            (snapshots/(name+".json")).write_text(json.dumps(value,ensure_ascii=False,indent=2),"utf8")
            return value
        def both(indices,state):
            snap=get()
            return snap if all(snap["rows"][i]["state"]==state for i in indices) else None
        edge.select("start")
        until(lambda:both(range(4),"online"))
        time.sleep(1)
        before=save("01-opening")
        labs[0].delay=.42
        until(lambda: sum(r["overruns"]for r in get()["rows"])>10,9,"delay visible")
        labs[0].disconnected=True
        until(lambda:both([0,2],"offline"),10,"gateway down")
        time.sleep(1.3)
        outage=save("02-outage")
        assert all(outage["groups"][i]["good"]==0 for i in (0,2))
        assert all(outage["groups"][i]["good"]==4 for i in (1,3))
        labs[0].delay=0
        labs[0].disconnected=False
        t=time.monotonic()
        until(lambda:both(range(4),"online"),15,"gateway returns")
        restore_ms=round((time.monotonic()-t)*1000)
        time.sleep(1.15)
        after=save("03-closing")
        p=after["groups"]
        assert all(g["good"]==4 for g in p)
        assert all(p[i]["open_alarms"]>=1 for i in (0,2))
        assert all(p[i]["open_alarms"]==0 for i in (1,3))
        assert all(s.violations==0 for s in labs)
        deltas=[b["seq"]-a["seq"] for a,b in zip(before["groups"],p)]
        assert min(deltas[1::2])>max(deltas[0::2])*2
        assert max(p[i]["overruns"]for i in (1,3))==0
        assert all(p[i]["overruns"]>0 for i in (0,2))
        edge.select("stop",["G0"])
        time.sleep(.3)
        edge.select("start",["G0"])
        until(lambda:both(range(4),"online"))
        resumed=save("04-restarted")
        assert after["groups"][0]["generation"]!=resumed["groups"][0]["generation"]
        edge.select("stop")
        edge.post("/flush")
        stopped=get()
        assert not stopped["storage"]["missed"]
        frames=sum(r["seq"]for r in stopped["rows"])
        assert frames==stopped["storage"]["cursor"]["last"]
        res=dict(sha256=hashlib.sha256(edge.exe.read_bytes()).hexdigest(),
            scope="two independent local Modbus TCP buses, two 100ms groups on each, injected delay and disconnection on C0",
            restore_ms=restore_ms,order=["G0/C0","G1/C1","G2/C0","G3/C1"],deltas=deltas,
            offline_points=[g["good"]for g in outage["groups"]],overruns=[g["overruns"]for g in p],
            open_alarms_after_signal=[g["open_alarms"]for g in p],interval_p99_ms=[g["interval_p99_ms"]for g in p],
            frames=frames,committed=stopped["storage"]["cursor"]["last"],missed=stopped["storage"]["missed"])
        output.write_text(json.dumps(res,indent=2),"utf8")
        print("PASS",res)
if __name__=="__main__":trial(sys.argv[1],sys.argv[2])
