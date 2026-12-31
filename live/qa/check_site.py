"""Runtime acceptance runner against a packaged OrangeBee executable.
Only loopback is used. Usage: python check_site.py path/to/OrangeBee.exe results.json
"""
import uuid,base64,copy,csv,hashlib,io,json,os,subprocess,sys,tempfile,time,traceback
from pathlib import Path
from urllib.request import Request,ProxyHandler,build_opener
from urllib.error import URLError
from lab import Lab,example,ms,HOST
opener=build_opener(ProxyHandler({}))
def until(fn,secs=8,note="condition",step=.05):
    until=time.monotonic()+secs
    last=None
    while time.monotonic()<until:
        try:
            last=fn()
            if last:return last
        except (URLError,ConnectionError,TimeoutError) as err:last=repr(err)
        time.sleep(step)
    raise AssertionError(f"{note} not observed after {secs}s, last={str(last)[:140]}")
class Edge:
    def __init__(self,exe,root,port=17472,**options):
        self.exe=Path(exe).resolve()
        self.root=Path(root).resolve()
        self.base=f"http://{HOST}:{port}"
        self.session_token=""
        self.log=(self.root/"edge.log").open("ab")
        self.env={k:v for k,v in os.environ.items() if not k.upper().startswith("OB_")}
        self.env.update(OB_PORT=str(port),OB_BLOCK_SECONDS="2",**options)
        self.proc=None
    def start(self,args=None,credentials=None):
        if args is None:args=["--site",str(self.root/"project")]
        self.proc=subprocess.Popen([str(self.exe),*args],stdout=self.log,stderr=self.log,cwd=self.root,env=self.env,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        time.sleep(.4)
        def boot():
            if self.proc.poll() is not None:raise RuntimeError((self.root/"edge.log").read_text("utf-8",errors="replace")[-600:])
            if credentials:self.login(*credentials)
            return self.post("/edge")
        return until(boot,12,"boot")
    def post(self,path,body=None,*,negative=False):
        request=Request(self.base+path,json.dumps(body or {},ensure_ascii=False).encode(),{"Content-Type":"application/json","X-Edge-Request":"manual","Origin":self.base})
        if self.session_token:request.add_header("X-OrangeBee-Session",self.session_token)
        with opener.open(request,timeout=145 if path=="/project/propose" else 12) as r:answer=json.load(r)
        if negative:
            assert "error" in answer,(path,str(answer)[:240])
        elif "error" in answer and answer.get("state") is None:
            raise AssertionError((path,answer["error"]))
        return answer
    def login(self,user,token):
        self.session_token=self.post("/access/login",{"id":user,"token":token})["session"]
    def close(self,crash=False):
        if self.proc is not None and self.proc.poll() is None:
            if crash:self.proc.kill()
            else:self.post("/exit",{"confirm":True})
            try:self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill();self.proc.wait(3);raise
            if not crash:assert self.proc.returncode==0
    def sign(self):
        v=self.post("/edge")
        return {"confirmed":True,"session":v["session"],"previous":v["digest"]}
    def deploy(self,config=None,restore=None):
        d={"config":config} if restore is None else {"restore":restore}
        draft=self.post("/project/preview",d)
        assert not draft["reason"],draft["reason"]
        v=self.sign()
        intent={**d,**v,"digest":draft["digest"],"command_id":str(uuid.uuid4())}
        saved=self.post("/project/deploy",intent)
        assert saved["ok"]
        def loaded():
            try:state=self.post("/edge")
            except AssertionError as e:
                if "切换中" in str(e):return None
                raise
            return state if state["session"]!=v["session"] and state["digest"]==draft["digest"] else None
        state=until(loaded,15,"new version")
        replay=self.post("/project/deploy",intent)
        assert replay["replayed"] and replay["digest"]==state["digest"]
        return state
    def select(self,action,groups=None,resume=False):
        v=self.post("/edge")
        members=[{k:r[k] for k in ("channel","generation","fingerprint")} for r in v["rows"] if groups is None or r["group_id"] in groups]
        return self.post("/project/control",{"command_id":str(uuid.uuid4()),"action":action,"members":members,"resume":resume,"confirmed":True,"session":v["session"],"previous":v["digest"]})
    def row(self,i):
        return self.post("/edge",{"channel":i})["rows"][i]
    def wait(self,i,fn,secs=8):
        def match():
            row=self.row(i)
            return row if fn(row) else None
        try:return until(match,secs,f"group {i}")
        except AssertionError:
            row=self.row(i)
            print("GROUP",i,row["state"],row["error"],row["latest"],row["events"][:3],flush=True)
            raise
    def history(self,i):
        row=self.row(i)
        return self.post("/project/history",{"channel":i,"fingerprint":row["fingerprint"]})
def sample_table():
    return [["设备ID","设备名称","连接ID","协议","连接地址","采集组ID","周期ms","站号","功能码","测点ID","测点","单位","零基偏移","类型","倍率","语义"],
        ["press","冲压机","bus","modbus-tcp","127.0.0.1:15020","fast",100,1,3,"stroke","冲速","次/分",0,"u16",1,"gauge"],
        ["press","冲压机","bus","modbus-tcp","127.0.0.1:15020","fast",100,1,3,"oil","油压","MPa",200,"u16",.01,"gauge"],
        ["press","冲压机","bus","modbus-tcp","127.0.0.1:15020","slow",500,1,4,"tool","模具温度","°C",400,"u16",.1,"gauge"]]
def file_data(kind,rows):
    if kind=="csv":
        f=io.StringIO();csv.writer(f).writerows(rows)
        data=f.getvalue()
    else:
        from openpyxl import Workbook
        book=Workbook();sh=book.active;sh.title="测点"
        for r in rows:sh.append(r)
        f=io.BytesIO();book.save(f)
        data=base64.b64encode(f.getvalue()).decode("ascii")
    return {"format":kind,"data":data,"project_id":"assembly-lab","revision":1}
def check(edge,lab,result):
    def passed(name,**info):
        result["checks"].append({"case":name,**info});print("PASS",name,flush=True)
    p=edge.post
    boot=edge.start()
    assert boot["mode"]=="site" and not boot["rows"] and boot["storage"]["mode"]=="local"
    test=sample_table()
    a=p("/project/import",file_data("csv",test))
    b=p("/project/import",file_data("xlsx",test))
    assert a==b and a["count"]==3
    preview=p("/project/preview",{"config":a["config"]})
    assert preview["rows"][0]["segments"]==[{"start":0,"count":1},{"start":200,"count":1}]
    passed("csv_xlsx_match",points=a["count"],segments=preview["rows"][0]["segments"])
    invalid=copy.deepcopy(test);invalid[1][-2]="=2/0"
    r=p("/project/import",file_data("xlsx",invalid),negative=True)
    assert "公式" in r["error"]
    cases=[]
    for field,val in [("周期ms",50),("语义","pulse"),("零基偏移",200),("站号",0),("功能码",6),("测点ID","oil"),("类型","f32")]:
        invalid=copy.deepcopy(test)
        for row in invalid[1:3] if field in ("周期ms","站号","功能码") else invalid[1:2]:row[test[0].index(field)]=val
        r=p("/project/import",file_data("csv",invalid),negative=True)
        cases.append(r["error"])
    passed("unsafe_and_ambiguous_rows_rejected",reasons=cases)
    cfg=example()
    assert not lab.reads
    invalid=copy.deepcopy(cfg);invalid["connections"][0]["max_reads_per_sec"]=21
    cap=p("/project/preview",{"config":invalid},negative=True)
    assert "22.00" in cap["error"],cap
    cfg["connections"][0]["max_reads_per_sec"]=28
    conflict=copy.deepcopy(cfg)
    other=conflict["groups"][1];other["function"]=3;other["points"][0].update(type="u32",order="ABCD",offset=199)
    bad=p("/project/preview",{"config":conflict},negative=True)
    assert "同一地址" in bad["error"],bad
    passed("budget_and_register_overlap_guard",reasons=[cap["error"],bad["error"]])
    old_preview=p("/project/preview",{"config":cfg})
    changed=copy.deepcopy(cfg);changed["groups"][0]["period_ms"]=200
    p("/project/deploy",{**edge.sign(),"config":changed,"digest":old_preview["digest"]},negative=True)
    state=edge.deploy(cfg)
    assert state["assets"]==4 and state["sources"]==6 and len(state["rows"])==7
    assert not state["running"] and not lab.reads
    passed("review_only_and_stale_digest",assets=state["assets"],groups=len(state["rows"]),points=state["points"])
    def delivery():
        state=p("/edge")
        return p("/project/delivery",{"digest":state["digest"],"session":state["session"]})
    before_delivery=delivery()
    assert before_delivery["block"]>=2 and not before_delivery["automatic_approval"] and not lab.reads
    assert before_delivery["connections"]["bus"]["planned"]==22
    p("/project/delivery",{"digest":"prior","session":state["session"]},negative=True)
    passed("delivery_checks_inactive_and_stale_before_reading",blocks=before_delivery["block"])
    obj=p("/project/browse",{**edge.sign(),"source":cfg["connections"][1],"node":"ns=2;s=Line"})
    assert len(obj["rows"])==2,obj
    passed("ua_browse",nodes=obj["rows"])
    sec={**cfg["connections"][1],"security":"Basic256Sha256"}
    params={**edge.sign(),"source":sec,"node":"ns=2;s=Line"}
    rejection=p("/project/browse",params,negative=True)
    folder=lab.cert_dir/"robot"/"trusted"
    folder.mkdir(exist_ok=True)
    # Verify the exact certificate from our ephemeral simulator before granting trust.
    candidates=[x for x in (folder.parent/"rejected").glob("*.der") if x.read_bytes()==lab.server_cert]
    assert len(candidates)==1,(rejection,[p.name for p in folder.parent.rglob("*.der")])
    candidates[0].replace(folder/candidates[0].name)
    trusted=p("/project/browse",params)
    assert len(trusted["rows"])==2
    passed("ua_trust_required_before_encrypted_browse",rejection=rejection["error"],policy=sec["security"])
    edge.select("start",resume=True)
    for i,values in enumerate([[301,100,0,12.34],[98.7],[42.5,1],[80,12.75],[7.15,1],[183.5],[31.5]]):
        row=edge.wait(i,lambda r:r["state"]=="online" and r["latest"]["values"]==values,12)
        frame=row["latest"]
        assert all(q=="good" for q in frame["quality"])
        if i==2:assert all(frame["source_ms"]) and frame["status_code"]==[0,0]
        if i in [0,1,3]:assert all(stamp is None for stamp in frame["source_ms"])
        passed("wire_"+row["protocol"]+"_"+row["group_id"],values=frame["values"],raw=frame["raw"],quality=frame["quality"],source=frame["source_ms"],received=frame["received_ms"])
    assert set(lab.reads)=={(1,3,0,3),(1,3,200,1),(1,4,400,1)} and lab.sessions==1 and not lab.violations,(lab.reads,lab.sessions)
    passed("one_bus_no_holes_no_writes",read_ranges=[list(x)for x in lab.reads],connections=lab.sessions)
    def freeze(i):
        row=edge.row(0)
        return p("/project/freeze",{**edge.sign(),"fingerprint":row["fingerprint"],"channel":0,"point":i})
    def witness(f,kind,expected=0,tolerance=0,**options):
        q={**edge.sign(),"freeze":f["freeze"],"kind":kind,"expected":expected,"unit":f["unit"],"tolerance":tolerance,"witness":"验收脚本","reference":"独立本机模拟器"}
        return p("/project/witness",q,**options)
    f=freeze(3)
    assert f["parsed"]==1234 and f["exchange"]["response"].endswith("04 D2") and f["exchange"]["request"].endswith("00 C8 00 01"),f
    witness({**f,"unit":"kPa"},"normal",12.34,negative=True)
    time.sleep(.3)
    check=witness(f,"normal",12.30,.05)["record"]
    assert check["verified"] and check["seq"]==f["seq"] and check["seq"]<edge.row(0)["seq"]
    witness(f,"normal",12.34,negative=True)
    ref=freeze(2)
    witness(ref,"change",0,negative=True)
    yes=witness(ref,"normal",0)["record"]
    lab.pulse=True
    edge.wait(0,lambda r:r["latest"] and r["latest"]["values"][2]==1)
    ch=witness(freeze(2),"change",1)["record"]
    assert ch["verified"] and ch["previous_id"]==yes["id"]
    lab.pulse=False
    passed("fixed_sample_units_and_change",sequence=f["seq"],reading=check["value"],difference=check["difference"],change_id=ch["id"])
    lab.bad_segment=True
    row=edge.wait(0,lambda r:r["state"]=="partial")
    assert row["latest"]["values"]==[301,100,0,None] and row["latest"]["quality"][3]=="bad_segment"
    error_sample=freeze(3)
    witness(error_sample,"normal",0,negative=True)
    error_record=witness(error_sample,"failure")["record"]
    assert error_record["value"] is None
    assert len(p("/project/evidence")["records"])==4
    passed("invalid_measurement_can_only_document_failure",quality=error_record["quality"])
    first=p("/project/evidence",{"take":2})
    last=p("/project/evidence",{k:first[k] for k in ("before","watermark","digest")})
    assert first["total"]==4 and first["more"] and not last["more"]
    assert [x["id"]for x in first["records"]+last["records"]]==[4,3,2,1]
    report=delivery()
    assert report["records"]==4 and report["evidence_watermark"]==4 and report["groups"][0]["proof"]["failure_observed"]
    assert all(r["resume"]for r in report["groups"])
    assert "exchange" not in report and not report["automatic_approval"]
    passed("evidence_paging_and_group_handover",groups=len(report["groups"]),missing=report["evidence_pending"])
    lab.bad_segment=False;lab.bad_range=True
    edge.wait(0,lambda r:r["latest"] and r["latest"]["quality"][3]=="out_of_range")
    lab.bad_range=False
    lab.ua_bad=True;lab.http_bad=True
    ua=edge.wait(2,lambda r:r["state"]=="partial")
    assert ua["latest"]["values"]==[None,1] and ua["latest"]["status_code"][0]>0
    air=edge.wait(4,lambda r:r["state"]=="partial")
    assert air["latest"]["values"]==[7.15,None]
    passed("point_isolation_and_native_bad_quality",ua=ua["latest"],http=air["latest"])
    lab.ua_bad=False;lab.http_bad=False;lab.http_offset=-2500
    edge.wait(4,lambda r:r["latest"] and "out_of_order" in r["latest"]["quality"])
    lab.http_offset=-8000
    edge.wait(4,lambda r:r["latest"] and "expired" in r["latest"]["quality"])
    lab.http_offset=0
    edge.wait(4,lambda r:r["state"]=="online")
    passed("late_and_expired_samples_quarantined")
    lab.death=True
    edge.wait(6,lambda r:r["state"]=="offline")
    lab.death=False;lab.stop_messages=True
    edge.wait(5,lambda r:r["latest"] and r["latest"]["quality"]==["expired"])
    lab.stop_messages=False
    edge.wait(5,lambda r:r["state"]=="online")
    edge.wait(6,lambda r:r["state"]=="online",10)
    passed("mqtt_expiry_sparkplug_death_and_rebirth")
    lab.disconnected=True
    broken=edge.wait(0,lambda r:r["state"]=="offline")
    assert broken["latest"] is None
    lab.disconnected=False;lab.counter=105
    restored=edge.wait(0,lambda r:r["state"]=="online")
    assert restored["latest"]["values"][1]==105
    passed("disconnect_unknown_auto_recover",elapsed_ms=restored["last_ms"]-broken["last_ms"],counter_delta=5)
    def plant():
        return p("/plant",{"production":True,"incidents":True})["rows"][0]
    def scoped():
        return {**edge.sign(),"channel":0,"fingerprint":edge.row(0)["fingerprint"]}
    p("/alarm",{**scoped(),"action":"rule","point":3,"high":50,"clear":45})
    assert plant()["rule"]["tag"]=="oil"
    incidents=plant()["incidents"]
    assert incidents and incidents[0]["origin"]["tags"][3]["id"]=="oil"
    shift={**scoped(),"action":"start","device":plant()["name"],"signal":"count","generation":plant()["generation"],
           "point":1,"target":60,"cycle":3,"label":"早班"}
    p("/shift",{**shift,"point":0,"signal":"stroke"},negative=True)
    p("/shift",shift)
    p("/shift",shift,negative=True)
    lab.counter=108
    until(lambda:plant()["shift"]["actual"]==3)
    time.sleep(.6)
    next_cfg=copy.deepcopy(cfg);next_cfg["revision"]=2;next_cfg["assets"][0]["name"]="冲压机 01A"
    draft=p("/project/preview",{"config":next_cfg})
    p("/project/deploy",{**edge.sign(),"config":next_cfg,"digest":draft["digest"]},negative=True)
    stopped=edge.select("stop",["slow","ua","s7","air","mq","sp"])
    assert stopped["groups"]==6
    time.sleep(.25)
    p("/flush")
    hist=edge.history(0)
    assert hist["rows"] and hist["rows"][0]["row"]["tag_ids"][1]=="count"
    h=hist["rows"][0]["id"]
    edge.close(crash=True)
    lab.counter=110
    after=edge.start()
    assert after["running"]==1 and after["rows"][0]["resume"] and not after["rows"][1]["resume"]
    edge.wait(0,lambda r:r["state"]=="online")
    assert h in [x["id"] for x in edge.history(0)["rows"]]
    assert len(p("/project/evidence")["records"])==4
    passed("crash_restart_only_approved_scope",last_durable_record=h,active=after["running"])
    plan=plant()["shift"]
    assert plan["pending"] and plan["can_resume"] and plan["actual"] is None and plan["checkpoint"]==108,plan
    resume={**scoped(),**{k:plan[k]for k in ("baseline","checkpoint","label","start","firstSeq","generation")},"current_generation":plant()["generation"],"action":"resume"}
    p("/shift",{**resume,"session":shift["session"]},negative=True)
    p("/shift",{**resume,"checkpoint":107},negative=True)
    p("/shift",resume)
    live=plant()["shift"];assert live["actual"]==5 and not live["pending"]
    lab.counter=3
    edge.wait(0,lambda r:r["latest"] and r["latest"]["quality"][1]=="counter_reset")
    lab.counter=111
    edge.wait(0,lambda r:r["state"]=="online")
    assert plant()["shift"]["actual"] is None
    p("/flush")
    def series(tag,**opts):
        return p("/project/series",{"tag":tag,"since":result["start"],"until":cutoff,"take":9,**scoped(),**opts})
    cutoff=ms()+1
    head=series("oil");pages=1;rows=head["rows"].copy()
    assert head["more"] and len(rows)==9
    page=head
    while page["more"]:
        page=series("oil",watermark=head["watermark"],floor=head["floor"],before=page["before"])
        pages+=1;rows.extend(page["rows"])
        assert pages<180
    ids=[r["id"]for r in rows]
    assert ids==sorted(set(ids),reverse=True) and all(r["time"]<cutoff and r["id"]<=head["watermark"] for r in rows)
    assert any(r["quality"]=="bad_segment" and r["value"] is None for r in rows) and len(set(r["runtime"]for r in rows))==2
    assert all(r["value"] in (None,12.34) for r in rows)
    assert not series("oil",since=1,until=2)["rows"]
    passed("stable_time_range_query_paging_and_restart",pages=pages,points=len(rows),watermark=head["watermark"])
    passed("plan_reconciliation_and_sticky_reset",baseline=plan["baseline"],checkpoint=plan["checkpoint"],after=live["actual"])
    edge.select("stop")
    p("/project/deploy",{**edge.sign(),"config":next_cfg,"digest":draft["digest"]},negative=True)
    p("/shift",{**scoped(),**{k:live[k]for k in ("label","start","firstSeq","generation")},"action":"end"})
    edge.close()
    assert edge.start()["running"]==0
    passed("explicit_stop_revokes_resume")
    state=edge.deploy(next_cfg)
    assert state["revision"]==2 and not state["running"] and state["rows"][0]["asset"].endswith("A")
    assert not edge.history(0)["rows"][0]["same_profile"]
    assert plant()["rule"]["tag"]=="oil" and plant()["incidents"][0]["origin"]["revision"]==1
    passed("rename_preserves_rule_and_original_alarm_snapshot",prior_incidents=len(plant()["incidents"]))
    logs=p("/project/log")
    v1=next(z for z in logs["versions"] if z["revision"]==1)
    state=edge.deploy(restore=v1["version"])
    assert state["revision"]==3 and not state["running"] and not state["rows"][0]["asset"].endswith("A")
    assert any(e["action"]=="rollback" for e in p("/project/log")["audit"])
    passed("revision_diff_rollback_and_audit",revision=state["revision"],change=draft["diff"]["changed"])
    assert not p("/project/evidence")["records"]
    nxt=copy.deepcopy(cfg);nxt["revision"]=4
    nxt["connections"][1]=sec
    nxt["groups"][2]["mode"]="subscribe"
    nxt["groups"][0]["period_ms"]=500
    edge.deploy(nxt)
    edge.select("start",["ua","fast"])
    ua=edge.wait(2,lambda r:r["state"]=="online")
    assert ua["latest"]["sampling"]=="subscription_snapshot"
    lab.ua_bad=True
    ua=edge.wait(2,lambda r:r["state"]=="partial")
    assert ua["latest"]["values"]==[None,1]
    lab.ua_bad=False
    edge.wait(2,lambda r:r["state"]=="online")
    passed("ua_real_subscription_and_quality_changes",bad_code=ua["latest"]["status_code"][0])
    lab.ua_disconnect=True
    down=edge.wait(2,lambda r:r["state"]=="offline",12)
    assert down["latest"] is None
    lab.ua_disconnect=False
    up=edge.wait(2,lambda r:r["state"]=="online",15)
    assert up["latest"]["values"]==[42.5,1]
    passed("ua_session_rebuild_no_stale_values",elapsed_ms=up["last_ms"]-down["last_ms"])
    def polls():return [t for t,k in lab.timeline if k==(1,3,0,3)]
    edge.wait(0,lambda r:r["state"]=="online")
    prev=lab.counter
    first=edge.row(0)["seq"]
    times=[]
    for j in range(5):
        before=polls()[-1];until(lambda:polls()[-1]>before,3,"read",.005)
        time.sleep(.12)
        began=time.monotonic()
        lab.pulse=True;lab.counter+=1
        time.sleep(.10)
        lab.pulse=False
        times.append(round((time.monotonic()-began)*1000))
    edge.wait(0,lambda r:r["latest"] and r["latest"]["values"][1]==prev+5)
    p("/flush")  # The live snapshot may precede the writer's group commit.
    rows=[r["row"]for r in edge.history(0)["rows"] if r["same_profile"] and r["row"]["seq"]>first]
    count=sum(r["values"][2]==1 for r in rows)
    assert rows and count==0 and rows[0]["values"][1]==prev+5,(count,times,prev,[r["values"] for r in rows])
    passed("short_pulses_vs_source_counter",pulse_ms=times,period_ms=500,pulse_hits=count,counter_delta=5)
    previous=up["latest"]["received_ms"]
    time.sleep(4.2)
    stable=edge.row(2)
    assert stable["state"]=="online" and stable["latest"]["values"]==[42.5,1] and stable["latest"]["received_ms"]==previous
    passed("ua_keepalive_preserves_unchanged_values_without_forging_receive_time",duration_ms=stable["last_ms"]-up["last_ms"])
    edge.select("stop")
    remap=copy.deepcopy(nxt);remap["revision"]=5
    remap["groups"][0]["points"][3]["scale"]=.1
    edge.deploy(remap)
    assert not plant()["rule"] and plant()["suspendedRule"]["prior"]["tag"]=="oil"
    assert plant()["incidents"][0]["mapping_changed"]
    assert series("oil",take=1)["rows"][0]["revision"]==1
    passed("remapped_engineering_units_suspend_inapplicable_rule")
def main():
    exe=Path(sys.argv[1]).resolve()
    out=Path(sys.argv[2])
    result={"sha256":hashlib.sha256(exe.read_bytes()).hexdigest(),"start":ms(),"checks":[]}
    lab=Lab()
    with tempfile.TemporaryDirectory(prefix="ob-site-")as tmp:
        lab.cert_dir=Path(tmp)/"ua-pki"
        edge=Edge(exe,tmp,OB_UA_PKI_DIR=str(lab.cert_dir))
        try:
            lab.start();check(edge,lab,result)
            result["ok"]=True
        except BaseException as e:
            result["error"]=repr(e)
            print((Path(tmp)/"edge.log").read_text(encoding="utf-8",errors="replace")[-800:])
            if lab.error:print("LAB",repr(lab.error))
            raise
        finally:
            try:edge.close()
            finally:
                edge.log.close();lab.stop()
                result["end"]=ms()
                out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
if __name__=="__main__":main()
