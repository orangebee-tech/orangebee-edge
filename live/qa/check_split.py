"""End-to-end regression for three independent Rust releases.
Requires this QA folder's dependencies. Only a new local demo and loopback
ports are used. No pre-existing Edge service is read, changed, or stopped.
"""
from check_site import Edge, until, opener
from urllib.request import Request
from urllib.error import HTTPError, URLError
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import hashlib
import json
import os
import socket
import subprocess


def get(port, url="/health"):
    with opener.open(f"http://127.0.0.1:{port}"+url, timeout=5) as r:
        return json.load(r)


def api(port, route="state", data=None, expected=200):
    base = f"http://127.0.0.1:{port}"
    req = Request(base+"/api/"+route, json.dumps(data or {}).encode(),
                  {"Origin":base, "X-OrangeBee":"local", "Content-Type":"application/json"})
    try:
        with opener.open(req, timeout=8) as res:
            answer = json.load(res)
            status = res.status
    except HTTPError as e:
        status = e.code
        answer = json.load(e)
    assert status == expected, (port, route, status, answer.get("error"))
    return answer


def start_clients(paths, port, clients, folder):
    env = {k:v for k,v in os.environ.items() if not k.upper().startswith("OB_")}
    for n, product in enumerate(("view", "alarm"), 1):
        proc = subprocess.Popen([str(paths[product]),"--edge-port",str(port),"--port",str(port+n)],
                                env=env, cwd=folder, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        clients.append(proc)
        def ready():
            assert proc.poll() is None
            try:
                doc = get(port+n)
                return doc["service"]=="orangebee-"+product and doc["edgePort"]==port
            except (URLError, ConnectionError):
                return False
        until(ready, 8, product+" listening")
        assert api(port+n, "example")["example"]


def verify(edge, port):
    view, alarm = port+1, port+2
    records = []
    def done(k):
        print("PASS", k, flush=True)
        records.append(k)
    def inject(k):
        return edge.post("/project/lab", {**edge.sign(), "action":k})
    def valid(n):
        doc = api(view)
        return doc if doc["summary"]["valid"]==n else None
    def incident(phase):
        return next((v for v in api(alarm)["events"] if v["asset"]=="TC03"
                     and v["kind"]=="通信中断" and v["phase"]==phase), None)
    args = ["--lab", str(edge.root/"separate-demo")]
    init = edge.start(args)
    assert init["demo"] and not init["running"] and init["assets"]==4 and init["points"]==17
    assert {r["endpoint"] for r in init["rows"]}=={f"127.0.0.1:{n}" for n in (15641,15642,15643)}
    assert valid(0) and api(alarm)["summary"]["open"]==0
    done("stopped_is_not_a_fresh_sample")
    edge.select("start")
    healthy = until(lambda:valid(17))
    assert healthy["summary"]["healthy"]==4 and not healthy["example"] and healthy["lab"]
    assert api(alarm)["project"]==healthy["project"]
    assert "fingerprint" not in json.dumps(healthy)
    done("one_edge_four_devices_seventeen_valid_readings")
    cat = edge.post("/catalog")
    row = cat["rows"][4]
    d = row["device"]
    i = next(i for i,p in enumerate(d["points"]) if p["semantic"]=="counter")
    plan = dict(action="start",session=cat["session"],channel=4,device=d["name"],point=i,
                signal=d["points"][i]["name"],fingerprint=d["fingerprint"],
                generation=row["generation"],confirmed=True,cycle=15,target=60,label="联调班次")
    assert edge.post("/shift",plan)["ok"]
    v = api(view)
    assert v["groups"][4]["shift"]["actual"] is not None, v["groups"][4]["shift"]
    done("plan_on_a_confirmed_cumulative_counter")
    inject("bad")
    bad = until(lambda:valid(16))
    assert bad["groups"][4]["points"][1]["value"] is None
    inject("restore")
    until(lambda:valid(17))
    done("one_invalid_point_does_not_hide_others")
    inject("drop")
    outage = until(lambda:valid(14),15)
    shift = outage["groups"][4]["shift"]
    assert shift["actual"] is None and shift["gap"] is None
    assert outage["summary"]["unknown"]==1 and outage["summary"]["behind"]==0
    done("disconnect_does_not_invent_a_shortfall")
    def available():
        e=incident("unassigned")
        return e if e and e["action"]=="ack" else None
    e = until(available, 8, "durable interruption to acknowledge")
    request = {"key":e["key"],"revision":e["revision"],"confirmed":True,"note":"模拟交接班"}
    api(alarm,"close",request,409)
    api(alarm,"ack",{**request,"confirmed":False},409)
    api(view,"ack",request,409)
    assert api(alarm,"ack",request)["ok"]
    api(alarm,"ack",request,409)
    assert incident("active")["owner"]=="模拟交接班"
    done("one_ack_only_wrong_source_and_early_closure_rejected")
    inject("restore")
    until(lambda:valid(17),20)
    def ready_to_review():
        current = incident("review")
        return current if current and current["action"]=="close" else None
    restored = until(ready_to_review, 15, "three frames and pending review")
    assert restored["verified"]==3 and restored["closed"] is None
    api(alarm,"close",request,409)
    request.update(revision=restored["revision"],note="已对照模拟记录")
    assert api(alarm,"close",request)["ok"]
    assert incident("closed")["note"]==request["note"]
    done("recovery_requires_fresh_evidence_and_human_close")
    inject("clock")
    until(lambda:valid(13))
    inject("restore")
    until(lambda:valid(17))
    done("expired_source_is_not_a_current_reading")
    edge.select("stop")
    assert valid(0)
    edge.close()
    for client in [view,alarm]:
        assert api(client,"state",{},409).get("error")
        assert api(client,"example")["example"]
    done("outage_has_no_silent_example_fallback")
    edge.start(args)
    assert incident("closed")["note"]==request["note"]
    api(alarm,"close",request,409)
    assert valid(0)
    edge.close()
    done("ledger_survives_restart_no_unapproved_collection")
    return records


def main():
    if not __debug__:
        raise SystemExit("Python assertions must remain enabled")
    parser=argparse.ArgumentParser(description=__doc__)
    for n in ["edge","view","alarm","report"]:
        parser.add_argument(n,type=Path)
    parser.add_argument("--port",type=int,default=18581)
    args=parser.parse_args()
    if not 1024<=args.port<=65533 or args.report.exists():
        raise SystemExit("Use an available base port and a new report filename")
    for p in [args.port,args.port+1,args.port+2,15641,15642,15643]:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",p))
    paths = {k:getattr(args,k).resolve(strict=True) for k in ("edge","view","alarm")}
    report={"synthetic":True,"sha256":{k:hashlib.sha256(v.read_bytes()).hexdigest() for k,v in paths.items()}}
    clients=[]
    with TemporaryDirectory(prefix="ob-split-") as temp:
        edge=Edge(paths["edge"],temp,port=args.port,OB_LAB_SLOT="4",OB_LOCAL_ONLY="1")
        try:
            start_clients(paths,args.port,clients,temp)
            report["checks"]=verify(edge,args.port)
        finally:
            edge.close(crash=True)
            edge.log.close()
            for proc in clients:
                if proc.poll() is None:
                    proc.terminate()
                proc.wait(5)
    report["ok"]=True
    with args.report.open("x",encoding="utf-8") as f:
        json.dump(report,f,indent=2,ensure_ascii=False)


if __name__=="__main__":
    main()
