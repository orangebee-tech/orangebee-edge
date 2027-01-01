// SPDX-License-Identifier: Apache-2.0
// Wired M-Bus RSP_UD (mode 1). No request, addressing or write procedure.
// Variable records keep their full DIF/DIFE/VIF descriptor. A new scale, meter,
// medium, tariff or storage number is a new profile, even at the same address.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Meter {
    pub id: u32,
    pub manufacturer: Option<u16>,
    pub version: Option<u8>,
    pub medium: u8,
    pub records: Vec<Vec<u8>>,
}
fn decimal_le(bytes: &[u8]) -> Check<i64> {
    let mut n = 0i64;
    for &b in bytes.iter().rev() {
        let (hi, lo) = (b >> 4, b & 15);
        if hi > 9 || lo > 9 {
            return Err("水表 BCD 中出现非十进制数位".into());
        }
        n = n * 100 + i64::from(hi * 10 + lo)
    }
    Ok(n)
}
fn meter_value(bytes: &[u8], bcd: bool) -> Check<i64> {
    if !(1..=4).contains(&bytes.len()) {
        return Err("水表数据长度异常".into());
    }
    if bcd {
        return decimal_le(bytes);
    }
    let mut out = if bytes[bytes.len() - 1] & 128 == 0 {
        [0; 4]
    } else {
        [255; 4]
    };
    out[..bytes.len()].copy_from_slice(bytes);
    Ok(i64::from(i32::from_le_bytes(out)))
}
struct MeterData {
    meter: Meter,
    access: u8,
    fields: Vec<Field>,
    cells: Vec<Cell>,
}
impl MeterData {
    fn add(
        &mut self,
        descriptor: &[u8],
        name: String,
        unit: &str,
        exponent: i8,
        raw: &[u8],
        bcd: bool,
    ) -> Check<()> {
        if self.cells.len() >= 32 {
            return Err("单帧水表最多核对 32 条记录".into());
        }
        if self.fields.iter().any(|f| f.name == name) {
            return Err("水表记录含义重复，请核对通道、费率或历史存储号".into());
        }
        let address = self.cells.len() as u32 + 1;
        let value = meter_value(raw, bcd)? * 10_i64.pow(exponent.max(0) as u32);
        let kind = if bcd { Kind::MeterBcd } else { Kind::MeterInt };
        self.fields.push(Field {
            raw_range: None,
            address,
            kind,
            name,
            unit: unit.into(),
            decimals: (-exponent).max(0) as u8,
        });
        self.cells.push(Cell {
            address,
            raw: value,
            kind,
            seq: Some(self.access),
        });
        self.meter.records.push(descriptor.to_vec());
        Ok(())
    }
    fn fixed(&mut self, b: &[u8]) -> Check<()> {
        if b.len() != 19 {
            return Err("73H 固定水表响应长度错误".into());
        }
        self.access = b[7];
        if b[8] > 1 {
            return Err("水表状态异常或整帧是历史数据，不能当作正常当前值".into());
        }
        self.meter.medium = (b[9] >> 6) | ((b[10] >> 4) & 12);
        if !matches!(self.meter.medium, 6 | 7) {
            return Err("固定帧介质不是本次支持的水表".into());
        }
        let primary = b[9] & 63;
        for (i, code) in [primary, b[10] & 63].iter().copied().enumerate() {
            let historic = code == 0x3e && i == 1;
            let vif = if historic { primary } else { code };
            let (kind, unit, power) = match vif {
                0x26..=0x2e => ("示值", "L", vif as i8 - 0x29),
                0x2f..=0x37 => ("流量", "L/h", vif as i8 - 0x32),
                _ => return Err(format!("未支持固定水表单位 {vif:02X}")),
            };
            let at = 11 + i * 4;
            self.add(
                &[b[8], code],
                format!("{}{kind}", if historic { "历史" } else { "当前" }),
                unit,
                power,
                &b[at..at + 4],
                b[8] == 0,
            )?
        }
        Ok(())
    }
    fn variable(&mut self, b: &[u8]) -> Check<()> {
        if b.len() < 18 {
            return Err("72H 水表头部或记录不完整".into());
        }
        let maker = u16::from_le_bytes([b[7], b[8]]);
        if maker & 0x8000 != 0
            || [0, 5, 10]
                .iter()
                .any(|shift| !(1..=26).contains(&((maker >> shift) & 31)))
        {
            return Err("水表厂商编码无效".into());
        }
        self.meter.manufacturer = Some(maker);
        self.meter.version = Some(b[9]);
        self.meter.medium = b[10];
        if !matches!(self.meter.medium, 6 | 7 | 0x16) {
            return Err("仅支持水、冷水或热水介质".into());
        }
        self.access = b[11];
        if b[12] != 0 || b[13..15] != [0, 0] {
            return Err("水表状态异常或签名字节非零，仅接受正常明文帧".into());
        }
        let mut pos = 15;
        while pos < b.len() {
            let start = pos;
            let dif = b[pos];
            pos += 1;
            if dif == 0x2f {
                continue;
            }
            let encoding = dif & 15;
            let (n, bcd) = match encoding {
                1..=4 => (encoding as usize, false),
                9..=12 => ((encoding - 8) as usize, true),
                _ => {
                    return Err(format!(
                        "不支持水表 DIF {dif:02X}，请核对是否为后续帧、扩展记录或浮点格式"
                    ))
                }
            };
            let qualifier = match (dif >> 4) & 3 {
                0 => "",
                1 => "最大",
                2 => "最小",
                _ => return Err("错误状态下的水表记录不能作为读数".into()),
            };
            let mut store = (dif >> 6) & 1;
            let (mut channel, mut tariff) = (0, 0);
            if dif & 0x80 != 0 {
                let d = *b.get(pos).ok_or("DIFE 截断")?;
                pos += 1;
                if d & 128 != 0 {
                    return Err("本次只支持一层水表 DIFE".into());
                }
                store |= (d & 15) << 1;
                tariff = (d >> 4) & 3;
                channel = d >> 6
            }
            let vif = *b.get(pos).ok_or("VIF 截断")?;
            pos += 1;
            let (name, unit, exponent) = match vif {
                0x00..=0x07 => ("能量", "kWh", (vif & 7) as i8 - 6),
                0x10..=0x17 => ("示值", "L", (vif & 7) as i8 - 3),
                0x38..=0x3f => ("流量", "L/h", (vif & 7) as i8 - 3),
                _ => return Err(format!("水表 VIF {vif:02X} 尚未定义，不跳过未知记录")),
            };
            let mut label = if store == 0 {
                if qualifier.is_empty() && channel == 0 && tariff == 0 {
                    "当前".into()
                } else {
                    String::new()
                }
            } else {
                format!("存储 {store} · ")
            };
            if channel != 0 {
                label.push_str(&format!("通道 {channel} · "))
            }
            if tariff != 0 {
                label.push_str(&format!("费率 {tariff} · "))
            }
            label.push_str(qualifier);
            label.push_str(name);
            let raw = b.get(pos..pos + n).ok_or("水表数据记录截断")?;
            self.add(&b[start..pos], label, unit, exponent, raw, bcd)?;
            pos += n
        }
        if !self.fields.iter().any(|f| f.unit == "L" || f.unit == "L/h") {
            return Err("未识别到水量或流量记录".into());
        }
        Ok(())
    }
}
fn meter_parse(frame: &[u8]) -> Check<Packet> {
    let b = long_frame(frame)?;
    if b.len() < 7 || !matches!(b[0], 0x08 | 0x28) || !(1..=250).contains(&b[1]) {
        return Err("仅接受主地址 1–250 的有线水表 RSP_UD 上行响应".into());
    }
    let id = decimal_le(&b[3..7])? as u32;
    let mut data = MeterData {
        meter: Meter {
            id,
            manufacturer: None,
            version: None,
            medium: 0,
            records: Vec::new(),
        },
        access: 0,
        fields: Vec::new(),
        cells: Vec::new(),
    };
    match b[2] {
        0x73 => data.fixed(b)?,
        0x72 => data.variable(b)?,
        _ => return Err("只支持 CI=72H 或 73H，小端明文水表响应".into()),
    }
    let profile = Profile {
        link: u16::from(b[1]),
        function: b[2],
        common: 0,
        origin: 0,
        addresses: data.cells.iter().map(|c| c.address).collect(),
        meter: Some(data.meter),
    };
    Ok(Packet {
        profile,
        transaction: None,
        cause: None,
        cells: data.cells,
        meter_fields: data.fields,
    })
}
