const HEADER: &str = "asset,property,address,type,unit";

const RULES: [(&str, &str, &str); 4] = [
    ("temperature", "float", "°C"),
    ("cycle_time", "float", "s"),
    ("part_count", "int", "pcs"),
    ("running", "bool", "-"),
];

// Borrow CSV slices and normalize small ASCII keys on the stack, without allocating per field.
#[derive(Clone, Copy, Debug)]
struct Key<'a>(&'a str);
impl PartialEq for Key<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.0.eq_ignore_ascii_case(other.0)
    }
}
impl Eq for Key<'_> {}
impl Hash for Key<'_> {
    fn hash<H: Hasher>(&self, h: &mut H) {
        let mut buf = [0u8; 120];
        for (to, from) in buf.iter_mut().zip(self.0.bytes()) {
            *to = from.to_ascii_uppercase();
        }
        buf[..self.0.len()].hash(h);
    }
}
type Mapping<'a> = HashMap<(Key<'a>, u8), (Key<'a>, u16)>;
#[derive(Default)]
struct Report<'a> {
    points: Mapping<'a>,
    issues: usize,
    messages: Vec<String>,
}
impl Report<'_> {
    fn issue(&mut self, n: u16, msg: std::fmt::Arguments) {
        self.issues += 1;
        if self.messages.len() < 30 {
            self.messages.push(format!("第 {n} 行　{msg}"));
        }
    }
}
fn ident(s: &str, address: bool) -> bool {
    s.len() <= if address { 120 } else { 80 }
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c) || (address && c == b':'))
}
fn check(csv: &str) -> Report<'_> {
    let mut out = Report::default();
    if csv.len() > 2_000_000
        || (csv.len() > 500_000 && csv.encode_utf16().take(500001).count() > 500000)
    {
        out.issue(1, format_args!("超出 50 万字符限制，请分批导入"));
        return out;
    }
    let mut lines = csv.trim_start_matches('\u{feff}').lines();
    if lines.next().unwrap_or("").trim() != HEADER {
        out.issue(1, format_args!("表头应为 {HEADER}"));
    }
    let capacity = lines.clone().take(5000).count();
    out.points.reserve(capacity);
    let mut sources = HashMap::<Key, (u16, bool)>::with_capacity(capacity);
    let mut targets = std::collections::HashSet::new();
    for (i, line) in lines.enumerate() {
        if i > 5000 || (i == 5000 && !line.is_empty()) {
            out.issue(1, format_args!("请分批校验，每批最多 5000 行"));
            break;
        }
        let n = (i + 2) as u16;
        if line.trim().is_empty() {
            continue;
        }
        let mut parts = line.split(',').map(str::trim);
        let [asset, property, addr, ty, unit] = std::array::from_fn(|_| parts.next().unwrap_or(""));
        if [asset, property, addr, ty, unit].contains(&"")
            || parts.next().is_some()
            || line.contains('"')
        {
            out.issue(n, format_args!("需要五个非空字段，暂不支持引号"));
            continue;
        }
        if !ident(asset, false) || !ident(addr, true) {
            out.issue(
                n,
                format_args!("设备编号或源地址无效，请检查前缀、字符和长度"),
            );
            continue;
        }
        let Some(id) = RULES.iter().position(|r| r.0 == property) else {
            out.issue(n, format_args!("属性不在模板内"));
            continue;
        };
        let (_, t, u) = RULES[id];
        if ty != t {
            out.issue(n, format_args!("类型应为 {t}"));
        }
        if unit != u {
            out.issue(n, format_args!("单位应为 {u}，请核实源值及换算"));
        }
        let source = Key(addr);
        let target = (Key(asset), id as u8);
        if let Some((prev, reported)) = sources.get_mut(&source) {
            if !*reported {
                out.issue(*prev, format_args!("源地址与第 {n} 行重复"));
                *reported = true;
            }
            out.issue(n, format_args!("源地址与第 {prev} 行重复"));
        } else {
            sources.insert(source, (n, false));
        }
        if let Some((_, prev)) = out.points.get(&target).copied() {
            if targets.insert(prev) {
                out.issue(prev, format_args!("设备属性与第 {n} 行重复"));
            }
            out.issue(n, format_args!("设备属性与第 {prev} 行重复"));
        } else {
            out.points.insert(target, (source, n));
        }
    }
    if out.points.is_empty() {
        out.issue(2, format_args!("没有有效点位"));
    }
    out
}
fn diff(old: &Mapping, new: &Mapping, mut emit: impl FnMut(String)) -> usize {
    let mut count = 0;
    for (&(asset, p), &(addr, n)) in new {
        let prop = RULES[p as usize].0;
        match old.get(&(asset, p)) {
            Some(&(from, _)) if from == addr => continue,
            Some(&(from, _)) => emit(format!(
                "第 {n} 行　换址 {}.{prop}　{} → {}",
                asset.0, from.0, addr.0
            )),
            None => emit(format!("第 {n} 行　新增 {}.{prop}　{}", asset.0, addr.0)),
        }
        count += 1;
    }
    for (&(asset, p), &(addr, n)) in old {
        if !new.contains_key(&(asset, p)) {
            count += 1;
            emit(format!(
                "原第 {n} 行　移除 {}.{}　{}",
                asset.0, RULES[p as usize].0, addr.0
            ));
        }
    }
    count
}
