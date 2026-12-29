"""OrangeBee local acceptance test. Python 3.10+, Windows x64, stdlib only."""
import ctypes as C, time,json,hashlib,sys,platform,os,subprocess,math,urllib.request as web,socket,tempfile,shutil
from pathlib import Path
from statistics import mean
from datetime import datetime
D=Path(__file__).resolve().parent
EXE=Path(sys.argv[1] if len(sys.argv)>1 else D/'OrangeBee.exe').resolve(strict=True)
ROUNDS=20; SECONDS=60
out=D/('test-'+datetime.now().strftime('%Y%m%d-%H%M%S'))
out.mkdir()
def write(key,data):
    (out/(key+'.json')).write_text(json.dumps(data,ensure_ascii=False,indent=1),encoding='utf-8')
def check(cond,txt):
    if not cond:raise RuntimeError(txt)
def stats(a):
    b=sorted(a)
    return {**{k:b[math.ceil(len(b)*q)-1] for k,q in [('p50',.5),('p95',.95),('p99',.99),('max',1)]},'count':len(b),'mean':round(mean(b),3)}
class Mem(C.Structure):
    _fields_=[('cb',C.c_uint32),('faults',C.c_uint32)]+[(x,C.c_size_t) for x in 'peak ws q1 q2 q3 q4 page pp private'.split()]
def resource():
    m=Mem();m.cb=C.sizeof(m)
    h=C.c_void_p(int(app._handle))
    check(C.windll.psapi.GetProcessMemoryInfo(h,C.byref(m),m.cb),'memory query failed')
    ts=[C.c_ulonglong() for _ in range(4)]
    check(C.windll.kernel32.GetProcessTimes(h,*[C.byref(z) for z in ts]),'CPU query failed')
    return dict(at=round(time.perf_counter(),5),ws=m.ws,peak=m.peak,private=m.private,cpu=(ts[2].value+ts[3].value)/1e7)
def call(path,**kw):
    check(app.poll() is None,'test process exited')
    req=web.Request(base+'/'+path,json.dumps(kw).encode(),headers={'Origin':base,'X-Edge-Request':'manual','Content-Type':'application/json'})
    with client.open(req,timeout=4) as s:data=json.load(s)
    check('error' not in data or not data['error'],str(data.get('error')))
    return data
def control(i,action):
    c=cat[i]
    r=call('control',channel=i,generation=c['generation'],profile=c['device'],confirmed=True,action=action)
    check(r.get('ok'),str(r))
def snap(**kw):return call('plant',**kw)['rows']
def online(a):return all(x['state']=='online' and all(y is not None for y in x['latest']['values']) for x in a)
def until(test):
    t=time.perf_counter()
    while time.perf_counter()-t<22:
        a=snap()
        if test(a):return a
        time.sleep(.05)
    raise TimeoutError(str([x['state'] for x in a]))
def count(a):return sum(v is not None for x in a for v in x['latest']['values'])
def test():
    global cat
    check('loopback bench' in app.stdout.readline().decode(errors='ignore'),'not a local simulator')
    cfg=call('catalog');cat=cfg['rows']
    check(not cfg['model'] and len(cat)==12 and all(c['device']['bench'] and not c['running'] and c['device']['period_ms']==1000 for c in cat),'requires unmodified idle local bench, no model')
    check('变频' in cat[2]['device']['name'] and '视觉' in cat[10]['device']['name'],'wrong bench')
    ids=list(range(12))
    env={'runtime':sys.version,'start':datetime.now().astimezone().isoformat(),'platform':platform.platform(),'cpu':platform.processor(),'logical':os.cpu_count(),'sha256':hashlib.sha256(EXE.read_bytes()).hexdigest().upper(),'devices':[x['device']['name'] for x in cat],'seconds':SECONDS,'rounds':ROUNDS,'period':1000}
    write('env',env)
    for i in ids:control(i,'start')
    cat=call('catalog')['rows']
    check(count(until(online))==50,'need 50 valid points')
    time.sleep(3)
    a=snap();p0=resource();start=time.perf_counter()
    perf=[];mem=[p0]
    for k in range(1,SECONDS+1):
        time.sleep(max(0,start+k-time.perf_counter()))
        t0=time.perf_counter()
        data=snap(history=[0])
        ms=round((time.perf_counter()-t0)*1000,3)
        check(online(data) and count(data)==50,'normal sampling interrupted')
        mem.append(resource())
        perf.append(dict(sec=k,readMs=ms,seq=[x['seq'] for x in data]))
    p1=mem[-1];delta=p1['at']-p0['at']
    full=snap(history=ids)
    samples=[];gaps=[]
    for j,x in enumerate(full):
        first=a[j]['seq']
        rows=[r for r in x['history'] if first<r['seq']<=data[j]['seq']]
        check([r['seq'] for r in rows]==list(range(first+1,data[j]['seq']+1)),'gap in receive sequence')
        samples+= [dict(id=j,**r) for r in rows]
        gaps += [r['time']-s['time'] for s,r in zip([a[j]['latest']]+rows,rows)]
    write('baseline',{'polls':perf,'memory':mem,'samples':samples})
    metrics=dict(durationSec=round(delta,3),apiMs=stats([k['readMs'] for k in perf]),protocolUs=stats([r['us'] for r in samples]),intervalMs=stats(gaps),readings=sum(len(r['values']) for r in samples),processPeakMiB=round(p1['peak']/2**20,3),workingSetMiB=stats([round(x['ws']/2**20,3) for x in mem]),privateMiB=stats([round(x['private']/2**20,3) for x in mem]),oneCoreCPU=round(100*(p1['cpu']-p0['cpu'])/delta,3))
    write('performance',metrics);print(metrics,flush=True)
    rounds=[];other=[i for i in ids if i not in (2,10)]
    for trial in range(1,ROUNDS+1):
        initial=snap();check(online(initial),'not ready')
        t=time.perf_counter();control(2,'disconnect');control(10,'invalid')
        fault=until(lambda a:a[2]['state']=='offline' and a[10]['state']=='partial' and a[2]['alerts']>0 and a[10]['alerts']>0)
        detected=round((time.perf_counter()-t)*1000,1)
        observations=[fault]
        for _ in range(5):
            time.sleep(.5);observations.append(snap())
        for obs in observations:
            check(count(obs)==44 and obs[2]['latest']['values']==[None]*5 and obs[10]['latest']['values'].count(None)==1,'bad point count')
            check(online([obs[i] for i in other]),'unaffected channel unavailable')
        after=observations[-1]
        advance=[after[i]['seq']-fault[i]['seq'] for i in other]
        check(min(advance)>0,'healthy channel stalled')
        t=time.perf_counter();control(2,'restore');control(10,'restore')
        restored=until(lambda a:online(a) and all(a[i]['seq']>after[i]['seq'] and a[i]['alerts']==0 for i in (2,10)))
        recover=round((time.perf_counter()-t)*1000,1)
        check(count(restored)==50,'missing point after recovery')
        audit=snap(history=other)
        for i in other:
            rows=[r for r in audit[i]['history'] if initial[i]['seq']<r['seq']<=restored[i]['seq']]
            check(len(rows)==restored[i]['seq']-initial[i]['seq'] and all(None not in r['values'] for r in rows),'invalid intervening sample')
        item=dict(round=trial,detectMs=detected,recoverMs=recover,validFault=count(fault),validRestored=count(restored),onlineAdvance=advance,seqStart=[r['seq'] for r in initial],seqFault=[r['seq'] for r in fault],seqAfter=[r['seq'] for r in after],seqFinal=[r['seq'] for r in restored])
        rounds.append(item)
        write('rounds',rounds)
        print(trial,detected,recover,advance,flush=True)
        time.sleep(.25)
    last=snap(incidents=True)
    write('incidents',[{'device':x['name'],'incidents':x['incidents']} for x in last])
    check(all(len(last[i]['incidents'])==ROUNDS and all(y['restored'] for y in last[i]['incidents']) for i in (2,10)),'event count')
    summary={'detectMs':stats([r['detectMs'] for r in rounds]),'recoverMs':stats([r['recoverMs'] for r in rounds]),'totalSec':round(time.perf_counter()-start,1),'peakAllMiB':round(resource()['peak']/2**20,3),'alarms':sum(len(x['incidents']) for x in last)}
    write('reliability',summary);print(summary)
client=web.build_opener(web.ProxyHandler({}))
with socket.socket() as s:
    s.bind(('127.0.0.1',0));port=s.getsockname()[1]
base='http://127.0.0.1:'+str(port)
with tempfile.TemporaryDirectory() as w:
    exe=shutil.copyfile(EXE,Path(w)/'OrangeBee.exe')
    app=subprocess.Popen([exe],cwd=w,stdout=subprocess.PIPE,creationflags=subprocess.CREATE_NO_WINDOW,env={**os.environ,'OB_PORT':str(port)})
    try:test()
    finally:
        if app.poll() is None:
            try:call('exit',confirm=True);app.wait(3)
            except Exception:app.kill();app.wait()
