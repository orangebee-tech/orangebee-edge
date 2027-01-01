"""Validate the upload reader, bounded protocol compiler and exported Rust.
Usage: python qa/check_sl651.py path/to/OrangeBee.exe output_dir [optional_raw_excerpts]
Requires Node.js and rustc; no dependency download, telemetry or physical I/O.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from check_site import Edge

LIVE=Path(__file__).resolve().parents[1]
EX=LIVE/'examples'

def sha(b):
    return hashlib.sha256(b).hexdigest()

def seal(b):
    crc=0xffff
    for byte in b:
        crc ^= byte
        for _ in range(8):
            crc=(crc>>1) ^ (0xa001 if crc & 1 else 0)
    return b+crc.to_bytes(2,'big')

def compile_and_replay(driver,original,held,folder,expected):
    rust=['rustc','--edition=2021']
    version=subprocess.check_output(['rustc','-vV']).decode()
    if 'host: x86_64-pc-windows-gnu' in version:
        rust += ['-C','linker=rust-lld.exe','-C','linker-flavor=ld.lld']
    def build(name,*opts):
        exe=folder/(name+('.exe' if os.name=='nt' else ''))
        subprocess.run([*rust,str(driver),*opts,'-o',str(exe)],check=True,timeout=60)
        return exe
    tests=build('replay-tests','--test')
    subprocess.run([str(tests)],check=True,capture_output=True,timeout=20)
    app=build('decode')
    def check(frame,ok):
        r=subprocess.run([str(app)],input=frame.encode('ascii'),capture_output=True,timeout=8)
        assert (r.returncode==0)==ok, (r.returncode,r.stderr.decode('utf8','replace')[:200])
        if not ok:
            assert r.returncode==1 and r.stderr and not r.stdout
        return r.stdout.decode('utf8')
    check(original,True)
    output=check(held,True)
    assert all(word in output for word in expected),output
    bits=bytearray.fromhex(held)
    check(held[:-2],False)
    check(held+held,False)
    bad=bits[:]; bad[16]^=1
    check(bad.hex(),False)
    # Both copies of the other station address agree. Only a frozen station
    # profile can reject this correctly formed independent message.
    bad=bits[:]; bad[7]^=1;bad[28]=bad[7]
    check(seal(bad[:-2]).hex(),False)
    # Invalid calendar with valid CRC.
    bad=bits[:]; bad[33]=0x13
    check(seal(bad[:-2]).hex(),False)
    return {'rustc':version.splitlines()[0],'driver_sha256':sha(driver.read_bytes()),
            'source_bytes':driver.stat().st_size,'held_output':output.strip().splitlines(),
            'rejects':['short','concatenated','bit_flip','different_station_correct_crc','bad_month_correct_crc']}

def verify(edge,output,sources):
    before=edge.start()
    assert before['mode']=='site' and not before['running'] and not before['rows']
    report={'checks':[]}
    def passed(name,**props):
        report['checks'].append({'case':name,**props})
        print('PASS',name,flush=True)
    def upload(data):
        req={'format':'txt','data':base64.b64encode(data).decode('ascii')}
        doc=edge.post('/project/protocol-file',req)
        assert doc['digest']==sha(data)
        js="""const fs=require('node:fs'),vm=require('node:vm');
        const f=vm.runInNewContext(fs.readFileSync('protocol-files.js','utf8')+'\\n;obProtocolFiles');
        const x=f.inspect(fs.readFileSync(0,'utf8'),'input.txt','txt')[0];
        if(x.kind!=='sl651')throw Error('wrong parser');
        process.stdout.write(JSON.stringify({protocol:x.kind,frames:x.frames,extensions:x.extensions}));"""
        return json.loads(subprocess.run(['node','-e',js],cwd=LIVE,input=doc['text'].encode('utf8'),
                                         stdout=subprocess.PIPE,check=True,timeout=10).stdout)
    def debug(req,negative=False):
        return edge.post('/project/protocol-test',req,negative=negative)
    def values(row):
        return {f['code']:f['value'] for f in row['fields']}
    full=upload((EX/'sl651-level.txt').read_bytes())
    original=full['frames'][0]
    held=full['frames'][1]
    single=dict(full,frames=[original],trial=True)
    out=debug(single)
    assert out['matched'] and out['loopback'] and out['station']=='0020529004'
    a=out['rows'][0]
    assert a['bytes']==50 and a['crc']=='5217' and a['observed']=='2022-08-03 13:55'
    assert values(a)=={'39':'1.234','38':'12.30'} and len(out['checks'])==10
    passed('published_meter_50B',time=a['observed'],crc=a['crc'],values=values(a),checks=out['checks'])
    unlabelled=debug(upload(original['raw'].encode('ascii')))
    assert not unlabelled['matched'] and unlabelled['counts']=={'unchecked':2}
    assert unlabelled['driver'] and not unlabelled['blocked']
    passed('unlabelled_is_draft_only')
    replay=debug(dict(full,trial=True))
    assert replay['matched'] and replay['loopback'] and replay['holdouts']==1
    assert values(replay['rows'][1])=={'39':'2.057','38':'12.65'}
    passed('reordered_holdout_and_local_tcp',values=values(replay['rows'][1]))
    # The code used below is generated only from the first frame, BEFORE
    # seeing the other simulated operating point or its expected values.
    file=output/'sl651_level.rs'
    file.write_bytes(out['driver'].encode())
    assert '2.057' not in out['driver']
    compiled=compile_and_replay(file,original['raw'],held['raw'],edge.root,['2.057','12.65'])
    passed('blind_replay_compiled_from_first_only',**compiled)
    for file,expected in [('rain',['14.52','20.2','4.2','12.00']),('custom',['23.4','0.000','12.56'])]:
        batch=upload((EX/('sl651-'+file+'.txt')).read_bytes())
        x,y=batch['frames']
        initial=debug(dict(batch,frames=[x]))
        test=debug(dict(batch,trial=True))
        assert test['matched'] and test['loopback'] and test['holdouts']==1
        if file=='rain':
            assert values(test['rows'][0])=={'20':'0.0','26':'16.0','39':'14.45','38':'11.98'}
        else:
            assert values(test['rows'][1])=={'39':'0.000','38':'12.56','C9':'23.4'}
        driver=output/('sl651_'+file+'.rs')
        driver.write_bytes(initial['driver'].encode())
        compiled=compile_and_replay(driver,x['raw'],y['raw'],edge.root,expected)
        passed('synthetic_'+file+'_blind',matched=test['counts']['matched'],**compiled)
    bad=bytearray.fromhex(held['raw']);bad[-1]^=1
    err=debug(dict(full,frames=[original,dict(held,raw=bad.hex())]),True)['error']
    assert 'CRC' in err
    assert '重复' in debug(dict(full,frames=[original,dict(original,holdout=True)]),True)['error']
    wrong=dict(held,refs=[{'code':'39','value':'20.57','unit':'m'}])
    mismatch=debug(dict(full,frames=[original,wrong]))
    assert mismatch['counts']['mismatch']==1 and not mismatch['driver'] and mismatch['blocked']
    passed('bad_crc_duplicate_wrong_value_blocked')
    unknown=debug(upload((EX/'sl651-unknown.txt').read_bytes()))
    assert unknown['blocked'] and unknown['driver'] is None
    assert unknown['counts']['unknown']==5
    assert values(unknown['rows'][0])['C1'] is None
    passed('unmapped_fields_not_guessed',unknown=[f['code'] for f in unknown['rows'][0]['fields'] if f['verdict']=='unknown'])
    if sources:
        for name,crc,n in [('meter','5217',50),('scj','2005',105)]:
            raw=(sources/('original-'+name+'.txt')).read_bytes()
            req=upload(raw)
            assert len(req['frames'])==1
            b=bytes.fromhex(req['frames'][0]['raw'])
            assert len(b)==n and seal(b[:-2])==b
            t=debug(req)
            r=t['rows'][0]
            assert r['crc']==crc and r['bytes']==n
            if name=='meter':
                assert t['matched'] and values(r)==values(a)
            else:
                assert t['blocked'] and t['counts']['unknown']==5 and t['driver'] is None
                assert values(r)['39']=='3.000' and values(r)['38']=='12.04'
            passed('raw_public_excerpt_'+name,sha256=sha(raw),bytes=n,crc=crc,
                   comparison=t['counts'],values=values(r))
    after=edge.post('/edge')
    assert not after['running'] and before['session']==after['session'] and before['digest']==after['digest']
    assert not after['rows']
    passed('no_deployment_or_acquisition')
    return report

if __name__=='__main__':
    exe=Path(sys.argv[1]).resolve(strict=True)
    output=Path(sys.argv[2]).resolve()
    output.mkdir(exist_ok=True,parents=True)
    sources=Path(sys.argv[3]).resolve() if len(sys.argv)>3 else None
    with tempfile.TemporaryDirectory(prefix='sl651-') as folder:
        edge=Edge(exe,folder,17651,OB_LOCAL_ONLY='1')
        try:
            result=verify(edge,output,sources)
            edge.close()
        finally:
            edge.close(crash=True)
            edge.log.close()
    result.update(ok=True,edge_sha256=sha(exe.read_bytes()),scope='loopback / uploaded samples / no field device')
    (output/'verification.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
