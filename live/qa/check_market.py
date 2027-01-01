"""Local acceptance of the packaged protocol market. No live devices or credentials.

python live/qa/check_market.py /path/to/OrangeBee.exe evidence.json
"""
from collections import Counter
from hashlib import sha256
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request
import argparse
import gzip
import json
import secrets
import socket
import subprocess
import tempfile

from check_site import Edge, opener

LIVE = Path(__file__).resolve().parents[1]
READ = '/project/market-read'
EXPECTED = {
    'bcl': ('400.0 V', '-100.0 A', '恒流充电'),
    'bcs': ('4.00 V', '80 %', '30 min'),
    'vehicle': ('65.0 km/h', '12345.6 km', '-14.8 A', '80 %'),
    'keepalive': ('Keepalive', 'OK · 报文自报正常'),
    'fire': ('42', '0x0001', '2027-01-01 10:04:05'),
    'dlt645': ('123456.78 kWh', '00010000'),
    'modbus': ('1234', '42'),
    'hart': ('25 °C', '0x20'),
    'ft12': ('15 B', '9 B', '08H', '19H'),
    'ua_ack': ('65536 B', '32768 B', '1048576 B', '16 块'),
    'ethercat': ('FPRD', '0x0001 / 0x0130', '2 B', '1'),
    'bacnet': ('42', '480 B', '不分段'),
}
def sha(data):
    return sha256(data).hexdigest()

def port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]

def defaults():
    js = """
      const m=require('./market-model.js'), d=require('./market-data.json'), a=m.index(d);
      const readers=a.flatMap(r=>(r.cap?.trials||[]).map(kind=>({kind,code:r.code,sample:m.trials[kind].sample})));
      console.log(JSON.stringify({readers,usable:a.filter(r=>r.cap).map(r=>r.code)}))
    """
    return json.loads(subprocess.check_output(['node','-e',js],cwd=LIVE))

def inspect(edge, report, db):
    with opener.open(edge.base+'/market-index.json',timeout=6) as res:
        data=res.read()
        assert res.headers.get_content_type()=='application/json'
        assert res.headers['Content-Encoding']=='gzip'
        assert res.headers['Cross-Origin-Resource-Policy']=='same-origin'
        assert res.headers['X-Content-Type-Options']=='nosniff'
        assert res.headers['Cache-Control']=='no-store'
        assert json.loads(gzip.decompress(data))==db
        report['index_gzip_bytes']=len(data)
    with opener.open(edge.base+'/',timeout=6) as res:
        body=res.read().decode()
        assert 'id="market"' in body and '协议市场' in body and db['rows'][0]['id'] not in body
    try:
        with opener.open(Request(edge.base+READ,b'{}',{'Content-Type':'application/json'}),timeout=4):
            raise AssertionError('manual and origin headers required')
    except HTTPError as e:
        assert e.code==403
    report['unmarked_post_denied']=True

def run(exe):
    db=json.loads((LIVE/'market-data.json').read_bytes())
    spec=defaults()
    assert {r['kind'] for r in spec['readers']}==set(EXPECTED)
    assert len(spec['readers'])==len(EXPECTED)
    report=dict(executable_sha256=sha(exe.read_bytes()),snapshot=db['asOf'],entries=len(db['rows']),
                sources=dict(Counter(r['code'].split(' ')[0] for r in db['rows'])),
                states=dict(Counter(r['state'] for r in db['rows'])),usable=spec['usable'],
                decoded={},rejected=0,roles={})
    with tempfile.TemporaryDirectory(prefix='orangebee-market-') as temp:
        base=Path(temp)
        edge=Edge(exe,base,port(),OB_LOCAL_ONLY='1')
        try:
            first=edge.start()
            assert not first['project_id'] and first['rows']==[] and not first['running']
            inspect(edge,report,db)
            for item in spec['readers']:
                kind=item['kind']
                sample=item['sample']
                r=edge.post(READ,dict(kind=kind,sample=sample))
                assert r['standard']==item['code'],item['code']
                fields=[f[1] for f in r['fields']]
                assert all(v in fields for v in EXPECTED[kind]),(kind,fields)
                assert '34020000001320000001' not in str(r) and '12345678' not in str(r)
                report['decoded'][kind]=dict(standard=r['standard'],section=r['section'],values=fields)
                for bad in [sample[:-1],sample+'00','']:
                    edge.post(READ,dict(kind=kind,sample=bad),negative=True)
                    report['rejected']+=1
            def deny(body):
                edge.post(READ,body,negative=True)
                report['rejected']+=1
            for body in [
                {'kind':'bcl','sample':'A00FB80B01','endpoint':'127.0.0.1:1'},
                {'kind':'unknown','sample':'00'},
                {'kind':'fire','sample':'00'*4097},
                {'kind':'hart','sample':'06 80 01 07 00 00 20 41 C8 00 00 28'},
            ]:
                deny(body)
            samples={t['kind']:t['sample'] for t in spec['readers']}
            deny(dict(kind='ft12',sample=samples['ft12'].replace('19 16','18 16')))
            deny(dict(kind='ft12',sample=samples['ft12'].replace('09 09','09 08')))
            deny(dict(kind='ua_ack',sample=samples['ua_ack'].replace('1C 00','1D 00')))
            deny(dict(kind='ua_ack',sample=samples['ua_ack'].replace('41 43','48 45')))
            xml=next(t['sample'] for t in spec['readers'] if t['kind']=='keepalive')
            assert edge.post(READ,{'kind':'keepalive','sample':xml.replace('OK','ERROR')})['anomaly']
            for bad in ['<!DOCTYPE Notify>'+xml,xml.replace('OK','&amp;'),xml+xml]:
                deny(dict(kind='keepalive',sample=bad))
            last=edge.post('/edge')
            for key in ('digest','project_id','rows','running','points','assets','revision','session'):
                assert first[key]==last[key],key
            report['blank_site_unchanged']=True
            edge.close()
        finally:
            edge.close(crash=True)
            edge.log.close()
    with tempfile.TemporaryDirectory(prefix='orangebee-market-roles-') as temp:
        root=Path(temp)
        policy=root/'project'/'access.json'
        policy.parent.mkdir()
        keys={role:secrets.token_hex(32) for role in ['owner','engineer','viewer','operator']}
        policy.write_text(json.dumps({'schema':'orangebee.access/v1','project_id':'market-test','users':[
            {'id':role,'role':role,'assets':[],'token_sha256':sha(token.encode())}
            for role,token in keys.items()]}),encoding='utf-8')
        edge=Edge(exe,root,port(),OB_LOCAL_ONLY='1')
        try:
            assert edge.start(credentials=('owner',keys['owner']))['protected']
            xml=next(t['sample'] for t in spec['readers'] if t['kind']=='keepalive')
            for role,token in keys.items():
                edge.login(role,token)
                reject=role in ('viewer','operator')
                v=edge.post(READ,dict(kind='keepalive',sample=xml),negative=reject)
                if reject:
                    assert '无权' in v['error']
                else:
                    assert v['standard']=='GB/T 28181-2022'
                report['roles'][role]='denied' if reject else 'read'
            edge.login('owner',keys['owner'])
            edge.close()
            for file in (root/'project').rglob('*'):
                if file.is_file():
                    assert b'34020000001320000001' not in file.read_bytes(),file.name
            report['no_raw_id_in_site_files']=True
        finally:
            edge.close(crash=True)
            edge.log.close()
    return report

if __name__=='__main__':
    if not __debug__:
        raise SystemExit('Checks require assertions.')
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('exe',type=Path)
    p.add_argument('output',type=Path)
    args=p.parse_args()
    report=run(args.exe.resolve(strict=True))
    args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print('PASS',report['entries'],'index entries,',len(report['decoded']),'reader messages,',
          report['rejected'],'rejections, role boundaries and blank project unchanged')
