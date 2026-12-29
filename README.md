# OrangeBee Industrial AI OS · OrangeBee Edge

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
