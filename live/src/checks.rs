use crate::bus::*;
use serde_json::json;
use std::{
    io::{Read, Write},
    net::TcpListener,
    sync::atomic::Ordering,
    thread,
};

#[test]
fn screen_routes_expose_only_the_built_in_script() {
    for (html, key) in [(crate::HTML, "workbench"), (crate::ASSISTANT, "assistant")] {
        let script = crate::screen_script(html).unwrap().trim();
        assert!(script.starts_with(&format!(
            "window.obShell7.install(\"{key}\",\"{}\",",
            env!("CARGO_PKG_VERSION")
        )));
        assert!(script.ends_with("});"));
        assert!(!script.contains("</script>"));
    }
    assert_eq!(crate::screen_script("<script>anything</script>"), None);
    assert_eq!(crate::screen_script("<script>/* ORANGEBEE_SCREEN */"), None);
}

fn fixture() -> Device {
    Device::parse(&demo_config(502), false).unwrap()
}
fn frame() -> Vec<u8> {
    vec![
        0, 7, 0, 0, 0, 13, 1, 3, 10, 0xff, 0xf6, 0x02, 0x58, 0x02, 0x30, 0, 24, 0, 1,
    ]
}
#[test]
fn fc03_bytes_and_signed() {
    let d = fixture();
    assert_eq!(d.request(7), [0, 7, 0, 0, 0, 6, 1, 3, 0, 0, 0, 5]);
    assert_eq!(
        d.decode(&frame(), 7).unwrap(),
        vec![Some(-1.), Some(60.), Some(56.), Some(24.), Some(1.)]
    );
}
#[test]
fn bad_boolean_isolated() {
    let mut f = frame();
    f[18] = 9;
    let data = fixture().decode(&f, 7).unwrap();
    assert_eq!(data[4], None);
    assert_eq!(data[1], Some(60.));
}
#[test]
fn malformed_response_rejected() {
    let d = fixture();
    for i in 0..9 {
        let mut f = frame();
        f[i] ^= 1;
        assert!(d.decode(&f, 7).is_err());
    }
    for i in 0..frame().len() {
        assert!(d.decode(&frame()[..i], 7).is_err())
    }
    assert!(d
        .decode(&[0, 7, 0, 0, 0, 3, 1, 131, 2], 7)
        .unwrap_err()
        .contains("0x02"))
}
#[test]
fn allow_reads_only() {
    for n in 0..=255 {
        let mut v = demo_config(502);
        v["function"] = json!(n);
        assert_eq!(Device::parse(&v, false).is_ok(), n == 3 || n == 4)
    }
}
#[test]
fn block_constraints() {
    for (field, val) in [
        ("start", 65535),
        ("count", 0),
        ("count", 126),
        ("station", 256),
        ("period_ms", 499),
        ("count", 7),
    ] {
        let mut v = demo_config(502);
        v[field] = json!(val);
        assert!(Device::parse(&v, false).is_err())
    }
    let mut v = demo_config(502);
    v["points"][2]["offset"] = json!(1);
    assert!(Device::parse(&v, false).is_err());
    v["endpoint"] = json!("not-an-ip");
    assert!(Device::parse(&v, false).is_err());
}
#[test]
fn fc04_float_endian_and_nan() {
    let mut v = demo_config(502);
    v["function"] = json!(4);
    v["count"] = json!(2);
    v["start"] = json!(12);
    v["points"] = json!([{"name":"T","unit":"°C","offset":12,"type":"f32","order":"CDAB"}]);
    let d = Device::parse(&v, false).unwrap();
    assert_eq!(d.request(7), [0, 7, 0, 0, 0, 6, 1, 4, 0, 12, 0, 2]);
    let mut data = [0, 7, 0, 0, 0, 7, 1, 4, 4, 0, 0, 0x41, 0x48];
    assert_eq!(d.decode(&data, 7).unwrap(), vec![Some(12.5)]);
    data[11] = 0x7f;
    data[12] = 0xc0;
    assert_eq!(d.decode(&data, 7).unwrap(), vec![None]);
}
#[test]
fn fragmented_response() {
    let peer = TcpListener::bind("127.0.0.1:0").unwrap();
    let d = Device::parse(&demo_config(peer.local_addr().unwrap().port()), false).unwrap();
    let h = thread::spawn(move || {
        let (mut s, _) = peer.accept().unwrap();
        let mut buf = [0; 12];
        s.read_exact(&mut buf).unwrap();
        assert_eq!(buf, fixture().request(7));
        for byte in frame() {
            s.write_all(&[byte]).unwrap()
        }
    });
    assert_eq!(d.poll(&mut None, 7).unwrap()[3], Some(24.));
    h.join().unwrap();
}
#[test]
fn bench_read_disconnect_reconnect() {
    let c = crate::catalog::benches().unwrap().remove(0);
    let f = c.state.lock().unwrap().fault.clone();
    let d = c.dev;
    let mut stream = None;
    assert!(d.poll(&mut stream, 1).unwrap().iter().all(Option::is_some));
    f.store(2, Ordering::Relaxed);
    assert_eq!(d.poll(&mut stream, 2).unwrap()[4], None);
    f.store(1, Ordering::Relaxed);
    assert!(d.poll(&mut stream, 3).is_err());
    f.store(0, Ordering::Relaxed);
    assert_eq!(d.poll(&mut None, 4).unwrap()[4], Some(1.));
}

#[test]
fn packed_bits_across_bytes() {
    for fc in [1, 2] {
        let points: Vec<_> = (0..10)
            .map(|i| json!({"name":format!("I{i}"),"type":"bool","unit":"-","offset":i+8}))
            .collect();
        let mut v = demo_config(502);
        v["function"] = json!(fc);
        v["points"] = json!(points);
        v["start"] = json!(8);
        v["count"] = json!(10);
        let d = Device::parse(&v, false).unwrap();
        let buf = [0, 7, 0, 0, 0, 5, 1, fc, 2, 0x81, 2];
        let a = d.decode(&buf, 7).unwrap();
        assert_eq!(
            a,
            vec![
                Some(1.),
                Some(0.),
                Some(0.),
                Some(0.),
                Some(0.),
                Some(0.),
                Some(0.),
                Some(1.),
                Some(0.),
                Some(1.)
            ]
        );
        assert!(d.decode(&buf[..10], 7).is_err());
    }
}
fn web() -> serde_json::Value {
    json!({"protocol":"http-json","name":"Camera","path":"/v1/inspect","endpoint":"127.0.0.1:8000","period_ms":1000,
    "points":[{"name":"T","key":"/data/0/time","type":"number","unit":"ms","scale":1000},{"name":"OK","key":"/ok","type":"bool","unit":"-"}]})
}
#[test]
fn typed_fields() {
    let d = Device::parse(&web(), false).unwrap();
    assert_eq!(
        d.from_json(&json!({"data":[{"time":0.024}],"ok":false})),
        vec![Some(24.), Some(0.)]
    );
    assert_eq!(d.from_json(&json!({"ok":"true"})), vec![None, None]);
    assert_eq!(d.from_json(&json!({"ok":true})), vec![None, Some(1.)]);
    assert!(Device::parse(&d.public(), false).is_ok());
}
#[test]
fn reject_bad_paths_and_duplicates() {
    assert!(crate::catalog::configured(&json!([web(), web()])).is_err());
    for path in ["//other", "notabsolute", "/a/../b", "/a?cmd=b", "/a\r\n"] {
        let mut v = web();
        v["path"] = json!(path);
        assert!(Device::parse(&v, false).is_err())
    }
}
#[test]
fn every_bench_replies() {
    let list = crate::catalog::benches().unwrap();
    assert_eq!(list.len(), 12);
    for c in list {
        let d = c.dev;
        let mut stream = None;
        let a = d.poll(&mut stream, 7).unwrap();
        assert_eq!(a.len(), d.points.len());
        assert!(a.iter().all(Option::is_some), "{}", d.name);
        if !matches!(d.fc, 1 | 2) {
            c.state.lock().unwrap().fault.store(2, Ordering::Relaxed);
            let v = d.poll(&mut stream, 8).unwrap();
            assert_eq!(v.last(), Some(&None));
            assert_eq!(v.iter().filter(|x| x.is_none()).count(), 1)
        }
    }
}

fn protocol_input() -> serde_json::Value {
    serde_json::from_str(include_str!("../example.json")).unwrap()
}
#[test]
fn infer_repair_and_receive() {
    let a = crate::forge::generate(&protocol_input()).unwrap();
    assert_eq!(a.result["profile"]["checksum"], "xor8");
    assert_eq!(a.result["profile"]["points"][0]["order"], "LE");
    assert_eq!(a.result["repairs"].as_array().unwrap().len(), 1);
    assert_eq!(a.result["checks"].as_array().unwrap().len(), 3);
    let c = a.install().unwrap();
    assert_eq!(c.dev.poll(&mut None, 0).unwrap()[1], Some(86.));
    let p = c.dev.public();
    let copy = Device::parse(&p, false).unwrap();
    assert_eq!(copy.poll(&mut None, 0).unwrap()[1], Some(163.));
}
#[test]
fn validation_sample_cannot_retrain() {
    let mut v = protocol_input();
    v["samples"] = json!(v["samples"]
        .as_str()
        .unwrap()
        .replace("36.8, 142", "36.9, 142"));
    assert!(crate::forge::generate(&v)
        .err()
        .unwrap()
        .contains("独立验收"));
}
#[test]
fn refuse_ambiguous_layout_and_overlap() {
    let mut v = protocol_input();
    v["definitions"] = json!("温度,u8,°C");
    v["checksum"] = json!("none");
    v["samples"] = json!("A5 5A 01 01 | 1\nA5 5A 02 02 | 2\nA5 5A 03 03 | 3");
    assert!(crate::forge::generate(&v).err().unwrap().contains("等价"));
    let mut d = crate::forge::generate(&protocol_input()).unwrap().result["profile"].clone();
    d["endpoint"] = json!("127.0.0.1:1");
    d["points"][1]["offset"] = json!(2);
    assert!(Device::parse(&d, false).is_err());
}
#[test]
fn alternate_checksum_signed_and_scale() {
    let mut v = protocol_input();
    v["header"] = json!("AA");
    v["definitions"] = json!("温度,i16,°C");
    v["samples"] = json!("AA FF F6 9F | -1\nAA 01 02 AD | 25.8\nAA 01 05 B0 | 26.1");
    let result = crate::forge::generate(&v).unwrap().result;
    assert_eq!(result["profile"]["checksum"], "sum8");
    assert_eq!(result["profile"]["points"][0]["scale"], 0.1)
}
