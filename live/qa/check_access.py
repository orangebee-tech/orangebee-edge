"""Individual login, plant/asset scopes and command receipts. Local temporary identities only."""
import copy,json,sys,hashlib,uuid,secrets,tempfile,subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError
from check_site import Edge,until,ms,opener
from lab import example,Lab
def verify(edge,lab,tmp,report):
    root=Path(tmp)/"project"
    root.mkdir()
    names=["owner","viewer","operator","engineer"]
    keys={i:secrets.token_hex(32) for i in names}
    auth=root/"access.json"
    policy={"schema":"orangebee.access/v1","project_id":"assembly-lab","users":[
        {"id":role,"role":role,"assets":["press"],"token_sha256":hashlib.sha256(keys[role].encode("ascii")).hexdigest()}for role in names]}
    auth.write_text(json.dumps(policy),encoding="utf8")
    def passed(case,**opts):
        print("PASS",case,flush=True)
        report["checks"].append({"case":case,**opts})
    p=edge.post
    def login(role):edge.login(role,keys[role])
    def missing():
        edge.session_token=""
        try:p("/edge")
        except HTTPError as e:
            assert e.code==401;return
        raise AssertionError("must require an individual session")
    state=edge.start(credentials=("owner",keys["owner"]))
    assert state["protected"]
    with opener.open(edge.base+"/")as response:assert b"X-OrangeBee-Session" in response.read()
    missing()
    login("owner")
    p("/access/logout");missing()
    login("owner")
    passed("individual_session_and_logout")
    cfg=example();cfg["connections"][0]["endpoint"]="127.0.0.1:15026"
    wrong=copy.deepcopy(cfg);wrong["project_id"]="other"
    preview=p("/project/preview",{"config":wrong})
    assert preview["reason"]
    p("/project/deploy",{**edge.sign(),"config":wrong,"digest":preview["digest"],"command_id":uuid.uuid4().hex},negative=True)
    state=edge.deploy(cfg)
    assert not state["running"] and not lab.reads
    passed("project_isolation_and_deploy_receipt")
    def command(i):
        r=state["rows"][i]
        return {**edge.sign(),"members":[{k:r[k]for k in ("channel","fingerprint","generation")}],"action":"start","resume":False,"command_id":uuid.uuid4().hex}
    intent=command(0)
    probe = {"format": "txt", "data": "QUJD"}
    offline = {"protocol": "modbus-tcp", "station": 1, "function": 3, "rows": [
        {"point":{"id":"rpm", "name":"Speed", "unit":"rpm", "offset":0,
                  "type":"u16", "order":"AB", "semantic":"gauge", "scale":1},
         "raw":"0000","expected":0}]}
    archive=p("/storage")
    assert archive["enabled"]
    policy={k:archive["cursor"][k] for k in ("edge","local_only","active_since")}
    policy.update(confirmed=True,revision=archive["policy"]["revision"],changes={"hours":48})
    login("viewer")
    assert p("/storage")["policy"]["current"]["hours"]==24
    p("/storage-policy",policy,negative=True)
    p("/project/protocol-file",probe,negative=True)
    p("/project/protocol-test",offline,negative=True)
    p("/project/control",{**intent,"_actor":"owner"},negative=True)
    p("/exit",{"confirm":True},negative=True)
    login("engineer")
    p("/storage-policy",policy,negative=True)
    assert p("/project/protocol-file",probe)["text"]=="ABC"
    assert p("/project/protocol-test",offline)["rows"][0]["status"]=="passed"
    passed("local_protocol_read_and_debug_roles")
    p("/project/control",command(2),negative=True)
    p("/project/control",{**intent,"resume":True},negative=True)
    assert not lab.reads
    passed("viewer_and_asset_scope_and_restart_grant")
    with ThreadPoolExecutor(max_workers=2)as pool:
        actions=list(pool.map(lambda _:p("/project/control",intent),range(2)))
    assert sum(x.get("replayed",False)for x in actions)==1 and all(x["ok"]for x in actions)
    p("/project/control",{**intent,"action":"stop"},negative=True)
    assert sum(x["action"]=="start" for x in p("/project/log")["audit"])==1
    edge.wait(0,lambda r:r["state"]=="online")
    passed("concurrent_duplicate_executes_once",receipts=len(actions))
    scope={**edge.sign(),"channel":0,"fingerprint":edge.row(0)["fingerprint"]}
    p("/alarm",{**scope,"action":"rule","point":0,"high":300,"clear":250})
    def event():
        rows=p("/plant",{"incidents":True})["rows"][0]["incidents"]
        return rows[0] if rows else None
    item=until(event)
    assert item["kind"]=="超过上限"
    frozen=p("/project/freeze",{**scope,"point":0})
    login("operator")
    p("/storage-policy",policy,negative=True)
    p("/project/protocol-file",probe,negative=True)
    p("/project/protocol-test",offline,negative=True)
    p("/project/witness",{**scope,"witness":"operator","freeze":frozen["freeze"],"reference":"loopback","kind":"normal","unit":frozen["unit"],"expected":301,"tolerance":0},negative=True)
    ack={**scope,"action":"ack","id":item["id"],"note":"owner"}
    p("/alarm",ack,negative=True)
    p("/alarm",{**ack,"note":"operator"})
    assert event()["owner"]=="operator"
    audit=p("/project/log")["audit"]
    assert sum(r["action"]=="denied"for r in audit)>=5
    assert all(k not in json.dumps(audit) for k in keys.values())
    passed("operator_verified_and_denials_audited")
    login("owner")
    assert p("/storage-policy",policy)["ok"]
    assert p("/storage")["policy"]["pending"]
    passed("only_owner_can_set_archive_policy")
    edge.select("stop")
    edge.close()
    auth.rename(root/"old-policy.json")
    proc=subprocess.run([str(edge.exe),"--site",str(root)],capture_output=True,timeout=10,cwd=tmp,env=edge.env)
    assert proc.returncode!=0 and "拒绝降级" in proc.stderr.decode("utf8",errors="replace")
    passed("missing_policy_cannot_start_anonymously")
def main():
    exe=Path(sys.argv[1]).resolve();out=Path(sys.argv[2])
    result={"sha256":hashlib.sha256(exe.read_bytes()).hexdigest(),"start":ms(),"checks":[]}
    lab=Lab();lab.ports.update(mb=15026,http=18097)
    with tempfile.TemporaryDirectory(prefix="ob-access-")as tmp:
        edge=Edge(exe,tmp,17456,OB_LOCAL_ONLY="1")
        try:
            lab.start(False);verify(edge,lab,tmp,result);result["ok"]=True
        finally:
            edge.close(crash=True);edge.log.close();lab.stop();result["end"]=ms()
            out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf8")
if __name__=="__main__":main()
