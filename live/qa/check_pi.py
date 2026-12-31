"""Validate PI read-only contracts on an isolated HTTP fixture. No AVEVA installation is required."""
from check_site import Edge,until
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from datetime import datetime,timezone
from urllib.parse import urlparse,parse_qs
from pathlib import Path
import json,time,sys,hashlib,tempfile,threading,copy

def stamp(ms):
    return datetime.fromtimestamp(ms/1000,timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z")
def sample(n,ts):
    return {"Value":n,"Timestamp":stamp(ts),"Good":True,"Questionable":False,"Substituted":False,"Annotated":False,"UnitsAbbreviation":"kPa"}
def bench(endpoint):
    return {"schema":"orangebee.edge/v2","project_id":"pi-fixture","revision":1,
        "assets":[{"id":"press-a","name":"油压站","line":"合装一线"}],
        "connections":[{"id":"pi-ro","route":"existing","endpoint":endpoint,"protocol":"pi-web-api","path":"/piwebapi","security":"None","max_reads_per_sec":8}],
        "groups":[{"id":"oil","asset_id":"press-a","connection_id":"pi-ro","period_ms":1000,"max_age_ms":60000,"points":[{"id":"press"+str(i),"unit":"kPa","name":"油压"+str(i),"type":"number","key":"ID_"+str(i)} for i in range(2)]}]}
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_POST(self):
        self.server.unexpected.append(self.command);self.send_error(405)
    do_DELETE=do_PUT=do_PATCH=do_POST
    def do_GET(self):
        url=urlparse(self.path)
        root="/piwebapi/"
        s=self.server
        if self.headers.get("Authorization"):s.unexpected.append("auth on HTTP")
        s.calls.append((time.monotonic(),url.path))
        if url.path==root+"streams/ID_0/value":
            obj=sample(145.2,s.ts)
        elif url.path==root+"streams/ID_1/value":
            obj=sample(147,s.ts)
            if s.issue=="redirect":
                self.send_response(302);self.send_header("Location","/not-approved");self.end_headers();return
            if s.issue=="question":obj["Questionable"]=True
            if s.issue=="unit":obj["UnitsAbbreviation"]="bar"
            if s.issue=="bad":obj["Good"]=False
            if s.issue=="future":obj["Timestamp"]=stamp(s.ts+360000)
            if s.issue=="old":obj["Timestamp"]=stamp(s.ts-360000)
            if s.issue=="substitute":obj["Substituted"]=True
        elif url.path==root+"streamsets/recorded":
            q=parse_qs(url.query)
            if q!=s.expected:s.unexpected.append("unknown query")
            row=sample(144,s.ts-1200)
            if s.history=="bad":row["Timestamp"]=stamp(s.ts-100000)
            values=[row,sample(145.2,s.ts),{**sample(0,s.ts+20),"Errors":["bad"]}]
            obj={"Items":[{"Name":"Hydraulic","Path":r"\\plant\press|Oil","WebId":"OTHER" if s.history=="mismatch" else "ID_0",
                "Items":values,"Links":{}}],"Links":{}}
            if s.history=="more":obj["Links"]["Next"]="http://127.0.0.1:1/more"
        else:
            s.unexpected.append("path");self.send_error(404);return
        buf=json.dumps(obj).encode()
        self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(buf)));self.end_headers()
        self.wfile.write(buf)
def run(exe):
    data={"suite":"PI Web API, loopback contract fixture, no PI server","sha256":hashlib.sha256(Path(exe).read_bytes()).hexdigest(),"checks":[]}
    def ok(k):
        data["checks"].append(k);print("PASS",k,flush=True)
    with tempfile.TemporaryDirectory() as temp,ThreadingHTTPServer(("127.0.0.1",0),Handler) as server:
        server.unexpected=[];server.calls=[];server.issue="";server.history="";server.expected={}
        threading.Thread(target=server.serve_forever,daemon=True).start()
        plan=bench("127.0.0.1:"+str(server.server_address[1]))
        edge=Edge(exe,temp,17473)
        try:
            edge.start()
            for key,value,which in [("endpoint","192.0.2.7:443","source"),("credentials","HIST","source"),("max_reads_per_sec",1,"source"),("route","direct","source"),("key","../../unauthorized","point"),("scale",2,"point"),("max_age_ms",0,"group")]:
                c=copy.deepcopy(plan);g=c["groups"][0]
                {"source":c["connections"][0],"group":g,"point":g["points"][0]}[which][key]=value
                edge.post("/project/preview",{"config":c},negative=True)
            edge.deploy(plan)
            assert not server.calls
            ok("preview offline, deploy stopped, seven invalid connection or mapping cases rejected")
            server.ts=int(time.time()*1000)-100
            edge.select("start")
            r=edge.wait(0,lambda r:r["ok"]==2)
            assert r["latest"]["source_ms"]==[server.ts]*2
            assert r["latest"]["raw"]==[145.2,147]
            ok("two current values with original PI timestamps, independent of edge receipt time")
            for reason,quality in [("question","uncertain"),("substitute","substituted"),("bad","bad_source"),("unit","bad_unit"),("future","bad_time"),("old","expired"),("redirect","bad_source")]:
                server.issue=reason
                edge.wait(0,lambda r:r["ok"]==1 and r["latest"]["quality"]==["good",quality],4)
            ok("questionable, substituted, bad, units, future, stale, redirect isolated per point")
            edge.select("stop")
            time.sleep(1.05)
            start=server.ts-10000;end=server.ts+1000
            server.expected={"webId":["ID_0"],"startTime":[stamp(start)],"endTime":[stamp(end)],"boundaryType":["Inside"],"maxCount":["1000"]}
            ask={**edge.sign(),"channel":0,"fingerprint":r["fingerprint"],"tag_id":"press0","from":start,"to":end}
            path="/project/pi-history"
            before=len(server.calls)
            for change in [{"fingerprint":"old"},{"tag_id":"OTHER"},{"confirmed":False},{"from":start-86400000},{"to":start-1}]:
                edge.post(path,{**ask,**change},negative=True)
            assert len(server.calls)==before
            ok("history requires approved group, confirmation, deployed tag and a valid 24-hour window")
            prior=edge.history(0)
            ret=edge.post(path,ask)
            assert ret["read_only"] and ret["rows"][1]["value"]==145.2 and ret["rows"][2]["quality"]=="bad_source" and "Oil" in ret["path"]
            for method in ["mismatch","bad"]:
                server.history=method
                edge.post(path,ask,negative=True)
            server.history="more"
            assert edge.post(path,ask)["may_be_truncated"]
            assert prior["rows"]==edge.history(0)["rows"]
            ok("AF path, exact WebId, times, Errors and Next checked, PI history never appended")
            for _ in range(4):edge.post(path,ask)
            assert "预算" in edge.post(path,ask,negative=True)["error"]
            assert not server.unexpected,server.unexpected
            data["calls"]=len(server.calls);data["unauthorized_requests"]=len(server.unexpected)
            ok("rolling budget, only GETs to explicitly approved paths, no redirect or plaintext credentials")
        finally:
            edge.close();edge.log.close();server.shutdown()
    return data
if __name__=="__main__":
    Path(sys.argv[2]).write_text(json.dumps(run(sys.argv[1]),ensure_ascii=False,indent=2),"utf-8")
