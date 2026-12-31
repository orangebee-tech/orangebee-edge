"""One-command Windows loopback regression for an unpacked field kit.
No production configuration is read. Use --launchers on a clean test host with both standard desktop ports free.
"""
import argparse,hashlib,json,os,shutil,socket,subprocess,sys,time
from pathlib import Path

HERE=Path(__file__).resolve().parent
# Own ports must be available before any fixture is allowed to start.
SUITES={
    "windows":(7471,7472,15601,15602,15603,17477),
    "bulk":(17478,),
    "site":(17472,15020,18092,11884,14842,11102),
    "pi":(17473,),
    "https":(17476,),
    "manual":(17454,),
    "access":(17456,15026,18097),
    "alarm":(17475,15025,18099),
    "backup":(17457,15028,18096),
    "sync":(17452,17552,17551,15027,18095),
    "limits":(17474,),
    "queries":(17483,15247,18302),
    "isolation":(18377,),
}
def check_ports(ports):
    busy=[]
    for port in ports:
        try:
            with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as s:
                s.bind(("127.0.0.1",port))
        except OSError:
            busy.append(port)
    if busy:raise SystemExit("Required test ports unavailable, no existing process will be stopped: "+str(sorted(busy)))
def execute(options):
    src=options.exe.resolve(strict=True)
    suites=[n for n in SUITES if n!="windows" or options.launchers]
    if options.only:
        if "windows" in options.only and not options.launchers:raise SystemExit("Add --launchers for the Windows launcher checks")
        suites=[n for n in suites if n in options.only]
    if not __debug__ or os.environ.get("PYTHONOPTIMIZE"):
        raise SystemExit("Python assertions must be enabled for verification.")
    for sample in ("assembly.json","interfaces-preview.json","points.csv","points.xlsx"):
        if "bulk" in suites and not (src.parent/"examples"/sample).is_file():raise SystemExit("Use the extracted kit. Example file missing: "+sample)
    if options.model_dir:
        for name in ["qwen3.gguf","llama-server.exe"]:
            if not (options.model_dir/name).is_file():raise SystemExit("Local model package missing "+name)
    check_ports({p for name in suites for p in SUITES[name]})
    output=options.output.resolve()
    output.mkdir(exist_ok=False,parents=True)
    digest=hashlib.sha256(src.read_bytes()).hexdigest()
    summary={"target_sha256":digest,"scope":"local loopback regression","cases":{},"complete":False}
    def save():
        (output/"checks.json").write_text(json.dumps(summary,indent=2),encoding="utf8")
    save()
    environment={k:v for k,v in os.environ.items() if not k.upper().startswith(("OB_","LOAD_"))}
    environment["PYTHONDONTWRITEBYTECODE"]="1"
    for name in suites:
        check_ports(SUITES[name])
        print("START",name,flush=True)
        result=output/(name+".json")
        args=[sys.executable,"-X","utf8","-u",str(HERE/("check_"+name+".py")),str(src),str(result)]
        if name=="manual" and options.model_dir:args.append(str(options.model_dir.resolve()))
        t=time.monotonic()
        log=output/(name+".log")
        with log.open("xb") as f:
            code=subprocess.run(args,cwd=output,env=environment,stdout=f,stderr=subprocess.STDOUT).returncode
        doc=json.loads(result.read_text("utf8")) if result.is_file() else {}
        item=doc.get("current",doc)
        passed=bool(not code and item.get("sha256")==digest and item.get("ok",True))
        summary["cases"][name]={"pass":passed,"exit":code,"elapsed_ms":round(1000*(time.monotonic()-t))}
        save()
        if not passed:raise SystemExit("FAILED "+name+"; keep the private local log for diagnosis")
        print("PASS",name,flush=True)
    if "isolation" in suites and shutil.which("node"):
        environment["OB_HANDOVER_FIXTURES"]=str(output/"isolation-snapshots")
        with (output/"handover.log").open("xb") as f:
            code=subprocess.run(["node","--test",str(HERE/"handover.test.cjs")],env=environment,
                    cwd=output,stdout=f,stderr=subprocess.STDOUT).returncode
        summary["cases"]["handover"]={"pass":not code,"exit":code}
        save()
        if code:raise SystemExit("FAILED handover")
    summary["complete"]=True
    save()
    print("PASS",len(summary["cases"]),"suites",digest)
if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--model-dir",type=Path)
    parser.add_argument("--launchers",action="store_true")
    parser.add_argument("--only",nargs="+",choices=SUITES)
    execute(parser.parse_args())
