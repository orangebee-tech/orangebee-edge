"""HTTPS gateway and PI TLS tests. Only generated local credentials and a disposable CA are used."""
from check_site import Edge,HOST
from check_pi import sample
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from cryptography import x509
from cryptography.x509.oid import NameOID,ExtendedKeyUsageOID
from cryptography.hazmat.primitives import hashes,serialization as fmt
from cryptography.hazmat.primitives.asymmetric import rsa
import threading,time,tempfile,datetime as dt,sys,json,ssl,hashlib,secrets,base64,copy

NAME="historian.example.invalid"
def fixtures(root):
    now=dt.datetime.now(dt.timezone.utc)
    def common(cn):return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,cn)])
    def create(name,issuer,public,sign,root_ca):
        cert=x509.CertificateBuilder().subject_name(common(name)).issuer_name(common(issuer)).public_key(public.public_key()).serial_number(x509.random_serial_number())
        cert=cert.not_valid_before(now-dt.timedelta(days=1)).not_valid_after(now+dt.timedelta(days=7))
        cert=cert.add_extension(x509.BasicConstraints(ca=root_ca,path_length=None),True)
        cert=cert.add_extension(x509.SubjectKeyIdentifier.from_public_key(public.public_key()),False)
        cert=cert.add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(sign.public_key()),False)
        if not root_ca:
            cert=cert.add_extension(x509.SubjectAlternativeName([x509.DNSName(name)]),False)
            cert=cert.add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]),False)
        return cert.sign(sign,hashes.SHA256())
    issuer=rsa.generate_private_key(65537,2048)
    child=rsa.generate_private_key(65537,2048)
    ca=create("OrangeBee Fixture","OrangeBee Fixture",issuer,issuer,True)
    server=create(NAME,"OrangeBee Fixture",child,issuer,False)
    der=ca.public_bytes(fmt.Encoding.DER)
    digest=hashlib.sha256(der).hexdigest()
    (root/(digest+".der")).write_bytes(der)
    (root/"test.crt").write_bytes(server.public_bytes(fmt.Encoding.PEM))
    (root/"server.pem").write_bytes(child.private_bytes(fmt.Encoding.PEM,fmt.PrivateFormat.PKCS8,fmt.NoEncryption()))
    tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(root/"test.crt",root/"server.pem")
    return tls,digest
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        s=self.server
        s.calls+=1
        if self.headers.get("Authorization")!=s.auth or self.headers.get("Host")!=f"{NAME}:{s.server_address[1]}":
            s.rejections+=1;self.send_error(403);return
        stamp=int(time.time()*1000)
        if self.path=="/history/streams/Tag_1/value":v=sample(9.5,stamp)
        elif self.path=="/machine/values":v={"air":9.5,"source_ms":stamp}
        else:self.send_error(404);return
        data=json.dumps(v).encode()
        self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)))
        self.end_headers();self.wfile.write(data)
def run(exe):
    results={"sha256":hashlib.sha256(Path(exe).read_bytes()).hexdigest(),"checks":[]}
    def ok(s):print("PASS",s,flush=True);results["checks"].append(s)
    with tempfile.TemporaryDirectory(prefix="tls-")as tmp,ThreadingHTTPServer((HOST,0),Handler)as server:
        root=Path(tmp)
        context,ca=fixtures(root)
        server.socket=context.wrap_socket(server.socket,server_side=True)
        pw=secrets.token_hex(18);user="reader"
        server.auth="Basic "+base64.b64encode((user+":"+pw).encode()).decode()
        server.calls=server.rejections=0
        threading.Thread(target=server.serve_forever,daemon=True).start()
        addr=f"{HOST}:{server.server_address[1]}"
        def source(name,proto,path):
            return {"id":name,"endpoint":addr,"protocol":proto,"path":path,"security":"tls","tls_name":NAME,"ca_sha256":ca,"credentials":"BENCH","max_reads_per_sec":3}
        cfg={"schema":"orangebee.edge/v2","project_id":"secure-source","revision":1,"assets":[{"name":"试验站","id":"station"}],
            "connections":[source("gateway","https-json","/machine/values"),source("existing","pi-web-api","/history")],
            "groups":[{"id":"test"+str(i),"connection_id":key,"asset_id":"station","period_ms":1000,"max_age_ms":5000,
                "points":[{"id":"T"+str(i),"type":"number","unit":"kPa","name":name,"key":field}]} for i,(key,field,name)in enumerate([("gateway","/air","压力"),("existing","Tag_1","压力快照")])]}
        edge=Edge(exe,tmp,17476,OB_AUTH_BENCH_USER=user,OB_AUTH_BENCH_PASSWORD=pw,OB_WEB_CA_DIR=tmp)
        try:
            edge.start()
            for field,value in [("tls_name","host.invalid/foo"),("ca_sha256","abc"),("security","None")]:
                bad=copy.deepcopy(cfg);bad["connections"][0][field]=value
                edge.post("/project/preview",{"config":bad},negative=True)
            ok("malformed TLS names, invalid CA fingerprints and plaintext rejected before deployment")
            a=copy.deepcopy(cfg)
            a["connections"][0]["tls_name"]="other.example.invalid"
            a["connections"][1]["ca_sha256"]="a"*64
            (root/("a"*64+".der")).write_bytes(b"not a CA")
            edge.deploy(a);edge.select("start")
            wrong=edge.wait(0,lambda r:r["state"]=="offline")
            denied=edge.wait(1,lambda r:r["state"]=="offline")
            assert not server.calls and "指纹" in denied["error"],(server.calls,wrong["error"],denied["error"])
            ok("mismatched hostname and wrong CA file refused before HTTP credentials reach fixture")
            edge.select("stop")
            cfg["revision"]=2;edge.deploy(cfg)
            edge.select("start")
            for i in range(2):edge.wait(i,lambda r:r["ok"]==1 and r["latest"]["values"]==[9.5],9)
            assert server.calls>=2 and not server.rejections
            ok("private CA plus approved TLS name with fixed loopback address, authenticated gateway and PI GET")
            for route in ["/project/log","/project/current","/catalog","/plant","/edge"]:
                body=json.dumps(edge.post(route,{"channel":0}))
                assert pw not in body and server.auth not in body
            ok("no credential material returned in project, status or audit")
            results["requests"]=server.calls
        finally:
            edge.close();edge.log.close();server.shutdown()
    return results
if __name__=="__main__":Path(sys.argv[2]).write_text(json.dumps(run(sys.argv[1]),indent=2),"utf-8")
