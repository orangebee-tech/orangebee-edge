"""Cold backup between new test-only private directories with a live Modbus simulator."""
import hashlib,json,sys,subprocess,tempfile,time
from pathlib import Path
from check_site import Edge,until,ms
from lab import Lab,example,HOST
def run(edge,report):
    p=edge.post
    src=edge.root/"project";dest=edge.root/"snapshot";restored=edge.root/"plant2"
    def command(op,source,out,ok=True):
        done=subprocess.run([str(edge.exe),op,str(source),str(out)],cwd=edge.root,env=edge.env,timeout=18,capture_output=True)
        assert (done.returncode==0)==ok,(op,done.stderr.decode("utf8",errors="replace"))
    edge.start()
    cfg=example()
    cfg["assets"]=cfg["assets"][:1];cfg["connections"]=cfg["connections"][:1]
    cfg["groups"]=cfg["groups"][:2];cfg["connections"][0]["endpoint"]=f"{HOST}:15028"
    state=edge.deploy(cfg)
    edge.select("start",["fast"],True)
    row=edge.wait(0,lambda r:r["seq"]>=4)
    scope={**edge.sign(),"channel":0,"fingerprint":row["fingerprint"]}
    current=lambda:p("/plant",{"production":True,"incidents":True})["rows"][0]
    p("/alarm",{**scope,"action":"rule","point":0,"high":300,"clear":295})
    p("/shift",{**scope,"action":"start","target":250,"cycle":10,"point":1,"signal":"count","label":"冷备测试","device":current()["name"],"generation":row["generation"]})
    until(lambda:current()["incidents"])
    p("/brief",{"save":True,"enabled":False,"minute":443})
    command("--backup",src,dest,False)
    assert not dest.exists()
    edge.close()
    (src/"pki").mkdir(exist_ok=True)
    (src/"pki"/"skip.private").write_text("fixture-should-not-travel",encoding="utf8")
    command("--backup",src,dest)
    manifest=json.loads((dest/"manifest.json").read_text("utf8"))
    members=[r["file"] for r in manifest["files"]]
    assert not (dest/"pki").exists() and "project.redb"in members and "archive/local.redb"in members
    command("--restore",dest,src,False)
    command("--restore",dest,restored)
    fresh=edge.start(["--site",str(restored)])
    assert fresh["digest"]==state["digest"] and fresh["running"]==0 and not any(r["resume"]for r in fresh["rows"])
    assert current()["rule"]["tag"]=="stroke" and current()["incidents"][0]["kind"]=="超过上限"
    assert current()["shift"]["pending"] and current()["shift"]["actual"] is None
    assert edge.history(0)["rows"] and p("/brief")["minute"]==443
    assert any(x["action"]=="restore_backup" and x["detail"]["cleared"]==1 for x in p("/project/log")["audit"])
    edge.close()
    # Alter only the copy in the disposable test directory.
    with (dest/"archive"/"local.redb").open("ab")as f:f.write(b"test corruption")
    command("--restore",dest,edge.root/"invalid",False)
    assert not (edge.root/"invalid").exists()
    report.update(ok=True,backup_files=members,auto_resumed=0,restored=["project","alarms","rule","plan_pending","brief_settings","history"],refused=["live_copy","existing_target","damaged_payload"])
def main():
    exe=Path(sys.argv[1]).resolve();out=Path(sys.argv[2])
    lab=Lab();lab.ports.update(mb=15028,http=18096)
    report=dict(sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),start=ms(),ok=False)
    with tempfile.TemporaryDirectory(prefix="ob-recovery-")as tmp:
        edge=Edge(exe,tmp,17457)
        try:
            lab.start(False);run(edge,report)
        finally:
            edge.close(crash=True);edge.log.close();lab.stop();report["end"]=ms()
            out.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf8")
            print(report)
if __name__=="__main__":main()
