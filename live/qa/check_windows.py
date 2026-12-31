"""Run the extracted scripts without opening a browser or printing usable credentials."""
from check_site import Edge,until
from pathlib import Path
import tempfile,subprocess,os,sys,shutil,hashlib,json,time
from urllib.request import Request
from check_site import opener

def run(exe, isolated=False):
    base=Path(exe).resolve().parent
    result={"sha256":hashlib.sha256(Path(exe).read_bytes()).hexdigest(),"checks":[]}
    def ok(s):result["checks"].append(s);print("PASS",s,flush=True)
    with tempfile.TemporaryDirectory(prefix="ob win ")as tmp:
        root=Path(tmp)/"验收 kit";root.mkdir()
        for f in ["Start-Field.cmd","Start-FieldDemo.cmd","OrangeBee.exe"]:
            shutil.copyfile(base/f,root/f)
        ports = (17492, 17491) if isolated else (7472, 7471)
        if isolated:
            # Exercise the same CMD bodies with private ports so the customer's
            # installed previews and their data directories remain untouched.
            for filename,default,alternate in [("Start-Field.cmd",7472,ports[0]),("Start-FieldDemo.cmd",7471,ports[1])]:
                launcher=root/filename
                contents=launcher.read_bytes()
                assert str(default).encode("ascii") in contents
                launcher.write_bytes(contents.replace(str(default).encode("ascii"),str(alternate).encode("ascii")))
        edge=Edge(root/"OrangeBee.exe",tmp,port=17477)
        identity=[str(root/"OrangeBee.exe"),"--provision",str(base/"examples/roster.json"),str(Path(tmp)/"project")]
        try:
            make=subprocess.run(identity,cwd=root,env=edge.env,capture_output=True,timeout=16,creationflags=subprocess.CREATE_NO_WINDOW)
            assert make.returncode==0,("policy provisioning failed",make.returncode,make.stderr.decode("utf8",errors="replace")[-220:])
            rows=make.stdout.decode("utf8",errors="ignore").splitlines()
            pair=next(row.split() for row in rows if row.startswith("supervisor "))
            assert len(pair)==3 and len(pair[-1])==64
            policy=Path(tmp)/"project"/"access.json";original=policy.read_bytes()
            assert pair[-1].encode() not in original
            make2=subprocess.run(identity,cwd=root,env=edge.env,capture_output=True,timeout=16,creationflags=subprocess.CREATE_NO_WINDOW)
            assert make2.returncode!=0 and policy.read_bytes()==original
            edge.start(credentials=(pair[0],pair[-1]))
            assert edge.post("/access/me")["role"]=="owner"
            assert "/access/login" in opener.open(edge.base+"/signin",timeout=4).read().decode("utf-8")
            edge.post("/access/logout")
            from urllib.error import HTTPError
            try:edge.post("/access/me")
            except HTTPError as e:assert e.code==401
            else:raise AssertionError("retired session accepted")
            edge.login(pair[0],pair[-1]);edge.close()
            ok("Rust CLI provisioning, no plaintext on disk, existing policy protected, login and logout")
        finally:edge.close();edge.log.close()
        for cmd,port,demo in [("Start-Field.cmd",ports[0],False),("Start-FieldDemo.cmd",ports[1],True)]:
            copy=Edge(root/"OrangeBee.exe",tmp,port=port)
            if isolated and demo:copy.env["OB_LAB_SLOT"]="3"
            started=False
            try:
                print("START",cmd,flush=True)
                with (root/"launcher.log").open("wb") as log:
                    proc=subprocess.run(["cmd.exe","/d","/c",cmd,"--check"],cwd=root,env=copy.env,stdin=subprocess.DEVNULL,stdout=log,stderr=log,timeout=36,creationflags=subprocess.CREATE_NO_WINDOW)
                assert proc.returncode==0,(cmd,proc.returncode,(root/"launcher.log").read_bytes()[-350:])
                started=True
                info=copy.post("/edge")
                assert info["demo"]==demo and not info["running"] and info["storage"]["retentionHours"]==24
                if demo:
                    assert info["assets"]==4 and info["points"]==17 and len(info["rows"])==6
                    copy.select("start")
                    live=until(lambda:v if(v:=copy.post("/edge"))["good"]==17 else None,10)
                    scanned=copy.post("/project/delivery",{"digest":live["digest"],"session":live["session"]})
                    assert scanned["demo"] and scanned["block"]>=1 and scanned["evidence_pending"]>=17
                    assert all(s["route"] and not s["needs_limit"]for s in scanned["connections"].values())
                ok(cmd+f" port {port} in a Chinese path with spaces, local-only, stopped at boot")
            finally:
                if started:
                    copy.post("/exit",{"confirm":True})
                    time.sleep(1)
                copy.log.close()
    return result
if __name__=="__main__":Path(sys.argv[2]).write_text(json.dumps(run(sys.argv[1],"--isolated" in sys.argv[3:]),indent=2),"utf-8")
