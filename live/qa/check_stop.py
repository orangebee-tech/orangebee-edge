"""Reconcile FC03 requests and admitted samples around a confirmed group stop.
Isolated test only. Usage: python check_stop.py OrangeBee.exe result.json
No field network, local project, credential or remote service is used.
"""
import json,hashlib,threading,time,tempfile,struct,uuid,contextlib,sys,socket,socketserver
from collections import Counter
from pathlib import Path
from argparse import ArgumentParser

def probe(exe,out,loops,port):
    from lab import exact,TCP,HOST
    from check_limits import app
    from check_site import Edge,until
    ready=[threading.Event()for _ in range(4)]
    gate=threading.Event()
    release=threading.Event()
    traffic=[]
    faults=[]
    clock=time.perf_counter_ns
    class Instrument(socketserver.BaseRequestHandler):
        def handle(self):
            c=self.request
            c.setsockopt(socket.IPPROTO_TCP,socket.TCP_NODELAY,1)
            ident=self.server.ident
            try:
                while True:
                    tx,proto,n,station,func,start,count=struct.unpack(">HHHBBHH",exact(c,12))
                    received=clock()
                    if (proto,n,func,start,count)!=(0,6,3,0,100)or not 1<=station<=100 or (station-1)%4!=ident:
                        faults.append(station)
                        return
                    event=[station,received,None]
                    traffic.append(event)
                    if gate.is_set():
                        ready[ident].set()
                        if not release.wait(3):
                            faults.append(-1)
                            return
                    time.sleep(.001)
                    payload=struct.pack(">100H",*([301,100,0]+list(range(station+3,station+100))))
                    c.sendall(struct.pack(">HHHBBB",tx,0,len(payload)+3,station,func,len(payload))+payload)
                    event[2]=clock()
            except(EOFError,OSError):
                pass
    output=dict(sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),real_device=False,finished=False,
              scope="4 loopback links, 100 FC03 stations, 100 words each per 100ms, 1ms artificial server delay. First and final four-link stops intentionally withhold responses until after the command returns. Arrival and completion times observed at the Python server, not on the wire.",
              rounds=[],planned=loops)
    def save():
        out.write_text(json.dumps(output,indent=2),"utf8")
    def counts(state):
        return Counter({int(x["asset_id"][1:])+1:x["seq"] for x in state["rows"]})
    save()
    with contextlib.ExitStack()as clean:
        root=Path(clean.enter_context(tempfile.TemporaryDirectory(prefix="ob-stop-")))
        servers=[]
        for i in range(4):
            s=clean.enter_context(TCP((HOST,0),Instrument))
            s.ident=i
            threading.Thread(target=s.serve_forever,daemon=True).start()
            clean.callback(s.shutdown)
            servers.append(s)
        config=app(servers,100,100,100)
        for row in config["connections"]:
            row.update(route="gateway",max_reads_per_sec=325)
        file=root/"input.json"
        file.write_text(json.dumps(config),"utf8")
        edge=Edge(exe,root,port,OB_LOCAL_ONLY="1",OB_ARCHIVE_MODE="packed",OB_KEEP_HOURS="24",OB_QUOTA_MIB="256",
                  OB_QUEUE_FRAMES="12288",OB_BATCH_FRAMES="512")
        clean.callback(edge.log.close)
        clean.callback(edge.close)
        clean.callback(release.set)
        state=edge.start(["--config",str(file)])
        assert not state["running"]and not traffic
        for i in range(loops):
            forced=i in [0,loops-1]
            base=counts(state)
            release.clear()
            for v in ready:v.clear()
            start=len(traffic)
            edge.select("start")
            def read():
                v=edge.post("/edge")
                return v if v["good"]==10000 and all(counts(v)[j]>base[j]for j in base)else None
            current=until(read,10,"all 100 stations back")
            command={"action":"stop","members":[{k:r[k]for k in ("channel","generation","fingerprint")}for r in current["rows"]],
              "command_id":str(uuid.uuid4()),"session":current["session"],"previous":current["digest"],"confirmed":True,"resume":False}
            time.sleep(.37+((i*17)%99)/1000)
            if forced:
                gate.set()
                assert all(v.wait(.25)for v in ready)
            begin=clock()
            rep=edge.post("/project/control",command)
            acknowledged=clock()
            assert rep["ok"]and rep["groups"]==100
            pending=None
            if forced:
                pending=edge.post("/edge")
                assert not pending["running"] and not pending["good"]
                assert sum(r["retiring_poll"]for r in pending["rows"])==4
            gate.clear()
            release.set()
            edge.post("/flush")
            stopped=edge.post("/edge")
            time.sleep(.15)
            settled=len(traffic)
            time.sleep(.15)
            state=edge.post("/edge")
            end=len(traffic)
            events=traffic[start:end]
            got=Counter(r[0]for r in events)
            change=counts(state)
            difference={j:got[j]-(change[j]-base[j])for j in sorted(base)if got[j]!=change[j]-base[j]}
            tails=[]
            for j in difference:
                evt=next((v for v in reversed(events) if v[0]==j),None)
                if evt:
                    tails.append({"station":j,"bus":(j-1)%4,"received_vs_stop_us":round((evt[1]-begin)/1e3),
                      "response_vs_ack_us":None if evt[2]is None else round((evt[2]-acknowledged)/1e3)})
            stat=state["storage"]
            row={"trial":i+1,"withheld":forced,"response_us":round((acknowledged-begin)/1e3),
              "requests":end-start,"frames":sum(change.values())-sum(base.values()),"differences":difference,
              "tails":tails,"requests_after_ack":sum(v[1]>acknowledged for v in events),
              "new_requests_after_quiet":end-settled,"no_late_frames":counts(stopped)==change,
              "stopped":not any(v["running"] or v["state"]!="stopped" for v in state["rows"]),
              "committed":stat["cursor"]["last"],"missed":stat["missed"],"overruns":sum(v["overruns"]for v in state["rows"]),
              "pending":stat["flow"]["uncommitted"],"bad_points":sum(v["bad_points"]for v in state["rows"])}
            row["pending_at_stop"]=None if pending is None else sum(r["retiring_poll"] for r in pending["rows"])
            row["pending_at_settle"]=sum(r["retiring_poll"]for r in state["rows"])
            row["retired_cycles"]=sum(x["discarded_polls"]for x in state["rows"])-sum(x["discarded_polls"]for x in current["rows"])
            output["rounds"].append(row)
            save()
            if forced or row["requests"]-row["frames"]>4 or i%10==9:
                print(i+1,"gated" if forced else "normal",row["requests"],row["frames"],difference,row["missed"],flush=True)
            assert row["stopped"]and row["no_late_frames"] and not row["new_requests_after_quiet"]
            assert not (faults or row["missed"]or row["pending"]or row["bad_points"])
            assert all(v==1 for v in difference.values()) and row["committed"]==sum(change.values())
            # Only this FC03 layout has exactly one request per cycle.
            # A cycle can also be cancelled while waiting for a pacing slot.
            assert 0<=row["requests"]-row["frames"]<=row["retired_cycles"]<=4,row
            assert len(set(v["bus"] for v in tails))==len(difference),row
            assert not row["pending_at_settle"]
            if forced:
                assert len(difference)==4 and len(set(v["bus"]for v in tails))==4
                assert all(v["received_vs_stop_us"]<=0 and (v["response_vs_ack_us"]is None or v["response_vs_ack_us"]>=0)for v in tails)
        output.update(requests=len(traffic),frames=sum(counts(state).values()),
             committed=state["storage"]["cursor"]["last"],violations=len(faults))
        save()
        print("LOOP",loops,output["requests"],output["frames"],output["committed"])
    output["scope_check"]=check_scope(exe,port)
    output["finished"]=True
    save()
    print("PASS batch and partial stop",loops)

def check_scope(exe,port):
    """Pause one station. Restart it before its old response returns."""
    from check_limits import app
    from check_site import Edge,until
    from lab import exact,TCP,HOST,ms
    entered=threading.Event()
    resume=threading.Event()
    sent=threading.Event()
    trigger=threading.Event()
    requests=Counter()
    errors=[]
    sentinel=65001
    class Station(socketserver.BaseRequestHandler):
        def handle(self):
            c=self.request
            c.setsockopt(socket.IPPROTO_TCP,socket.TCP_NODELAY,1)
            try:
                while True:
                    tx,proto,n,station,func,start,count=struct.unpack(">HHHBBHH",exact(c,12))
                    if (proto,n,func,start,count)!=(0,6,3,0,1)or not 1<=station<=4 or (station-1)%2!=self.server.ident:
                        errors.append(station)
                        return
                    requests[station]+=1
                    old=station==1 and trigger.is_set() and not entered.is_set()
                    if old:
                        entered.set()
                        if not resume.wait(2):
                            errors.append(-1)
                            return
                    value=sentinel if old else (901 if resume.is_set() else 101)+station
                    c.sendall(struct.pack(">HHHBBBH",tx,0,5,station,func,2,value))
                    if old:sent.set()
            except(EOFError,OSError):
                pass
    with contextlib.ExitStack()as clean:
        root=Path(clean.enter_context(tempfile.TemporaryDirectory(prefix="ob-scope-")))
        servers=[]
        for i in range(2):
            s=clean.enter_context(TCP((HOST,0),Station))
            s.ident=i
            threading.Thread(target=s.serve_forever,daemon=True).start()
            clean.callback(s.shutdown)
            servers.append(s)
        config=app(servers,4,100,1)
        for conn in config["connections"]:conn.update(route="gateway",max_reads_per_sec=35)
        file=root/"input.json"
        file.write_text(json.dumps(config),"utf8")
        edge=Edge(exe,root,port,OB_LOCAL_ONLY="1",OB_ARCHIVE_MODE="packed",OB_QUOTA_MIB="32")
        clean.callback(edge.log.close)
        clean.callback(edge.close)
        clean.callback(resume.set)
        state=edge.start(["--config",str(file)])
        begin=ms()-2
        assert not state["running"] and not requests
        edge.select("start")
        edge.wait(0,lambda r:r["state"]=="online"and r["latest"]["values"]==[102])
        until(lambda:edge.post("/edge")["good"]==4,6,"four current values")
        trigger.set()
        assert entered.wait(.8)
        state=edge.post("/edge")
        def member(r):
            return {k:r[k] for k in ("channel","generation","fingerprint")}
        def stop(members):
            return {"action":"stop","members":members,"command_id":str(uuid.uuid4()),"session":state["session"],
                    "previous":state["digest"],"confirmed":True,"resume":False}
        a=state["rows"][0]
        assert a["asset_id"]=="A0"
        command=stop([member(a)])
        # The whole request must fail if a later member is stale or duplicated.
        invalid=stop([member(a),dict(member(state["rows"][1]),generation=0)])
        edge.post("/project/control",invalid,negative=True)
        edge.post("/project/control",stop([member(a),member(a)]),negative=True)
        assert edge.post("/edge")["running"]==4
        reply=edge.post("/project/control",command)
        assert reply["ok"] and reply["groups"]==1
        cut=edge.post("/edge",{"channel":0})
        paused=cut["rows"][0]
        assert cut["running"]==3 and paused["retiring_poll"] and not paused["running"] and paused["latest"] is None
        other_before=cut["rows"][1]["seq"]
        until(lambda:edge.row(1)["seq"]>other_before,.6,"unaffected bus",.015)
        edge.select("start",["G0"])
        replay=edge.post("/project/control",command)
        assert replay["replayed"]and replay["ok"]
        wait=edge.post("/edge",{"channel":0})
        w=wait["rows"][0]
        assert wait["running"]==4 and w["retiring_poll"] and w["seq"]==a["seq"] and w["latest"]is None
        assert w["generation"]==a["generation"]+2 and w["ok"]==0
        resume.set()
        assert sent.wait(.5)
        live=edge.wait(0,lambda r:r["latest"]and r["latest"]["values"]==[902])
        assert live["discarded_polls"]==1 and not live["retiring_poll"]and live["generation"]==w["generation"]
        until(lambda:edge.row(2)["seq"]>cut["rows"][2]["seq"],3,"shared connection")
        edge.select("stop")
        edge.post("/flush")
        end=edge.post("/edge")
        archive=edge.post("/project/series",{"fingerprint":live["fingerprint"],"channel":0,"tag":"T0",
                    "since":begin,"until":ms()+1,"take":750})
        readings=archive["rows"]
        values=[v["value"] for v in readings]
        assert not archive["more"]and not archive["aged_out"]and not archive["expired"]
        assert len(values)==end["rows"][0]["seq"] and set(values)=={102,902}
        assert values==sorted(values,reverse=True) and all(v["quality"]=="good" for v in readings)
        assert values.count(102)==a["seq"] and not errors and not end["storage"]["missed"]
        return {"replayed":True,"stale_or_duplicate_rejected":True,"late_marker":sentinel,
                "active_while_paused":cut["running"],"pending_after_restart":w["retiring_poll"],
                "other_bus_advanced":wait["rows"][1]["seq"]-other_before,
                "old_epoch":a["generation"],"new_epoch":w["generation"],
                "retired_after_restart":live["discarded_polls"],"history_values":values,
                "late_in_history":values.count(sentinel),"missed":end["storage"]["missed"]}

if __name__=="__main__":
    p=ArgumentParser(description=__doc__)
    p.add_argument("exe",type=Path)
    p.add_argument("out",type=Path)
    p.add_argument("--loops",type=int,default=62)
    p.add_argument("--port",type=int,default=18388)
    a=p.parse_args()
    if not __debug__ or a.out.exists() or not 3<=a.loops<=250:
        raise SystemExit("Use assertions, a new output path and 3..250 rounds")
    probe(a.exe.resolve(),a.out,a.loops,a.port)
