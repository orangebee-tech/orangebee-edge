//! One local receiving process, independent of the edge process and its disk.
use crate::archive::{self, Result, WIRE_LIMIT};
use crate::{header, reply, respond};
use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition};
use serde_json::{json, Value};
use std::{env, path::Path};
use tiny_http::{Method, Request, Server};

const HEAD: TableDefinition<&str, u64> = TableDefinition::new("head");
const CONTENT: TableDefinition<(&str, u64), &[u8]> = TableDefinition::new("zlib");
const RECEIPTS: TableDefinition<(&str, u64), &[u8]> = TableDefinition::new("receipts");
fn accept(
    db: &Database,
    id: &str,
    first: u64,
    last: u64,
    digest: &str,
    wire: &[u8],
) -> Result<Value> {
    if !archive::name_ok(id)
        || first == 0
        || first > last
        || last == u64::MAX
        || last - first >= 2048
        || archive::hash(wire) != digest
    {
        return Err("invalid envelope".into());
    }
    let key = (id, first);
    {
        let r = db.begin_read()?;
        let receipts = r.open_table(RECEIPTS)?;
        if let Some(x) = receipts.get(key)? {
            let ack: Value = serde_json::from_slice(x.value())?;
            if ack["sha256"] == digest && ack["last"] == last {
                return Ok(ack);
            }
            return Err("duplicate ID with different content".into());
        }
    }
    let raw = archive::decode(wire)?;
    let mut expected = first;
    for line in raw.split_inclusive(|&b| b == b'\n') {
        let (seq, row): (u64, Value) = serde_json::from_slice(line)?;
        if seq != expected
            || seq > last
            || !row["time"].is_u64()
            || !row["seq"].is_u64()
            || !row["channel"].is_u64()
            || !row["device"].is_string()
            || !row["state"].is_string()
            || !row["values"].as_array().is_some_and(|a| {
                !a.is_empty()
                    && a.len() <= 256
                    && a.iter().all(|v| v.is_null() || v.is_number())
                    && row["points"].as_array().is_some_and(|p| p.len() == a.len())
            })
        {
            return Err("invalid row or sequence".into());
        }
        expected += 1;
    }
    if expected != last + 1 {
        return Err("incomplete range".into());
    }
    let tx = db.begin_write()?;
    let ack = json!({"stored":true,"edge":id,"first":first,"last":last,"sha256":digest,"received":crate::collect::now(),"bytes":wire.len()});
    {
        let mut h = tx.open_table(HEAD)?;
        let current = h.get(id)?.map_or(0, |p| p.value());
        if current + 1 != first {
            return Err("unexpected start".into());
        }
        tx.open_table(CONTENT)?.insert(key, wire)?;
        tx.open_table(RECEIPTS)?
            .insert(key, serde_json::to_vec(&ack)?.as_slice())?;
        h.insert(id, last)?;
    }
    tx.commit()?;
    Ok(ack)
}
fn init(db: &Database) -> Result<()> {
    let tx = db.begin_write()?;
    tx.open_table(HEAD)?;
    tx.open_table(CONTENT)?;
    tx.open_table(RECEIPTS)?;
    tx.commit()?;
    Ok(())
}
fn route(db: &Database, mut req: Request, auth: &str, host: &str) -> Result<()> {
    if header(&req, "Host") != host
        || header(&req, "Authorization") != auth
        || !header(&req, "Origin").is_empty()
    {
        respond(req, 403, "text/plain", b"denied");
        return Ok(());
    }
    let id = header(&req, "X-Edge-Id").to_owned();
    if !archive::name_ok(&id) {
        respond(req, 400, "text/plain", b"invalid ID");
        return Ok(());
    }
    match (req.method(), req.url()) {
        (&Method::Post, "/v1/blocks") => {
            if header(&req, "Content-Type") != "application/zlib"
                || !matches!(req.body_length(), Some(1..=WIRE_LIMIT))
            {
                respond(req, 400, "text/plain", b"size or type");
                return Ok(());
            }
            let first = header(&req, "X-First").parse().unwrap_or(0);
            let last = header(&req, "X-Last").parse().unwrap_or(0);
            let digest = header(&req, "X-Sha256").to_owned();
            let mut bytes = vec![0; req.body_length().unwrap()];
            req.as_reader().read_exact(&mut bytes)?;
            match accept(db, &id, first, last, &digest, &bytes) {
                Ok(ack) => reply(req, ack),
                Err(e) => {
                    eprintln!("rejected block: {e}");
                    respond(req, 409, "text/plain", b"not committed")
                }
            }
        }
        (&Method::Get, "/v1/head") => {
            let tx = db.begin_read()?;
            let h = tx.open_table(HEAD)?;
            let last = h.get(id.as_str())?.map_or(0, |v| v.value());
            reply(req, json!({"edge":id,"last":last}))
        }
        (&Method::Get, "/v1/blocks") => {
            let first: u64 = header(&req, "X-First").parse().unwrap_or(0);
            let tx = db.begin_read()?;
            let table = tx.open_table(CONTENT)?;
            match table.get((id.as_str(), first))? {
                Some(v) => respond(req, 200, "application/zlib", v.value()),
                None => respond(req, 404, "text/plain", b"missing"),
            };
        }
        _ => respond(req, 404, "text/plain", b"missing"),
    }
    Ok(())
}
pub fn run() -> Result<()> {
    let dir = env::var_os("OB_CLOUD_DIR").ok_or("OB_CLOUD_DIR required")?;
    let host = format!("127.0.0.1:{}", archive::port()?);
    let auth = format!("Bearer {}", archive::secret()?);
    let server = Server::http(&host)?;
    std::fs::create_dir_all(&dir)?;
    let db = archive::open_db(&Path::new(&dir).join("cloud.redb"))?;
    init(&db)?;
    println!("OrangeBee Cloud  http://{host}/v1/blocks  loopback only");
    for req in server.incoming_requests() {
        if let Err(e) = route(&db, req, &auth, &host) {
            eprintln!("local receiver: {e}")
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use redb::backends::InMemoryBackend;
    #[test]
    fn deduplication_gap_integrity_and_stream_isolation() {
        let db = Database::builder()
            .create_with_backend(InMemoryBackend::new())
            .unwrap();
        init(&db).unwrap();
        let make = |n, v| {
            let s = json!([n,{"device":"plc","channel":1,"time":100,"seq":n,"points":[["X","mm"]],"values":[v],"state":"online"}]);
            archive::encode(format!("{s}\n").as_bytes(), 3).unwrap()
        };
        let a = make(1, 2);
        let b = make(2, 3);
        let c = make(1, 9);
        let save =
            |edge, seq, bytes: &[u8]| accept(&db, edge, seq, seq, &archive::hash(bytes), bytes);
        assert!(save("a", 2, &b).is_err());
        assert!(save("a", 1, &b).is_err());
        assert!(accept(&db, "a", 1, 1, "invalid", &a).is_err());
        let ack = save("a", 1, &a).unwrap();
        assert!(save("a", 1, &c).is_err());
        assert!(save("a", 2, &b).is_ok());
        assert_eq!(save("a", 1, &a).unwrap(), ack);
        assert!(save("b", 1, &c).is_ok());
        assert_eq!(
            db.begin_read()
                .unwrap()
                .open_table(HEAD)
                .unwrap()
                .get("a")
                .unwrap()
                .unwrap()
                .value(),
            2
        );
    }
}
