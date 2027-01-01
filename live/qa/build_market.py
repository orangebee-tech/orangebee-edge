"""Rebuild the metadata-only index offline. See PROTOCOL-MARKET.md.

The normal app build uses the checked-in index and never contacts SAMR.
Input: local gbQueryPage JSON responses saved as <term>--01.json etc.
Use a clean export directory for each snapshot. No third-party packages.
"""
from pathlib import Path
from datetime import date
import argparse
import html
import json
import re

# Scope is determined from the normalized title or an explicitly reviewed
# series. SAMR keyword results include fuzzy and mechanical matches.
TOPICS = [
 ("工业控制", r"ERP、MES|工业机械|工业测量|锂电池生产设备|包装生产线|制造物流|掘进机|智能实验室|工业过程|注射成型机|纺织装备|云制造|增材制造|工业过程测量|可程控测量设备|过程控制|机器人|分散型过程|仪器设备|LONWORKS|工业(通信|通讯|以太网|网络|无线|控制|数据|自动化|互联网)|现场总线|现场设备|控制器.{0,2}设备接口|制造报文|数控|机床|可编程|可编程序|过程自动化|过程测量|机器人|运动控制|测控系统|网络化测控|工厂自动化|智能制造|数字化车间|工业现场|自动化系统与集成|OPC统一|MODBUS|PROFIBUS|HART|PROFINET|EtherCAT|CC-Link|POWERLINK|DeviceNet|工业机器人|智能仪表|机电设备|机车车辆.*总线|变送器|流量计|远程I/O"),
 ("水利水务", r"水文|水利|水表|水资源|供水|灌溉|用水管理|水质|水位|江河|流量计|洪水|雨量|取水"),
 ("汽车与充电", r"汽车|充[换放]电|充电|车载电池|电池管理|道路车辆|控制器局域网|商用车|乘用车|电动车|CAN总线|车载网络|车用|氢燃料电池车辆|车载诊断|电动自行车|换电站|车辆诊断|车辆远程|整车|车载信息"),
 ("电力与计量", r"远动|电网|互感器|低压开关|能源计量|低压电器|用能单位|变电|电力|发电|配电|输电|电气装置|电站|能源管理|电能|电工|电表|电测量|风电|风力|光伏|电量|测量仪表|抄表|计量仪表|负荷管理|智能量测|继电保护|DLMS|COSEM|储能|电动机|直流电源|能量管理|能源互联网|热量表|燃气表|计量器具|智能表"),
 ("消防与安防", r"消防|火灾|视频监控|公共安全|安全防范|安防|报警|入侵|安全管理系统|出入口控制|电子巡查|应急广播|人脸识别|门禁|安全监控|警用|可视对讲"),
 ("交通运输", r"空间站|宇航|星地|交通|城市轨道|车路|道路|公路|车辆|自行车|道路运输|智能运输|交通运输|智能运输|公交|收费|停车|车联网|轨道|铁路|高铁|列车|航道|港口|船|航海|机车|航行|海上|海事|导航|集装箱|航空|航天|卫星|空间数据|空间系统|飞机|无人机|船载|北斗|车载|车用|车站|路侧|机场|民航|路网|船舶|电子车牌|飞行器"),
 ("建筑与家居",r"建筑|家用|家居|楼宇|家庭|家庭网络|家电|智能家居|住宅|家用电子|家用电器|楼控|电梯|空调|照明|智能灯|灯具|家庭控制|采暖|数字家庭|智能家用|小区|家用和类似用途"),
 ("感知与识别",r"传感[器网]|射频识别|RFID|读写器|物联|感知|岩土工程仪器|健康设备|电子标签|条码|标识解析|近场通信|自动识别|卡及身份|识别卡|非接触式|IC卡|智能卡|传感网络|磁域网|无源标签|电子标识|NFC|遥测|仪器仪表|测量设备|传感单元|环境监测|气象|测量控制|地震|农机|农[业林]|林业|矿山|煤矿|健康管理|医疗设备|医疗器械|医用|体育器材|可穿戴|传输装置|气体检测|安全生产"),
 ("音视频设备",r"音频|视频|广播|电视|视听|音响|影音|音视频|多媒体|扬声器|音像|激光显示|显示器|数字影院|监视器|摄像机|数字电影|机顶盒"),
 ("网络与互联",r"."),
]
CORE=r"协议|规约|通信行规|通信规程|通讯规程|串行通信|串行通讯|现场总线|总线(规范|通信)|工业以太网|工业通信网络|通信规范|控制网络LONWORKS|网络通信规范|工业机器人控制器开放式通信|通信接口|通讯接口|数据链路|报文格式|应用行规|现场设备工具|工业无线网络|OPC统一|低层通信|空中接口|媒体访问控制|网络接口规范|信息传输.{0,8}(交换|控制)|接口通信|链路层|应用层|网络层|控制器局域网|制造报文|传输规程|数据传输格式|数字数据通信|互联互通及互操作|控制网络规范|通信数据接口|控制与通信网络|信号与接口|规范.*现场设备集成|局部总线|总线接口|信息物理系统.{0,8}互联|物理层规范|网络物理层|网络通信|互联网通信|通信网络和系统|电测量数据交换"
RELATED=r"串行二进制数据交换|电力系统暂态数据交换|DLMS|COSEM|主站与|远程测控|远动终端|数字信号接口|联网控制|数据传送|设备互联|数字寻址|精确时钟|网络时间协议|数字通信接口|数据采集传输|网络化仪表|传输报文|多功能电能表|电测量数据|模拟量输入接口|远程通信接口|数据接口|采集接口|物理层|通信系统.{0,10}(接口|标准|规范)|互联(互通|接口)|数据传输|传输格式|通信技术|传输规范|信息传输|互操作性|终端接口|监控接口|网络互联|互连互通|数字接口|数字化接口|传输方法|传输规则|报文编码|信号传输|远程抄表|自动抄表|以太网|工业通信|工业网络|互联规范|互连规范|远动(终端|设备)|专用短程通信|数据通信|设备描述|接入规范|现场设备集成|射频识别|传感器网络|传感网|[硬软]件接口|控制接口|交换接口|电子接口|无线通信|总线|电力线载波|通信要求|通信服务|远程通信|网络接入|传输接口|网络接口|信号接口|接口规范|智能设备互联|短距离通信|开放式互连|网关|通信功能|联网规范|联网系统|网络化测控|双向通信|数据采集与监控|通信和信息交换|局域网|无线局域网|NFC|测量和控制数字|数字通信|信息交互|抄表系统|通信模块|不同介质互连|北斗.*数据格式|数据交换格式|通信数据|远程监控系统"
# A few series have generic part titles. Keep definitions/tests alongside them,
# as supporting material, with no capability inheriting across parts or years.
SERIES=set("19659 21099 34923 34966 37947 42756 48349 9469 20965 26796 26831 28029 28059 29265 30104 30246 30290 30966 31455 36417 37548 38002 38052 38637 41590 42691 43728 44086 44130 48336 19582 33863 36243 18657 18700 26875 27930 32960 28181 16720 20540 19760 25105 26790 31230 29910 33537 47014 29001 39561 19705 27994 30954 19882 19897 28847 34428 42151 37085 18858 29815 29816 29817 29818 38775 34658 25919 41588 39851 41868 20999 43229 47504 27960 15629 20851 26766 31024 20204 25320 28787 32197".split())
NOISE=r"零件库|音视频、信息技术和通信技术设备.*安全要求|互操作性度量|元数据交换|电子政务|工业云服务服务协议指南|生物特征识别数据交换格式|可扩展的生物特征|测试和报告|软磁盘|试验方法.*线缆|生物特征识别应用|接受协议|程序设计语言|财税|会计核算|个人信用|企业过程互操作|流式文档|元模型|健康信息学|交互式电子技术手册|图谱|语音.*服务接口|办公软件|DOS中文|单晶圆铜线|铜线及|微型计算机用|产业园区循环|学习、教育|文本通信|文本与办公|党政机关|电子公文|公共信用|社会信用|语音识别|储蓄|国际商用交换|供应链数据|信息技术.*云服务|地理信息在线|公共服务平台|通用机械结构|微博客|组织间|基金行业|机构代码|电子证照|文件交换|电子文件|干部网络|手持设备游戏|培训平台|重用库|科技平台|物资编码|关系数据库|移动数据库|实时数据库C|数据库访问|煤炭交易|数据基础设施|法律法规|网络安全产品|生物特征识别性能|软件工程|语音合成|信息技术大数据|密码服务|密码设备应用|智能密码钥匙|鉴别与授权|社区韧性|能源统计|国际物流信息|网店|电子档案|支票|磁带|装卸|软磁盘|软盘|软磁|信用证|馆际互借|文献|人事档案|金融|保险业|保险业务|银行|期货|证券|贸易|电子商务|支付|公钥|密码技术|公文交换|政务|税务|政府采购|人口管理|发票|安全评估|开立账户|资产管理业务|在线证书|证书管理|电子邮件|邮局协议|营业厅|公共就业|业务数据交换|公众信息服务|文书|发运|商品交易|客户服务|报关单|集装箱.{0,5}(订舱|货运站)|业务报文|港口.*作业报文|船舶.*申报|海关|基金业务|专利|电子单证|物流单证|工业.{0,6}产品数据表达与交换|产品数据表达与交换|信息检索|科技报告|电子政务|证书申请|制造环境中业务|订单|资金|图书|教育管理|人才市场|电子病历|病案|电子健康档案|医药卫生|住院病人|医保|人员管理|旅游|数字出版|数字图书馆|经贸|财务|统计指标|档案馆|数据元目录|加密算法|SM2椭圆|信息安全技术.*(协商|签名|可信环境|第三方|密钥|授权协议)|开放的第三方|人力资源|结算|管理信息系统.{0,10}交换格式|电子合同|劳动合同|采购订单|消防接口|管路|机械接口|焊接接口|液压接口|内扣式|管道接口|气动接口|阀门法兰|波导接口|机械尺寸|螺纹|物理尺寸|光缆|电缆组件|电缆用|电线电缆|包装运输|标志、包装|无障碍设施|触点尺寸|电磁(兼容|辐射|骚扰|环境)|辐射安全|抗扰度|静电放电|连接器|接插件|防雷|接地设计|翻译|技术经济|培训规范|职业技能|抽样检查|计算机程序设计语言|患者基本|试验场|风险评价"
# Include families whose individual part titles omit "protocol" or "interface".
# Do not treat unrelated financial, design/document exchanges or passive parts
# as device interfaces solely on a title match.
DEVICE = (
    r"卫星导航增强信息互联网传输.*接口要求|RS-485|路灯控制管理系统.*通信|读卡器接口|"
    r"接近式对象.*初始化和防冲突|卡.*带触点的卡-USB电气接口和操作规程|"
    r"列车通信网络|仪表的无线抄读|社区能源计量抄收系统规范.*(数据交换|本地总线)|"
    r"变电站设备物联网通信|制造业串行实时通信|数字可寻址照明接口|控制网络HBES|"
    r"局域互联网络|电力厂站低压用电系统信息架构及接口|工业过程数据公路|"
    r"可编程序控制器第5部分[:：]通信|低压开关设备.*DC接口|"
    r"风力发电场监控系统通信.*映射|工业测量与控制系统的EPA规范|"
    r"串行信息公路接口|物联网通信.*接口|智能家用电器系统互操作.*接口规范|现场设备集成.*(行规|PROFINET)|"
    r"数字量.*接口|工业总线|通信控制规程|使用串行二进制数据交换|"
    r"数据通信.*(DTE|DCE)|系统间远程通信.*(局域网|DTE|DCE)|"
    r"点对点.*信号接口|专用短程通信.*(物理层|链路层|应用层)|"
    r"道路车辆基于K线的诊断通信|现场总线|SDCI|串行总线|"
    r"(智能实验室|传感器|机器人|机床|测控系统|控制设备|监控系统|电能表|"
    r"汽车|铁路|路侧|车载|船舶|充电|终端设备|车路|数控|生产线).*(通信规程|接口协议|数据接口|信息接口|通信规范)"
)
COMPANION = (
    r"PLC.*软件信息模型|可编程序控制器.*软件信息模型|工业控制系统用数字接口|"
    r"电力系统的时间同步|（CIM）.*信息模型|低压电力线.*中继|"
    r"感知控制设备接入|工业设备接入数据字典|工业控制网络通用技术要求|"
    r"PLC的XML开放交互格式|工业过程测量和控制.*设备目录.*电子数据交换|"
    r"低压窄带电力线通信|设备中的通信系统使用指南|船用液位遥测系统|"
    r"电力系统时间同步|电力时间同步|网络时间同步|时间敏感网络|"
    r"气相色谱分析仪数据格式|地面气象(要素编码与|观测)数据格式|船载机械设备数据格式|"
    r"电力能效监测系统技术规范.*(手持设备|集中与交互终端|通信)|"
    r"数控系统.*数据字典|网络.*控制器.*接口|遥测系统.*接口|"
    r"测试应用的服务接口.*设备能力|工业应用中的分布式安装|"
    r"安全相关设备中的通信|仪表的无线抄读|设备数据交换.*通信代码|"
    r"控制网络.*接口通用要求|实时定位系统.*应用程序接口|信息交换.*实时以太网"
)
EXCLUDE = (
    r"节能自愿协议|路面损坏视频检测|建筑信息模型.*软件|"
    r"财经信息技术|审计数据接口|地[理球]空间数据交换格式|战略寻购|"
    r"产品数据的?表达与交换|导航电子地图框架|生物特征数据交换格式|"
    r"数字通信用.*电缆|数字通信.*接入通信网络.*电缆|漏泄电缆|"
    r"通信技术和消费电子产品|环境意识设计|通信设备环境试验|"
    r"给排水|直流插头插座|直流器具耦合器|插头和插座|"
    r"商业代理在线服务|标准语义知识库|充值数据接口|即时通信服务数据安全|"
    r"数据接口安全风险监测|人工智能统一通信库|证书应用综合服务接口|"
    r"现代设计工程集成技术的软件接口|快速成形软件|半导体芯片产品|"
    r"文卷传送|软件审计|传输的功率电平|人体的电磁|激光产品的安全|"
    r"人体暴露|半导体接口.*电源接口|安全隔离与信息交换系统|互操作性度量"
)
SUPPORT=r"电磁环境限值|电磁兼容性要求|功能块的技术规范|第1部分[：:]一般信息|总论|设备控制装置测试|第102部分[：:]OPC统一架构功能模型|自治域|符合性测试|数据和通信安全|网络和系统安全|一般信息和使用案例|通用信息|互操作性评估|安全等级|词汇|体系结构|通用技术要求|互操作性度量|术语|指南|一致性|试验方法|型式试验|测试|总则|安全要求|安全技术要求|通用技术条件|概述|系统架构|导则|框架|参考模型|评估|评价|功能要求|工具要求|设备要求|系统要求|服务规范|可靠性|检测规范|性能要求|安全规范|概念|基本要求|通用要求|安全技术规范|通用规范|安装|运行维护"
# Map mixed applications consistently. Examples include lighting/energy,
# industrial networks, and railway systems with vehicle-related titles.
TOPIC_FAMILIES = {
    '工业控制': '9469 14048 15969 18858 19582 19659 20818 21099 25110 25919 26796 29001 33863 36417 38002 39561 42019 45848 47019',
    '水利水务': '19705 20204 27994 30954 36243',
    '电力与计量': '17215 18657 18700 19882 19897 25320 26831 26865 26866 30966 31960 31983 36050 37548 37947 42151 43728 45223',
    '建筑与家居': '20965 28847 30104 30246 34923 35255 36451 38052 40015 40017 40779 46151',
    '汽车与充电': '27930 32960 38775 39851 41588 41590 42691 43258 44130 48298',
    '交通运输': '20851 20999 26766 28029 28059 30290 31024 31455 34428 34966 37555 42055 43229 44086 48485',
    '消防与安防': '21564 26875 28181',
    '感知与识别': '26882 29265 30996 33695 35381 38637 41784 42756 47431',
    '音视频设备': '42209 42210 47016 48349',
}
FIXED_TOPIC = {key:topic for topic,keys in TOPIC_FAMILIES.items() for key in keys.split()}

def select(t):
    code,name=t['code'],t['name']
    series=re.search(r'\d+',code)[0]
    n=re.sub(r'\s+','',name)
    if re.search(NOISE,n,re.I) and series not in ("43258","39851","41588","38775"):return None
    if re.search(EXCLUDE,n,re.I): return None
    main=bool(re.search(CORE,n,re.I) or re.search(DEVICE,n,re.I))
    if not main and series not in SERIES and not (re.search(RELATED,n,re.I) or re.search(COMPANION,n,re.I)):
        return None
    topic=next(c for c,rule in TOPICS if re.search(rule,n,re.I))
    topic=FIXED_TOPIC.get(series,topic)
    support=(not main or bool(re.search(SUPPORT,n))) and series not in ("19582","43258")
    return {**t,'topic':topic,'group':'配套资料' if support else '协议与接口'}

OTHER = [
  {
    "code": "DL/T 645-2007",
    "name": "多功能电能表通信协议",
    "id": "8B1827F1D828BB19E05397BE0A0AB44A",
    "state": "现行",
    "issue": "2007-12-03",
    "active": "2008-06-01",
    "topic": "电力与计量",
    "group": "协议与接口"
  },
  {
    "code": "CJ/T 188-2018",
    "name": "户用计量仪表数据传输技术条件",
    "id": "8B1827F1495BBB19E05397BE0A0AB44A",
    "state": "现行",
    "issue": "2018-03-08",
    "active": "2018-10-01",
    "topic": "水利水务",
    "group": "协议与接口"
  },
  {
    "code": "DL/T 634.5104-2009",
    "name": "远动设备及系统 第5-104部分：传输规约 采用标准传输协议集的IEC60870-5-101网络访问",
    "id": "8B1827F1D905BB19E05397BE0A0AB44A",
    "state": "现行",
    "issue": "2009-07-01",
    "active": "2009-12-01",
    "topic": "电力与计量",
    "group": "协议与接口"
  },
  {
    "code": "DL/T 634.5104-2002",
    "name": "远动设备及系统 第5-104部分：传输规约 采用标准传输协议子集的IEC 60870-5-101网络访问",
    "id": "8B1827F261C7BB19E05397BE0A0AB44A",
    "state": "废止",
    "issue": "2002-09-16",
    "active": "2002-12-01",
    "topic": "电力与计量",
    "group": "协议与接口"
  },
  {
    "code": "JT/T 808-2019",
    "name": "道路运输车辆卫星定位系统 终端通讯协议及数据格式",
    "id": "8BA44B290670580DE05397BE0A0A19EE",
    "state": "现行",
    "issue": "2019-03-15",
    "active": "2019-07-01",
    "topic": "交通运输",
    "group": "协议与接口"
  },
  {
    "code": "JT/T 809-2019",
    "name": "道路运输车辆卫星定位系统 平台数据交换",
    "id": "8BA44B290671580DE05397BE0A0A19EE",
    "state": "现行",
    "issue": "2019-03-15",
    "active": "2019-07-01",
    "topic": "交通运输",
    "group": "协议与接口"
  },
  {
    "code": "SL/T 651-2014",
    "name": "水文监测数据通信规约",
    "id": "8B1827F24E36BB19E05397BE0A0AB44A",
    "state": "现行",
    "issue": "2014-01-17",
    "active": "2014-04-17",
    "topic": "水利水务",
    "group": "协议与接口"
  },
  {
    "code": "DL/T 634.5101-2022",
    "name": "远动设备及系统 第5-101部分：传输规约基本远动任务配套标准",
    "id": "3DF72477AB2CA558E06397BE0A0A2824",
    "state": "现行",
    "issue": "2022-05-13",
    "active": "2022-11-13",
    "topic": "电力与计量",
    "group": "协议与接口"
  },
  {
    "code": "HJ 212-2025",
    "name": "污染物自动监测监控系统数据传输技术要求",
    "id": "HJ212-2025",
    "state": "现行",
    "issue": "2025-06-06",
    "active": "2026-01-01",
    "topic": "感知与识别",
    "group": "协议与接口"
  }
]

def clean(value):
    return " ".join(html.unescape(re.sub("<[^>]+>", "", value)).split())

def build(folder, terms, day, audit=None):
    if len(terms) != len(set(terms)):
        raise ValueError("Duplicate market query")
    entries={}
    for term in terms:
        page,seen,total=1,0,None
        unique=set()
        while total is None or seen<total:
            data=json.loads((folder/f"{term}--{page:02}.json").read_bytes())
            if total is None:
                total=int(data["total"])
            if total!=int(data["total"]) or len(data["rows"])!=min(50,total-seen):
                raise ValueError(f"Incomplete or changing result: {term} page {page}")
            page+=1
            for row in data["rows"]:
                seen+=1
                code=clean(row["C_STD_CODE"])
                if code in unique:
                    raise ValueError(f"Duplicate page result: {term} / {code}")
                unique.add(code)
                # Numeric queries include release years and embedded numbers.
                # Treat only 4/5 digit keys as series. 485 is a keyword.
                if re.fullmatch(r"[0-9]{4,5}",term) and re.search(r"[0-9]+",code)[0]!=term:
                    continue
                t=dict(code=code,name=clean(row["C_C_NAME"]),id=row["id"],
                       state=row["STATE"],issue=row.get("ISSUE_DATE",""),
                       active=row.get("ACT_DATE",""))
                if entries.setdefault(code,t)!=t:
                    raise ValueError(f"Review two different sources for {code}")
    rows=[item for t in entries.values() if (item:=select(t))]
    if audit is not None:
        included={r["code"] for r in rows}
        grouped={}
        for code,rec in entries.items():
            family=re.search(r"[0-9]+",code)[0]
            if family in terms and len(family)>=4:
                pair=grouped.setdefault(family,{"included":[],"outside":[]})
                pair["included" if code in included else "outside"].append(code)
        missing_numbers=[key for key in terms if re.fullmatch(r"[0-9]{4,5}",key) and key not in grouped]
        title_terms=[key for key,r in entries.items() if re.search("协议|规约",r["name"])]
        audit.update(asOf=day.isoformat(),candidates=len(entries),missingNumbers=missing_numbers,
                     families=grouped,titleMatches=len(title_terms),
                     titleNotIncluded=sorted(key for key in title_terms if key not in included))
    rows.sort(key=lambda t:(t["code"],t["id"]))
    return dict(schema=1,asOf=day.isoformat(),terms=len(terms),
                numericQueries=sum(bool(re.fullmatch(r"[0-9]{4,5}",t)) for t in terms),
                candidates=len(entries),topics=[name for name,_ in TOPICS],
                rows=rows+OTHER)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("input",type=Path)
    p.add_argument("date",type=date.fromisoformat)
    p.add_argument("output",type=Path)
    p.add_argument("--audit",type=Path,help="Write per-number inclusion and exclusion lists for review")
    args=p.parse_args()
    terms=json.loads(Path(__file__).with_name("market-terms.json").read_bytes())
    audit={}
    data=build(args.input,terms,args.date,audit)
    if args.audit:
        if args.audit.resolve()==args.output.resolve():
            p.error("--audit and output must be different files")
        args.audit.write_bytes((json.dumps(audit,ensure_ascii=False,indent=2,sort_keys=True)+"\n").encode("utf-8"))
    # One record per line to allow meaningful code review of additions and removals.
    info={key:v for key,v in data.items() if key!="rows"}
    compact=lambda o:json.dumps(o,ensure_ascii=False,separators=(",",":"))
    s=compact(info)[:-1]+',"rows":[\n'+",\n".join(map(compact,data["rows"]))+"\n]}\n"
    args.output.write_bytes(s.encode("utf-8"))
    print(f"{data['candidates']} candidates, {len(data['rows'])-len(OTHER)} GB, GB/T and GB/Z records, {len(OTHER)} supplemental titles")
