# OrangeBee Edge 现场试点复测

## 三个独立程序联调

`check_split.py` 验证 Edge、View 和 Alarm 三个发布程序，使用独立临时目录、合成工程和本机回环通信。需要本目录的 Python 依赖。请保持 18581–18583 和 15641–15643 空闲。脚本不会复用或关闭已有的服务。

在 Edge 源码仓库根目录打开 PowerShell。假设三个 Windows 包已分别解压到同级目录的 Edge、View、Alarm 文件夹，结果文件尚不存在。

~~~powershell
python -X utf8 live/qa/check_split.py ../Edge/OrangeBee.exe ../View/OrangeBeeView.exe ../Alarm/OrangeBeeAlarm.exe ../split-result.json
~~~

核对报告中的 `ok`、三个程序的 SHA-256 和 10 项检查。覆盖停采、4 台设备的 17 项读数、计数计划、单点异常、通信中断、重复接手和提前关闭、恢复待复核、源时间过期、Edge 离线与重启恢复。跨仓库脚本随源码提供。客户端还分别提供自身的 Rust 和 Node.js 测试。

## 工作台回归

0.10.0-pilot.10 的导航、时序读写、离线补传和启动验证见下文。旧版测试记录单独保留。协议样本验证另见[协议市场复测](#协议市场)。先读 [现场手册](../FIELD.md) 与 [本机实测记录](RESULTS.md)。复测用脱敏合成数据、程序间真实协议通信和独立核对逻辑。Windows 运行版无需安装 Python、Node.js 或模型。

## 导航和原位切换

在仓库根目录构建界面并核对路由、固定页签、键盘焦点与工作台入口。

~~~powershell
node live/build.cjs
node --test live/qa/navigation.test.cjs live/qa/interaction.test.cjs live/qa/timeline.test.cjs
~~~

### 时序读写与模块隔离

在 Windows 便携包或相同编译结果上运行回环检查。脚本使用临时工作区，不访问现场设备。以下命令在仓库根目录运行。

~~~powershell
python -X utf8 live/qa/check_timeline.py live/target/release/orangebee-live.exe timeline-result.json
python -X utf8 live/qa/check_access.py live/target/release/orangebee-live.exe access-result.json
python -X utf8 live/qa/check_sync.py live/target/release/orangebee-live.exe sync-result.json
~~~

- 时序测试使用 17461 和临时模拟端口。核对日志可查、并发写入期间翻页不重复、左右区间不重计、跨页汇总、封块前后相同、重启恢复、更改保留期、内存压缩写入和过期版本拒绝。
- 权限测试核对查看人员、班组成员、工程师均不能修改全局存储策略，负责人可以保存。同步测试覆盖两种编码的确认丢失、离线积压、重发与回读。
- 在 320、390、740、995、1280、1440 和 1920 像素宽度检查主导航、页签、系统设置和右侧操作。核对空白、运行中、停止采集时监控、报警和孪生正文与问号帮助均无添加设备、配置调试或启动引导。没有信号时仍能打开装配设计。
- 连续切换趋势测点与时间范围，导出最后一次读取的结果。按各段有效数加权重算均值，点一段回看明细，并核对报警跳转使用原来的触发测点。操作参考[时序数据说明](../TIME-SERIES.md)。

在空白工作区和带设备的本机模拟工作区分别按[页面表](../EXPERIENCE.md)核对。依次点击四个模块和所有页签，重复点击当前页签。观察每个模块的顺序、位置及唯一选中项。检查从「设备管理 → 配置工具」进入点表管理，返回设备列表，刷新详情与浏览器前进后退。再从助手进入实时读数、返回助手，确认浏览器标签数量和未发送的草稿。以上动作均无需启动采集。

在本机测试副本切换「系统设置 → 工作台设置 → 页面切换」的三个选项。流畅时观察页签滑块、按下与焦点。连续切换不应排队，停在当前页时数据刷新不得重播动画。系统限制动态效果时检查无位移。立即切换时检查没有过渡。恢复测试前的选择。

在「工位绑定」选择同一个采集组两次，复核两个工位都有提示且无法保存。改选后切到历史回放再返回，检查草稿。分别测试撤销、保存、刷新后再打开。用窄屏检查「装配设计」的零件栏、画布和属性区都可操作。所有配置修改都在独立测试工程进行。

## 协议文件接入

在仓库根目录执行。第一个命令检查表格、PDF 行、帧格式与分组。第二个命令以临时目录和本机回环端口测试打包程序，输出 JSON 与独立 Rust 样例解码器。要求 17495 端口和一个未占用的演示槽位。示例使用槽位 3，测试前确认该槽位可用，冲突时使用 0–4 中的其他空闲槽位。仅编译下列命令从仓库自带合成样例产生的驱动。

```powershell
node --test live/qa/protocol.test.cjs
python -X utf8 live/qa/check_protocol.py $exe ../protocol.json 3
rustc --edition=2021 --test ../protocol-driver.rs --crate-name protocol_example -C linker=rust-lld.exe -C linker-flavor=ld.lld -o ../protocol-example.exe
& ../protocol-example.exe
```

已有预览占用 7471 或 7472 时，可用 `python -X utf8 live/qa/check_windows.py $exe ../launchers.json --isolated` 验证临时复制的启动脚本，仅更换本机端口为 17491 与 17492 并使用空闲的演示槽位 3。先关闭由同一轮测试启动的槽位 3 模拟台。

同时运行 `check_access.py` 复核上传与试读的角色权限。浏览器中按[接入指南](../PROTOCOL-IMPORT.md)分别上传 PDF、表格和报文，验证手册行号、待核对、修正、重新导入、只读试读、停采和回退。PDF 的浏览器解码和本机循环检查分开验收。

## 组件与本机对话

离线组件样例和登录页与运行界面共用 `live/industrial.css`。构建后运行 `node --test live/qa/industrial.test.cjs`。对照设备身份、质量、精度、空值、文字对比度、键盘焦点、导航目的地与样例隔离。

本机安装了离线模型的测试环境可运行下列命令，路径分别为当前发布程序、模型文件夹和新结果文件。脚本创建临时模拟工程并在完成后退出，需独占 18439 和 15631–15633。仅连接本机。输出仅包含本次合成样例与模型回答。

```powershell
python -X utf8 live/qa/check_local_cards.py $exe $modelDir ../local-cards.json
```

对照未采集、无计划、无报警、无采集记录和单点异常五种状态。测试还会核对本机记录卡在第一段模型文本之前交付。模型只负责流式文本。根据提问选择有限的本机记录卡，数值由平台在提问时固定。模型语言质量需要另行审阅。

## 从哪里开始

1. Windows x64 试点包解压到一个可写的新目录。使用 `Start-FieldDemo.cmd` 演练，或打开 `Start-Field.cmd` 进入初始空白工程。两个工作区和原有站点相互隔离。现场默认停采。
2. 从「设备管理 → 配置工具 → 接入详情 → 交付检查」导出开班、故障和交班时的检查单。双击本目录 [handover.html](handover.html) 即可离线复核，打开时先显示一组本机演练记录。点「导入检查单」一次选中 2 至 48 份同一工程、同一版本的文件。页面只处理本地文件。
3. 复核页按组显示有效测点、轮次、最长缺口、间隔 P99、跳过周期、报警和对照记录。重启、基准回退或运行时长异常会中止相关计数相减，归档游标回退会让整体差值显示待核。工具无法确认两份文件来自同一台边缘实例，也不能仅凭快照推断整段正常。检查单包含工程标识，按现场规则保管。

## 先检查读数和核对结论

在仓库根目录运行以下短测。替换可执行文件路径，保持 18434、18438、15631 至 15633 空闲。使用独立临时目录和本机模拟源。无需长时间采集。

```powershell
node live/build.cjs
node --test live/qa/daily.test.cjs live/qa/industrial.test.cjs
python -X utf8 live/qa/check_daily.py .\Windows\OrangeBee.exe
python -X utf8 live/qa/check_daily_lab.py .\Windows\OrangeBee.exe
```

分别验证数值判断、两台 Modbus 设备的核对记录、四台设备的断线和局部异常。停采、重启、旧样本晚到和较早样本后提交都要复查。模拟结果不能用作现场准确率。

## 再验证批量停采

从项目根目录运行 `python -X utf8 live/qa/check_stop.py ..\Windows\OrangeBee.exe ..\stop.json --loops 62`。默认使用本机 18388 和动态分配的模拟端口。程序只在临时目录生成工程和数据。每轮先让 100 个模拟站全部在线，四条连接各读 25 站，每站 100 个 FC03 寄存器，采集周期 100 ms。第一轮、最后一轮同时延迟四条连接的响应，直到停止指令返回。确认旧轮询可见，返回后不会进入采集序列。另用四个站检查部分停止、重复命令、过期成员、应答未返回前立即重新启动，并在历史里排除特设的旧值 65001。

每轮确认同一连接最多一个未接收的源端读取，差额和取消的轮询分开核对。这个上限只用于此处每轮一笔读取的 FC03 布局。响应端 Python 收到请求的时间可能晚于停采确认，不代表请求的实际发出时间。验收还需核对已接收帧、提交、未提交、漏存和独立源记录。

## 其他独立验证

查询对照需要上版和本版两个程序。只在隔离回环中启动，先核对可用磁盘和端口。下面的 `$exe` 指向解压到独立目录的本版 Windows 程序，`$py` 是安装了本目录依赖的 Python。

```powershell
& $py -X utf8 live\qa\check_export.py $exe ..\Windows\OrangeBeeHistory.exe ..\history-export.json --seconds 1250
& $py -X utf8 live\qa\check_capacity.py $exe ..\capacity.json
& $py -X utf8 live\qa\check_series.py ..\pilot1\OrangeBee.exe $exe ..\series.json --seconds 360 --runs 3
& $py -X utf8 live\qa\shift_soak.py $exe ..\short-target --seconds 95 --step 5 --port 18380 --keep-hours 24 --quota-mib 512 --verify-history
& $py -X utf8 live\qa\shift_soak.py $exe ..\extended --seconds 57600 --step 15 --port 18380 --keep-hours 24 --quota-mib 8192 --verify-history
```

- `check_export.py` 使用 18383，验证真实只读导出、断线、交互操作、个人授权、重复导出、缺项与公式处理，并通过独立模拟响应验证清理、重复、冻结水位与换版中止。1250 秒样例要取得超过 12,000 条记录。
- `check_capacity.py` 使用回环端口 18381。先用 8 MiB 的逻辑配额故意达到限额，检查提前提醒、85% 告警、首次漏存、预测暂停和重启。再用大配额核对顺序日志场景。两组均不填满实际磁盘。
- `check_series.py` 使用 18379。先用基线程序采集同一段变化数据，再关闭进程。每轮复制已关闭的归档，校验副本摘要并交替启动两版。比较整段、头尾小窗与空区间，逐页对比游标和全部返回字段。HTTP 时长含客户端 JSON 解析，不含额外的逐页校验。系统缓存不受控制。
- `shift_soak.py` 的长测可选其他本机端口、目标时长和配额。建议为 16 小时样本单独准备 20 GiB 可用临时空间，保留 1 GiB 保护线。启用 `--verify-history` 时，整个窗口必须短于保留期。结束后核对单点完整序列和独立生成的每个读数，记录页数与时间。旧版默认的 1 小时滚动测试命令仍有效。

## 一条命令重跑

在独立试验机上执行。以下示例从源码根目录开始，假设 Windows 试点包解压在同级的 `Windows` 目录。请用新的输出目录。Python 3.12 已验证，依赖由独立虚拟环境提供，离线环境可预先准备依赖。本机需有空闲端口和试验磁盘空间。

```powershell
python -m venv .venv
$py = '.\.venv\Scripts\python.exe'
& $py -m pip install -r live\qa\requirements.txt
$exe = '..\Windows\OrangeBee.exe'
& $py -X utf8 live\qa\replay.py $exe ..\review-01
```

- 默认运行 12 个本机程序测试。有 Node.js 时，还会用故障样例验证交付复核工具。`checks.json` 记录每项退出码和执行文件摘要。只重复部分测试时可附 `--only bulk site pi https`。
- 关闭演示版后在独立环境附 `--launchers` 可复测带中文和空格的路径、启停脚本和账号初始化。测试需独占 7471、7472 与 15601–15603。脚本启动前会检查端口，检测到占用会退出。
- 离线模型测试可附 `--model-dir <已安装且可信的目录>`，其下需有 `qwen3.gguf`、`llama-server.exe` 与相应运行库。未指定则测规则、人工映射、原始字节复算和发布阻断，不会下载权重。
- 请勿使用 Python 优化开关。脚本依赖断言，独立试验台只监听回环地址，使用临时工程、一次性证书和随机令牌。启动的试验进程会被关闭或在故障用例里强制结束。不得把脚本指向生产服务或改成现场地址。运行后先检查失败日志，再决定是否可以共享。

| 脚本 | 主要验证点 |
|---|---|
| `check_site.py` | 点表、只读范围、工艺参数、PLC 与网关、OPC UA 信任与订阅、质量与时间、见证样本、恢复和回退 |
| `check_bulk.py` | 随包样例、100 站 1 万点 CSV 与 XLSX 一致，部署后停采，重导摘要一致 |
| `check_manual.py` | 地址基准、错字序、单位和人工复核，模型仅建议列 |
| `check_pi.py`、`check_https.py` | 独立 PI Web API 协议夹具和本机 TLS 服务，拒绝不受信任的 CA、错误主机名和跳转 |
| `check_access.py`、`check_windows.py` | 个人会话、授权设备、拒绝留痕、重复命令、名册、启动脚本 |
| `check_isolation.py` | 两条独立总线，一条增加 420 ms 延迟后断联。另一条的采集序号、报警、读数和调度单独核对 |
| `check_alarm.py`、`check_backup.py` | 30 组反复故障，事件恢复，独立工程冷备还原。若有先前构建，可额外传入旧 EXE 比较 |
| `check_sync.py`、`check_limits.py` | 两种写入模式，接收成功但丢回执、断网、进程强停、队列和配额不足、恢复后核账 |
| `check_queries.py` | 采集中串行查询接口和历史，含 HTTP 与 JSON 解析，无页面绘制 |
| `handover.test.cjs` | 交付复核输入校验、跨工程与轮次隔离、数据缺失、报警与漏存。可指定环境变量 `OB_HANDOVER_FIXTURES` 指向 `isolation-snapshots` |

## 运行量和数据保留

这些测试默认为本机受控输入，使用独立数据目录。建议在独立试验机逐个执行，记录其他并行任务。短时间试验只验证对应时段，超过容量的故障场景会故意产生拒收，需保存完整记录。

```powershell
& $py -X utf8 live\qa\compare_profiles.py $exe ..\profiles 120 200
& $py -X utf8 live\qa\load_site.py $exe 3900 ..\retention.json packed 1 12288 430 burst 512
& $py -X utf8 live\qa\shift_soak.py $exe ..\dry-run --seconds 120 --step 15
```

- `compare_profiles.py` 发起 14 轮试验，每轮 120 秒。按日志和内存预压缩分组，单连接 100 站、每站 100 点、1 秒周期。在同起和十批错峰两种布置下各做三轮，最后各追加一轮 8192 帧队列。这里的 `burst` 表示同一时刻启动站号，与归档注入的集中突发含义不同。验收时还要检查超周期、缺口以及源端真实吞吐。
- `load_site.py` 参数顺序为应用、秒数、结果路径、归档模式、保留小时数、队列帧数、端口偏移、时序、单批帧数。重复值较多。每 3 秒观测实时状态，停止后排空并对账。计算吞吐时去掉初始已读取的帧，展示的总帧数含首帧。缩短至 1 小时保留，只为跨过清理边界。
- `shift_soak.py` 用四条独立回环连接，每条 25 个模拟站，按秒更新每站 100 个寄存器。每站标识和读序号由对端生成，响应间隔从对端收到的请求计时。每次轮换检查一站的 100 个工程值。最终逐站核对响应与采集帧、排空队列后核对本机提交。末尾对账一致无法证明原始设备在采集间隔内没有事件。`--seconds 57600 --step 15` 可做连续两个八小时的试验，启动时请预留空间，工具在过低可用空间时中止。使用 1 小时保留、320 MiB 逻辑配额。`result.json` 的 `finished` 为真才表示完整完成。`samples.jsonl` 提供时间序列。开头、中点、末次快照可直接放入交付复核页。
- 容量按本机实际压缩后每秒新增字节估算。选稳定且尚未发生清理的代表时段，统计起止已封块字节差和秒数。所需数据配额约为每秒压缩字节乘以保留秒数与预计离线积压秒数之和。对低压缩工况留足余量，另算活跃日志、数据库页、报警、系统盘与备份。默认 512 MiB 无法保证高负载保留满 24 小时，未确认上行块优先保护。

## 编译与内部归档探针

构建可见 [现场手册](../FIELD.md)。示例使用 Windows GNU 目标和缓存依赖。常规 MSVC 工具链按本机环境使用 `cargo test --locked --release --manifest-path live/Cargo.toml`。检查 Cargo 选中的测试程序，禁止把应用本体当成测试入口。

```powershell
.\live\build-windows.cmd --offline
cargo test --offline
$env:OB_TEST_BIN = (Resolve-Path live/target/release/orangebee-live.exe).Path
node --test edge.test.js console/bridge.test.cjs console/workspace.test.cjs live/assembly.test.cjs live/review.test.cjs
node design/operations/build.cjs
node --test live/operations.test.cjs live/openui/cards.test.cjs design/operations/check.test.cjs live/qa/handover.test.cjs live/qa/budget.test.cjs
node live/sync.test.cjs $exe
$build = cargo rustc --locked --offline --manifest-path live/Cargo.toml --release --tests --message-format=json -- -C linker=rust-lld.exe -C linker-flavor=ld.lld
$probe = ($build | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.profile.test -and $_.executable -and $_.target.name -eq 'orangebee-live' } | Select-Object -Last 1).executable
if (-not $probe) { throw 'Test executable missing' }
& $probe
& $py -X utf8 live\qa\check_writer.py $probe $exe ..\inject.json
```

`check_writer.py` 分两种模式共 30 轮，用发布优化级别的独立 Rust 测试程序直接注入归档队列。每轮四个注入线程，云端使用正式程序的回环接收器。每秒 1 万帧、每帧 4 个值，持续 5 秒，均匀和每秒前 100 毫秒集中两类各复跑三次，另测更高压力。`deep` 队列为 8192 帧，`reserve` 为 12288，`large` 批量为 512。对已保留的数据逐块复核校验、序号、记录数和接收端确认。数据产生速度超过归档能力时存在拒收。注入结果不能替代真实协议吞吐。

## 打包与现场试点

构建后可运行 `python -X utf8 live/qa/distribute.py ..\new-release`，新目录中生成运行包、源码包和许可证清单。只生成源码时先建一个独立空目录并追加 `--source-only`。组包只使用白名单，不要直接压缩已运行的工作区。补充复核工具和报告可独立分发。第三方组件及工具链许可见 `THIRD-PARTY.md`。

现场接入前请由项目负责人确认只读范围、协议、站号、允许负载与恢复窗口。先核对设备的正常、变化及故障记录，再做有监护的旁路观察。与独立台账逐班核对，出现源端未知、漏存、报警丢失或干扰设备时，记录时间和范围并按批准流程停采。72 小时旁路和 7 天扩围均为试点建议。
## 交付校验

`source-files.txt` 仅列出经过审阅、允许加入源码包的路径。新增文件时逐项核对，不能把现场 Excel、账号、配置导出、归档、访问策略和模型素材纳入清单。受控环境中可用以下命令核对同一份源码的运行包和源码包。

```powershell
python -X utf8 live/qa/check_distribution.py ..\new-release --tree
Get-FileHash ..\new-release\OrangeBee-Edge-Windows-x64.zip -Algorithm SHA256
```

在刚解压出来的源码根目录使用 `--tree` 可逐文件核对。代码有换行符转换或后续改动时请先确认本地差异。仅检查两份压缩包时去掉 `--tree`。脚本检查目录、CRC、清单、共同文件、已知凭据格式和组件数量，不能代替人工审阅和签名验证。

## 协议市场

从仓库根目录运行。在 Windows 上将第二个参数换成本次发布包的可执行文件路径，也可直接测试本地 release。

    node live/build.cjs
    node --test live/qa/market.test.cjs live/qa/navigation.test.cjs
    cargo test --locked --offline --manifest-path live/Cargo.toml
    cargo build --locked --offline --release --manifest-path live/Cargo.toml
    python live/qa/check_market.py live/target/release/orangebee-live.exe market-result.json

验收程序只使用本机回环地址、临时空工程和临时账号。测试压缩目录与源码快照一致，核对实际打包时的 12 组报文、47 个反例以及四种角色。结束时清理测试工程。另运行 check_national.py、check_sl651.py 验证原始样例和生成的 Rust 代码。目录选取和更新方法见 [协议市场说明](../PROTOCOL-MARKET.md)。
