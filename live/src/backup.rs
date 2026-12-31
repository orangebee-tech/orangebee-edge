//! Cold, operator-initiated copies only. Restore into a NEW directory, never
//! replace a plant workspace. No keys, PKI, model or local identity file travel.
use crate::archive::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::Path,
};
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    file: String,
    sha256: String,
    bytes: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: String,
    created: u64,
    protected: bool,
    files: Vec<Entry>,
}
pub fn lock(dir: &Path) -> Result<File> {
    fs::create_dir_all(dir)?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join(".runtime.lock"))?;
    file.try_lock()
        .map_err(|_| "现场工作区仍在运行或正在备份，请先停止此工作区")?;
    if dir.join(".incomplete").try_exists()? {
        return Err("数据副本尚未完成或校验失败，禁止使用该目录".into());
    }
    Ok(file)
}
fn allowed(name: &str) -> bool {
    matches!(
        name,
        "project.redb" | "alarms/alarms.redb" | "archive/edge.redb" | "archive/local.redb"
    ) || name
        .strip_prefix("alarms/briefs-")
        .and_then(|s| s.strip_suffix(".json"))
        .is_some_and(|s| {
            !s.is_empty()
                && s.len() <= 80
                && s.bytes()
                    .all(|c| c.is_ascii_hexdigit() || b"project-".contains(&c))
        })
}
fn checked(dir: &Path, file: &str) -> Result<File> {
    if !allowed(file) {
        return Err("未知或非法的备份文件名".into());
    }
    let path = dir.join(file);
    let meta = fs::symlink_metadata(&path)?;
    if !meta.is_file() || meta.is_symlink() || !path.canonicalize()?.starts_with(dir) {
        return Err("备份文件应为工作区内的普通文件".into());
    }
    Ok(File::open(path)?)
}
fn inspect(mut from: File, mut to: Option<File>, file: &str) -> Result<Entry> {
    let mut sha = Sha256::new();
    let mut bytes = 0;
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let count = from.read(&mut buf)?;
        if count == 0 {
            break;
        }
        sha.update(&buf[..count]);
        bytes += count as u64;
        if let Some(handle) = &mut to {
            handle.write_all(&buf[..count])?
        }
    }
    if let Some(handle) = &mut to {
        handle.sync_all()?
    }
    Ok(Entry {
        file: file.to_owned(),
        sha256: format!("{:x}", sha.finalize()),
        bytes,
    })
}
fn check_manifest(dir: &Path) -> Result<Manifest> {
    let file = dir.join("manifest.json");
    if fs::symlink_metadata(&file)?.is_symlink()
        || fs::metadata(&file)?.len() > 262144
        || dir.join(".incomplete").try_exists()?
    {
        return Err("清单不完整".into());
    }
    let manifest: Manifest = serde_json::from_slice(&fs::read(file)?)?;
    if manifest.schema != "orangebee.cold-backup/v1" || manifest.files.len() > 256 {
        return Err("不支持的备份版本".into());
    }
    let mut names = BTreeSet::new();
    for entry in &manifest.files {
        let input = checked(dir, &entry.file)?;
        let found = inspect(input, None, &entry.file)?;
        if !names.insert(entry.file.to_ascii_lowercase())
            || found.bytes != entry.bytes
            || found.sha256 != entry.sha256
        {
            return Err(format!("备份内容未通过校验：{}", entry.file).into());
        }
    }
    if !names.contains("project.redb") {
        return Err("备份缺少主工程".into());
    }
    Ok(manifest)
}
pub fn copy(source: &Path, target: &Path, restore: bool) -> Result<()> {
    let dir = source.canonicalize()?;
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
        .canonicalize()?;
    if parent.starts_with(&dir) || target.try_exists()? {
        return Err("请使用工作区外尚不存在的目标目录".into());
    }
    let _lock = if restore { None } else { Some(lock(&dir)?) };
    let (files, protected) = if restore {
        let old = check_manifest(&dir)?;
        (old.files, old.protected)
    } else {
        let mut names = vec!["project.redb".to_owned()];
        for sub in ["alarms", "archive"] {
            let path = dir.join(sub);
            if !path.try_exists()? {
                continue;
            }
            if !path.canonicalize()?.starts_with(&dir) {
                return Err("请单独处理外置数据目录".into());
            }
            for f in fs::read_dir(path)? {
                let name = format!("{sub}/{}", f?.file_name().to_string_lossy());
                if allowed(&name) {
                    names.push(name)
                }
            }
        }
        let _ = checked(&dir, "project.redb")?;
        let protected = crate::ops::check_backup(&dir)?;
        (
            names
                .into_iter()
                .map(|file| Entry {
                    file,
                    sha256: String::new(),
                    bytes: 0,
                })
                .collect(),
            protected,
        )
    };
    fs::create_dir(target)?;
    let marker = target.join(".incomplete");
    File::create_new(&marker)?.sync_all()?;
    let mut copied = vec![];
    for info in files {
        let path = target.join(&info.file);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let actual = inspect(
            checked(&dir, &info.file)?,
            Some(File::create_new(&path)?),
            &info.file,
        )?;
        if restore && (actual.sha256 != info.sha256 || actual.bytes != info.bytes) {
            return Err("恢复时备份内容发生变化".into());
        }
        copied.push(actual)
    }
    if restore {
        crate::ops::reset_restore(target)?;
    } else {
        let manifest = Manifest {
            schema: "orangebee.cold-backup/v1".into(),
            created: crate::collect::now(),
            protected,
            files: copied,
        };
        let mut file = File::create_new(target.join("manifest.json"))?;
        file.write_all(&serde_json::to_vec_pretty(&manifest)?)?;
        file.sync_all()?;
    }
    fs::remove_file(marker)?;
    if restore {
        println!("副本已恢复，已清除自动读取授权。请复核点表、班次和同步目标后再启用。");
        if protected {
            println!("请由管理员单独恢复 access.json 后再启动。")
        }
    } else {
        println!("已写入离线副本。内含现场资料，请按现场要求妥善保管。")
    }
    Ok(())
}
