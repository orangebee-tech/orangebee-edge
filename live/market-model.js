// Build-time and runtime use the same immutable capability allow-list. No
// metadata title, alias, series match or file may enable a device operation.
const obMarketModel=(()=>{
 const trials={
   modbus:{label:'寄存器 PDU',hint:'两行十六进制，依次为读请求和响应。去掉站号、TCP 头和 CRC。',sample:'03 00 10 00 02\n03 04 04 D2 00 2A'},
   ft12:{label:'FT1.2 可变长帧',hint:'从 68H 到 16H 的单帧，含两个长度字节与校验和。支持 14–261 字节的 08H、28H 从站示例。',sample:'68 09 09 68 08 05 01 01 03 01 05 00 01 19 16'},
   ua_ack:{label:'服务端确认 ACKF',hint:'28 字节的 OPC UA TCP 确认报文，包含 8 字节头。只接受版本 0、收发缓冲区均至少 8192 字节的报文。',sample:'41 43 4B 46 1C 00 00 00 00 00 00 00 00 00 01 00 00 80 00 00 00 00 10 00 10 00 00 00'},
   hart:{label:'主变量应答',hint:'命令 1 正常应答，含异或校验。可省略前导 FF。',sample:'06 80 01 07 00 00 20 41 C8 00 00 29'},
   ethercat:{label:'单读数据报',hint:'从 EtherCAT 两字节帧头到工作计数器。去掉以太网头、填充和 FCS。',sample:'0E 10 04 2A 01 00 30 01 02 00 00 00 08 00 01 00'},
   bacnet:{label:'I-Am 设备声明',hint:'只粘贴 I-Am 的应用层数据，从 10 00 C4 开始。',sample:'10 00 C4 02 00 00 2A 22 01 E0 91 03 21 02'},
   bcl:{label:'充电需求 BCL',hint:'A 类 BCL 的 5 字节数据，或标识符 181056F4# 加数据。',sample:'181056F4#A00FB80B02'},
   bcs:{label:'电池状态 BCS',hint:'A 类 BCS 经重组的 9 字节数据，不含分包头。',sample:'A0 0F B8 0B 90 21 50 1E 00'},
   vehicle:{label:'整车数据',hint:'表 10 开头的 14 字节，从车辆状态到 SOC。请先去掉标识码和其他字段。',sample:'01 03 01 02 8A 00 01 E2 40 0F A0 74 9C 50'},
   keepalive:{label:'设备心跳',hint:'仅需 Notify 的四个必选字段。粘贴前请脱敏，去掉 SIP 头和扩展节点。',sample:'<Notify>\n  <CmdType>Keepalive</CmdType>\n  <SN>7</SN>\n  <DeviceID>34020000001320000001</DeviceID>\n  <Status>OK</Status>\n</Notify>'},
   fire:{label:'系统状态',hint:'完整十六进制帧，支持上传系统状态、空确认或空否认。',sample:'40 40 2A 00 01 01 05 04 0A 01 01 1B\n01 00 00 00 00 00 02 00 00 00 00 00\n0C 00 02 01 01 01 03 01 00 00 04 0A 01 01 1B 9F 23 23'},
   dlt645:{label:'电表总电能',hint:'91H 单帧读应答，支持当前组合、正向、反向有功总电能。',sample:'68 78 56 34 12 00 00 68 91 08 33 33 34 33 AB 89 67 45 2A 16'}
 };
 // Capability belongs to an exact edition, never to every part of a series.
 const usable={
   'GB/T 19582.3-2008':{title:'Modbus TCP',form:'modbus-tcp',examples:['gb-pump-tcp'],scope:'通过以太网读取线圈、离散输入或寄存器。可用泵站样例核对读数并生成工程。只读功能码 01–04。',tags:'泵站 采集柜 网口 风机 变频器 PLC 温控器 网关'},
   'GB/T 19582.2-2008':{title:'Modbus RTU',form:'modbus-rtu',examples:['gb-level-rtu','gb-contact-rtu','gb-transmitter-rtu'],scope:'使用串口读取寄存器和开关量。可核对请求与响应，并预览采集点表。仅 RTU，未含 ASCII 模式。',tags:'串口 串行 RS485 RS232 485 液位 水位 传感器 开关 变送器 压力 温度 PLC'},
   'GB/T 33863.8-2017':{title:'OPC UA 数据访问',form:'opc-ua',scope:'按节点配置周期批读或订阅快照。需提供服务端地址、节点 ID 和站点允许的安全配置。',tags:'PLC 数控 机床 SCADA 订阅 节点 上位机'},
   'GB/T 36243-2018':{title:'水表 · M-Bus',examples:['gb-meter-variable','gb-meter-fixed'],scope:'核对有线 M-Bus 单帧水表示值。支持 72H 可变记录和 73H 固定计数示例，暂不轮询现场水表。',tags:'智能水表 远传水表 有线水表 自来水 流量计 抄表 总线 MBUS M-Bus'},
   'SL/T 651-2014':{title:'水文遥测 · SL 651',examples:['sl651-level','sl651-m21f'],scope:'按二进制上报示例核对水位、雨量等要素。可生成离线解码器并回放，不向遥测站发送指令。',tags:'水文站 遥测终端 雨量计 水位计 水利 水文 雨量 水位 河道 遥测站 RTU M21F SL651'},
   'DL/T 634.5101-2022':{title:'电力远动 · 101',examples:['gb-remote-count','gb-remote-station','gb-remote-bad'],scope:'按示例核对 FT1.2 可变长帧和部分 101 信息对象。需确认地址宽度，不建立主站链路。',tags:'测控站 遥测 遥信 累计量 IEC60870-5-101 IEC101 FT1.2 串口'},
   'GB/T 29910.4-2013':{title:'HART · 仪表主变量',trials:['hart'],scope:'核对命令 1 的长、短地址应答、状态和主变量。仅解析正常应答，未启动现场轮询。',tags:'差压 压力 温度 液位 变送器 流量计 现场仪表 过程控制'},
   'GB/T 31230.4-2014':{title:'EtherCAT · 读数据报',trials:['ethercat'],scope:'检查单个 APRD、FPRD、BRD 或 LRD 数据报的长度、地址和工作计数器。未映射伺服过程数据。',tags:'运动控制 伺服 驱动器 从站 WKC 机器人'},
   'GB/T 28847.5-2021':{title:'BACnet · 楼宇设备',trials:['bacnet'],scope:'读取 I-Am 设备声明中的实例号、最大 APDU、分段能力和厂商编号。无需搜索现场网络。',tags:'DDC 暖通空调 中央空调 楼宇控制器 暖通 空调 新风 楼宇自控 楼控 建筑 I-Am'},
   'GB/T 27930-2023':{title:'直流充电机 · 车桩通信',trials:['bcl','bcs'],scope:'核对 A 类充电需求、接口电压电流、荷电状态和剩余时间。仅解析选定数据区。',tags:'直流充电桩 充电机 新能源汽车 充电桩 CAN BCL BCS SOC BMS 电池管理 电池电压 电流'},
   'GB/T 28181-2022':{title:'视频设备 · 心跳报送',trials:['keepalive'],scope:'核对设备心跳的 XML 必选字段、编码长度和报送状态。未接入 SIP 注册或视频流。',tags:'网络摄像机 网络摄像头 摄像机 摄像头 球机 枪机 安防 监控 NVR IPC SIP Keepalive 心跳'},
   'GB/T 32960.3-2025':{title:'新能源汽车 · 整车数据',trials:['vehicle'],scope:'核对整车数据前 14 字节的车速、累计里程、电压、电流、SOC 等字段。未核验整包或签名。',tags:'车联网 车辆 TBox 车载终端 电池 电量 电压 车速 里程 SOC'},
   'GB/T 26875.3-2011':{title:'城市消防 · 报警传输',trials:['fire'],scope:'核对系统状态上传和空应答的长度、时间及校验和。原样显示状态字，不判断火情或执行联动。',tags:'消防主机 火灾报警 报警器 传输装置'},
   'GB/T 18657.1-2002':{title:'电力远动 · FT1.2 帧检查',trials:['ft12'],scope:'检查可变长帧的双长度、控制字与校验和。无需填写站址宽度。读数回放请另选远动 101。',tags:'远动 测控站 FT1.2 帧格式 变电站 IEC60870-5-1'},
   'GB/T 33863.6-2017':{title:'OPC UA · 连接确认',trials:['ua_ack'],scope:'核对 OPC UA TCP 的 ACKF 报文，查看服务器声明的收发缓冲区和请求上限。不会发起连接。',tags:'UACP OPC UA TCP 握手 ACKF 确认 缓冲区 分块'},
   'GB/T 19582.1-2008':{title:'Modbus · 寄存器核对',trials:['modbus'],scope:'对比 03 或 04 读请求及响应。逐地址显示寄存器原码，工程换算需另核对厂家点表。',tags:'寄存器 PLC PDU 03 04'},
   'DL/T 645-2007':{title:'电能表 · DL/T 645',trials:['dlt645'],scope:'核对当前有功总电能单帧读应答的校验和、数据标识和 BCD 示值。暂不下发抄表命令。',tags:'智能电表 智能电能表 电表 电量 电能表 抄表 总电能 485 DL645 计量'}
 };
 const tags={
   15969:'PLC 可编程控制器',20965:'HBES KNX 楼控 智能照明',30104:'DALI 调光器 灯具 灯控 数字照明',
   28029:'TCN 列车通信 轨道交通',26831:'抄表 集中器 计量表',38002:'Sercos 伺服 数控',
   19897:'自动抄表 电表',19882:'自动抄表 集中器',30966:'风电场 风机 IEC61400-25',37548:'变电站 物联网',
   26796:'EPA 工业以太网',25931:'PTP 精确时钟 对时',42691:'LIN 车载总线',34923:'路灯 灯控器',
   33899:'工业仪表 传感器',33900:'工业仪表 传感器',33901:'工业仪表 传感器',33904:'工业仪表 传感器',
   35381:'农机 ISOBUS',48336:'星闪 NearLink',38637:'物联网 传感器',26865:'PMU 同步相量',
   41771:'FDI 现场设备集成',18858:'CDI 控制器 开关设备',28787:'公交 调度终端',29825:'机器人 总线',
   19582:'Modbus 工业 PLC',33863:'OPC UA OPCUA 统一架构 工业网关',
   28847:'BACnet 楼宇自控 楼控 暖通 空调',34428:'高速公路 车辆检测器 可变情报板',
   17215:'电能表 电力计量 电表',36243:'水表 M-Bus MBUS',19705:'水文 水利 水位 监测',
   27994:'水利 水文 水位 雨量',30954:'水利 水文 水位 雨量',27930:'充电桩 新能源车 车桩 BMS',
   32960:'车联网 新能源车 车载终端',28181:'国标视频 摄像头 摄像机 安防 监控 NVR IPC',
   26875:'消防主机 火灾报警 传输装置',20999:'红绿灯 交通信号灯 信号机',43229:'交通信号灯 红绿灯 信号机',
   18657:'电力远动 IEC60870-5',18700:'电力远动 站间通信 TASE',42151:'IEC61850 变电站',
   16720:'MMS 制造报文',26790:'WIA-PA WIA-FA 工业无线',20540:'PROFIBUS PLC',25105:'PROFINET PLC',
   19760:'CC-Link PLC',33537:'CC-Link IE PLC',31230:'EtherCAT 伺服 运动控制',29910:'HART 现场仪表',
   29001:'NCUC-Bus CNC 数控机床',39561:'数控机床 CNC',47014:'EtherNet/IP 工业网络',
   20851:'ETC 不停车收费 车载单元',47504:'CAN 商用车',38775:'无线充电 充电桩',41588:'CAN 总线',
   43258:'DOIP 车辆诊断',39851:'DoCAN 车辆诊断',29618:'FDT 现场设备'
 };
 const extra={
   'GB/T 15969.9-2021':'IO-Link IOLink SDCI 传感器 执行器',
   'GB/T 26831.4-2017':'无线抄表 无线抄读 仪表',
   'GB/T 28029.11-2020':'CANopen 列车 CCN',
   'GB/T 18858.3-2012':'DeviceNet 设备网',
   'GB/T 18657.1-2002':'FT1.2 IEC101 远动101',
   'DL/T 634.5104-2009':'IEC60870-5-104 IEC104 电力远动 TCP',
   'CJ/T 188-2018':'水表 燃气表 热量表 抄表 CJ188',
   'JT/T 808-2019':'车载终端 北斗 GPS JT808',
   'JT/T 809-2019':'定位平台 北斗 GPS JT809',
   'HJ 212-2025':'环保 环境监测 数采仪 废水 废气 排污 HJ212'
 };
 const related={
   'GB/T 19582.1-2008':['GB/T 19582.3-2008','GB/T 19582.2-2008'],
   'GB/T 33863.6-2017':['GB/T 33863.8-2017'],
   'GB/T 33863.8-2017':['GB/T 33863.6-2017'],
   'GB/T 18657.1-2002':['DL/T 634.5101-2022'],
   'DL/T 634.5101-2022':['GB/T 18657.1-2002'],
   'GB/T 19705-2017':['SL/T 651-2014'],
   'GB/T 27994-2011':['SL/T 651-2014'],
   'GB/T 30954-2014':['SL/T 651-2014']
 };
 const states=['现行','即将实施','暂不实施','废止'];
 const prefixes={GB:'强制性国家标准','GB/T':'推荐性国家标准','GB/Z':'国家标准化指导性技术文件',HJ:'国家生态环境标准'};
 const types={'':'全部来源',national:'国家标准 GB / GB/T',GB:'强制性 GB','GB/T':'推荐性 GB/T','GB/Z':'指导性文件 GB/Z',industry:'行业标准',HJ:'生态环境标准 HJ'};
 const levels={'':'全部能力',use:'可试用',form:'可配置接入',replay:'可回放样例',decode:'可核对报文',reference:'仅资料'};
 const date=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().startsWith(s);
 function check(data){
   const ids=new Set(),codes=new Map();
   if(data?.schema!==1||!date(data.asOf)||!Array.isArray(data.topics)||new Set(data.topics).size!==data.topics.length||!Array.isArray(data.rows))throw Error('本机协议目录格式不兼容');
   for(const r of data.rows){
     if(!/^(?:GB(?:\/[TZ])?|(?:SL|DL|CJ|JT)\/T|HJ) \d+(?:\.\d+)*-\d{4}$/.test(r.code)||
        !(r.code==='HJ 212-2025'?r.id==='HJ212-2025':/^[\dA-F]{32}$/.test(r.id))||
        typeof r.name!=='string'||!r.name.trim()||/[\u0000-\u001F<>]/.test(r.name)||
        !date(r.issue)||(r.active!==''&&!date(r.active))||!data.topics.includes(r.topic)||
        !states.includes(r.state)||!['协议与接口','配套资料'].includes(r.group)||
        codes.has(r.code)||ids.has(r.id))throw Error('目录记录无效或重复 '+r.code);
     ids.add(r.id);codes.set(r.code,r)
   }
   for(const [key,def] of Object.entries(usable)){
     if(codes.get(key)?.state!=='现行'||!(def.form||def.examples?.length||def.trials?.length)||def.trials?.some(k=>!Object.hasOwn(trials,k)))throw Error('请复核协议能力和版本 '+key)
   }
   return data
 }
 const url=r=>r.code==='HJ 212-2025'?'https://www.mee.gov.cn/ywgz/fgbz/bz/bzwb/jcffbz/202507/t20250711_1123257.shtml':
   'https://std.samr.gov.cn/'+(r.code.startsWith('GB')?'gb/search/gbDetailed':'hb/search/stdHBDetailedCNF')+'?id='+encodeURIComponent(r.id);
 const norm=s=>String(s).normalize('NFKC').toLowerCase().replace(/[\s./、·—–−_‐‑-]/g,'');
 function index(data){
   const order=Object.keys(usable);
   const priority='19582 33863 18657 19705 42151 27994 25105 20540 31230 29910 47014 19760 33537 43229 20999 39561 29001 47504 27960 17215 18858 26790 20851'.split(' ');
   return check(data).rows.map(r=>{
     const [prefix,num]=r.code.split(' '),part=num.split('-')[0],family=part.split('.')[0];
     const cap=usable[r.code]||null,level=cap?.form?'form':cap?.examples?'replay':cap?.trials?'decode':'reference';
     const type=prefixes[prefix]||'行业标准',standard=['GB','GB/T'].includes(prefix);
     const aliases=[tags[family],extra[r.code],cap?.title,cap?.tags,standard?'国标':''].filter(Boolean).join(' ');
     const key=norm(r.code),alias=norm(aliases),title=norm(r.name),short=norm(num);
     const rank=cap?order.indexOf(r.code):100+(priority.includes(family)?priority.indexOf(family):
        (r.group==='配套资料'?300:200)+data.topics.indexOf(r.topic));
     return {...r,prefix,num,part,family,type,standard,cap,level,rank,key,short,alias,title,
       corpus:[key,short,norm(prefix.replace(/\/.*/,'')+num),title,alias,norm(r.topic),norm(type)].join('|'),
       ability:cap?.examples&&cap.form?'可配置 · 可回放':levels[level],url:url(r)}
   }).sort((a,b)=>a.rank-b.rank||states.indexOf(a.state)-states.indexOf(b.state)||b.issue.localeCompare(a.issue)||a.code.localeCompare(b.code,'en',{numeric:true}))
 }

 const nationalProtocols=p=>p.type==='national'&&p.group==='协议与接口';
 function toggleNational(p){
   return {...p,...(nationalProtocols(p)?{type:'',group:''}:{type:'national',group:'协议与接口'})}
 }
 const defaults=()=>({q:'',topic:'',type:'',level:'',state:'现行',group:''});
 function select(rows,{q='',topic='',type='',level='',state='',group=''}={}){
   const text=q.normalize('NFKC').trim(),words=text.split(/\s+/).map(norm).filter(Boolean),single=norm(text);
   const hasType=r=>!type||(type==='national'?r.standard:type==='industry'?r.type==='行业标准':r.prefix===type);
   const hasLevel=r=>!level||(level==='use'?!!r.cap:level==='replay'?!!r.cap?.examples:r.level===level);
   // A typed GB/T number with a slash names that particular series or edition.
   // Avoid collisions such as .1 vs .10 and 19582 GB/Z vs GB/T.
   const precise=text.normalize('NFKC').toUpperCase().replace(/[—–−‐‑]/g,'-').replace(/\s+/g,'')
     .match(/^(GB\/[TZ]|[A-Z]{2}\/T|HJ)(\d{3,5})(\.\d+)?(-\d{4})?$/);
   const matches=r=>precise?r.prefix===precise[1]&&r.family===precise[2]&&
     (precise[3]?r.part===precise[2]+precise[3]:!precise[4]||r.part===precise[2])&&
     (!precise[4]||r.num.endsWith(precise[4])):!single||r.corpus.includes(single)||words.every(w=>r.corpus.includes(w));
   const hits=rows.filter(r=>hasType(r)&&hasLevel(r)&&(!state||r.state===state)&&(!topic||r.topic===topic)&&(!group||r.group===group)&&matches(r));
   if(single){
     const score=r=>([r.key,r.short,norm(r.part),r.prefix.split('/')[0].toLowerCase()+r.short].includes(single)?0:
       r.key.startsWith(single)||r.short.startsWith(single)?1:
       r.cap&&(r.title.includes(single)||r.alias.includes(single))?2:
       r.title.includes(single)?3:r.alias.includes(single)?4:5);
     hits.sort((a,b)=>score(a)-score(b))
   }
   return hits
 }
 // Only used on an empty result. Never silently broaden the list exported
 // by the user. Keep their search and let them explicitly show hidden items.
 function outsideFilters(rows,params){
   const q=params.q.trim();
   if(!q||!['topic','level','type','group','state'].some(k=>params[k]))return [];
   return select(rows,{q,state:''})
 }
 function csv(rows){
   const quote=v=>{
     const str=String(v??'').replace(/[\r\n\t]/g,' ');
     return '"'+(/^[\s]*[=+@-]/.test(str)?"'":'')+str.replace(/"/g,'""')+'"'
   };
   return '\uFEFF'+[['标准号','名称','来源类别','领域','内容','状态','发布日期','实施日期','橙蜂支持','范围','官方详情'],
     ...rows.map(r=>[r.code,r.name,r.type,r.topic,r.group,r.state,r.issue,r.active,r.ability,r.cap?.scope||'元数据索引，尚无对应驱动',r.url])]
     .map(cols=>cols.map(quote).join(',')).join('\r\n')+'\r\n'
 }
 // Identify only distinctive bounded samples. Unframed field slices such as
 // BCS or vehicle data cannot be distinguished from arbitrary hex by length.
 // The Rust reader is the only authority on whether a candidate is valid.
 function candidate(raw){
   const s=raw.trim();
   if(!s||s.length>8192)return '';
   if(/^(?:<\?xml\b[^?]*\?>\s*)?<Notify>\s*<CmdType>\s*Keepalive\s*<\/CmdType>/i.test(s))return 'keepalive';
   if(/^181056f4#[0-9a-f\s]+$/i.test(s))return 'bcl';
   if(!/^[\dA-Fa-f\s]+$/.test(s))return '';
   const x=s.replace(/\s+/g,'').toUpperCase();
   if(!x||x.length%2)return '';
   if(x.startsWith('4040')&&x.endsWith('2323')&&x.length>=60)return 'fire';
   if(x.startsWith('41434B46')&&x.length===56)return 'ua_ack';
   const meter=/^(?:FE){0,4}68[\dA-F]{12}689108[\dA-F]{18}16$/.test(x);
   const frame=/^68[0-9A-F]{4}68(08|28)[0-9A-F]+16$/.test(x)&&x.slice(2,4)===x.slice(4,6)&&x.length>=28&&x.length<=522&&
      parseInt(x.slice(2,4),16)+6===x.length/2;
   if(frame&&meter)return '';
   if(frame)return 'ft12';
   if(meter)return 'dlt645';
   if(/^10(00)C402/.test(x)&&x.length>=26&&x.length<=30)return 'bacnet';
   if(/^(?:FF){0,20}(?:06[\dA-F]{2}|86[\dA-F]{10})0107[\dA-F]{16}$/.test(x))return 'hart';
   if(x.length>=30&&x.length<=3000&&/^..1[0-7](?:01|04|07|0A)/.test(x)&&
      parseInt(x.slice(2,4)+x.slice(0,2),16)===0x1000+x.length/2-2)return 'ethercat';
   const a=s.split(/\r?\n/).map(line=>line.replace(/\s+/g,'').toUpperCase()).filter(Boolean);
   if(a.length===2&&/^0[34][\dA-F]{8}$/.test(a[0])&&a[1].startsWith(a[0].slice(0,2))&&a[1].length>=8)return 'modbus';
   return ''
 }
 // Never copy free-form equipment names, addresses or notes into an external link.
 function directory(q){
   const match=q.normalize('NFKC').trim().match(/^(?:GB(?:\s*\/?\s*[TZ])?\s*)?(\d{3,5}(?:\.\d{1,4})?)(?:\s*[-—–]\s*\d{4})?$/i);
   return match?'https://std.samr.gov.cn/search/stdPage?q='+match[1]:'https://std.samr.gov.cn/gb/gbQuery'
 }
 return {check,index,defaults,select,outsideFilters,candidate,nationalProtocols,toggleNational,directory,csv,trials,related,types,levels,states,usable}
})();
if(typeof module!=='undefined'&&module.exports)module.exports=obMarketModel;
