//! Read-only RTU transport and a deliberately small S7 adapter for classic,
//! explicitly addressed non-optimized data blocks. No controller state changes.
use crate::{
    bus::{Device, R, WAIT},
    field::Source,
};
use crc::{Crc, CRC_16_MODBUS};
use serialport::{ClearBuffer, Parity, SerialPort, StopBits};
use std::{
    io::{Read, Write},
    net::TcpStream,
    time::{Duration, Instant},
};
const CHECK: Crc<u16> = Crc::<u16>::new(&CRC_16_MODBUS);
pub fn rtu_frame(d: &Device) -> Vec<u8> {
    let mut req = d.request(0)[6..].to_vec();
    req.extend_from_slice(&CHECK.checksum(&req).to_le_bytes());
    req
}
fn as_tcp(tx: u16, frame: &[u8]) -> Vec<u8> {
    let mut out = tx.to_be_bytes().to_vec();
    out.extend_from_slice(&[0, 0]);
    out.extend_from_slice(&(frame.len() as u16).to_be_bytes());
    out.extend_from_slice(frame);
    out
}
pub(crate) fn from_rtu(d: &Device, frame: &[u8], tx: u16) -> R<Vec<u8>> {
    if frame.len() < 5 || frame.len() > 256 || frame[0] != d.station || (frame[1] & 0x7f) != d.fc {
        return Err("RTU 站号、功能码或长度不符".into());
    }
    let n = frame.len() - 2;
    if CHECK.checksum(&frame[..n]).to_le_bytes() != frame[n..] {
        return Err("RTU CRC 校验失败".into());
    }
    Ok(as_tcp(tx, &frame[..n]))
}
pub fn rtu(
    port: &mut Option<Box<dyn SerialPort>>,
    last: &mut Option<Instant>,
    src: &Source,
    d: &Device,
    tx: u16,
    wire: &mut crate::acquire::Wire,
) -> R<Vec<u8>> {
    let t35 = Duration::from_micros(1750.max(42_000_000u64.div_ceil(src.baud as u64)));
    if let Some(t) = last {
        std::thread::sleep(t35.saturating_sub(t.elapsed()))
    }
    if port.is_none() {
        let parity = match src.parity.as_str() {
            "even" => Parity::Even,
            "odd" => Parity::Odd,
            _ => Parity::None,
        };
        let stop = if src.stop_bits == 2 {
            StopBits::Two
        } else {
            StopBits::One
        };
        *port = Some(
            serialport::new(&src.endpoint, src.baud)
                .parity(parity)
                .stop_bits(stop)
                .timeout(WAIT)
                .open()
                .map_err(|_| "串口无法打开或已占用")?,
        );
    }
    let p = port.as_mut().unwrap();
    p.clear(ClearBuffer::Input)
        .map_err(|_| "清理过期串口响应失败")?;
    let result = (|| {
        wire.request = rtu_frame(d);
        p.write_all(&wire.request)
            .map_err(|_| "RTU 只读请求未送达")?;
        let mut buf = [0u8; 256];
        p.read_exact(&mut buf[..3])
            .map_err(|_| "RTU 无响应，请检查站号、接线和串口参数")?;
        let n = if buf[1] & 0x80 != 0 {
            5
        } else {
            5 + buf[2] as usize
        };
        if n > 256 {
            return Err("RTU 长度越界".into());
        }
        p.read_exact(&mut buf[3..n]).map_err(|_| "RTU 响应不完整")?;
        wire.response = buf[..n].to_vec();
        from_rtu(d, &buf[..n], tx)
    })();
    *last = Some(Instant::now());
    result
}
fn take(s: &mut TcpStream, mut buf: &mut [u8], start: Instant) -> R<()> {
    while !buf.is_empty() {
        let rem = WAIT
            .checked_sub(start.elapsed())
            .filter(|d| !d.is_zero())
            .ok_or("S7 响应超时")?;
        s.set_read_timeout(Some(rem))
            .map_err(|_| "设置 S7 超时失败")?;
        let n = s.read(buf).map_err(|_| "S7 接收超时或中断")?;
        if n == 0 {
            return Err("S7 连接关闭".into());
        }
        buf = &mut buf[n..];
    }
    Ok(())
}
fn exchange(s: &mut TcpStream, payload: &[u8]) -> R<Vec<u8>> {
    let mut packet = vec![3, 0];
    packet.extend_from_slice(&((payload.len() + 4) as u16).to_be_bytes());
    packet.extend_from_slice(payload);
    let begin = Instant::now();
    s.write_all(&packet).map_err(|_| "S7 请求发送失败")?;
    let mut header = [0u8; 4];
    take(s, &mut header, begin)?;
    let n = u16::from_be_bytes([header[2], header[3]]) as usize;
    if header[..2] != [3, 0] || !(7..=1031).contains(&n) {
        return Err("S7 TPKT 头无效".into());
    }
    let mut reply = vec![0; n - 4];
    take(s, &mut reply, begin)?;
    Ok(reply)
}
fn request(
    s: &mut TcpStream,
    ref_id: u16,
    param: &[u8],
    mut wire: Option<&mut crate::acquire::Wire>,
) -> R<Vec<u8>> {
    let mut buf = vec![2, 0xf0, 0x80, 0x32, 1, 0, 0];
    buf.extend_from_slice(&ref_id.to_be_bytes());
    buf.extend_from_slice(&(param.len() as u16).to_be_bytes());
    buf.extend_from_slice(&[0, 0]);
    buf.extend_from_slice(param);
    if let Some(w) = &mut wire {
        w.request = buf.clone()
    }
    let r = exchange(s, &buf)?;
    if let Some(w) = wire {
        w.response = r.clone()
    }
    if r.len() < 16
        || r[..5] != [2, 0xf0, 0x80, 0x32, 3]
        || r[7..9] != ref_id.to_be_bytes()
        || r[13..15] != [0, 0]
        || r[15] != param[0]
        || 15
            + u16::from_be_bytes([r[9], r[10]]) as usize
            + u16::from_be_bytes([r[11], r[12]]) as usize
            != r.len()
    {
        return Err("S7 响应与会话或请求不匹配".into());
    }
    Ok(r)
}
pub fn s7(
    stream: &mut Option<TcpStream>,
    src: &Source,
    db: u16,
    d: &Device,
    tx: u16,
    wire: &mut crate::acquire::Wire,
) -> R<Vec<u8>> {
    if stream.is_none() {
        let mut s = TcpStream::connect_timeout(&d.addr.into(), WAIT).map_err(|_| "S7 连接失败")?;
        s.set_write_timeout(Some(WAIT))
            .map_err(|_| "S7 发送超时设置失败")?;
        let r = exchange(
            &mut s,
            &[
                17,
                0xe0,
                0,
                0,
                0,
                1,
                0,
                0xc1,
                2,
                1,
                0,
                0xc2,
                2,
                1,
                src.rack * 32 + src.slot,
                0xc0,
                1,
                10,
            ],
        )?;
        if r.len() < 7 || r[1] != 0xd0 || r[0] as usize + 1 != r.len() {
            return Err("S7 COTP 握手失败，请核对机架与槽位".into());
        }
        let setup = request(
            &mut s,
            tx.wrapping_sub(1),
            &[0xf0, 0, 0, 1, 0, 1, 1, 0xe0],
            None,
        )?;
        if setup.len() != 23
            || setup[9..11] != [0, 8]
            || u16::from_be_bytes([setup[21], setup[22]]) < 240
        {
            return Err("S7 PDU 协商不足 240 字节".into());
        }
        *stream = Some(s)
    }
    let addr = d.path.parse::<u16>().map_err(|_| "无效 DB 偏移")? as u32 * 8;
    let n = d.count * 2;
    let mut params = vec![4, 1, 0x12, 10, 0x10, 2];
    params.extend_from_slice(&n.to_be_bytes());
    params.extend_from_slice(&db.to_be_bytes());
    params.push(0x84);
    params.extend_from_slice(&addr.to_be_bytes()[1..]);
    let r = request(stream.as_mut().unwrap(), tx, &params, Some(wire))?;
    if r.len() != 21 + n as usize
        || r[9..11] != [0, 2]
        || r[16..19] != [1, 0xff, 4]
        || u16::from_be_bytes([r[19], r[20]]) != n * 8
    {
        return Err("S7 DB 读取被拒绝或长度异常，请核对已授权的非优化数据块".into());
    }
    let mut data = vec![d.station, d.fc, n as u8];
    data.extend_from_slice(&r[21..]);
    Ok(as_tcp(tx, &data))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rtu_reuses_verified_read_decoder_and_rejects_broken_crc() {
        let mut d = Device::parse(&crate::bus::demo_config(502), false).unwrap();
        d.station = 1;
        d.start = 0;
        d.fc = 3;
        d.count = 1;
        d.points.truncate(1);
        d.points[0].kind = "u16".into();
        d.points[0].scale = 1.;
        d.points[0].order = "AB".into();
        assert_eq!(rtu_frame(&d), vec![1, 3, 0, 0, 0, 1, 0x84, 0x0a]);
        let mut r = vec![1, 3, 2, 0, 42];
        r.extend_from_slice(&CHECK.checksum(&r).to_le_bytes());
        assert_eq!(
            d.decode(&from_rtu(&d, &r, 11).unwrap(), 11).unwrap()[0],
            Some(42.)
        );
        r[4] ^= 1;
        assert!(from_rtu(&d, &r, 11).is_err());
    }
}
