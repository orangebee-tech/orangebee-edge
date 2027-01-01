![OrangeBee Edge. A trace from a simulated leak tester shows a gap for 45 out-of-range readings.](docs/images/edge.svg)

[简体中文](README.md) · [Quick start](#quick-start) · [Workbench](#workbench) · [Architecture](#architecture)

# OrangeBee Edge

**An open-source industrial data platform built in Rust.** OrangeBee Edge collects read-only signals on the factory floor and keeps the original values, timestamps, quality flags and configuration revisions together. A shift lead can open an alarm and inspect the samples behind it without sending plant data to a cloud service.

Edge is the local data layer of **OrangeBee Industrial AI OS**. Engineers can import a device manual to draft a configuration. Operators can ask about a shift in plain language. The workbench checks sample frames and calculates results. People review changes before applying them. Collection, storage, alarms and queries run without an AI model.

## Four minutes behind one alarm

A leak tester on the simulated line stopped reporting a valid flow rate. Did the line stop?

Opening the alarm takes the operator straight to the affected signal, two minutes before and after the event. Of 480 readings, 45 were outside the configured range. The other 16 signals continued to update. The evidence establishes a problem with this reading. A production stop would require independent evidence from a machine state or counter.

![Leak rate history. The red mark identifies invalid samples. The line resumes at the next valid reading.](docs/images/incident.png)

The chart leaves a gap. **435 valid samples** contribute to a mean of **0.3732506 mL/min**. To reproduce it, open the [480 simulated samples](docs/examples/tc03-leak.csv) and average the second column. The other columns show elapsed milliseconds and signal quality. Measured zeros count. Out-of-range values are blank.

[Test evidence](live/qa/RESULTS.md) · [Storage and query guide](live/TIME-SERIES.md)

## Quick start

The **`0.10.0-pilot.10`** source includes a loopback lab with four simulated machines, six acquisition groups and 17 signals. No PLC, model server or API key is required. Use a fresh PowerShell session on Windows x64 with Git, Node.js 22+, rustup, Rust and a native linker. The first build downloads dependencies.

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

If port 7481 is in use, choose a free port for `OB_PORT` and use the same port in the address below.

1. Open the [local workbench](http://127.0.0.1:7481/#edge). Under **设备管理** (Devices), select **启动采集** (Start), review the read-only scope and confirm.
2. In **实时监控 → 实时读数** (Live readings), find **伺服压装机 → 压装力** (Press force). Open **趋势** (Trend) and switch from raw readings to minute aggregates. Open a minute to inspect the samples.
3. Under **设备管理 → 模拟故障**, select **泄漏量超出量程** to simulate a bad reading. Once the alarm appears, choose **恢复模拟设备**. Open **报警管理 → 历史记录** to trace the event.

**Windows builds** are available from [Releases](https://github.com/orangebee-tech/orangebee-edge/releases). Extract the archive and run `Start-Preview.cmd`. Check the version on the download page. The navigation and history features shown here require the `pilot.10` source or a matching build. The current workbench and most technical guides are in Chinese.

## Workbench

| Task | Workspace | What to verify |
| --- | --- | --- |
| Start a shift | [Factory assistant](live/BOT.md) | Read a daily brief. With a model connected, ask about output or outstanding alarms. |
| Commission a device | [Device access](live/PROTOCOL-IMPORT.md) | Generate a read-only configuration from a supported manual, register table or frame. Replay samples and review the changes. |
| Track production | [Live monitoring](live/TIME-SERIES.md) | Compare output with the plan. Check whether a reading was zero, invalid or missing. |
| Resolve an incident | [Alarm management](live/OPERATIONS.md) | Take ownership, review the triggering data, verify recovery and close the event manually. |
| Lay out a cell | [Digital twin](live/EXPERIENCE.md) | Assemble standard or custom parts before signals are available, then bind them to stations and replay history. |

![The assembly editor with a parts library, a 3D cell and the assembly assistant.](docs/images/assembly.png)

<details>
<summary><strong>See the live monitoring screen</strong></summary>

![The local lab shows four machines and 17 readings with data quality indicators.](docs/images/watch.png)

Device configuration stays in Device access. Monitoring, Alarms and Digital twin have fixed tabs. The settings menu brings together storage policy, backup, restore and workbench preferences.

</details>

### Try a protocol sample

Import the [Modbus manual](live/examples/modbus-manual.pdf), [register table](live/examples/registers.xlsx) or [fixed-length TCP frame](live/examples/fastener.json) using **设备管理 → 添加设备**. Check field offsets, byte order and units against independent readings before deployment.

The [protocol catalog](live/PROTOCOL-MARKET.md) lists 1,377 standards records. Seventeen specific versions have configuration tools, examples or frame checks. Catalog entries, implemented drivers and field acceptance are tracked separately. See the [field guide](live/FIELD.md) for supported operations.

## Architecture

| Layer | Behavior |
| --- | --- |
| Acquisition | Read-only by default. Frames keep timestamps, signal quality and configuration revisions. A lost connection hides stale readings. Production recovery requires its own confirmation. |
| Storage | A bounded queue feeds a single writer. Choose sequential journaling with later compression or compress batches in memory before committing. The default local retention target is 24 hours. |
| Replication | Compressed blocks are sent in order. The receiver acknowledges after commit. Unacknowledged blocks take priority during outages. [Loopback setup](live/EDGE-CLOUD.md) |
| Queries | Read committed local history by signal and time. Inspect raw values or aggregates from one second to one hour, page through results and export. Incompatible units and configuration revisions stay separate. |
| AI and permissions | Models assist with questions and designs. Rust computes the results and enforces permissions. The assistant cannot write to devices, change thresholds or sign off an alarm. |

This repository ships Edge and the integrated workbench. [OrangeBee View](https://github.com/orangebee-tech/orangebee-view) and [OrangeBee Alarm](https://github.com/orangebee-tech/orangebee-alarm) can also be built independently and [tested together](live/qa/README.md#三个独立程序联调).

## Verification

One local Windows run exported **35,203 press-force records** over 47 pages without duplicate frame IDs. A separate disconnect test committed 28 frames in each write mode. The loopback receiver stored 28 in each case. These short synthetic runs test behavior. Sustained throughput, plant uptime and instrument accuracy require separate field validation.

[Test procedures](live/qa/README.md) · [Results](live/qa/RESULTS.md) · [Release notes](RELEASE_NOTES.md) · [Changelog](CHANGELOG.md) · [Product design](design/product/PRODUCT.md) · [Roadmap](design/product/TASKS.md) · [Early tools](LEGACY.md)

## Contributing

Protocol samples, device integrations and reproducible bug reports are welcome. Include the protocol revision, expected readings, observed results and steps to reproduce. Use synthetic data or authorized, redacted samples only. Licensed under the [Apache License 2.0](LICENSE).

[OrangeBee](https://github.com/orangebee-tech) · [Open an issue](https://github.com/orangebee-tech/orangebee-edge/issues) · [Rust source](live/src)
