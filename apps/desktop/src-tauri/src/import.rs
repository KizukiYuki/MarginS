//! Photo import: path expansion, JPG/PNG decode, thumbnail creation and the
//! in-memory photo catalog.

use crate::state::{normalize_key, PhotoEntry, PhotoStore};
use margin_media::{decode_file, make_thumbnail_jpeg, PhotoInfo};
use rayon::prelude::*;
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSkipped {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome {
    pub imported: Vec<PhotoInfo>,
    pub skipped: Vec<ImportSkipped>,
}

fn is_supported_extension(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("jpg" | "jpeg" | "png")
    )
}

/// Expand files/folders into a de-duplicated candidate list. Folders are
/// scanned recursively for JPG/PNG; explicitly provided files of other types
/// are kept so the decoder can report a precise "unsupported" reason.
fn expand_paths(inputs: &[String], skipped: &mut Vec<ImportSkipped>) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in inputs {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = PathBuf::from(trimmed);
        if !path.exists() {
            skipped.push(ImportSkipped {
                path: trimmed.to_string(),
                reason: "文件或文件夹不存在".into(),
            });
            continue;
        }
        if path.is_dir() {
            let mut found: Vec<PathBuf> = WalkDir::new(&path)
                .max_depth(8)
                .follow_links(false)
                .into_iter()
                .filter_map(|e| e.ok())
                .filter(|e| e.file_type().is_file())
                .map(|e| e.path().to_path_buf())
                .filter(|p| is_supported_extension(p))
                .collect();
            found.sort_by(|a, b| {
                a.to_string_lossy()
                    .to_ascii_lowercase()
                    .cmp(&b.to_string_lossy().to_ascii_lowercase())
            });
            if found.is_empty() {
                skipped.push(ImportSkipped {
                    path: trimmed.to_string(),
                    reason: "文件夹内没有 JPG/PNG 照片".into(),
                });
            }
            for f in found {
                let s = f.to_string_lossy().to_string();
                if seen.insert(normalize_key(&s)) {
                    out.push((s, String::new()));
                }
            }
        } else if path.is_file() {
            let s = path.to_string_lossy().to_string();
            if seen.insert(normalize_key(&s)) {
                out.push((s, String::new()));
            }
        } else {
            skipped.push(ImportSkipped {
                path: trimmed.to_string(),
                reason: "不是常规文件或文件夹".into(),
            });
        }
    }
    out
}

fn decode_one(path: &str) -> Result<(PhotoInfo, Vec<u8>), String> {
    let decoded = decode_file(path).map_err(|e| e.to_string())?;
    let thumb = make_thumbnail_jpeg(
        &decoded.pixels,
        decoded.info.width,
        decoded.info.height,
        480,
        82,
    )
    .map_err(|e| format!("生成缩略图失败：{e}"))?;
    Ok((decoded.info, thumb))
}

pub fn import_blocking(inputs: Vec<String>, store: PhotoStore) -> ImportOutcome {
    let mut skipped: Vec<ImportSkipped> = Vec::new();
    let candidates = expand_paths(&inputs, &mut skipped);
    let existing: HashSet<String> = store.read().keys().cloned().collect();
    let mut to_decode: Vec<String> = Vec::new();
    for (path, _) in candidates {
        let key = normalize_key(&path);
        if existing.contains(&key) {
            skipped.push(ImportSkipped {
                path,
                reason: "已在照片列表中".into(),
            });
            continue;
        }
        to_decode.push(path);
    }
    if to_decode.is_empty() {
        return ImportOutcome {
            imported: Vec::new(),
            skipped,
        };
    }

    // Decode with a small bounded pool to cap peak memory while keeping
    // multi-photo imports reasonably fast.
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(2)
        .thread_name(|i| format!("margins-import-{i}"))
        .build();
    let results: Vec<(String, Result<(PhotoInfo, Vec<u8>), String>)> = match pool {
        Ok(pool) => pool.install(|| {
            to_decode
                .par_iter()
                .map(|p| (p.clone(), decode_one(p)))
                .collect()
        }),
        Err(_) => to_decode.iter().map(|p| (p.clone(), decode_one(p))).collect(),
    };

    let mut imported: Vec<PhotoInfo> = Vec::new();
    for (path, result) in results {
        match result {
            Ok((info, thumb)) => {
                let key = normalize_key(&info.path);
                // Guard against a concurrent import having inserted the same photo.
                if store.read().contains_key(&key) {
                    skipped.push(ImportSkipped {
                        path,
                        reason: "已在照片列表中".into(),
                    });
                    continue;
                }
                store.write().insert(
                    key,
                    Arc::new(PhotoEntry {
                        info: info.clone(),
                        thumb: Arc::new(thumb),
                    }),
                );
                imported.push(info);
            }
            Err(reason) => skipped.push(ImportSkipped { path, reason }),
        }
    }
    ImportOutcome { imported, skipped }
}
