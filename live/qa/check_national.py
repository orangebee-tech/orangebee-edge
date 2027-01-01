"""Offline regression against the real local import, compiler, project and collector.
python qa/check_national.py path/to/orangebee-live.exe output_dir [raw_excerpts_dir]
Requires Node, rustc and Python 3.10+. Uses disposable projects on loopback only.
Never use an untrusted executable, generator, or source tree to run these tests.
"""
import argparse
import base64
import copy
import hashlib
import json
import math
import os
from pathlib import Path
import socket
import subprocess
import tempfile
from check_site import Edge, until

LIVE = Path(__file__).resolve().parents[1]
EX = LIVE / 'examples'
TEST = '/project/protocol-test'
RUST = ['rustc', '--edition=2021']
if 'host: x86_64-pc-windows-gnu' in subprocess.check_output(['rustc','-vV']).decode():
    RUST += ['-C','linker=rust-lld.exe','-C','linker-flavor=ld.lld']

# Explicit expectations independent of the generated Rust and returned JSON.
# Each row is one exchange. Values separated by commas remain address-ordered.
EXPECT = {
    'gb-level-rtu': [
       ['754 mm','751 mm','30.0 ℃'], ['808 mm','809 mm','-5.5 ℃']],
    'gb-transmitter-rtu': [['5207 原码'],['32768 原码']],
    'gb-contact-rtu': [
       ['0 位,1 位','0 位,1 位'], ['1 位,0 位','1 位,1 位']],
    'gb-pump-tcp': [
       ['1 位,0 位,1 位,0 位,0 位,0 位,0 位,0 位,0 位,1 位','1.234 MPa,6553.8 m³,11 m³/h'],
       [','.join(['0 位']*10),'1.000 MPa,6555.6 m³,12.5 m³/h']],
    'gb-meter-fixed': [
       ['1 L,135 L'], ['68 L,145 L']],
    'gb-meter-variable': [
       ['12565 L,113 L/h,218.37 kWh'], ['12576 L,120 L/h,218.44 kWh']],
    'gb-remote-count': [
       ['5850 计数'], ['5932 计数']],
    'gb-remote-station': [
       ['1 位,0 位','2 状态码','1234 原码,-10 原码','12.5 原值','65534 计数'],
       ['0 位,1 位','1 状态码','100 原码,15 原码','14 原值','65538 计数']],
    'sl651-m21f': [
       ['13.0 mm,4.0 mm,0.550 m,12.68 V'],['12.65 V,1.5 mm,0.653 m,14.5 mm']],
}
READER = r"""const fs=require('node:fs'), vm=require('node:vm');
const file=vm.runInNewContext(fs.readFileSync('protocol-files.js','utf8')+'\n;obProtocolFiles');
const x=file.inspect(fs.readFileSync(0,'utf8'),'input.txt','txt')[0];
if(x.kind==='sl651')x.protocol='sl651';
else if(x.kind!=='national')throw Error('Misdirected capture');
process.stdout.write(JSON.stringify(x))"""

def sha(data):
    return hashlib.sha256(data).hexdigest()

def upload(edge, data):
    doc = edge.post('/project/protocol-file',{'format':'txt','data':base64.b64encode(data).decode()})
    assert doc['digest'] == sha(data)
    result = subprocess.run(['node','-e',READER],cwd=LIVE,input=doc['text'].encode(),capture_output=True,timeout=12)
    assert result.returncode==0, result.stderr.decode(errors='replace')[:230]
    return json.loads(result.stdout)

def crc(b):
    value=65535
    for x in b:
        value ^= x
        for _ in range(8):
            value=(value>>1) ^ (0xa001 if value&1 else 0)
    return value

def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        return s.getsockname()[1]

def compile_standalone(path, folder):
    def build(name,*opts):
        output=folder/(name+('.exe' if os.name=='nt' else ''))
        result=subprocess.run([*RUST,str(path),*opts,'-o',str(output)],capture_output=True,timeout=75)
        assert result.returncode==0,result.stderr.decode(errors='replace')[:760]
        return output
    tests=build('tests','--test')
    result=subprocess.run([str(tests)],capture_output=True,timeout=10,check=True)
    assert b'test result: ok.' in result.stdout
    return build('decode')

def call(cli, frame, ok=True):
    line=(frame.get('request','')+' | ' if frame.get('request') else '')+frame['raw']
    p=subprocess.run([str(cli)],input=line.encode('ascii'),capture_output=True,timeout=8)
    if not ok:
        assert p.returncode==1 and p.stderr and not p.stdout,(p.returncode,p.stdout[:100])
        return
    assert p.returncode==0,(cli.name,p.stderr.decode(errors='replace')[:200])
    data=[row.split('\t') for row in p.stdout.decode().splitlines() if '\t' in row]
    assert data and all(len(row)==4 for row in data)
    return ','.join(row[2]+' '+row[3] for row in data)

def counterexamples(proto,frame):
    q=bytearray.fromhex(frame.get('request',''))
    b=bytearray.fromhex(frame['raw'])
    def build(name,raw,query=q):
        return name,dict(raw=raw.hex(),request=query.hex())
    yield build('truncated',b[:-1])
    yield build('two_in_one',b+b)
    # Modbus TCP has no ADU checksum. A different in-range payload is a valid
    # new reading. Test the MBAP protocol id here and the reference gate below.
    flipped=b[:];flipped[3 if len(q)==12 else -2]^=1
    yield build('protocol_id' if len(q)==12 else 'checksum',flipped)
    if proto=='gb-modbus':
        def seal(x):
            if len(q)==8:
                x[-2:]=crc(x[:-2]).to_bytes(2,'little')
            return x
        n=0 if len(q)==8 else 6
        # An adjacent request can legitimately be present in the same file.
        # RTU responses omit the address. Probe a span outside all known profiles.
        other=q[:];other[n+2]^=0x40
        yield build('different_offset',b,seal(other))
        other=q[:];answer=b[:];other[n]=answer[n]=3
        yield build('different_station',seal(answer),seal(other))
        other=q[:];other[n+1]=6
        yield build('write_function',b,seal(other))
        if n==6:
            other=q[:];other[0]^=8
            yield build('transaction',b,other)
    elif proto=='sl651':
        for name,at in [('other_station',(7,23)),('bad_time',(17,))]:
            x=b[:]
            for i in at:
                if i==17:x[i]=0x13
                else:x[i]^=1
            x[-2:]=crc(x[:-2]).to_bytes(2,'big')
            yield build(name,x)
    else:
        def change(offset,mask):
            x=b[:];x[offset]^=mask
            x[-2]=sum(x[4:-2])%256
            return x
        yield build('different_station',change(5,1))
        yield build('bad_length',change(2,1))
        if proto=='gb-ft12':
            yield build('quality_with_checksum',change(-3,128))
            yield build('other_ioa',change(12,1))
        else:
            yield build('different_meter',change(7,1))
            yield build('status_fault',change(12 if b[6]==0x73 else 16,8))
            yield build('unit_change',change(13 if b[6]==0x73 else 20,1))

def readings(rows):
    return [','.join(f['value']+' '+f['unit'] for f in row['fields']) for row in rows]

def review(edge,output,stem):
    data=(EX/(stem+'.txt')).read_bytes()
    item=upload(edge,data)
    trial=dict(item,trial=True)
    first=[x for x in item['frames'] if not x.get('holdout')]
    held=[x for x in item['frames'] if x.get('holdout')]
    expect,other=EXPECT[stem]
    assert len(first)==len(expect) and len(held)==len(other)
    # Freeze and compile before the service sees validation frames.
    base=edge.post(TEST,dict(trial,frames=first))
    assert base['matched'] and base['loopback'] and not base['blocked'] and not base['holdouts']
    assert readings(base['rows'])==expect,(stem,readings(base['rows']))
    directory=output/stem
    directory.mkdir(parents=True,exist_ok=True)
    source=directory/(stem.replace('-','_')+'.rs')
    binary=base['driver'].encode()
    source.write_bytes(binary)
    app=compile_standalone(source,directory)
    for f,want in zip(first+held,expect+other):
        found=call(app,f)
        if item['protocol']=='sl651':
            # Standalone output is keyed by tag code, independent of wire order.
            want=['13.0 mm,4.0 mm,12.68 V,0.550 m','14.5 mm,1.5 mm,12.65 V,0.653 m'][int(bool(f.get('holdout')))]
        assert found==want,(stem,found,want)
    bad=[]
    for i,frame in enumerate(held):
        for name,wrong in counterexamples(item['protocol'],frame):
            call(app,wrong,False)
            bad.append(str(i+1)+'/'+name)
    if stem=='gb-transmitter-rtu':
        for value in [0,65535]:
            x=bytearray.fromhex('010402')+value.to_bytes(2,'big')
            wrong=dict(held[0],raw=(x+crc(x).to_bytes(2,'little')).hex())
            call(app,wrong,False)
            assert '厂家有效范围' in edge.post(TEST,dict(trial,frames=first+[wrong]),negative=True)['error']
            bad.append('out_of_range_'+str(value))
        mapped=base['collection'][0]['points'][0]
        assert (mapped['min'],mapped['max'])==(1,65534)
    full=edge.post(TEST,trial)
    assert full['matched'] and not full['blocked'] and full['loopback']
    assert full['holdouts']==len(held) and readings(full['rows'])==expect+other
    assert full['driver']==base['driver'],'Unexpected dependency on holdout data'
    assert full.get('collection')==base.get('collection')
    assert all(f['verdict']=='matched' for row in full['rows'] for f in row['fields'])
    assert (6 if stem.startswith('gb-') else 10)==len(full['checks'])
    if stem.startswith('gb-'):assert full['faults']==6*len(full['rows'])
    record={k:v for k,v in full.items() if k!='driver'}
    record.update(file_sha256=sha(data),driver_sha256=sha(binary),frozen_before_replay=True,
                  validation=other,rejected_by_compiled_driver=bad,input_file=stem+'.txt')
    (directory/'review.json').write_text(json.dumps(record,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    n=sum(len(row['fields']) for row in full['rows'])
    print('PASS',stem,n,'values',len(bad),'standalone rejects',flush=True)
    return dict(case=stem,protocol=item['protocol'],samples=len(first),holdouts=len(held),values=n,
        rejected=len(bad),driver_sha256=sha(binary),sample_sha256=sha(data)),full.get('collection',[])

def checks(edge):
    extra=[]
    def deny(x,note,part=''):
        issue=edge.post(TEST,x,negative=True)['error']
        assert part in issue,(note,issue)
        extra.append({'case':note,'result':issue})
    def sample(stem):
        return upload(edge,(EX/(stem+'.txt')).read_bytes())
    deny(sample('gb-remote-bad'),'vendor_bad_checksum','原值 85，复算 86')
    ft=sample('gb-remote-count')
    v=edge.post(TEST,dict(ft,widths=None,trial=True))
    assert v['needsWidths'] and v['blocked'] and [2,1,2,2] in v['candidates']
    assert not v['driver'] and not v['loopback']
    extra.append({'case':'manual_width_confirmation','candidates':v['candidates']})
    deny(dict(ft,widths=[2,1,2,4]),'unsupported_width','字节数')
    lev=sample('gb-level-rtu')
    for unit,value,verdict in [('m','754','unit'),('mm','75.4','mismatch')]:
        a=copy.deepcopy(lev)
        a['frames'][0]['refs']=[dict(unit=unit,value=value)]
        r=edge.post(TEST,dict(a,trial=True))
        assert r['blocked'] and not r['driver'] and not r['loopback'] and not r['collection']
        assert r['rows'][0]['fields'][0]['verdict']==verdict
        extra.append({'case':'wrong_'+verdict,'result':verdict})
    temp=copy.deepcopy(lev['frames'][0])
    temp.pop('refs')
    t=edge.post(TEST,dict(lev,frames=[temp]))
    assert not t['matched'] and t['unchecked']==1 and not t['collection'] and t['driver']
    extra.append({'case':'no_reference_draft_only','result':'unchecked'})
    deny(dict(lev,frames=[lev['frames'][0],dict(temp,fields=[],holdout=True)]),'repeated_reading','重复')
    deny(dict(lev,frames=[dict(temp,request='010600010003980B')]),'no_write')
    aq=bytearray.fromhex('010600010003')
    deny(dict(lev,frames=[dict(temp,request=(aq+crc(aq).to_bytes(2,'little')).hex())]),'valid_crc_write','只读')
    req=sample('gb-pump-tcp')
    changed=copy.deepcopy(req['frames'][0])
    changed['raw']=changed['raw'][:-4]+'0402'
    check=edge.post(TEST,dict(req,frames=[changed],trial=True))
    assert check['blocked'] and check['mismatch']==1 and not check['driver']
    extra.append({'case':'tcp_valid_payload_wrong_value','result':'mismatch'})
    with_other_id=copy.deepcopy(req['frames'][0])
    with_other_id['raw']='9999'+with_other_id['raw'][4:]
    deny(dict(req,frames=[with_other_id]),'different_transaction','事务号')
    x=copy.deepcopy(req['frames'][0])
    x['raw']=x['raw'][:-2]+'FF'
    deny(dict(req,frames=[x]),'nonzero_padding','高位')
    w=sample('gb-meter-fixed')
    for offset,bit,note in [(7,1,'new_meter'),(13,1,'unit_changed'),(12,4,'status'),(15,7,'invalid_bcd')]:
        item=copy.deepcopy(w)
        b=bytearray.fromhex(item['frames'][1]['raw'])
        b[offset]^=bit;b[-2]=sum(b[4:-2])&255
        item['frames'][1]['raw']=b.hex()
        deny(item,note)
    return extra

def raw_examples(edge,sources):
    result=[]
    for name,want in [('jy-reads',['754 mm','751 mm','30.0 ℃']),
                      ('cm-native',['13.0 mm,4.0 mm,0.550 m,12.68 V'])]:
        data=(sources/(name+'.txt')).read_bytes()
        item=upload(edge,data)
        v=edge.post(TEST,dict(item,trial=True))
        assert v['matched'] and v['loopback']
        assert readings(v['rows'])==want,(name,readings(v['rows']))
        result.append(dict(name=name,extracted=want,source_sha256=sha(data)))
    return result

def make_lab(groups,project_id):
    cfg={'schema':'orangebee.edge/v2','project_id':project_id,'revision':1,'assets':[],'connections':[],'groups':[]}
    targets={}
    for i,(stem,gset) in enumerate(groups.items(),1):
        asset,source='M'+str(i),'S'+str(i)
        cfg['assets'].append(dict(id=asset,name=stem,model='示例'))
        proto='modbus-rtu' if stem.endswith('rtu') else 'modbus-tcp'
        cfg['connections'].append(dict(id=source,protocol=proto,endpoint='sample://'+source,route='sample'))
        for n,g in enumerate(copy.deepcopy(gset),1):
            gid=f'{asset}G{n}'
            expect=[]
            for p in g['points']:
                assert not p['origin']['reviewed']
                p['origin']['reviewed']=True
                p['origin']['document']=stem+'.txt'
                expect.append(p['origin']['example']['expected'])
            targets[gid]=expect
            cfg['groups'].append(dict(g,id=gid,asset_id=asset,connection_id=source,period_ms=1000))
    return cfg,targets

def acquisition(exe,root,groups):
    # Only deploy into a NEW demo process. Never touch a running instance.
    edge=Edge(exe,root,free_port(),OB_LOCAL_ONLY='1',OB_LAB_SLOT='ephemeral')
    try:
        start=edge.start(['--lab',str(root/'simulation')])
        assert start['demo']
        if start['running']:edge.select('stop')
        cfg,want=make_lab(groups,start['project_id'])
        cfg['revision']=start['revision']+1
        assert len(want)==8 and sum(len(v) for v in want.values())==21
        bad=copy.deepcopy(cfg)
        bad['groups'][0]['points'][0]['origin']['reviewed']=False
        response=edge.post('/project/preview',{'config':bad},negative=True)
        assert response['error']
        state=edge.deploy(cfg)
        assert not state['running'] and len(state['rows'])==len(want)
        assert all(r['group_id'] in want for r in state['rows'])
        edge.select('start')
        observed={}
        for i,entry in enumerate(state['rows']):
            row=edge.wait(i,lambda r:r['latest'] and all(x=='good' for x in r['latest']['quality']))
            key=row['group_id']
            found=row['latest']['values']
            assert len(found)==len(want[key])
            assert all(math.isclose(x,y,rel_tol=1e-12,abs_tol=0.) for x,y in zip(found,want[key])),(key,found)
            observed[key]=dict(values=found,quality=row['latest']['quality'])
        edge.select('stop')
        until(lambda:not edge.post('/edge')['running'])
        edge.close()
        print('PASS local demo collector',len(observed),'groups',flush=True)
        return dict(expected=want,observed=observed,unreviewed_rejected=True,stopped=True)
    finally:
        edge.close(crash=True)
        edge.log.close()


def modbus_spec(edge,out):
    """Modbus Organization, application protocol v1.1b3 sections 6.1..6.4.
    Only the PDUs are from the tables. MBAP, transaction numbers, unit 255
    and explicit ordering are local to this test.
    """
    vectors=[
      ('0100130013','0103CD6B05',19,[int(v) for v in '1011001111010110101']),
      ('0200C40016','0203ACDB35',196,[int(v) for v in '0011010111011011101011']),
      ('03006B0003','0306022B00000064',107,[555,0,100]),
      ('0400080001','0402000A',8,[10])
    ]
    def tcp(tx,pdu):
        b=bytes.fromhex(pdu)
        return (tx.to_bytes(2,'big')+bytes(2)+(len(b)+1).to_bytes(2,'big')+b'\xff'+b).hex(' ').upper()
    lines=['协议：GB/T 19582.3-2008','来源：https://www.modbus.org/file/secure/modbusprotocolspecification.pdf#page=12',
        '说明：功能 01–04 的应用数据来自 Modbus 规范，TCP 头和站号由本机补充。只复核位序和原码。']
    for i,(q,r,start,expected) in enumerate(vectors):
        lines.extend(['请求：'+tcp(i+1,q),'响应：'+tcp(i+1,r),'参照：'+','.join(map(str,expected))])
    data=('\n'.join(lines)+'\n').encode()
    item=upload(edge,data)
    result=edge.post(TEST,dict(item,trial=True))
    assert result['matched'] and result['loopback'] and not result['collection'] and result['total']==45
    assert result['station']==255
    folder=out/'spec-tcp'
    folder.mkdir(exist_ok=True)
    (folder/'spec-tcp.txt').write_bytes(data)
    source=folder/'spec_tcp.rs'
    source.write_bytes(result['driver'].encode())
    cli=compile_standalone(source,folder)
    for i,((q,r,start,expected),row) in enumerate(zip(vectors,result['rows'])):
        assert row['function']==i+1 and row['start']==start
        assert [f['address'] for f in row['fields']]==list(range(start,start+len(expected)))
        assert [int(f['value']) for f in row['fields']]==expected
        frame=dict(request=tcp(65535-i,q),raw=tcp(65535-i,r))
        found=call(cli,frame)
        assert [int(t.split()[0]) for t in found.split(',')]==expected
        call(cli,dict(frame,request=tcp(1,q)),False)
    print('PASS four official PDUs over synthetic MBAP, 45 values and four transaction checks',flush=True)
    return dict(total=result['total'],functions=[row['function'] for row in result['rows']],synthetic_mbap=True,
                changed_transactions=4,rejected_mismatches=4,driver_sha256=sha(source.read_bytes()))

def main():
    args=argparse.ArgumentParser()
    args.add_argument('exe',type=Path)
    args.add_argument('output',type=Path)
    args.add_argument('sources',type=Path,nargs='?')
    opts=args.parse_args()
    exe=opts.exe.resolve()
    out=opts.output.resolve()
    out.mkdir(parents=True,exist_ok=True)
    groups={}
    results={'build_sha256':sha(exe.read_bytes()),'runs':[]}
    with tempfile.TemporaryDirectory(dir=out) as d:
        edge=Edge(exe,d,free_port(),OB_LOCAL_ONLY='1')
        try:
            before=edge.start()
            assert before['mode']=='site' and not before['running'] and not before['rows']
            for stem in EXPECT:
                record,project=review(edge,out,stem)
                results['runs'].append(record)
                if project:groups[stem]=project
            results['extra']=checks(edge)
            results['modbus_spec']=modbus_spec(edge,out)
            if opts.sources:results['public']=raw_examples(edge,opts.sources)
            after=edge.post('/edge')
            assert before['digest']==after['digest'] and not after['running'] and not after['rows']
            results['blank_site_unchanged']=True
            edge.close()
        finally:
            edge.close(crash=True)
            edge.log.close()
    with tempfile.TemporaryDirectory(dir=out) as d:
        results['collector']=acquisition(exe,Path(d),groups)
    (out/'result.json').write_text(json.dumps(results,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print('PASS',len(results['runs']),'standalone decoders,',len(results['extra']),'gates, isolated site unchanged')

if __name__=='__main__':
    main()
