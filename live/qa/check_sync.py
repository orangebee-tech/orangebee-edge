"""Edge -> local cloud fault fixture. The proxy discards one genuine reply after commit."""
from check_site import Edge,until,opener,Request,ms
from lab import Lab,HOST,example
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from urllib.error import URLError
import json,threading,tempfile,time,sys,subprocess,hashlib,secrets,zlib
CLOUD=17552
PROXY=17551
class Forward(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def route(self):
        if self.path not in ("/v1/blocks","/v1/head"):self.send_error(404);return
        data=self.rfile.read(int(self.headers["Content-Length"]))if self.command=="POST"else None
        if self.server.down:self.send_error(503);return
        names=("Content-Type","Authorization","X-Edge-Id","X-First","X-Last","X-Sha256")
        req=Request(f"http://{HOST}:{CLOUD}"+self.path,data,{k:self.headers[k]for k in names if self.headers.get(k)})
        try:
            with opener.open(req,timeout=5)as resp:
                content=resp.read();ctype=resp.headers.get("Content-Type")
        except URLError:
            self.send_error(503);return
        if data:
            self.server.calls.append((int(self.headers["X-First"]),int(self.headers["X-Last"]),hashlib.sha256(data).hexdigest()))
            if self.server.discard:
                self.server.discard=False
                self.server.down=True
                self.close_connection=True
                return
        self.send_response(200);self.send_header("Content-Type",ctype)
        self.send_header("Content-Length",str(len(content)));self.end_headers();self.wfile.write(content)
    do_GET=do_POST=route
def check(exe,tmp,result,mode):
    token=secrets.token_hex(32)
    edge=Edge(exe,tmp,17452,OB_SYNC_TOKEN=token,OB_CLOUD_PORT=str(PROXY),OB_EDGE_ID="pilot-test",OB_ARCHIVE_MODE=mode)
    lab=Lab();lab.ports.update(mb=15027,http=18095)
    proxy=ThreadingHTTPServer((HOST,PROXY),Forward)
    proxy.calls=[];proxy.down=False;proxy.discard=True
    threading.Thread(target=proxy.serve_forever,daemon=True).start()
    cloud=None
    def start_cloud():
        return subprocess.Popen([str(edge.exe),"--cloud"],env={**edge.env,"OB_CLOUD_PORT":str(CLOUD),"OB_CLOUD_DIR":str(Path(tmp)/"cloud")},
            cwd=tmp,stdout=edge.log,stderr=edge.log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    def get(path,first=1):
        req=Request(f"http://{HOST}:{CLOUD}/v1/"+path,headers={"Authorization":"Bearer "+token,"X-Edge-Id":"pilot-test","X-First":str(first)})
        with opener.open(req,timeout=4)as response:return response.read()
    def head():return json.loads(get("head"))["last"]
    p=edge.post
    try:
        lab.start(False)
        cloud=start_cloud();until(lambda:head()==0,10,"empty cloud")
        edge.start()
        cfg=example();cfg["connections"]=cfg["connections"][:1];cfg["assets"]=cfg["assets"][:1];cfg["groups"]=cfg["groups"][:2]
        cfg["connections"][0]["endpoint"]=f"{HOST}:15027"
        edge.deploy(cfg)
        edge.select("start")
        edge.wait(0,lambda r:r["seq"]>=4)
        p("/flush")
        until(lambda:proxy.down and head()>0,10,"intentional reply loss")
        initial=head()
        until(lambda:p("/storage")["retries"]>0)
        assert p("/storage")["cursor"]["ack"]==0
        cloud.kill();cloud.wait(5)
        edge.wait(0,lambda r:r["seq"]>=23)
        edge.select("stop");p("/flush")
        offline=p("/storage")
        count=offline["cursor"]["last"]
        assert count>initial and count==offline["flow"]["committed"]==offline["flow"]["offered"]
        assert offline["cursor"]["ack"]==0 and offline["cursor"]["pending"]>=2
        edge.close(crash=True)
        cloud=start_cloud();until(lambda:head()==initial,12,"previous cloud commit")
        after=edge.start()
        assert not after["running"] and after["storage"]["cursor"]["last"]==count
        proxy.down=False
        until(lambda:p("/storage")["cursor"]["ack"]==count,32,"ordered catchup")
        assert head()==count and p("/storage")["cursor"]["pending"]==0
        assert proxy.calls[0]==proxy.calls[1],proxy.calls[:3]
        rows=[]
        while len(rows)<count:
            first=len(rows)+1
            buf=get("blocks",first)
            chunk=[json.loads(line)for line in zlib.decompress(buf).splitlines()]
            assert chunk and chunk[0][0]==first
            assert p("/verify-block",{"first":first})["match"]
            rows.extend(chunk)
        assert [r[0]for r in rows]==list(range(1,count+1))
        assert all(r[1]["asset_id"]=="press"and r[1]["project_id"]=="assembly-lab" for r in rows)
        result["checks"].append(dict(mode=mode,first_cloud_commit=initial,edge_ack_before_retry=0,offline_pending=offline["cursor"]["pending"],
             oldest_wait_ms=offline["pending_ms"],resend_identical=True,verified_blocks=len(set(proxy.calls)),edge_committed=count,cloud_records=len(rows),cloud_duplicates=len(rows)-len({x[0]for x in rows})))
        print(result["checks"][-1],flush=True)
    finally:
        try:edge.close()
        finally:
            if cloud and cloud.poll() is None:cloud.kill();cloud.wait(5)
            edge.log.close();proxy.shutdown();proxy.server_close();lab.stop()
def main():
    exe=Path(sys.argv[1]).resolve()
    result={"sha256":hashlib.sha256(exe.read_bytes()).hexdigest(),"start":ms(),"checks":[],"ok":False}
    try:
        for mode in ["journal","packed"]:
            with tempfile.TemporaryDirectory(prefix="ob-sync-")as tmp:check(exe,tmp,result,mode)
        result["ok"]=True
    finally:
        result["end"]=ms()
        Path(sys.argv[2]).write_text(json.dumps(result,indent=2),encoding="utf8")
if __name__=="__main__":main()
