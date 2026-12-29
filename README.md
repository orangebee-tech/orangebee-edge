# OrangeBee Edge 0.1.0 · 橙蜂点表校验台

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
