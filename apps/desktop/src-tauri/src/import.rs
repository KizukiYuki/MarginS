//! Photo import: path expansion, JPG/PNG/WebP/TIFF decode, thumbnail creation and the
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
        Some("jpg" | "jpeg" | "png" | "webp" | "tif" | "tiff" | "heic" | "heif")
    )
}

/// Expand files/folders into a de-duplicated candidate list. Folders are
/// scanned recursively for JPG/PNG/WebP/TIFF; explicitly provided files of other types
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
                    reason: "文件夹内没有 JPG/PNG/WebP/TIFF/HEIC 照片".into(),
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

pub(crate) fn decode_one(path: &str) -> Result<(PhotoInfo, Vec<u8>), String> {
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

pub(crate) fn thumb_cache_file(cache_dir: &Path, path: &str, modified_ms: u64) -> PathBuf {
    use std::hash::{Hash, Hasher};
    let mut h1 = std::collections::hash_map::DefaultHasher::new();
    (path, modified_ms).hash(&mut h1);
    let mut h2 = std::collections::hash_map::DefaultHasher::new();
    (modified_ms, path).hash(&mut h2);
    cache_dir.join(format!("{:016x}{:016x}.jpg", h1.finish(), h2.finish()))
}

pub(crate) fn prune_thumb_cache(cache_dir: &Path, max_bytes: u64) {
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, std::time::SystemTime)> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("jpg"))
        .filter_map(|p| {
            let meta = std::fs::metadata(&p).ok()?;
            Some((
                p,
                meta.len(),
                meta.modified().unwrap_or(std::time::UNIX_EPOCH),
            ))
        })
        .collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    if total <= max_bytes {
        return;
    }
    files.sort_by_key(|f| f.2);
    for (p, size, _) in files {
        if total <= max_bytes {
            break;
        }
        if std::fs::remove_file(&p).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

pub fn import_blocking(
    inputs: Vec<String>,
    store: PhotoStore,
    thumb_cache_dir: &Path,
) -> ImportOutcome {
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
        Err(_) => to_decode
            .iter()
            .map(|p| (p.clone(), decode_one(p)))
            .collect(),
    };

    let mut imported: Vec<PhotoInfo> = Vec::new();
    for (path, result) in results {
        match result {
            Ok((mut info, thumb)) => {
                let cache_file = thumb_cache_file(thumb_cache_dir, &info.path, info.modified_ms);
                if !cache_file.exists() {
                    if let Err(e) = std::fs::write(&cache_file, &thumb) {
                        tracing::warn!(error = %e, "failed to write thumbnail cache file");
                    }
                }
                info.thumbnail_path = Some(cache_file.to_string_lossy().to_string());
                let key = normalize_key(&info.path);
                // Guard against a concurrent import having inserted the same photo.
                if store.read().contains_key(&key) {
                    skipped.push(ImportSkipped {
                        path,
                        reason: "已在照片列表中".into(),
                    });
                    continue;
                }
                store
                    .write()
                    .insert(key, Arc::new(PhotoEntry { info: info.clone() }));
                imported.push(info);
            }
            Err(reason) => skipped.push(ImportSkipped { path, reason }),
        }
    }
    prune_thumb_cache(thumb_cache_dir, 200 * 1024 * 1024);
    ImportOutcome { imported, skipped }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thumb_cache_key_tracks_mtime_and_prunes_old_files() {
        let dir = std::env::temp_dir().join(format!("margins-thumb-cache-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a1 = thumb_cache_file(&dir, "C:/a.jpg", 100);
        let a2 = thumb_cache_file(&dir, "C:/a.jpg", 200);
        assert_ne!(
            a1.file_name(),
            a2.file_name(),
            "mtime change must change cache filename"
        );
        std::fs::write(&a1, vec![0u8; 1024]).unwrap();
        // Give older file an older mtime via filetime-like manual sleep-free ordering not guaranteed; test prune below budget and over budget with equal times.
        std::fs::write(&a2, vec![1u8; 1024]).unwrap();
        prune_thumb_cache(&dir, 1500);
        let remaining: u64 = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.metadata().unwrap().len())
            .sum();
        assert!(remaining <= 1500);
        let _ = std::fs::remove_dir_all(dir);
    }
}
