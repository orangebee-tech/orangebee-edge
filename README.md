# OrangeBee Industrial AI OS · OrangeBee Edge

## 0.10.0-pilot.9.market.2 · 设备接入与协议市场

日常先看「接入总览」。接新设备直接点「添加设备」，有厂家点表或协议文件就从这里导入。需要查标准、试样例或验证单条报文时再用「协议市场」。设备已经接入但读数异常时，打开「设备工程 → 联调诊断」。

看[版本说明](RELEASE_NOTES.md)里的泵站 PLC 和 HART 温度报文两个例子，或查阅[各协议可用范围](live/PROTOCOL-MARKET.md)。Windows 便携版双击 `Start-Market.cmd` 可打开独立的本机试用工程。

## 0.10.0-pilot.9 · 采集复盘与独立工作台

从「实时监控 → 设备状态 → 采集复盘」查看最近一次跳号、接收超限或时钟倒退。多条依据来自同一帧时只计一次。参见[更新日志](CHANGELOG.md)、[复盘说明](live/REPLAY.md)和[本机验证](live/qa/RESULTS.md)。

| 产品 | 本机试用入口 | 职责 |
| --- | --- | --- |
| OrangeBee Edge | `Start-Preview.cmd` · 7481 | 只读接入、质量、归档与事件记录 |
| [OrangeBee View](https://github.com/orangebee-tech/orangebee-view) | `Start-View.cmd` · 7482 | 实时读数、生产进度、差额与交班 |
| [OrangeBee Alarm](https://github.com/orangebee-tech/orangebee-alarm) | `Start-Alarm.cmd` · 7483 | 待接手、处置、恢复复核与人工关闭 |

每个仓库可独立构建。Edge 保留已有的一体化入口。先运行本机模拟版，核对设备和只读范围后再启动采集。独立模拟联调不需要模型或真实工厂。详见[三应用联调](live/qa/README.md#三个独立程序联调)。

## 0.10.0-pilot.8 · 工作台交互与工位绑定

四个模块与工厂助手使用统一的圆角控件。工作台右上角「使用指南」可调整切换方式。数字孪生按产线顺序展示工位，标出重复采集组，支持撤销与跨页签继续编辑。详见[操作说明](live/EXPERIENCE.md)和[组件规范](live/DESIGN-SYSTEM.md)。

## 0.10.0-pilot.7 · 固定工作台导航

在「设备接入」选择「接入总览」「添加设备」「协议市场」或「设备工程」。[协议市场](live/PROTOCOL-MARKET.md)可按设备、标准号和版本选择协议，核对报文或打开接入配置。打开点表管理时，当前页签仍是「设备工程」。在「实时监控 → 设备状态」可进一步查看采集复盘和边云同步。四个模块的页签位置固定，工厂助手与工作台在同一浏览器页切换。参见[操作路径](live/EXPERIENCE.md)。

## 0.10.0-pilot.6 · 上传协议，生成并调试

运行服务后进入「设备接入 → 添加设备」。拖入[液压检测仪手册](live/examples/modbus-manual.pdf)、[寄存器表](live/examples/registers.xlsx)或[拧紧控制器报文](live/examples/fastener.json)。本机生成只读配置，逐项复算样本。可用原始报文复测，导出可复用的协议和调试记录。支持 Modbus TCP、Modbus RTU 与每次连接接收一帧的 TCP 定长设备。覆盖范围、限制与操作见[协议文件接入](live/PROTOCOL-IMPORT.md)。

本机模拟环境可追加样本设备。导入与调试不会启动现场采集。确认工程差异并单独授权后才能开始读取。样本匹配不代表现场准确率。

## 0.10.0-pilot.5 · 工业界面与读数核查

工厂助手与四个模块采用同一套[组件规范](live/DESIGN-SYSTEM.md)。本机演示支持四台设备共 17 项读数，助手按设备汇总，可展开每组读数。待核查、未采集、持续更新和上次核对分别呈现。演练数据不能用于判断真实工厂的准确率或运行时长。

运行 `node live/build.cjs` 后可用浏览器打开 `target/OrangeBee-Components.html`。Windows 试点包提供同一页 `UI-GUIDE.html`。

## 0.10.0-pilot.4 · 设备接入与实时监控

打开「设备接入」看设备有没有持续更新，打开「实时监控 → 实时读数」看每项读数和核对结果。中断或过期的值显示为「—」。只有当时与独立参照比过的样本才会显示核对结果。点击「查看依据」可了解近期中断和保存情况。

添加设备从已有表格、设备手册、设备地址或橙蜂工程文件开始。可从「协议市场」或「添加设备」上传协议资料，诊断和部署在「设备工程」里。

Windows x64 试点包解压后双击 `Start-FieldDemo.cmd` 进入本机四台设备演示，或运行 `Start-Field.cmd` 创建空白现场工程。从点表、手册或已授权的现有数据源起步，查看只读范围、请求预算、原始数据、时间和质量，逐点留下参照读数。可导出交付检查、回退工程版本和离线恢复。工程部署后默认暂停。

保留 pilot.3 的修复，解决了多组停采时同一连接可能启动下一组轮询的问题。选中组统一切换，旧轮询即使在重启后返回也不会成为新读数。接入详情标出仍在结束的轮询，单组详情保留本进程因停采取消的轮询次数。参看 [停采与重启说明](live/FIELD.md)。

单点历史读取加速和保留容量预警继续可用。部署运维根据实际提交到本地的压缩块估算需求。默认保留目标 24 小时，实际用量受设备变化、采样周期、确认积压和磁盘空间影响。出现漏存时先对账，不再外推容量。

[操作和协议范围](live/FIELD.md) · [复测步骤](live/qa/README.md) · [结果与边界](live/qa/RESULTS.md) · [实施清单](design/product/TASKS.md)

以下版本说明对应原有工作台和各自的交付包。0.10 试点包使用上方的独立入口，不包含模型权重或早期版全部启动脚本。

## 流式工厂助手

Windows 包解压后双击 `Start-Bot.cmd`，通过 [工厂助手](live/BOT.md) 选择智谱 GLM-5.3 或已安装的本机 Qwen3。云端问答仅供本机模拟测试台。生产证据由 Rust 计算，通过 OpenUI 卡片显示。正式问答不会调用演练脚本。

## 0.9.0-dev.1 · OrangeBee View 与 OrangeBee Alarm

在 Rust 采集服务中选择累计计数器，按节拍比较目标与实际。断流时隐藏实时差额，恢复后可核对样本。报警支持三帧恢复复核、规则试算、接手和跨重启记录。Windows 本机版运行 `live/Start-View-Alarm.cmd`。[联调说明与限制](live/OPERATIONS.md)

## OrangeBee View × OrangeBee Alarm · 设计评审

[实时监控与报警管理设计、验收和复现说明](design/operations/README.md) 包含独立离线原型。以焊装早班为例，从产量差额进入异常证据、接手处置、恢复复核和交班摘要。使用模拟数据，Rust 规则通过 WebAssembly 在本机运行。该原型独立于现有采集服务。

## Industrial AI OS 0.8 · 边云同步

在「实时监控 → 设备状态 → 边云同步」查看 Edge 顺序归档、压缩、离线积压和接收端确认。Windows 本机联调版用 `Start-EdgeCloud.cmd` 启动两个 Rust 进程，在回环地址运行独立接收服务。已确认数据在 Edge 默认保留 24 小时，未确认块保留并按序补传。[配置、构建与复测步骤](live/EDGE-CLOUD.md)

## Industrial AI OS 0.7 · 模块导航与装配设计

01 设备接入、02 实时监控、03 报警管理、04 数字孪生采用模块内二级标签。从 04 数字孪生进入三维装配设计。支持 15 种标准件、离线 Qwen3 对话生成参数化组合件、拖动吸附、父子联动和只读测点绑定。项目可导出为 JSON。

[使用指南](live/README.md) 介绍 01 设备接入与协议生成、02 实时监控、03 报警管理、04 三维数字孪生。先在本机启动 12 台模拟设备，再用协议工坊生成第 13 台拧紧控制器的只读驱动。样本与故障测试均使用本机服务。

## 多设备快速接入

[运行与验证指南](live/README.md) 包含 Windows 启动方式、点表、断线与坏值测试、模型和源码构建说明。内置 12 种模板，支持现场清单校验与导出。Rust 可同时只读采集 Modbus TCP 和 HTTP JSON 设备。离线 Qwen3 识别问题，Rust 从采集帧计算结果。实机与 MES 尚未联调。

## 工程工作空间 · 独立离线版

构建后打开 target/OrangeBee-Edge.html。可从中文任务建立工程草稿，预览点表变更，复核后导出。详见 [工作空间使用与模型接入](console/WORKSPACE.md)。默认使用 Rust 本地意图分类和确定性校验，可选开发网关与设备采集隔离。旧版 index.html 和 standalone.html 仍保留。

## 设备接入工作台 · 第一阶段设计原型

设计见 [console/DESIGN.md](console/DESIGN.md)，下游接口提案见 [console/contract.json](console/contract.json)。本次在离线浏览器中运行 Rust/WASM，复用命令行校验代码。内置 ST02 合成数据，可在采集监测页模拟断线、暂停、坏值，或导入脱敏点表做版本比对。不会改变真实设备。

从仓库根目录执行以下命令，需预先安装 Rust、wasm32-unknown-unknown 标准库和 Node.js 22+。无第三方包。已验证工具链为 Rust 1.101.0 与 Node.js 24.24.0。

```sh
rustup target add wasm32-unknown-unknown
node console/build.cjs
node --test edge.test.js console/bridge.test.cjs console/workspace.test.cjs
cargo test --offline
node console/bench.cjs
```

双击 target/OrangeBee-Edge.html。先查看使用指南，再试“暂停数据”和“双枪换址”。浏览器版工作台不需要服务器。旧版独立校验页与下方 Rust 0.2 CLI 也可继续使用。命令行比对两份表，新增工作台才提供首次建表开关、人工复核和本地导出。两者共用 mapping.rs。

Rust 0.2 adds a native CLI to the 0.1 browser prototype. Validate one file or compare two revisions for added, removed and remapped sensor inputs. No third-party crates. The browser tool still runs independently and includes reviewed JSON export.

## Rust 0.2 快速开始

在项目根目录运行以下命令。Windows 解压版也可以直接把单个点表拖到 orangebee-edge.exe 上。在命令行比较时，旧版在前、新版在后。

```sh
cargo test --offline
cargo build --release --offline
cargo run --release -- --demo
cargo run --release -- before.txt after.txt
cargo run --release -- --bench
```

示例采用 UTF-8 的 CSV 文本。example.txt 故意保留三条提示。before.txt 和 after.txt 单独检查都能通过，对比时会指出两处换址。程序只读，不会修改点表。退出码 0 为通过，1 为校验失败，2 为输入或读取错误，3 为待复核变更。交互式终端下程序会等待回车，脚本可重定向标准输入或输出。

Rust 与浏览器版是两个独立入口。Rust 版提供比对，优先报告设备与属性格式错误，最多显示 30 条提示，接受 LF 或 CRLF。网页可勾选复核并导出 JSON。两者都不能替代现场确认。

## Performance / 本机基准

Windows x86_64，rustc 1.101.0，release 单线程。各组 30 次预热，300 次内存校验，时间含结果释放，不含生成数据、读盘或设备 I/O。Windows 进程峰值工作集观测约 5.34 MiB，二进制约 327 KiB。这些数字来自一次本机基准，无法代表目标工控机。运行 --bench 可复测。

|合成点数|P50 μs|P95 μs|P99 μs|
|---:|---:|---:|---:|
|5|1.30|1.30|1.40|
|1000|183.00|202.50|265.10|
|5000|925.50|1132.10|1336.50|

## Browser 0.1

An offline, dependency-free workbench for checking one-to-one industrial signal mappings before human review. Open index.html locally. Run `node --test edge.test.js` with Node 22+ to reproduce the synthetic welding-cell example. No network access, no model inference, no PLC connection. Licensed under [Apache-2.0](LICENSE).

## Try it
Open the conflict sample. Rows 2 and 3 share a temperature input, and row 4 reports milliseconds where seconds are expected. Load the corrected sample and review the mappings to unlock read-only JSON export. Editing the CSV resets review. Swapping two valid source addresses still passes static checks. Compare against a verified baseline before use.

## 三分钟复现
1. 浏览器打开 index.html，默认载入 5 个合成点位。第 2、3 行共用同一源地址，第 4 行单位与模板不符，共有 3 条提示。导出锁定。
2. 载入修正样例，对比两份点表。案例中第二把焊枪改用 DBD4，节拍源数据约定为秒。实际换算须先核实源值，不能简单改单位。
3. 复核后勾选并导出 JSON。修改任意字符后复核失效。若仅交换两把枪的地址，静态规则无法发现，要靠现场逐点核验。
4. 运行 `node --test edge.test.js`。用 `node build.js` 生成可独立打开的 standalone.html。

## 数据约定
五列固定为 asset,property,address,type,unit。UTF-8、无引号、逗号分隔，最多 5000 个点位和 50 万字符。编号和地址按 ASCII 字母开头，忽略大小写，源地址需有控制器前缀。示例仅支持一对一映射，合法共享传感器和别名需另行建模。只比对地址文本，不解析寄存器跨度、位偏移或协议。属性模板见 edge.js。

## 设计与边界
AI 或工程师均可提供候选点表，按同一组规则验证。原型未集成大模型。复核标记仅为浏览器端操作，不是身份签名或生产授权。导出文件只描述映射，不能直接下发。使用合成或脱敏数据，不提交现场地址、客户资料、任何凭据。开发计划见 ROADMAP.md。

## 许可证与贡献
本项目采用 [Apache License 2.0](LICENSE)。欢迎提交最小复现样例，说明预期、实际表现和运行环境。提交前请运行全部测试，并确保仅包含自造数据。请勿把实际产线截图或配置附在公开讨论中。
