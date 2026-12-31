"""Isolated OrangeBee field verification lab, all listeners restricted to loopback.
Requires the Python packages pinned in requirements.txt. No field device is used.
"""
import asyncio, datetime, json, logging, struct, threading, socketserver, time, socket, sys
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from types import SimpleNamespace
HOST="127.0.0.1"
def ms(): return time.time_ns()//1_000_000
def exact(s,n):
    b=b""
    while len(b)<n:
        v=s.recv(n-len(b))
        if not v: raise EOFError
        b+=v
    return b
class Modbus(socketserver.BaseRequestHandler):
    def handle(self):
        lab=self.server.lab
        self.request.setsockopt(socket.IPPROTO_TCP,socket.TCP_NODELAY,1)
        lab.sessions+=1
        try:
            while True:
                tx,proto,n,station,func,start,count=struct.unpack(">HHHBBHH",exact(self.request,12))
                if not (proto==0 and n==6 and func in [1,2,3,4] and count<=125):
                    lab.violations+=1
                    return
                if lab.disconnected:return
                if lab.delay:time.sleep(lab.delay)
                key=(station,func,start,count)
                lab.reads[key]=lab.reads.get(key,0)+1
                if len(lab.timeline)<25000:lab.timeline.append((time.monotonic(),key))
                if lab.bad_segment and start==200:
                    body=bytes([station,func|128,2])
                else:
                    if func<3:
                        payload=bytes([1 if lab.pulse else 0])+bytes((count+7)//8-1)
                    else:
                        def reg(i):
                            if i==0:return 301
                            if i==1:return lab.counter
                            if i==2:return int(lab.pulse)
                            if i==200:return 1234 if not lab.bad_range else 60000
                            if i==400:return 987
                            return (i+station)%65536
                        payload=b"".join(struct.pack(">H",reg(i)) for i in range(start,start+count))
                    body=bytes([station,func,len(payload)])+payload
                self.request.sendall(struct.pack(">HHH",tx,0,len(body))+body)
        except (EOFError,OSError):
            pass
class TCP(socketserver.ThreadingTCPServer):
    allow_reuse_address=False
    daemon_threads=True
class HTTP(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_GET(self):
        if self.path!="/data":self.send_error(404);return
        lab=self.server.lab
        payload=json.dumps({"source_ms":ms()+lab.http_offset,"pressure":7.15,"ready":{"value":True,"quality":"uncertain" if lab.http_bad else "good"}}).encode()
        self.send_response(200)
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
def varint(n):
    out=b""
    while n>127:
        out+=bytes([(n&127)|128]);n>>=7
    return out+bytes([n])
def sp_payload(birth,seq):
    # Independent Protobuf fixture for a temperature by alias. See Eclipse Tahu.
    m=(b"\x0a\x04temp" if birth else b"")+b"\x10\x03\x18"+varint(ms())
    if birth:m+=b"\x20\x0a"
    m+=b"\x69"+struct.pack("<d",31.25 if birth else 31.5)
    return b"\x08"+varint(ms())+b"\x12"+varint(len(m))+m+b"\x18"+varint(seq)
class Lab:
    def __init__(self):
        self.sessions=0;self.violations=0;self.reads={};self.timeline=[]
        self.disconnected=False;self.delay=0.;self.bad_segment=False;self.bad_range=False;self.counter=100;self.pulse=False
        self.http_offset=0;self.http_bad=False;self.ua_bad=False;self.ua_disconnect=False;self.stop_messages=False;self.ua_offset=0;self.death=False
        self.done=threading.Event();self.ready=threading.Event();self.error=None;self.servers=[]
        self.ports={"mb":15020,"http":18092,"mq":11884,"ua":14842,"s7":11102}
    def start(self,all_drivers=True):
        for srv,handler,key in [(TCP,Modbus,"mb"),(ThreadingHTTPServer,HTTP,"http")]:
            server=srv((HOST,self.ports[key]),handler)
            server.lab=self;self.servers.append(server)
            threading.Thread(target=server.serve_forever,daemon=True).start()
        if all_drivers:
            def thread():
                try:asyncio.run(self.brokers())
                except BaseException as e:
                    self.error=e;self.ready.set()
            self.thread=threading.Thread(target=thread,daemon=True)
            self.thread.start()
            if not self.ready.wait(40):raise TimeoutError("lab")
            if self.error:raise self.error
    def stop(self):
        self.done.set()
        for s in self.servers:s.shutdown();s.server_close()
        if hasattr(self,"thread"):self.thread.join(timeout=8)
    async def brokers(self):
        from asyncua import Server,ua
        from amqtt.broker import Broker
        from snap7.server import Server as S7Server
        from snap7.type import SrvArea
        import paho.mqtt.client as mqtt
        logging.basicConfig(level=logging.ERROR)
        broker=Broker({"listeners":{"default":{"type":"tcp","bind":f"{HOST}:{self.ports['mq']}"}},"plugins":{"amqtt.plugins.authentication.AnonymousAuthPlugin":{"allow_anonymous":True}}})
        await broker.start()
        client=mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,client_id="orangebee-lab")
        client.connect(HOST,self.ports["mq"],20)
        client.loop_start()
        s7=S7Server()
        db=bytearray(128)
        struct.pack_into(">Hf",db,0,800,12.75)
        s7.register_area(SrvArea.DB,1,db,read_only=True)
        s7.start_to(HOST,self.ports["s7"])
        server=Server()
        await server.init()
        policies=[ua.SecurityPolicyType.NoSecurity]
        if getattr(self,"cert_dir",None):
            from asyncua.crypto.cert_gen import generate_private_key,generate_self_signed_app_certificate,dump_private_key_as_pem
            from cryptography.x509.oid import ExtendedKeyUsageOID as Use
            from cryptography.hazmat.primitives.serialization import Encoding
            import ipaddress
            from cryptography import x509
            folder=self.cert_dir/"robot"
            (folder/"own").mkdir(parents=True)
            (folder/"private").mkdir()
            def issue(name,uri,usage):
                key=generate_private_key()
                sans=[x509.UniformResourceIdentifier(uri),x509.DNSName("localhost"),x509.IPAddress(ipaddress.ip_address(HOST))]
                cert=generate_self_signed_app_certificate(key,name,{},sans,[usage],days=1)
                return cert.public_bytes(Encoding.DER),dump_private_key_as_pem(key)
            cert,key=issue("OrangeBee Edge","urn:orangebee:edge",Use.CLIENT_AUTH)
            (folder/"own"/"cert.der").write_bytes(cert)
            (folder/"private"/"private.pem").write_bytes(key)
            self.server_cert,key=issue("Independent UA Simulator",server.get_application_uri(),Use.SERVER_AUTH)
            await server.load_certificate(self.server_cert,format="der")
            await server.load_private_key(key,format="pem")
            policies.append(ua.SecurityPolicyType.Basic256Sha256_SignAndEncrypt)
        server.set_security_policy(policies)
        server.set_endpoint(f"opc.tcp://{HOST}:{self.ports['ua']}/ua/")
        ns=await server.register_namespace("urn:orangebee:lab")
        assert ns==2,ns
        line=await server.nodes.objects.add_object(ua.NodeId("Line",ns),"Assembly")
        speed=await line.add_variable(ua.NodeId("Line.Speed",ns),"Speed",42.5)
        ok=await line.add_variable(ua.NodeId("Line.Auto",ns),"Automatic",True)
        async with server:
            self.ready.set()
            i=0
            while not self.done.is_set():
                if self.ua_disconnect:
                    for conn in list(server.bserver.clients):
                        conn.transport.close()
                t=datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(milliseconds=self.ua_offset)
                status=ua.StatusCode(ua.StatusCodes.BadSensorFailure if self.ua_bad else ua.StatusCodes.Good)
                await speed.write_value(ua.DataValue(ua.Variant(42.5,ua.VariantType.Double),status,t,t))
                await ok.write_value(ua.DataValue(ua.Variant(True,ua.VariantType.Boolean),ua.StatusCode(),t,t))
                if not self.stop_messages:
                    client.publish("plant/press/reading",json.dumps({"source_ms":ms(),"force":183.5}))
                    birth=i%6==0
                    kind="DDEATH" if self.death else "DBIRTH" if birth else "DDATA"
                    client.publish(f"spBv1.0/Shop/{kind}/Edge/Press",sp_payload(birth,i%256))
                i+=1
                await asyncio.sleep(.12)
        client.disconnect();client.loop_stop()
        s7.stop()
        await broker.shutdown()
def example():
    def tag(identifier,kind,unit,**kwargs):
        return {"id":identifier,"name":identifier,"unit":unit,"type":kind,**kwargs}
    assets=[{"id":i,"name":v,"site":"本机验证","line":"装配一线"} for i,v in zip(["press","robot","oven","meter"],["冲压机 01","装配机械臂","烘箱 01","空压站"])]
    sources=[{"id":key,"protocol":proto,"endpoint":f"{HOST}:{port}",**params} for key,proto,port,params in [
        ("bus","modbus-tcp",15020,{}),("robot","opc-ua",14842,{"path":"/ua/","security":"None"}),
        ("oven","s7",11102,{"rack":0,"slot":1}),("air","http-json",18092,{"path":"/data"}),
        ("iot","mqtt-json",11884,{"topic":"plant/press/reading","security":"None"}),
        ("sp","sparkplug-b",11884,{"topic":"spBv1.0/Shop/DDATA/Edge/Press","security":"None"})]]
    def group(gid,name,asset,src,period,points,**opts):
        return {"id":gid,"name":name,"asset_id":asset,"connection_id":src,"period_ms":period,"points":points,**opts}
    groups=[
        group("fast","节拍与计数","press","bus",100,[tag("stroke","u16","次/分",offset=0),tag("count","u16","件",offset=1,semantic="counter"),tag("limit","bool","开关",offset=2,semantic="state"),tag("oil","u16","MPa",offset=200,scale=.01,max=100)],station=1,function=3),
        group("slow","模具温度","press","bus",500,[tag("tool","u16","°C",offset=400,scale=.1)],station=1,function=4),
        group("ua","伺服","robot","robot",250,[tag("speed","number","mm/s",key="ns=2;s=Line.Speed"),tag("auto","bool","开关",key="ns=2;s=Line.Auto")]),
        group("s7","温控","oven","oven",500,[tag("temp","u16","°C",offset=0,scale=.1),tag("flow","f32","L/min",offset=2,order="ABCD")],db=1),
        group("air","管路","meter","air",500,[tag("bar","number","bar",key="/pressure"),tag("ready","bool","状态",key="/ready")],max_age_ms=5000),
        group("mq","压力","press","iot",250,[tag("force","number","kN",key="/force")]),
        group("sp","油温","press","sp",250,[tag("temp","number","°C",key="temp")])]
    return {"schema":"orangebee.edge/v2","project_id":"assembly-lab","revision":1,"assets":assets,"connections":sources,"groups":groups}
if __name__=="__main__":
    lab=Lab()
    try:
        lab.start()
        print("OrangeBee independent lab, loopback only",lab.ports,flush=True)
        while not lab.done.wait(1):
            if lab.error:raise lab.error
            lab.counter=(lab.counter+1)%65536
    except KeyboardInterrupt:pass
    finally:lab.stop()
