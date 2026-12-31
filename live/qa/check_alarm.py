"""30-station burst on a shared Modbus bus. Check timing, ack durability and recovery."""
from check_site import Edge,Lab,until,HOST
from pathlib import Path
import tempfile,json,time,sys,hashlib,psutil

def trial(exe,old=False,upgrade=None):
    lab=Lab();lab.ports.update(mb=15025,http=18099);lab.start(False)
    n=30;cycles=6
    with tempfile.TemporaryDirectory(prefix="ob-alarm-") as tmp:
        c={"schema":"orangebee.edge/v2","project_id":"storm","revision":1,
            "assets":[{"id":f"a{i}","name":f"压力站{i}"}for i in range(n)],
            "connections":[{"id":"b","protocol":"modbus-tcp","endpoint":f"{HOST}:15025"}],
            "groups":[{"id":f"g{i}","connection_id":"b","asset_id":f"a{i}","period_ms":100,"station":i+1,"function":3,
                "points":[{"id":"kpa","name":"压力","unit":"kPa","type":"u16","offset":200,"max":4000}]}for i in range(n)]}
        file=Path(tmp)/"project.json";file.write_text(json.dumps(c,ensure_ascii=False),"utf-8")
        edge=Edge(exe,tmp,port=17475)
        try:
            args=["--config",str(file)]
            edge.start(args);edge.select("start")
            plant=lambda:edge.post("/plant")["rows"]
            incidents=lambda:edge.post("/plant",{"incidents":True})["rows"]
            def check(active):
                v=plant()
                ok=all(r["alerts"]==active and r["alarmStore"]=="local" and r["state"]==("partial" if active else "online") for r in v)
                return v if ok else None
            until(lambda:check(0),10)
            waits=[];proc=psutil.Process(edge.proc.pid);before=proc.io_counters().write_bytes
            for _ in range(cycles):
                t=time.monotonic();lab.bad_range=True
                until(lambda:check(1),10,"all raised",.02)
                raised=time.monotonic();lab.bad_range=False
                until(lambda:check(0),10,"all restored",.02)
                waits.append([round((raised-t)*1000),round((time.monotonic()-raised)*1000)])
            total=proc.io_counters().write_bytes-before
            state=edge.post("/edge")
            events=incidents()
            assert all(len(row["incidents"])==cycles and all(e["restored"] is not None for e in row["incidents"]) for row in events)
            body={**edge.sign(),"channel":0,"fingerprint":edge.row(0)["fingerprint"],"id":1}
            post=lambda action,note:edge.post("/alarm",{**body,"action":action,"note":note})
            accepted=post("ack","engineer")
            if not old:assert accepted["durable"] and not accepted["saveIssue"]
            edge.post("/alarm",{**body,"action":"ack","note":"changed"},negative=True)
            closed=post("close","台架量程已核实")
            if not old:assert closed["durable"] and not closed["saveIssue"]
            saved=edge.row(0).get("alarm_write")
            if not old:assert saved["changed_events"]==cycles*2+2 and saved["committed"]==saved["submitted"]
            result={"source":"30 groups, one loopback Modbus TCP connection, 100ms, 6 invalid/recovery cycles",
                "sha256":hashlib.sha256(Path(exe).read_bytes()).hexdigest(),"observed_ms":waits,
                "station_0":saved,"incidents":sum(len(x["incidents"])for x in events),
                "process_write_bytes":total,"missed":state["storage"]["missed"],
                "overruns":sum(r["overruns"]for r in state["rows"]),
                "max_station_p99_ms":max(r["interval99_ms"]or 0 for r in state["rows"]),
                "max_station_interval_ms":max(r["max_interval_ms"]or 0 for r in state["rows"])}
            original=incidents()
            edge.close(crash=not old)
            if upgrade:edge.exe=Path(upgrade).resolve()
            edge.start(args)
            persisted=incidents()
            assert all(not x["running"]for x in persisted)
            for original_group,new_group in zip(original,persisted):
                assert original_group["incidents"]==new_group["incidents"],"alarm drift after restart"
            assert persisted[0]["incidents"][-1]["owner"]=="engineer" and persisted[0]["incidents"][-1]["closed"]
            result["restored_incidents"]=sum(len(x["incidents"])for x in persisted)
            result["migration"]=bool(upgrade)
            print("PASS",result)
            return result
        finally:
            edge.close();edge.log.close();lab.stop()
if __name__=="__main__":
    out={}
    if len(sys.argv)>3:out["previous"]=trial(sys.argv[3],True,sys.argv[1])
    out["current"]=trial(sys.argv[1])
    Path(sys.argv[2]).write_text(json.dumps(out,indent=2),"utf-8")
