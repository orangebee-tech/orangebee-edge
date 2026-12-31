"""Actual HTTP history export and fail-closed regression. Synthetic samples only.
Usage: python check_export.py OrangeBee.exe OrangeBeeHistory.exe new-result.json --seconds 1250
"""
from pathlib import Path
from contextlib import ExitStack
from http.server import HTTPServer, BaseHTTPRequestHandler
import argparse,csv,hashlib,json,os,secrets,socket,tempfile,subprocess,threading,time
from lab import Lab,HOST,TCP,Modbus,ms
from check_limits import app
from check_site import Edge,until
from shift_soak import store_json
PORT=18383
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def call(tool,root,args,pipe=None,positive=True):
    env={k:v for k,v in os.environ.items() if not k.upper().startswith('OB_')}
    result=subprocess.run([str(tool),*args],cwd=root,env=env,stdin=subprocess.DEVNULL if pipe is None else None,
                          input=pipe,capture_output=True,timeout=120,creationflags=subprocess.CREATE_NO_WINDOW)
    if (result.returncode==0)!=positive:
        if "--user" in args:raise AssertionError("unexpected protected-access result")
        raise AssertionError((result.returncode,result.stderr.decode("utf8",errors="replace")[-240:]))
    return result.stdout+result.stderr
def inspect(path,n):
    doc=json.loads((path/"manifest.json").read_text("utf8"))
    assert doc["schema"]=="orangebee.history-export/v1" and doc["pages_complete"] and not doc["coverage_certified"]
    assert doc["rows"]==doc["watermark"]==n and doc["non_good_or_null"]>0
    assert not list(path.glob("*.part"))
    for name in ("points.csv","rows.jsonl"):
        assert doc["sha256"][name]==digest(path/name)
    missing=0
    with (path/"points.csv").open("r",encoding="utf-8-sig",newline="")as f,(path/"rows.jsonl").open("r",encoding="utf8")as lines:
        item_count=0
        for item,line in zip(csv.DictReader(f),lines,strict=True):
            row=json.loads(line)
            assert int(item["id"])==int(item["seq"])==row["id"]==n-item_count
            assert item["source_ms"]=="" and row["source_ms"]is None
            assert (item["project"],item["asset"],item["group"],item["tag"])==("limit","A0","G0","T0")
            assert item["unit"]=="mm" and item["name"]=="测量,读数"
            assert item["quality"]==row["quality"] and int(item["time"])==row["time"]
            if row["quality"]=="good":assert float(item["value"])==row["value"]==301
            else:
                assert row["value"]is None and item["value"]==""
                missing+=1
            item_count+=1
    assert n==item_count and missing==doc["non_good_or_null"]
    return doc
def params(port,folder):
    return ["--port",str(port),"--project","limit","--asset","A0","--group","G0","--tag","T0",
            "--minutes","1440","--out",folder]
def regression(tool,root):
    # Deliberately reject a page transition, a version change and expiry.
    class Server(BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def do_POST(self):
            data=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            s=self.server
            assert self.headers["Origin"]==f"http://{HOST}:{s.server_port}"
            if self.path=="/edge":
                doc={"project_id":"limit","session":"test" if not s.step or s.mode!="change"else "changed",
                    "digest":"digest","revision":1,"now":ms(),"demo":True,
                    "storage":{"enabled":True,"cursor":{"expired":0,"last":2}},
                    "rows":[dict(channel=0,asset_id="A0",group_id="G0",fingerprint="fixture")]}
            elif self.path=="/project/series":
                s.step+=1
                doc=dict(project="limit",asset="A0",tag="T0",since=data["since"],until=data["until"],
                         watermark=2,expired=0,floor=0,aged_out=False,before=2 if s.step==1 else 1,more=s.step==1,
                         rejected=0,missed=0,interruptions=0,scanned=1,rows=[
                            {"id":3-s.step,"time":data["until"]-s.step,"value":1,"quality":"good","name":"=1+2"}])
                if s.step==2:
                    if s.mode=="stall":doc.update(before=2,more=True)
                    if s.mode=="expiry":doc.update(aged_out=True,expired=1)
                    if s.mode=="watermark":doc.update(watermark=3)
                    if s.mode=="duplicate":doc["rows"][0]["id"]=2
            else:raise AssertionError("unexpected operation")
            body=json.dumps(doc).encode()
            self.send_response(200)
            self.send_header("Content-Type","application/json")
            self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body)
    tests=[]
    with HTTPServer((HOST,0),Server)as fake:
        thread=threading.Thread(target=fake.serve_forever,daemon=True);thread.start()
        try:
            for name in ("stall","expiry","watermark","duplicate","change","formula"):
                fake.step=0;fake.mode=name
                dest=root/name
                call(tool,root,params(fake.server_port,name),positive=name=="formula")
                assert fake.step==2
                if name!="formula":
                    assert not (dest/"manifest.json").exists() and list(dest.glob("*.part"))
                else:
                    assert (dest/"manifest.json").exists() and "'=1+2" in (dest/"points.csv").read_text("utf-8-sig")
                    assert json.loads((dest/"rows.jsonl").read_text("utf8").splitlines()[0])["name"]=="=1+2"
                tests.append(name)
        finally:fake.shutdown();thread.join()
    return tests

def test(exe,tool,out,duration):
    if not __debug__ or not 4<=duration<=3600 or out.exists():raise ValueError("Use a new file and 4..3600 seconds")
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM)as sock:sock.bind((HOST,PORT))
    with ExitStack()as stack:
        root=Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="ob-export-")))
        bus=stack.enter_context(TCP((HOST,0),Modbus))
        bus.lab=Lab()
        threading.Thread(target=bus.serve_forever,daemon=True).start()
        stack.callback(bus.shutdown)
        cfg=app([bus],1,100,4)
        cfg["connections"][0].update(route="direct",max_reads_per_sec=15)
        cfg["groups"][0]["points"][0]["name"]="测量,读数"
        e=Edge(exe,root,PORT,OB_LOCAL_ONLY="1",OB_ARCHIVE_MODE="journal")
        stack.callback(e.log.close);stack.callback(e.close)
        e.start()
        state=e.deploy(cfg)
        assert not state["running"] and not bus.lab.reads
        e.select("start")
        e.wait(0,lambda r:r["seq"]>=3)
        bus.lab.disconnected=True
        e.wait(0,lambda r:r["state"]=="offline")
        bus.lab.disconnected=False
        e.wait(0,lambda r:r["state"]=="online")
        start=time.monotonic()
        while True:
            t=time.monotonic()
            v=e.post("/edge")
            assert not v["storage"]["missed"] and not bus.lab.violations
            assert v["good"]==4
            print("acquired",round(t-start,1),v["rows"][0]["seq"],flush=True)
            if t-start>=duration:break
            time.sleep(min(30,duration-(t-start)))
        e.select("stop");e.post("/flush")
        frozen=e.post("/edge")
        n=frozen["rows"][0]["seq"]
        assert not frozen["running"] and n==frozen["storage"]["cursor"]["last"]
        if duration>=1250:assert n>12000
        prior=sum(bus.lab.reads.values())
        # The dump runs against the API with the device stopped.
        assert tool.is_file()
        arguments=params(PORT,"导出 验证")
        call(tool,root,["--port",str(PORT),"--list"])
        call(tool,root,arguments)
        record=inspect(root/"导出 验证",n)
        # Refuse an existing result folder.
        call(tool,root,arguments,positive=False)
        assert inspect(root/"导出 验证",n)==record
        call(tool,root,[],pipe=(f"{PORT}\n1\n1\n1440\ny\n\n").encode())
        folder,=root.glob("OrangeBee-History-*")
        assert inspect(folder,n)["sha256"]==record["sha256"]
        e.close()
        # Temporary local role, secret provided only through stdin.
        keys={r:secrets.token_hex(32) for r in ("viewer","owner")}
        (root/"project"/"access.json").write_text(json.dumps({"schema":"orangebee.access/v1","project_id":"limit",
            "users":[{"role":r,"id":r,"assets":[],"token_sha256":hashlib.sha256(k.encode()).hexdigest()}for r,k in keys.items()]}),encoding="utf8")
        restored=e.start(credentials=("owner",keys["owner"]))
        assert restored["protected"] and not restored["running"]
        auth=params(PORT,"readback")
        call(tool,root,auth,positive=False)
        assert not (root/"readback").exists()
        msg=call(tool,root,[*auth,"--user","viewer"],pipe=(keys["viewer"]+"\n").encode())
        protected=inspect(root/"readback",n)
        assert protected["sha256"]==record["sha256"]
        for k in keys.values():
            assert k.encode()not in msg and all(k.encode()not in f.read_bytes()for f in (root/"readback").iterdir())
        assert sum(bus.lab.reads.values())==prior and not e.post("/edge")["running"]
        e.close()
        negatives=regression(tool,root)
        meta=dict(sha256=digest(exe),tool_sha256=digest(tool),requested_seconds=duration,
                  scope="loopback FC03 4 values, 100 ms, forced disconnect, real export and separate transition fixtures",
                  passed=True,new_device_reads=0,unchanged_on_repeat=True,interactive_equal=True,viewer_equal=True,
                  unauthorized_denied=True,history=record,fixtures=negatives)
        store_json(out,meta)
        print("PASS",n,"rows",record["pages"],"pages",record["non_good_or_null"],"offline",flush=True)
if __name__=="__main__":
    a=argparse.ArgumentParser(description=__doc__)
    for field in ("app","tool","result"):a.add_argument(field,type=Path)
    a.add_argument("--seconds",type=int,default=6)
    x=a.parse_args()
    test(x.app.resolve(strict=True),x.tool.resolve(),x.result.resolve(),x.seconds)
