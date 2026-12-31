//! Deployment handover is an observation of this version, never a certificate.
//! A viewer cannot change collection, grant restart or add witness evidence here.
use crate::{
    bus::R,
    collect::now,
    ops::{self, Site},
    App,
};
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::atomic::Ordering};

pub fn inspect(app: &App, site: &Site, v: &Value) -> R<Value> {
    if v["digest"] != site.digest || v["session"] != site.session {
        return Err("工程版本已变化，请刷新后再检查".into());
    }
    let opened = now();
    let proof = crate::evidence::report(app, site, &json!({"take":1}))?;
    let _gate = app.gate.lock().unwrap();
    if app.exiting.load(Ordering::Acquire) {
        return Err("工程正在切换，请重新检查".into());
    }
    let dashboard = ops::dashboard(app, &Value::Null)?;
    let rows = dashboard["rows"].as_array().ok_or("缺少采集状态")?;
    let list = app.channels.lock().unwrap().clone();
    if rows.is_empty() || list.len() != rows.len() || site.project["schema"] != crate::field::SCHEMA
    {
        return Err("请部署带有稳定设备标识的工程后再检查".into());
    }
    let mut groups = vec![];
    let mut limits = BTreeMap::new();
    let mut all = 0;
    let mut pending = 0;
    let mut paused = 0;
    let mut suspended = 0;
    let mut restart = 0;
    let mut alarm_errors = 0;
    let mut overruns = 0u64;
    for (i, c) in list.iter().enumerate() {
        let p = c.dev.plan.as_ref().ok_or("存在尚未迁移的旧设备")?;
        let d = &rows[i];
        let k = p.group.id.as_str();
        let evidence = &proof["groups"][k];
        let s = c.state.lock().unwrap();
        let open = s
            .alarms
            .items
            .iter()
            .filter(|e| e["closed"].is_null())
            .count();
        let rule = if !s.alarms.suspended.is_null() {
            "suspended"
        } else if s.alarms.rule.is_null() {
            "unset"
        } else {
            "active"
        };
        let shift = s.shift.as_ref().map(|sh| sh.report(&s, &c.dev));
        let needs = shift.is_some_and(|v| v["pending"] == true);
        let store = s.alarms.storage();
        let writes = s.alarms.stats();
        drop(s);
        let src = &p.source;
        let route = if src.protocol == "pi-web-api" {
            "existing"
        } else {
            src.route.as_str()
        };
        let calculated = if src.is_mqtt() {
            0.
        } else {
            1000. * p.requests() as f64 / c.dev.interval as f64
        };
        let entry=limits.entry(src.id.clone()).or_insert_with(||json!({"protocol":src.protocol,"route":route,
            "cap":src.max_reads_per_sec,"planned":0.,"needs_limit":!src.is_mqtt()&&src.max_reads_per_sec==0,
            "credentials_missing":!src.credentials.is_empty()&&src.credential_keys().is_err()}));
        entry["planned"] = json!(entry["planned"].as_f64().unwrap_or(0.) + calculated);
        all += open;
        pending += usize::from(store == "pending");
        paused += usize::from(needs);
        suspended += usize::from(rule == "suspended");
        restart += usize::from(d["resume"] == true);
        alarm_errors += usize::from(store == "error" || store == "memory");
        overruns = overruns.saturating_add(d["overruns"].as_u64().unwrap_or(0));
        groups.push(json!({"channel":i,"group":k,"asset":p.asset.id,"name":c.dev.name,
            "source":src.id,"fingerprint":p.key,"period_ms":c.dev.interval,"state":d["state"],"points":c.dev.points.len(),"good":d["ok"],
            "resume":d["resume"],"generation":d["generation"],"seq":d["seq"],"started":d["run_since"],"runtime_ms":d["runtime_ms"],
            "interval_p95_ms":d["interval95_ms"],"interval_p99_ms":d["interval99_ms"],"window":d["window"],"jitter95_ms":d["jitter95_ms"],
            "longest_gap_ms":d["longest_gap_ms"],"overruns":d["overruns"],"last_complete":d["last_complete"],
            "proof":evidence,"open_alarms":open,"rule":rule,"alarm_storage":store,"alarm_write":writes,"pending_shift":needs}))
    }
    let missing = limits
        .values()
        .filter(|s| {
            s["route"] == "" || s["needs_limit"] == true || s["credentials_missing"] == true
        })
        .count();
    let points = dashboard["points"].as_u64().unwrap_or(0);
    let good = dashboard["good"].as_u64().unwrap_or(0);
    let incomplete = proof["pending"].as_array().map_or(0, |a| a.len());
    let a = &dashboard["storage"];
    let h = &a["cursor"];
    let lost = ["admission_rejected", "storage_errors", "rejected"]
        .iter()
        .map(|k| h[*k].as_u64().unwrap_or(0))
        .sum::<u64>();
    let bad_storage = a["enabled"] != true
        || a["missed"].as_u64().unwrap_or(0) > 0
        || a["writeIssue"].as_str().is_some_and(|e| !e.is_empty());
    let cloud = a["mode"] == "sync";
    let waits = h["pending"].as_u64().unwrap_or(0);
    let mut checks = vec![];
    let mut check = |key: &str, level: &str, name: &str, detail: String, target: &str| {
        checks.push(json!({"id":key,"level":level,"title":name,"detail":detail,"target":target}))
    };
    check(
        "inputs",
        if missing > 0 { "review" } else { "ok" },
        "接入路径与负载",
        format!(
            "{} 个连接，{missing} 个需补充路径、请求预算或凭据。",
            limits.len()
        ),
        "sources",
    );
    check(
        "sampling",
        if good == points { "ok" } else { "block" },
        "当前有效读数",
        format!("{good} / {points} 个测点有效。停止、过期与坏质量均不计入。"),
        "diagnose",
    );
    check(
        "evidence",
        if incomplete > 0 { "block" } else { "ok" },
        "独立读数对照",
        format!(
            "{} / {} 个测点完成对照，含失败留样还有 {incomplete} 项待核。",
            proof["passed"], proof["required"]
        ),
        "proofs",
    );
    check(
        "timing",
        if overruns > 0 { "review" } else { "info" },
        "调度与采样缺口",
        format!("本次服务累计跳过 {overruns} 个调度周期。需将实测间隔和最长缺口与验收要求对照。"),
        "strategy",
    );
    check("alarm",if alarm_errors+suspended>0{"block"}else if all+pending>0{"review"}else{"ok"},"报警与规则",format!("{all} 条未结，{suspended} 组规则待重绑，{pending} 组正在保存，{alarm_errors} 组存储异常或未启用。"),"alarms");
    check("archive",if bad_storage{"block"}else if lost>0||h["interruptions"].as_u64().unwrap_or(0)>0{"review"}else{"ok"},"本机归档",format!("本次漏存 {} 帧，累计确认漏存 {lost} 帧。历史异常退出 {} 次，退出前未提交的部分需单独对账。",a["missed"],h["interruptions"]),"versions");
    if let Some(detail) = a["capacity"]["detail"].as_str() {
        let level = if bad_storage {
            "block"
        } else if a["capacity"]["warning"] == true {
            "review"
        } else {
            "info"
        };
        check(
            "capacity",
            level,
            "本机保留目标",
            format!(
                "{}。{detail} 仅估算压缩载荷，另需数据库和磁盘余量。",
                a["capacity"]["summary"].as_str().unwrap_or("待确认")
            ),
            "versions",
        );
    }
    check(
        "sync",
        if !cloud {
            "info"
        } else if waits > 0 || a["syncIssue"] != "" {
            "review"
        } else {
            "ok"
        },
        "上行与回执",
        if cloud {
            format!("已确认到序号 {}，待确认 {waits} 块。", h["ack"])
        } else {
            "仅启用本机保留，未配置接收服务。".into()
        },
        "versions",
    );
    check(
        "recovery",
        if paused > 0 { "review" } else { "info" },
        "重启与班次",
        format!(
            "{restart} / {} 组已明确授权重启采集，{paused} 组班次基准需复核。",
            groups.len()
        ),
        "versions",
    );
    check(
        "access",
        if app.access.is_some() { "ok" } else { "review" },
        "操作身份",
        if app.access.is_some() {
            "当前工程已启用个人账号和设备范围限制。".into()
        } else {
            "本机单用户。多人交接前需配置独立身份与操作范围。".into()
        },
        "versions",
    );
    let blocks = checks.iter().filter(|r| r["level"] == "block").count();
    let review = checks.iter().filter(|r| r["level"] == "review").count();
    Ok(
        json!({"schema":"orangebee.delivery/v1","project":site.project["project_id"],"revision":site.project["revision"],"digest":site.digest,
        "demo":site.demo,"opened":opened,"time":now(),"automatic_approval":false,"block":blocks,"review":review,"checks":checks,"connections":limits,"groups":groups,
        "evidence_watermark":proof["watermark"],"evidence_pending":incomplete,"records":proof["total"],"storage":{"committed":h["last"],"expired":h["expired"],
        "retention_hours":a["retentionHours"],"capacity":a["capacity"],"encoding":a["encoding"],"unconfirmed_blocks":h["pending"],"oldest_unconfirmed_ms":a["pending_ms"],"ack":h["ack"],"confirmed_losses":lost,"flow":a["flow"]},
        "manual":["点表、单位与设备负载须由设备方确认。","完成授权范围内的旁路观察与跨班次独立台账复核。","在隔离环境核对断线、容量告警、备份恢复与旧版回退。"]}),
    )
}
