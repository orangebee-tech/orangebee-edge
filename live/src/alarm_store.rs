//! Atomically checkpoint alarm metadata and only changed incident IDs.
//! No database writes run while a live acquisition state lock is held.
use super::{Database, Log, LOGS};
use crate::archive::Result;
use redb::{ReadableDatabase, TableDefinition, WriteTransaction};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
        Arc, Condvar, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
type Key = [u8; 32];
const HEAD: TableDefinition<&[u8], &[u8]> = TableDefinition::new("alarm_head_v2");
const EVENTS: TableDefinition<&[u8], &[u8]> = TableDefinition::new("alarm_events_v2");
pub(super) fn schema(tx: &WriteTransaction) -> Result<()> {
    tx.open_table(LOGS)?;
    tx.open_table(HEAD)?;
    tx.open_table(EVENTS)?;
    Ok(())
}
fn key(k: Key, id: u64) -> [u8; 40] {
    let mut x = [0u8; 40];
    x[..32].copy_from_slice(&k);
    x[32..].copy_from_slice(&id.to_be_bytes());
    x
}
pub(super) fn load(db: &Database, k: Key) -> Result<Log> {
    let tx = db.begin_read()?;
    let heads = tx.open_table(HEAD)?;
    let Some(head) = heads.get(k.as_slice())? else {
        // v1 records remain an immutable migration source. Once a v2 head
        // exists, never silently fall back to old data.
        let old = tx.open_table(LOGS)?;
        let entry = old.get(k.as_slice())?;
        let mut log = match entry {
            Some(record) => serde_json::from_slice::<Log>(record.value())?,
            None => return Ok(Log::default()),
        };
        log.dirty = true;
        return Ok(log);
    };
    let h: Value = serde_json::from_slice(head.value())?;
    let count = h["count"].as_u64().ok_or("missing event count")?;
    let mut log: Log = serde_json::from_value(h)?;
    let table = tx.open_table(EVENTS)?;
    let lo = key(k, 0);
    let hi = key(k, u64::MAX);
    for entry in table.range(lo.as_slice()..=hi.as_slice())? {
        let (index, v) = entry?;
        let e: Value = serde_json::from_slice(v.value())?;
        let id = e["id"]
            .as_u64()
            .filter(|id| *id > 0 && *id <= log.seq)
            .ok_or("invalid event id")?;
        if index.value() != key(k, id) {
            return Err("alarm index mismatch".into());
        }
        log.items.push_front(e);
    }
    if count != log.items.len() as u64 {
        return Err("alarm count mismatch".into());
    }
    Ok(log)
}
#[derive(Default)]
struct Delta {
    revision: u64,
    head: Value,
    rows: BTreeMap<u64, Option<Value>>,
}
impl Delta {
    fn add(&mut self, log: &Log, full: bool) {
        self.head = json!({"seq":log.seq,"items":[],"count":log.items.len(),"rule":log.rule,
            "suspended":log.suspended,"scope":log.scope,"rule_binding":log.rule_binding});
        if full {
            for e in &log.items {
                self.rows.insert(e["id"].as_u64().unwrap(), Some(e.clone()));
            }
        } else {
            for id in &log.changed {
                let e = log.items.iter().find(|e| e["id"] == *id);
                self.rows.insert(*id, e.cloned());
            }
        }
    }
    fn write(&self, tx: &WriteTransaction, k: Key) -> Result<()> {
        let bytes = serde_json::to_vec(&self.head)?;
        tx.open_table(HEAD)?
            .insert(k.as_slice(), bytes.as_slice())?;
        let mut t = tx.open_table(EVENTS)?;
        for (&id, row) in &self.rows {
            let index = key(k, id);
            if let Some(v) = row {
                t.insert(index.as_slice(), serde_json::to_vec(v)?.as_slice())?;
            } else {
                t.remove(index.as_slice())?;
            }
        }
        Ok(())
    }
}
pub(super) fn snapshot(db: &Database, k: Key, log: &Log) -> Result<()> {
    let mut all = Delta::default();
    all.add(log, true);
    let tx = db.begin_write()?;
    all.write(&tx, k)?;
    tx.commit()?;
    Ok(())
}
#[derive(Default)]
struct Status {
    pending: Delta,
    submitted: u64,
    committed: u64,
    fault: bool,
    transactions: u64,
    mutations: u64,
    last_us: u64,
    max_us: u64,
    errors: u64,
}
pub(super) struct Queue {
    k: Key,
    signal: SyncSender<()>,
    state: Mutex<Status>,
    done: Condvar,
}
pub struct Ticket {
    q: Arc<Queue>,
    revision: u64,
}
impl Ticket {
    pub fn wait(&self) -> bool {
        let (s, _) = self
            .q
            .done
            .wait_timeout_while(self.q.state.lock().unwrap(), Duration::from_secs(3), |s| {
                s.committed < self.revision && !s.fault
            })
            .unwrap();
        s.committed >= self.revision
    }
}
impl Queue {
    pub(super) fn enqueue(&self, log: &Log) {
        {
            let mut s = self.state.lock().unwrap();
            s.submitted += 1;
            s.pending.revision = s.submitted;
            s.pending.add(log, false);
        }
        let _ = self.signal.try_send(());
    }
    pub(super) fn ticket(self: &Arc<Self>) -> Ticket {
        Ticket {
            q: self.clone(),
            revision: self.state.lock().unwrap().submitted,
        }
    }
    pub(super) fn storage(&self) -> &'static str {
        let s = self.state.lock().unwrap();
        if s.fault {
            "error"
        } else if s.committed < s.submitted {
            "pending"
        } else {
            "local"
        }
    }
    pub(super) fn stats(&self) -> Value {
        let s = self.state.lock().unwrap();
        json!({"submitted":s.submitted,"committed":s.committed,"failures":s.errors,
            "transactions":s.transactions,"changed_events":s.mutations,
            "last_batch_us":s.last_us,"max_batch_us":s.max_us})
    }
    fn result(&self, patch: Delta, ok: bool, us: u64) {
        let mut s = self.state.lock().unwrap();
        s.fault = !ok;
        if ok {
            s.committed = patch.revision;
            s.transactions += 1;
            s.mutations += patch.rows.len() as u64;
            s.last_us = us;
            s.max_us = s.max_us.max(us);
        } else {
            s.errors += 1;
            if s.pending.revision == 0 {
                s.pending = patch
            } else {
                // Newer values and deletions must win over a failed batch.
                for (id, row) in patch.rows {
                    s.pending.rows.entry(id).or_insert(row);
                }
            }
        }
        self.done.notify_all();
    }
}
fn batch(db: &Database, queues: &[Arc<Queue>]) -> bool {
    let changes: Vec<_> = queues
        .iter()
        .filter_map(|q| {
            let mut s = q.state.lock().unwrap();
            if s.pending.revision == 0 {
                return None;
            }
            Some((q, std::mem::take(&mut s.pending)))
        })
        .collect();
    if changes.is_empty() {
        return true;
    }
    let started = Instant::now();
    let result = (|| -> Result<()> {
        let tx = db.begin_write()?;
        for (q, d) in &changes {
            d.write(&tx, q.k)?
        }
        tx.commit()?;
        Ok(())
    })();
    let us = started.elapsed().as_micros() as u64;
    for (q, d) in changes {
        q.result(d, result.is_ok(), us)
    }
    result.is_ok()
}
pub struct Writer {
    stop: Arc<AtomicBool>,
    signal: SyncSender<()>,
    thread: Option<thread::JoinHandle<bool>>,
}
impl Writer {
    pub(super) fn start(db: Arc<Database>, channels: &[crate::catalog::Channel]) -> Result<Self> {
        let (tx, rx) = mpsc::sync_channel(1);
        let mut queues = vec![];
        for c in channels {
            let mut s = c.state.lock().unwrap();
            let journal = s.alarms.journal.as_mut().unwrap();
            let q = Arc::new(Queue {
                k: journal.key,
                signal: tx.clone(),
                state: Mutex::default(),
                done: Condvar::new(),
            });
            journal.queue = Some(q.clone());
            queues.push(q);
        }
        let stop = Arc::new(AtomicBool::new(false));
        let finish = stop.clone();
        let handle = thread::Builder::new()
            .name("alarm-store".into())
            .spawn(move || {
                let mut ok = true;
                loop {
                    if !ok {
                        thread::sleep(Duration::from_millis(350))
                    } else if rx.recv().is_err() {
                        return batch(&db, &queues);
                    }
                    let closing = finish.load(Ordering::Acquire);
                    if !closing {
                        thread::sleep(Duration::from_millis(5))
                    }
                    ok = batch(&db, &queues);
                    if closing {
                        if !ok {
                            thread::sleep(Duration::from_millis(250));
                            return batch(&db, &queues);
                        }
                        return true;
                    }
                }
            })?;
        Ok(Self {
            stop,
            signal: tx,
            thread: Some(handle),
        })
    }
    pub fn finish(&mut self) -> bool {
        self.stop.store(true, Ordering::Release);
        let _ = self.signal.try_send(());
        self.thread.take().is_none_or(|t| t.join().unwrap_or(false))
    }
}
impl Drop for Writer {
    fn drop(&mut self) {
        if !self.finish() {
            eprintln!("Alarm check-pointing failed on exit.")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interrupted_alarm_batch_keeps_newer_ack_and_deletion() {
        let (tx, _rx) = mpsc::sync_channel(1);
        let queue = Arc::new(Queue {
            k: [0; 32],
            signal: tx,
            state: Mutex::default(),
            done: Condvar::new(),
        });
        let mut log = Log {
            seq: 2,
            ..Default::default()
        };
        log.items.push_front(json!({"id":1,"owner":null}));
        log.items.push_front(json!({"id":2,"owner":null}));
        log.changed.extend([1, 2]);
        queue.enqueue(&log);
        let staged = std::mem::take(&mut queue.state.lock().unwrap().pending);
        log.items.pop_back();
        log.items[0]["owner"] = json!("operator");
        queue.enqueue(&log);
        queue.result(staged, false, 0);
        assert_eq!(queue.storage(), "error");
        assert!(!queue.ticket().wait());
        let retried = std::mem::take(&mut queue.state.lock().unwrap().pending);
        assert_eq!(retried.revision, 2);
        assert_eq!(retried.rows[&2].as_ref().unwrap()["owner"], "operator");
        assert!(retried.rows[&1].is_none());
        queue.result(retried, true, 4000);
        assert_eq!(queue.storage(), "local");
        assert!(queue.ticket().wait())
    }
}
