"""Inject backpressure and force unclean restarts. Never open a non-loopback port."""
from check_site import Edge,until,HOST
from lab import TCP,exact
from pathlib import Path
import socketserver,tempfile,socket,threading,struct,time,sys,hashlib,json,os

class Entropy(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.setsockopt(socket.IPPROTO_TCP,socket.TCP_NODELAY,1)
        try:
            while True:
                tx,proto,n,unit,fc,start,size=struct.unpack(">HHHBBHH",exact(self.request,12))
                if proto or n!=6 or fc!=3 or start!=0 or not 0<size<=125:
                    self.server.bad.append("unexpected request");return
                buf=struct.pack(">HHHBBB",tx,0,3+2*size,unit,fc,size*2)+os.urandom(size*2)
                self.request.sendall(buf)
        except (OSError,EOFError):pass
def app(servers,groups,period=100,points=100):
    return {"schema":"orangebee.edge/v2","project_id":"limit","revision":1,
        "assets":[{"id":f"A{i}","name":f"台架{i}"}for i in range(groups)],
        "connections":[{"id":f"C{i}","endpoint":HOST+":"+str(s.server_address[1]),"protocol":"modbus-tcp"} for i,s in enumerate(servers)],
        "groups":[{"id":f"G{i}","connection_id":f"C{i%len(servers)}","asset_id":f"A{i}","period_ms":period,"function":3,"station":i+1,
            "points":[{"id":f"T{j}","name":f"变量{j}","offset":j,"type":"u16","unit":"mm"}for j in range(points)]}for i in range(groups)]}
def one(exe,servers,mode,case):
    queue=case=="queue"
    quota=case=="quota"
    with tempfile.TemporaryDirectory(prefix="limits-")as tmp:
        edge=Edge(exe,tmp,port=17474,OB_QUOTA_MIB="1" if quota else "32",OB_ARCHIVE_MODE=mode,
            OB_QUEUE_FRAMES="1" if queue else "512",OB_BATCH_MS="250" if not quota else "30")
        try:
            n=96 if queue else 48 if quota else 1
            inputs=servers[:12 if queue else 4 if quota else 1]
            cfg=app(inputs,n,1000 if case=="crash" else 100)
            file=Path(tmp)/"test.json"
            file.write_text(json.dumps(cfg,ensure_ascii=False),"utf-8")
            def boot():return edge.start(["--config",str(file)])["storage"]
            old=boot();edge.select("start")
            def storage():return edge.post("/storage")
            if case=="crash":
                until(lambda:storage()["flow"]["committed"]>=1,6,"at least one committed frame")
                def pending():
                    cur=storage()
                    return cur if cur["flow"]["writing"]>0 else None
                prior=until(pending,6,"uncommitted frame",.005)
                edge.close(crash=True)
                after=boot()
                a,b=prior["cursor"],after["cursor"]
                assert b["last"]>=a["last"] and b["recovered_unclean"] and b["interruptions"]==1
                assert not edge.row(0)["running"]
                rec={"mode":mode,"case":case,"observed_committed":a["last"],"observed_in_flight":prior["flow"]["writing"],
                    "recovered_rows":b["last"],"interruptions":b["interruptions"],"recovered_unclean":True}
            else:
                def pressure():
                    flow=storage()["flow"]
                    return flow["queue_full"]>0 if queue else flow["failed"]>0
                until(pressure,25,case,.1)
                time.sleep(.32)
                edge.select("stop")
                until(lambda:not storage()["flow"]["uncommitted"],20,"drained")
                edge.post("/flush")
                state=storage();flow=state["flow"];c=state["cursor"]
                assert flow["offered"]==flow["accepted"]+flow["rejected"]
                assert flow["accepted"]==flow["committed"]+flow["failed"]
                assert flow["offered"]==sum(r["seq"]for r in edge.post("/edge")["rows"])
                assert state["missed"]==flow["rejected"]+flow["failed"]>0
                assert c["last"]==flow["committed"]>0
                assert c["rejected"]+c["storage_errors"]==flow["failed"]
                assert c["admission_rejected"]==flow["rejected"] and c["last_loss_ms"]>0
                assert not flow["resident_bytes"] and not flow["uncommitted"]
                if quota:assert "配额" in state["writeIssue"] and c["stored"]<=state["limit"]
                if queue:assert flow["queue_full"]>0
                edge.close()
                again=boot()["cursor"]
                for field in ["rejected","admission_rejected","storage_errors","last_loss_ms","last","stored"]:
                    assert again[field]==c[field],field
                assert not again["recovered_unclean"]
                rec={"mode":mode,"case":case,"flow":flow,"missed":state["missed"],"recovered_rows":again["last"],
                    "recovered_missed":again["admission_rejected"]+again["rejected"]+again["storage_errors"]}
            return rec
        finally:
            edge.close();edge.log.close()
def run(exe):
    servers=[]
    cases=[]
    try:
        for _ in range(12):
            s=TCP((HOST,0),Entropy);s.bad=[];servers.append(s)
            threading.Thread(target=s.serve_forever,args=(.05,),daemon=True).start()
        for mode in ("journal","packed"):
            for case in ("queue","quota","crash"):
                r=one(exe,servers,mode,case)
                cases.append(r)
                print("PASS",{k:v for k,v in r.items() if k!="flow"},flush=True)
        assert not any(s.bad for s in servers)
    finally:
        for s in servers:s.shutdown();s.server_close()
    return {"suite":"Modbus loopback, forced overload and process loss, no physical power-off","sha256":hashlib.sha256(Path(exe).read_bytes()).hexdigest(),"results":cases}
if __name__=="__main__":Path(sys.argv[2]).write_text(json.dumps(run(sys.argv[1]),indent=2),"utf-8")
