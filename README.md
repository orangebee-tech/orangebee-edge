![OrangeBee Edge · 橙蜂工业数据平台。模拟密封测试中，45 条越界样本处留出断点。](docs/images/edge.svg)

[English](README.en.md) · [快速开始](#快速开始) · [工作台](#工作台) · [技术架构](#技术架构) · [更新日志](CHANGELOG.md)

# 橙蜂智能 · 开源工业数据平台

**OrangeBee Edge** 是 OrangeBee Industrial AI OS 的边缘数据平台。它用 Rust 在工厂本地只读采集设备数据，保存原始读数、时间和质量。生产负责人可以看进度，班组可以追踪报警，工程师可以回到事发时的每一条记录。

**AI 时代，每一个工业软件都值得重新打造一次。** 在橙蜂，工程师可以从一份设备手册开始，班组可以从一句提问开始。系统负责核对样本、计算指标、保留依据，重要变更由人确认。即使没有大模型，采集、归档、报警和查询也能独立运行。

## 一次报警，四分钟的记录

模拟产线上的密封测试台出现了异常。泄漏量曲线中间空了一段。**是设备停了，还是这段数据不可信？**

从报警历史点击「查看触发测点趋势」，工作台会定位到泄漏量和报警前后各两分钟。480 次采样中，45 次超量程，另外 16 个测点仍在更新。此时能确定的是泄漏量读数无效。要判断产线是否停机，还需要设备运行信号。

![密封测试台的报警回查。越界段断开并标红，恢复后重新连线。](docs/images/incident.png)

**435 条有效读数** 的均值为 **0.3732506 mL/min**。打开[这段曲线的 480 条模拟样本](docs/examples/tc03-leak.csv)，对第二列求平均即可复算。第一列是距查询起点的毫秒数，第三列是质量。有效的零值保留，超量程的值留空。

[查看验证记录](live/qa/RESULTS.md) · [了解查询与导出](live/TIME-SERIES.md)

## 快速开始

**当前源码 `0.10.0-pilot.10`** 自带 4 台模拟设备、6 个采集组和 17 个测点，可在没有 PLC 和模型服务的电脑上试用。以下命令适用于Windows x64 上新开的 PowerShell 窗口，需要 Git、Node.js 22+ 和通过 rustup 安装的 Rust 工具链及其本机链接器。首次构建需要下载依赖。

```powershell
git clone https://github.com/orangebee-tech/orangebee-edge.git
cd orangebee-edge
rustup target add wasm32-unknown-unknown
node live/build.cjs
$env:OB_PORT = "7481"
$env:OB_LAB_SLOT = "ephemeral"
$env:OB_LOCAL_ONLY = "1"
cargo run --locked --release --manifest-path live/Cargo.toml -- --lab data/preview
```

如果 7481 已被占用，把 `OB_PORT` 改成空闲端口，并同步修改下方链接的端口。

1. 打开 [本机工作台](http://127.0.0.1:7481/#edge)，在「设备管理」选择「启动采集」，核对模拟设备与只读范围后确认。
2. 在「实时监控 → 实时读数」找到「伺服压装机 · 压装力」，点「趋势」。切换原始记录和分钟统计，展开任意一分钟核对明细。
3. 在「设备管理 → 模拟故障」选择「泄漏量超出量程」。出现报警后点「恢复模拟设备」，再从「报警管理 → 历史记录」回查这次事件。

**Windows 便携版**　[下载已发布版本](https://github.com/orangebee-tech/orangebee-edge/releases)。完整解压后双击 `Start-Preview.cmd`。请核对下载页的版本号，体验本文的时序查询和新版导航请使用 `pilot.10` 源码或对应版本的包。

## 工作台

| 工作场景 | 操作入口 | 可以核对的结果 |
| --- | --- | --- |
| 交班前掌握变化 | [工厂助手](live/BOT.md) | 查看每日简报，配置模型后可继续追问进度和未结报警。 |
| 设备投运前验证 | [设备接入](live/PROTOCOL-IMPORT.md) | 从手册、点表或报文生成只读配置，对照样本复算，检查变更后再部署。 |
| 生产中跟踪进度 | [实时监控](live/TIME-SERIES.md) | 比较计划与实际产量，查看读数和趋势，区分零值、失效与断流。 |
| 异常时协同处置 | [报警管理](live/OPERATIONS.md) | 接手事件、回看原始读数、复核恢复条件，再由人关闭。 |
| 调整产线布局 | [数字孪生](live/EXPERIENCE.md) | 用标准件和自定义件搭建工位，绑定信号并回放。没有实时数据也可编辑装配。 |

![数字孪生装配设计，标准件库、三维场景和装配助手](docs/images/assembly.png)

<details>
<summary><strong>查看实时监控界面</strong></summary>

![本机模拟线的设备状态和读数质量](docs/images/watch.png)

设备管理和协议市场集中在「设备接入」。监控、报警和孪生各自保留固定页签。右上角齿轮集中管理存储策略、备份与恢复、工作台设置。

</details>

### 从一份设备资料开始

下载 [Modbus 手册](live/examples/modbus-manual.pdf)、[寄存器表](live/examples/registers.xlsx) 或 [定长 TCP 报文](live/examples/fastener.json)，在「设备管理 → 添加设备」导入。检查字段、字节序和单位，使用独立样本核对读数，再决定是否应用。

[协议市场](live/PROTOCOL-MARKET.md) 收录 1,377 条标准题录，其中 17 个具体版本提供配置、样例或报文校验入口。可检索的题录、已实现的驱动和现场验证分别记录。实际支持范围见[现场手册](live/FIELD.md)。

## 技术架构

| 环节 | 设计与边界 |
| --- | --- |
| 采集 | 生产侧默认只读。每帧保留测点、时间、质量和配置版本。断流时隐藏旧值，信号恢复后仍需核对生产状态。 |
| 存储 | 有界队列汇入单个写入器。可选顺序日志后压缩或内存压缩后写入。默认本地保留目标 24 小时，可在系统设置中调整。 |
| 同步 | 按序上传压缩块，接收端提交后确认。离线时优先保留未确认块，容量不足时报告漏存风险。[边云联调](live/EDGE-CLOUD.md) |
| 查询 | 按测点和时间查询本机已提交数据，支持原始值、秒级至小时级汇总、分页与导出。不同配置和单位分开统计。 |
| AI 与权限 | 模型辅助问答与设计，Rust 服务负责计算和权限校验。助手没有设备写入、修改阈值或代签关闭报警的权限。 |

本仓库包含 Edge 和一体化工作台。[OrangeBee View](https://github.com/orangebee-tech/orangebee-view) 与 [OrangeBee Alarm](https://github.com/orangebee-tech/orangebee-alarm) 也可独立构建，与 Edge [在本机联调](live/qa/README.md#三个独立程序联调)。

## 工程验证

本次 Windows 本机短测中，压装力历史分 47 页读出 **35,203 条记录**，帧号无重复。断线补传测试中，两种写入模式各提交 28 帧，回环接收端各保存 28 帧。以上是合成数据的功能验证，生产吞吐、长期稳定性和仪表精度仍需现场复测。

[测试步骤](live/qa/README.md) · [验证结果](live/qa/RESULTS.md) · [版本说明](RELEASE_NOTES.md) · [产品设计](design/product/PRODUCT.md) · [实施清单](design/product/TASKS.md) · [早期工具](LEGACY.md)

## 参与项目

欢迎提交协议样本、设备适配和故障复现。请注明协议版本、预期读数、实际结果和复测步骤，仅使用合成数据或已授权的脱敏资料。源码采用 [Apache License 2.0](LICENSE)。

[橙蜂智能](https://github.com/orangebee-tech) · [提交问题](https://github.com/orangebee-tech/orangebee-edge/issues) · [查看源码](live/src)
