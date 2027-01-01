# 橙蜂智能 · 设备接入 / 协议市场

本机试用版 0.10.0-pilot.9.market.2　｜　目录快照 2027-01-01

已有点表或连接参数时，直接用「添加设备」。协议市场用于查标准、试样例、核对报文。两处都能上传协议文件，选择一处即可。已有设备读数异常时，去「设备工程 → 联调诊断」查原始值。

## 从设备开始

1. 在运行的工作台选择「设备接入 → 协议市场」。使用 Windows 便携包时，先解压到可写目录，再双击 `Start-Market.cmd`。它使用 [本机 7653](http://127.0.0.1:7653/#market) 和独立的 `data/market` 工程，不会打开现场工程。
2. 搜索「水表」「充电桩」「摄像头」或标准号。默认显示现行版本。点「只看国标协议」，在现有搜索和领域内只看 GB 或 GB/T 的协议与接口。再点一次恢复其他来源与配套资料。在详情里可以查看同系列的分册与其他年份。「可试用」只列有操作入口的条目。桌面在右侧核对详情，窄屏点列表项再进入详情。用「更多筛选」切换标准来源和资料类型。
3. 有设备资料时，选「上传协议文件」。点表、说明书和多组收发记录沿用[原有导入与工程生成流程](PROTOCOL-IMPORT.md)。只需查标准时，使用「官方详情」打开公示页。只有主动点击外部链接才会离开本机。
4. 有单条报文时，可在选定的标准下「导入报文」或粘贴，再点「核对报文」。输入变化或再次选文件会清除旧结果。导出的核对记录不包含原始报文。其他导出物如工程文件、样本源码可能含现场信息，需妥善保管。
5. 「导出清单」导出当前筛选的全部结果。只有资料的标准可以下载适配资料清单，向厂家核实版本、字节序、点表、量纲和独立验收值。入口不会下载第三方程序。

## 目录的统计口径

从[全国标准信息公共服务平台的国家标准目录](https://std.samr.gov.cn/gb/gbQuery)取公开题录，使用 439 个关键词和 185 个编号查询，核对分页并去重，得 6,998 个候选号。按设备通信、总线、仪表、通信接口及配套资料筛选，剔除不相关的业务文件、机械管件和文档交换。分类和别名用于检索，由橙蜂整理。

| 目录来源 | 现行 | 即将实施 | 暂不实施 | 废止 | 共计 |
|---|---:|---:|---:|---:|---:|
| GB 强制性国家标准 | 3 | 4 | 2 | 1 | 10 |
| GB/T 推荐性国家标准 | 1,029 | 67 | 1 | 174 | 1,271 |
| GB/Z 国家标准化指导性技术文件 | 48 | 0 | 0 | 39 | 87 |
| 行业标准和生态环境标准 | 8 | 0 | 0 | 1 | 9 |
| 合计 | 1,088 | 71 | 3 | 215 | 1,377 |

1,281 条 GB / GB/T 题录按编号、分部及年份计数。其中协议与接口 546 条（433 条现行），配套资料 735 条（599 条现行）。分类由橙蜂按题录整理。设备协议在多个行业、委员会和标准系列中分布。本地关键词筛选可能漏项或混入相关资料，无法据此承诺覆盖所有设备协议。标准的现行状态、实施日期和适用范围应以主管部门最新公告及标准原文为准。缺失的实施日期显示为“目录未提供”。HJ 212 单列为生态环境标准，SL/T、DL/T、CJ/T 和 JT/T 按行业标准处理。每个条目提供官方详情链接，未在程序内再分发标准全文。

## 哪些可以试用

共 17 个具体版本有入口，其中 14 个属于 GB/T，3 个属于行业标准。以下各版本独立绑定，编号相近、名称相同或互相替代的版本不会自动继承能力。支持项仅限表格所述范围，未做整项标准一致性认证。

| 标准及正式题录 | 操作 | 支持的内容 |
|---|---|---|
| [GB/T 19582.3-2008](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D76D88D3A7E05397BE0A0AB82A) | 配置、样例、工程 | Modbus TCP 只读 01–04，可核对泵站样例 |
| [GB/T 19582.2-2008](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D7784FD3A7E05397BE0A0AB82A) | 配置、样例、工程 | Modbus RTU 只读 01–04，液位、开关和变送器示例 |
| [GB/T 33863.8-2017](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D818A4D3A7E05397BE0A0AB82A) | 配置 | OPC UA 节点周期批读和订阅表单，需另行核对服务端 |
| [GB/T 36243-2018](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D82B93D3A7E05397BE0A0AB82A) | 样例回放 | 有线 M-Bus 表计固定和可变记录的部分格式 |
| [SL/T 651-2014](https://std.samr.gov.cn/hb/search/stdHBDetailedCNF?id=8B1827F24E36BB19E05397BE0A0AB44A) | 样例回放 | 二进制水位、雨量示例及解码器 |
| [DL/T 634.5101-2022](https://std.samr.gov.cn/hb/search/stdHBDetailedCNF?id=3DF72477AB2CA558E06397BE0A0A2824) | 样例回放 | 101 部分上报帧和地址宽度核对。相关国标 GB/T 18657.1 单独列出 |
| [GB/T 18657.1-2002](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D7B8BDD3A7E05397BE0A0AB82A) | 离线核对 | FT1.2 单个可变长链路帧，限 14–261 字节、08H 或 28H，从站读数另用 101 回放 |
| [GB/T 33863.6-2017](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D818BFD3A7E05397BE0A0AB82A) | 离线核对 | OPC UA TCP 的 28 字节 ACKF，版本 0 且收发缓冲区均至少 8192 字节，未核对配对请求 |
| [GB/T 29910.4-2013](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D7EA5BD3A7E05397BE0A0AB82A) | 离线核对 | HART 命令 1 正常应答。厂商自定义单位保留原码 |
| [GB/T 31230.4-2014](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D7F341D3A7E05397BE0A0AB82A) | 离线核对 | EtherCAT 类型 1 单读数据报，APRD、FPRD、BRD、LRD |
| [GB/T 28847.5-2021](https://std.samr.gov.cn/gb/search/gbDetailed?id=BD89DE8E06CB3D08E05397BE0A0A4FAD) | 离线核对 | BACnet I-Am APDU，设备实例、厂商及分段能力 |
| [GB/T 27930-2023](https://std.samr.gov.cn/gb/search/gbDetailed?id=053404E3EF398F91E06397BE0A0A9209) | 离线核对 | A 类 BCL 充电需求及已重组的 BCS 电池状态 |
| [GB/T 28181-2022](https://std.samr.gov.cn/gb/search/gbDetailed?id=F159DFC2A98A47EFE05397BE0A0AF334) | 离线核对 | Keepalive 的四个必选字段，未处理注册或视频流 |
| [GB/T 32960.3-2025](https://std.samr.gov.cn/gb/search/gbDetailed?id=33D40F1160B75D92E06397BE0A0A5B93) | 离线核对 | 仅表 10 前 14 字节，从车辆状态至 SOC，无需车架号 |
| [GB/T 26875.3-2011](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D7E31BD3A7E05397BE0A0AB82A) | 离线核对 | 系统状态上传、空确认、空否认的帧结构与校验，仅显示状态原码 |
| [GB/T 19582.1-2008](https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D76E7BD3A7E05397BE0A0AB82A) | 离线核对 | 一组 03 或 04 请求及响应 PDU，核对零基地址与原始寄存器读数 |
| [DL/T 645-2007](https://std.samr.gov.cn/hb/search/stdHBDetailedCNF?id=8B1827F1D828BB19E05397BE0A0AB44A) | 离线核对 | 电表单帧 91H 读应答中的当前组合、正向或反向有功总电能 |

**现场边界**　允许配置的协议也要另行预览、审批和启动。报文样本、双帧回放和工程生成不能证明实物在线、量程正确或连续采集稳定。使用受控工作区时，需要所有者或工程师身份才能调用报文核对。

## 报文文件

支持 UTF-8 文本，每次核对一条，最大 8 KiB。独立报文可用 .txt、.log、.hex 或 .xml。上传总入口对有明确格式特征的样本做候选匹配，可能识别 Modbus 请求和响应对、FT1.2、ACKF、HART、EtherCAT、BACnet、带 181056F4 标识的 BCL、Keepalive、消防和 DL/T 645。匹配后仍需按「核对报文」检查结构和约束。BCS、整车片段、无 CAN 标识的 BCL 需先选定标准和报文类型，再在详情导入。不能从长度猜测协议。

以下均为合成样例。HART 末字节从 29 改为 28 后应拒绝，不再保留上次结果。

| 示例 | 预期结果 |
|---|---|
| FT1.2　`68 09 09 68 08 05 01 01 03 01 05 00 01 19 16` | 链路块 9 B、校验和 19H |
| HART　`06 80 01 07 00 00 20 41 C8 00 00 29` | 主变量 25 °C |
| BCL　`181056F4#A00FB80B02` | 需求 400.0 V、−100.0 A、恒流 |
| BACnet　`10 00 C4 02 00 00 2A 22 01 E0 91 03 21 02` | 实例 42、最大 APDU 480 B、不分段 |

## 更新目录

运行网关与普通构建无需访问外网。维护者可以使用同一批公开题录离线重建快照。原始网页及全文不随应用分发。

1. 取 `qa/market-terms.json` 中的关键词，用全国标准信息公共服务平台国家标准查询导出可公开的题录。每次使用新的空目录。每页 50 条，按「关键词--01.json」「关键词--02.json」依次保存含 total 和 rows 的列表，包含 C_STD_CODE、C_C_NAME、id、STATE、ISSUE_DATE 及可用的 ACT_DATE。未取完的查询不纳入本次快照。
2. 在仓库根目录运行下述命令，检查核对清单中的缺失编号、未纳入的分册和标题含“协议”或“规约”的排除项。将候选目录与已收录的 `live/market-data.json` 逐条比较。更新行业及环境标准时还须人工核对脚本中的 OTHER 和官方链接。标题筛选会产生漏检和误匹配，新增类别和边界项需人工复核。
3. 核准变更后替换目录，重新构建并运行 [市场验收](qa/README.md)。构建会拒绝重复记录、非法来源编号及不再现行的能力映射。仅添加资料不启用驱动。新增读报文程序需另配 Rust 解析、类型绑定、有效样本和拒绝用例。

```powershell
python live/qa/build_market.py ./public-pages 2027-01-01 ./candidate-market.json --audit ./market-review.json
node live/build.cjs
node --test live/qa/market.test.cjs live/qa/navigation.test.cjs
cargo test --locked --offline --manifest-path live/Cargo.toml
```

## 报文格式依据

- 远动帧结构沿用 [Beckhoff 对 FT1.2 的说明](https://infosys.beckhoff.com/content/1033/ts650x_tcplc_iec60870-5-10x/11700014987.html)。OPC UA 确认报文参照 OPC Foundation 的[消息头](https://reference.opcfoundation.org/specs/OPC-10000-6/7.1.2.2)及[确认字段](https://reference.opcfoundation.org/specs/OPC-10000-6/7.1.2.4)。程序只核对限定的常规配置，不能据此排除采用其他缓冲配置的实现。
- 寄存器读取使用 [Modbus 组织应用层规范第 6.3 和 6.4 节](https://www.modbus.org/docs/Modbus_Application_Protocol_V1_1b3.pdf)。水表、SL 651 及 101 的报文来源和限制见[协议导入笔记](PROTOCOL-IMPORT.md)。
- HART 对照 [FieldComm Group 命令 1](https://www.fieldcommgroup.org/sites/default/files/imce_files/technology/documents/HART_IP_%20Application_Communication_Analysis_r1.0.pdf#page=13)、[Siemens 报文结构](https://support.industry.siemens.com/cs/attachments/109821074/s71500_ai_8xhart_hf_manual_en-US_en-US.pdf?download=true#page=22)和 [Rockwell 应答及校验](https://literature.rockwellautomation.com/idc/groups/literature/documents/um/1770-um519_-en-p.pdf#page=74)。EtherCAT 对照 [Beckhoff 帧与数据报字段](https://infosys.beckhoff.com/content/1033/tc3_io_intro/1257993099.html)。BACnet 使用 [BACnet 编码示例第 4.2 节](https://bacnet.org/wp-content/uploads/sites/4/2022/08/Encoding.pdf#page=7)。
- 充电机见 [GB/T 27930 第 5.3、11.3.1 和 11.3.2 条](https://11165375.s21i.faiusr.com/61/ABUIABA9GAAg2bmkyQYoiv26yQE.pdf#page=18)。汽车数据按 [GB/T 32960.3 的表 10 公开摘录](https://www.chinaautoregs.com/?p=7183)核对指定字段，完整版本见上方正式题录。
- 视频心跳见 [GB/T 28181 附录 A.2.5.2](https://ossrs.net/lts/zh-cn/assets/files/GBT28181-2022-e617420a7a79d48164835321c4ecc429.pdf#page=92)。消防状态见 [GB/T 26875.3 控制单元及状态对象结构](https://www.chemalink.net/standard/download/5c841764f76604b4.html#page=9)。电表见 [DL/T 645 控制码与附录 A](https://yunshilink.com/file/doc/DLT645-2007%E3%80%8A%E5%A4%9A%E5%8A%9F%E8%83%BD%E7%94%B5%E8%83%BD%20%E8%A1%A8%E9%80%9A%E4%BF%A1%E5%8D%8F%E8%AE%AE%E3%80%8B.pdf#page=20)。
- 其他来源包括[生态环境部 HJ 212-2025 公告页](https://www.mee.gov.cn/ywgz/fgbz/bz/bzwb/jcffbz/202507/t20250711_1123257.shtml)。部分技术资料链接指向标准公开副本或器件厂商文档，用于复核样例字段，正式采用请查验原文。
