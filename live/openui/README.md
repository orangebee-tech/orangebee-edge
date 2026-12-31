# 橙蜂工厂助手的 OpenUI 对话组件

基于 [thesysdev/openui](https://github.com/thesysdev/openui) 的 `@openuidev/lang-core` 1.4.3。Rust 服务负责采集、计算、每日简报和[模型连接](../BOT.md)。浏览器运行官方 OpenUI Lang 流式解析器，使用本项目的原生 DOM 组件。无运行时 CDN 或额外前端服务。版本和第三方许可见 `package.json`、`pnpm-lock.yaml` 和 `OPENUI-LICENSE.txt`。

## 一条回复怎样生成

1. 在 `src/brief.rs` 读取设备、当班计划和报警。回答的正文与组件共享同一次查询。简报保存生成时的快照，打开页面不会重算历史，手动追问重新读取。
2. `POST /chat-stream` 使用逐行 JSON。先发时间和模型名，再把上游 SSE 中的正式正文转换为 `delta`。有需要时发送经白名单核对的组件引用与本机快照，最后发 `done`。若有 `error`，必须标记回答未完成。独立的 `/snapshot-stream` 提供确定性快照测试，不参与模型对话。旧简报缺少 `blocks` 时沿用文字。
3. `cards.js` 通过 `createStreamingParser` 增量解析。正文先显示，组件在消息收全、名称和引用顺序验证后出现。引用只能指向本条的本机快照。设备名、报警描述和人员名通过 textContent 写入。没有模型代码、动态链接、任意函数或写设备的动作。
4. 用户可以停止回答、查看文字依据、追问或打开对应工作台。结构化内容不可解析时保留可读文字，传输中断时标明回答未收全。

例如同一次采集与生产查询的布局可以是

```text
root = Reply([part0,part1])
part0 = Fleet("fact0")
part1 = Progress("fact1")
```

| 组件 | 使用范围 | 交互 |
| --- | --- | --- |
| Fleet | 运行版 | 展开采集异常来源，区分未采集与待核查 |
| Progress | 运行版及演练 | 对照实际与同期计划。运行版的无效计数保持未知 |
| Incidents | 运行版及演练 | 查看未结、接手人和恢复待复核 |
| Replay | 运行版 | 核对相邻采集轮次与接收间隔 |
| Delivery | 离线演练 | 调整预计新增量，查看依据，发起新一轮试算 |
| Review | 离线演练 | 演练信号丢失和恢复后的核实分工 |

演练中订单、台账与异常使用合成样本。运行版不使用演练订单弥补真实订单与库存缺失。当前回复由 Rust 规则或演练脚本生成，尚未接入通用大模型。每日消息仅投递到本机工作区。

## 复现

已提供带许可的 `parser.min.js`。常规构建不依赖 pnpm。需要重新生成解析器时，在本目录执行 `pnpm install --frozen-lockfile --ignore-scripts` 和 `pnpm run bundle`。下面的命令在项目根目录执行，准备 Node.js 24、Rust、wasm32-unknown-unknown 和缓存依赖。

```powershell
node live/build.cjs
python design/product/build_review.py ../outputs/橙蜂OpenUI-工厂助手
cargo test --offline --locked --manifest-path live/Cargo.toml
cargo build --offline --locked --manifest-path live/Cargo.toml
cargo build --offline --locked --release --manifest-path live/Cargo.toml
node --test live/openui/cards.test.cjs live/operations.test.cjs live/review.test.cjs
```

## 验证结果

2026-12-30 本机测试台。手动模拟 12 条通道中的 ST02 通信中断，汇总回复有设备、进度和报警三块，11 台正常、1 台待核查，对应产量待核实。恢复后保留未结报警。停采重启再次查询复盘时显示第 1 轮到第 3 轮。重复保存 08:00 设置后同日仍只有 1 份简报。

桌面和 390 像素移动端已验证演练入口。将假设新增由 8 台改为 12 台，预计缺口由 4 台降至 0 台，已备仍为 28 台。另核对早班 338/360、恢复待复核、停止生成、菜单与折叠依据。未进行真人易用性试验、现场验证或性能压测。
