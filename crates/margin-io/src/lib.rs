//! File-level concerns: `.msframe` packages, atomic JSON state, safe export
//! naming and built-in template resources.

use margin_domain::{
    builtin_templates, is_builtin_id, solve_scene, Template, TemplateError, TextOverrides,
};
use serde::de::DeserializeOwned;
use serde::Serialize;
use std::io::{Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use thiserror::Error;

pub const MAX_MSFRAME_PACKAGE_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_MSFRAME_JSON_BYTES: usize = 256 * 1024;
pub const MAX_MSFRAME_PREVIEW_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_MSFRAME_UNCOMPRESSED_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_MSFRAME_ENTRIES: usize = 48;
pub const MAX_ASSET_FILE_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_ASSET_DIMENSION: u32 = 4096;
pub const MAX_ASSET_TOTAL_PIXELS: u64 = 64_000_000;

#[derive(Debug, Clone, PartialEq, Error)]
pub enum IoError {
    #[error("文件读写失败：{0}")]
    Fs(String),
    #[error("模板包格式错误：{0}")]
    Package(String),
    #[error("模板内容无效：{0}")]
    Template(#[from] TemplateError),
    #[error("模板校验失败：{0}")]
    Validation(String),
    #[error("模板包包含不安全的条目 `{0}`")]
    Security(String),
    #[error("内置模板为只读，不能覆盖或删除")]
    BuiltinReadOnly,
    #[error("找不到模板：{0}")]
    NotFound(String),
    #[error("JSON 解析失败：{0}")]
    Json(String),
}

// ---------------------------------------------------------------------------
// .msframe package
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct LoadedFrame {
    pub template: Template,
    pub preview_png: Vec<u8>,
    /// Raw validated PNG/JPEG bytes for `assets/...` entries keyed by entry name.
    pub assets: std::collections::HashMap<String, Vec<u8>>,
}

fn validate_entry_name(name: &str) -> Result<(), IoError> {
    if name.is_empty() || name.len() > 120 {
        return Err(IoError::Security(name.to_string()));
    }
    if name.contains('\\') || name.starts_with('/') || name.contains(':') {
        return Err(IoError::Security(name.to_string()));
    }
    let path = Path::new(name);
    for comp in path.components() {
        match comp {
            Component::Normal(_) => {}
            _ => return Err(IoError::Security(name.to_string())),
        }
    }
    let lower = name.to_ascii_lowercase();
    let blocked = [
        ".exe", ".dll", ".com", ".bat", ".cmd", ".ps1", ".vbs", ".js", ".mjs", ".scr", ".msi",
        ".lnk", ".jar", ".py", ".sh",
    ];
    if blocked.iter().any(|ext| lower.ends_with(ext)) {
        return Err(IoError::Security(name.to_string()));
    }
    Ok(())
}

/// Deep validation: template JSON validation plus solving representative
/// scenes (landscape, portrait, square; preview and export) to catch undefined
/// variables, cycles and invalid geometry before a template is accepted.
pub fn validate_template_deep(template: &Template) -> Result<(), IoError> {
    template.validate()?;
    let probes = [(600u32, 400u32), (400, 600), (800, 800), (1600, 900)];
    for (sw, sh) in probes {
        for preview in [true, false] {
            let req = margin_domain::SceneRequest {
                template: template.clone(),
                params: Default::default(),
                text: TextOverrides::default(),
                author: "MarginS".into(),
                metadata: Default::default(),
                source: margin_domain::SourceSize {
                    width: sw,
                    height: sh,
                },
                composition: Default::default(),
                preview,
                max_dimension: None,
                text_layers: Default::default(),
                custom_logo: None,
            };
            let layout = solve_scene(&req)
                .map_err(|e| IoError::Validation(format!("{sw}×{sh} 试算失败：{e}")))?;
            if layout.natural_canvas.width > 100_000 || layout.natural_canvas.height > 100_000 {
                return Err(IoError::Validation("模板生成的画布尺寸过大".into()));
            }
        }
    }
    Ok(())
}

fn validate_asset_entry_name(name: &str) -> Result<(), IoError> {
    validate_entry_name(name)?;
    let Some(file_name) = name.strip_prefix("assets/") else {
        return Err(IoError::Security(name.to_string()));
    };
    if file_name.is_empty() || file_name.contains('/') || file_name.starts_with('.') {
        return Err(IoError::Security(name.to_string()));
    }
    let lower = file_name.to_ascii_lowercase();
    if !(lower.ends_with(".png") || lower.ends_with(".jpg") || lower.ends_with(".jpeg")) {
        return Err(IoError::Security(format!(
            "{name}（assets 仅允许 PNG/JPEG）"
        )));
    }
    Ok(())
}

fn jpeg_header_dimensions(bytes: &[u8]) -> Result<(u32, u32), IoError> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return Err(IoError::Package("JPEG 文件头无效".into()));
    }
    let mut i = 2usize;
    while i + 3 < bytes.len() {
        if bytes[i] != 0xFF {
            i += 1;
            continue;
        }
        while i < bytes.len() && bytes[i] == 0xFF {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        if i + 2 > bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            return Err(IoError::Package("JPEG 段长度无效".into()));
        }
        if (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            if seg_len < 7 {
                return Err(IoError::Package("JPEG SOF 段过短".into()));
            }
            let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            return Ok((w, h));
        }
        i += seg_len;
    }
    Err(IoError::Package("JPEG 未找到 SOF 尺寸段".into()))
}

fn validate_image_asset_bytes(name: &str, bytes: &[u8]) -> Result<(u32, u32), IoError> {
    if bytes.len() > MAX_ASSET_FILE_BYTES {
        return Err(IoError::Package(format!(
            "贴图 `{name}` 超过 10 MB 文件大小限制"
        )));
    }
    let lower = name.to_ascii_lowercase();
    let dims = if lower.ends_with(".png") {
        if bytes.len() < 24
            || !bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A])
            || &bytes[12..16] != b"IHDR"
        {
            return Err(IoError::Security(format!(
                "贴图 `{name}` 扩展名为 PNG 但文件头魔数不符"
            )));
        }
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        (w, h)
    } else {
        jpeg_header_dimensions(bytes)
            .map_err(|_| IoError::Security(format!("贴图 `{name}` 不是有效的 JPEG 文件")))?
    };
    if dims.0 == 0 || dims.1 == 0 || dims.0 > MAX_ASSET_DIMENSION || dims.1 > MAX_ASSET_DIMENSION {
        return Err(IoError::Package(format!(
            "贴图 `{name}` 尺寸 {}×{} 超过单张 {}×{} 像素上限",
            dims.0, dims.1, MAX_ASSET_DIMENSION, MAX_ASSET_DIMENSION
        )));
    }
    Ok(dims)
}

/// Read and validate a `.msframe` ZIP package. Limits entry count, uncompressed
/// size and names; rejects path traversal and executable payloads.
pub fn load_msframe(package: &[u8]) -> Result<LoadedFrame, IoError> {
    if package.len() > MAX_MSFRAME_PACKAGE_BYTES {
        return Err(IoError::Package(format!(
            "模板包超过 {} KB 限制",
            MAX_MSFRAME_PACKAGE_BYTES / 1024
        )));
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(package))
        .map_err(|e| IoError::Package(format!("不是有效的 ZIP：{e}")))?;
    if archive.len() > MAX_MSFRAME_ENTRIES {
        return Err(IoError::Package("模板包内文件数量过多".into()));
    }
    let mut total_uncompressed = 0usize;
    let mut template_json: Option<String> = None;
    let mut preview_png: Vec<u8> = Vec::new();
    let mut assets: std::collections::HashMap<String, Vec<u8>> = std::collections::HashMap::new();
    let mut total_asset_pixels: u64 = 0;
    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|e| IoError::Package(format!("读取条目失败：{e}")))?;
        let name = file.name().to_string();
        validate_entry_name(&name)?;
        if file.is_dir() {
            continue;
        }
        let declared = file.size() as usize;
        total_uncompressed = total_uncompressed.saturating_add(declared);
        if total_uncompressed > MAX_MSFRAME_UNCOMPRESSED_BYTES {
            return Err(IoError::Package("模板包解压后体积超过限制".into()));
        }
        match name.as_str() {
            "template.json" => {
                if declared > MAX_MSFRAME_JSON_BYTES {
                    return Err(IoError::Package("template.json 过大".into()));
                }
                let mut text = String::new();
                file.take((MAX_MSFRAME_JSON_BYTES + 1) as u64)
                    .read_to_string(&mut text)
                    .map_err(|e| IoError::Package(format!("template.json 不是有效 UTF-8：{e}")))?;
                if text.len() > MAX_MSFRAME_JSON_BYTES {
                    return Err(IoError::Package("template.json 过大".into()));
                }
                template_json = Some(text);
            }
            "preview.png" => {
                if declared > MAX_MSFRAME_PREVIEW_BYTES {
                    return Err(IoError::Package("preview.png 过大".into()));
                }
                let mut bytes = Vec::with_capacity(declared.min(MAX_MSFRAME_PREVIEW_BYTES));
                file.take((MAX_MSFRAME_PREVIEW_BYTES + 1) as u64)
                    .read_to_end(&mut bytes)
                    .map_err(|e| IoError::Package(format!("读取 preview.png 失败：{e}")))?;
                if bytes.len() > MAX_MSFRAME_PREVIEW_BYTES {
                    return Err(IoError::Package("preview.png 过大".into()));
                }
                if !bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
                    return Err(IoError::Package("preview.png 不是有效的 PNG".into()));
                }
                preview_png = bytes;
            }
            other if other.starts_with("assets/") => {
                validate_asset_entry_name(other)?;
                if declared > MAX_ASSET_FILE_BYTES {
                    return Err(IoError::Package(format!(
                        "贴图 `{other}` 超过 10 MB 大小限制"
                    )));
                }
                let mut bytes = Vec::with_capacity(declared.min(MAX_ASSET_FILE_BYTES));
                file.take((MAX_ASSET_FILE_BYTES + 1) as u64)
                    .read_to_end(&mut bytes)
                    .map_err(|e| IoError::Package(format!("读取贴图 `{other}` 失败：{e}")))?;
                let (w, h) = validate_image_asset_bytes(other, &bytes)?;
                total_asset_pixels = total_asset_pixels.saturating_add(w as u64 * h as u64);
                if total_asset_pixels > MAX_ASSET_TOTAL_PIXELS {
                    return Err(IoError::Package("模板包内贴图总像素预算超出上限".into()));
                }
                assets.insert(other.to_string(), bytes);
            }
            other => {
                return Err(IoError::Package(format!("未知的模板包条目 `{other}`")));
            }
        }
    }
    let json = template_json.ok_or_else(|| IoError::Package("模板包缺少 template.json".into()))?;
    let template = Template::from_json_str(&json)?;
    for layer in &template.layers {
        if let margin_domain::LayerSpec::Image(im) = layer {
            if im.source.starts_with("assets/") && !assets.contains_key(&im.source) {
                return Err(IoError::Package(format!(
                    "贴图层 `{}` 引用的包内贴图 `{}` 不存在",
                    im.id, im.source
                )));
            }
        }
    }
    validate_template_deep(&template)?;
    Ok(LoadedFrame {
        template,
        preview_png,
        assets,
    })
}

/// Pack a validated template and preview PNG into a `.msframe` archive.
pub fn pack_msframe(template: &Template, preview_png: &[u8]) -> Result<Vec<u8>, IoError> {
    pack_msframe_with_assets(template, preview_png, &[])
}

/// Pack a template with additional validated `assets/...` image files.
pub fn pack_msframe_with_assets(
    template: &Template,
    preview_png: &[u8],
    assets: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, IoError> {
    validate_template_deep(template)?;
    let json = serde_json::to_vec_pretty(template).map_err(|e| IoError::Json(e.to_string()))?;
    if json.len() > MAX_MSFRAME_JSON_BYTES {
        return Err(IoError::Package("template.json 过大".into()));
    }
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    writer
        .start_file("template.json", options)
        .map_err(|e| IoError::Package(e.to_string()))?;
    writer
        .write_all(&json)
        .map_err(|e| IoError::Package(e.to_string()))?;
    if !preview_png.is_empty() {
        writer
            .start_file("preview.png", options)
            .map_err(|e| IoError::Package(e.to_string()))?;
        writer
            .write_all(preview_png)
            .map_err(|e| IoError::Package(e.to_string()))?;
    }
    let mut seen_assets = std::collections::HashSet::new();
    let mut total_pixels: u64 = 0;
    for (name, bytes) in assets {
        validate_asset_entry_name(name)?;
        if !seen_assets.insert(name) {
            return Err(IoError::Package(format!("贴图 `{name}` 重复")));
        }
        let (w, h) = validate_image_asset_bytes(name, bytes)?;
        total_pixels = total_pixels.saturating_add(w as u64 * h as u64);
        if total_pixels > MAX_ASSET_TOTAL_PIXELS {
            return Err(IoError::Package("贴图总像素预算超出上限".into()));
        }
        writer
            .start_file(name.as_str(), options)
            .map_err(|e| IoError::Package(e.to_string()))?;
        writer
            .write_all(bytes)
            .map_err(|e| IoError::Package(e.to_string()))?;
    }
    let cursor = writer
        .finish()
        .map_err(|e| IoError::Package(e.to_string()))?;
    let bytes = cursor.into_inner();
    if bytes.len() > MAX_MSFRAME_PACKAGE_BYTES {
        return Err(IoError::Package("模板包过大".into()));
    }
    Ok(bytes)
}

/// Load a user template package and reject packages that try to shadow a
/// built-in template id.
pub fn load_user_msframe(package: &[u8]) -> Result<LoadedFrame, IoError> {
    let frame = load_msframe(package)?;
    if is_builtin_id(&frame.template.id) {
        return Err(IoError::Package(format!(
            "模板 id `{}` 与内置模板冲突，请重命名后再导入",
            frame.template.id
        )));
    }
    Ok(frame)
}

// Built-in packages are included at compile time from templates/*.msframe.
const BUILTIN_BLUR: &[u8] = include_bytes!("../../../templates/blur-frame.msframe");
const BUILTIN_WHITE: &[u8] = include_bytes!("../../../templates/white-paper.msframe");
const BUILTIN_CINEMA: &[u8] = include_bytes!("../../../templates/cinema-black.msframe");
const BUILTIN_MAT_CARD: &[u8] = include_bytes!("../../../templates/mat-card.msframe");
const BUILTIN_FILM_LINE: &[u8] = include_bytes!("../../../templates/film-line.msframe");

/// Load the built-in templates from their `.msframe` resources so the
/// built-ins follow the exact same parser/validator as imported templates.
pub fn load_builtin_frames() -> Result<Vec<LoadedFrame>, IoError> {
    let mut out = Vec::with_capacity(BUILTIN_IDS_COUNT);
    const BUILTIN_IDS_COUNT: usize = 5;
    for (expected_id, bytes) in [
        ("blur-frame", BUILTIN_BLUR),
        ("white-paper", BUILTIN_WHITE),
        ("cinema-black", BUILTIN_CINEMA),
        ("mat-card", BUILTIN_MAT_CARD),
        ("film-line", BUILTIN_FILM_LINE),
    ] {
        let frame = load_msframe(bytes)?;
        if frame.template.id != expected_id {
            return Err(IoError::Validation(format!(
                "内置模板资源 id 不一致：期望 {expected_id}，实际 {}",
                frame.template.id
            )));
        }
        out.push(frame);
    }
    // Keep the pure-domain built-ins in sync with packaged resources.
    let domain = builtin_templates();
    for (a, b) in out.iter().zip(domain.iter()) {
        if a.template.id != b.id || a.template.params.len() != b.params.len() {
            return Err(IoError::Validation(
                "内置模板资源与 domain 定义不一致".into(),
            ));
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Atomic JSON state
// ---------------------------------------------------------------------------

pub fn load_json_file<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, IoError> {
    match std::fs::read(path) {
        Ok(bytes) => {
            let value = serde_json::from_slice(&bytes)
                .map_err(|e| IoError::Json(format!("{}：{e}", path.display())))?;
            Ok(Some(value))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(IoError::Fs(format!("{}：{e}", path.display()))),
    }
}

pub fn save_json_file_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), IoError> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| IoError::Json(e.to_string()))?;
    atomic_write(path, &bytes)
}

/// Atomically write arbitrary bytes (overwriting an existing file if present).
pub fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), IoError> {
    atomic_write(path, bytes)
}

fn temp_suffix() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let c = COUNTER.fetch_add(1, Ordering::Relaxed);
    let t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    t ^ (c.wrapping_mul(0x9E3779B97F4A7C15)) ^ ((std::process::id() as u64) << 32)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), IoError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| IoError::Fs(format!("{}：{e}", parent.display())))?;
    }
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| IoError::Fs("无效的文件路径".into()))?;
    let tmp_name = format!(".{file_name}.{:016x}.tmp", temp_suffix());
    let tmp_path = path.with_file_name(tmp_name);
    let write_result = (|| -> Result<(), IoError> {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| IoError::Fs(format!("{}：{e}", tmp_path.display())))?;
        f.write_all(bytes)
            .map_err(|e| IoError::Fs(format!("写入临时文件失败：{e}")))?;
        f.flush()
            .map_err(|e| IoError::Fs(format!("刷新临时文件失败：{e}")))?;
        drop(f);
        if std::fs::rename(&tmp_path, path).is_err() {
            // Windows `rename` cannot replace an existing destination. Removing
            // the old file first keeps the update safe enough for small JSON
            // state files and user templates (the new content is already fully
            // written to the temp file).
            if path.exists() {
                std::fs::remove_file(path)
                    .map_err(|e| IoError::Fs(format!("替换目标文件失败：{e}")))?;
            }
            std::fs::rename(&tmp_path, path)
                .map_err(|e| IoError::Fs(format!("替换目标文件失败：{e}")))?;
        }
        Ok(())
    })();
    if write_result.is_err() {
        let _ = std::fs::remove_file(&tmp_path);
    }
    write_result
}

// ---------------------------------------------------------------------------
// Export naming and writing
// ---------------------------------------------------------------------------

/// Replace Windows-forbidden characters and trim trailing dots/spaces.
pub fn sanitize_file_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let bad = matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            || (ch as u32) < 0x20;
        out.push(if bad { '_' } else { ch });
    }
    let trimmed = out.trim().trim_end_matches(['.', ' ']).to_string();
    if trimmed.is_empty() {
        return "未命名".into();
    }
    let upper = trimmed.to_ascii_uppercase();
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    let base = upper.split('.').next().unwrap_or("").to_string();
    if reserved.contains(&base.as_str()) {
        return format!("_{trimmed}");
    }
    // Keep names comfortably below Windows path limits.
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() > 96 {
        chars[..96].iter().collect()
    } else {
        trimmed
    }
}

/// Default export base name: `原文件名_模板名` (extension added by caller).
pub fn default_export_base(original_file_name: &str, template_name: &str) -> String {
    let stem = Path::new(original_file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("照片");
    format!(
        "{}_{}",
        sanitize_file_component(stem),
        sanitize_file_component(template_name)
    )
}

/// Allocate a non-existing output path. Never silently overwrites: if the
/// preferred name exists, append `(2)`, `(3)`, … in the same directory.
pub fn unique_output_path(dir: &Path, base: &str, extension: &str) -> PathBuf {
    let ext = extension.trim_start_matches('.').to_ascii_lowercase();
    let base = sanitize_file_component(base);
    let first = dir.join(format!("{base}.{ext}"));
    if !first.exists() {
        return first;
    }
    for n in 2..=9999u32 {
        let cand = dir.join(format!("{base} ({n}).{ext}"));
        if !cand.exists() {
            return cand;
        }
    }
    dir.join(format!("{base}_{:016x}.{ext}", temp_suffix()))
}

/// Write an exported file atomically: create the directory if needed, reserve
/// a unique name (never overwriting), write a temp file in the same directory,
/// then rename into place. Returns the final path.
pub fn write_export_atomic(
    dir: &Path,
    base: &str,
    extension: &str,
    bytes: &[u8],
) -> Result<PathBuf, IoError> {
    std::fs::create_dir_all(dir).map_err(|e| IoError::Fs(format!("{}：{e}", dir.display())))?;
    let final_path = unique_output_path(dir, base, extension);
    let tmp = dir.join(format!(".margins-export-{:016x}.tmp", temp_suffix()));
    let write_result = (|| -> Result<(), IoError> {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| IoError::Fs(format!("创建导出临时文件失败：{e}")))?;
        f.write_all(bytes)
            .map_err(|e| IoError::Fs(format!("写入导出文件失败：{e}")))?;
        f.flush()
            .map_err(|e| IoError::Fs(format!("刷新导出文件失败：{e}")))?;
        f.sync_all().ok();
        drop(f);
        // `rename` on Windows fails if the destination appeared concurrently,
        // which preserves the no-overwrite guarantee.
        std::fs::rename(&tmp, &final_path)
            .map_err(|e| IoError::Fs(format!("写入目标文件失败：{e}")))?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    write_result?;
    Ok(final_path)
}

/// Default export directory: `%USERPROFILE%\Pictures\MarginS 导出`.
pub fn default_export_dir() -> PathBuf {
    let home = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join("Pictures").join("MarginS 导出")
}

#[cfg(test)]
mod tests {
    use super::*;
    use margin_domain::builtin_template;

    #[test]
    fn builtin_packages_load_and_match_ids() {
        let frames = load_builtin_frames().unwrap();
        assert_eq!(frames.len(), 5);
        assert_eq!(frames[0].template.id, "blur-frame");
        assert!(frames[0].preview_png.starts_with(&[0x89, b'P', b'N', b'G']));
    }

    #[test]
    fn pack_load_roundtrip_is_equivalent() {
        let t = builtin_template("cinema-black").unwrap();
        let png = std::fs::read("../../templates/cinema-black/preview.png").unwrap();
        let pkg = pack_msframe(&t, &png).unwrap();
        let loaded = load_msframe(&pkg).unwrap();
        assert_eq!(loaded.template, t);
        assert_eq!(loaded.preview_png, png);
    }

    #[test]
    fn rejects_builtin_id_shadowing() {
        let t = builtin_template("blur-frame").unwrap();
        let pkg = pack_msframe(&t, &[]).unwrap();
        assert!(load_msframe(&pkg).is_ok());
        assert!(load_user_msframe(&pkg).is_err());
    }

    #[test]
    fn rejects_zip_traversal_and_executables() {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default();
        w.start_file("../evil.txt", opts).unwrap();
        w.write_all(b"x").unwrap();
        let bytes = w.finish().unwrap().into_inner();
        assert!(matches!(load_msframe(&bytes), Err(IoError::Security(_))));

        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        w.start_file("template.json", opts).unwrap();
        w.write_all(b"{}").unwrap();
        w.start_file("assets/evil.exe", opts).unwrap();
        w.write_all(b"MZ").unwrap();
        let bytes = w.finish().unwrap().into_inner();
        assert!(matches!(load_msframe(&bytes), Err(IoError::Security(_))));
    }

    #[test]
    fn rejects_invalid_templates() {
        let bad = r##"{"schema":"margins.frame/1","id":"x","name":"X","canvas":{"background":"#000000","width":"100","height":"100"},"vars":{"a":"b + 1","b":"a + 1"},"layers":[{"id":"p","type":"photo","frame":{"x":0,"y":0,"w":10,"h":10},"fit":"natural"}]}"##;
        let t = Template::from_json_str(bad).unwrap();
        assert!(validate_template_deep(&t).is_err());
        let unknown_layer = r##"{"schema":"margins.frame/1","id":"x","name":"X","canvas":{"background":"#000000","width":"100","height":"100"},"layers":[{"id":"s","type":"bezier-path"}]}"##;
        assert!(matches!(
            Template::from_json_str(unknown_layer),
            Err(TemplateError::UnsupportedLayer(_))
        ));
        let v1_with_shape = r##"{"schema":"margins.frame/1","id":"x","name":"X","canvas":{"background":"#000000","width":"100","height":"100"},"layers":[{"id":"p","type":"photo","frame":{"x":0,"y":0,"w":10,"h":10},"fit":"natural"},{"id":"s","type":"shape","kind":"rect","frame":{"x":0,"y":0,"w":5,"h":5},"color":"#FFFFFF"}]}"##;
        assert!(Template::from_json_str(v1_with_shape).is_err());
    }

    #[test]
    fn naming_is_safe_and_never_overwrites() {
        assert_eq!(sanitize_file_component("a/b:c*?"), "a_b_c__");
        assert_eq!(sanitize_file_component("CON"), "_CON");
        assert_eq!(
            default_export_base("_DSC8559.jpg", "高斯模糊包围边框"),
            "_DSC8559_高斯模糊包围边框"
        );
        let dir = std::env::temp_dir().join(format!("margins-io-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let p1 = write_export_atomic(&dir, "photo_模板", "jpg", b"one").unwrap();
        let p2 = write_export_atomic(&dir, "photo_模板", "jpg", b"two").unwrap();
        assert_ne!(p1, p2);
        assert!(p1.ends_with("photo_模板.jpg"));
        assert!(p2.ends_with("photo_模板 (2).jpg"));
        assert_eq!(std::fs::read(&p1).unwrap(), b"one");
        assert_eq!(std::fs::read(&p2).unwrap(), b"two");
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod asset_security_tests {
    use super::*;
    use std::io::Write;

    fn real_png() -> Vec<u8> {
        [
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4,
            8, 6, 0, 0, 0, 169, 241, 158, 126, 0, 0, 0, 21, 73, 68, 65, 84, 120, 156, 99, 60, 97,
            36, 247, 159, 1, 9, 48, 33, 115, 136, 19, 0, 0, 137, 238, 2, 31, 203, 60, 122, 197, 0,
            0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
        ]
        .to_vec()
    }

    fn template_with_asset(source: &str) -> Template {
        let json = format!(
            r##"{{"schema":"margins.frame/2","id":"img-test","name":"贴图测试","canvas":{{"background":"#FFFFFF","width":"SW + 40","height":"SH + 60"}},"layers":[{{"id":"p","type":"photo","fit":"natural","frame":{{"x":20,"y":20,"w":"SW","h":"SH"}}}},{{"id":"logo","type":"image","source":"__SRC__","frame":{{"x":20,"y":"H - 25","w":60,"h":20}},"fit":"contain"}}]}}"##,
        ).replace("__SRC__", source);
        Template::from_json_str(&json).unwrap()
    }

    fn make_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default();
        for (name, data) in entries {
            w.start_file(*name, opts).unwrap();
            w.write_all(data).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    #[test]
    fn valid_asset_pack_and_load_roundtrip() {
        let t = template_with_asset("assets/logo.png");
        let png = real_png();
        let pkg =
            pack_msframe_with_assets(&t, &[], &[("assets/logo.png".into(), png.clone())]).unwrap();
        let loaded = load_msframe(&pkg).unwrap();
        assert_eq!(loaded.assets.get("assets/logo.png"), Some(&png));
        assert!(loaded.template.uses_v2_layers());
    }

    #[test]
    fn rejects_missing_referenced_asset_and_external_sources() {
        let t = template_with_asset("assets/missing.png");
        let json = serde_json::to_vec_pretty(&t).unwrap();
        let zip_bytes = make_zip(&[("template.json", &json)]);
        assert!(load_msframe(&zip_bytes).is_err());

        for bad_src in [
            "https://evil.example/logo.png",
            "C:/Windows/logo.png",
            "file:///C:/x.png",
            "../secret.png",
            "assets/../escape.png",
            "assets\\evil.png",
        ] {
            assert!(
                margin_domain::template::validate_image_source(bad_src).is_err(),
                "must reject {bad_src}"
            );
            let good_json = serde_json::to_string(&template_with_asset("assets/ok.png")).unwrap();
            let bad_json = good_json.replace("assets/ok.png", bad_src);
            assert!(
                Template::from_json_str(&bad_json).is_err(),
                "template parse must reject {bad_src}"
            );
        }
    }

    #[test]
    fn rejects_path_traversal_and_non_image_extensions_in_assets() {
        let z1 = make_zip(&[("assets/../evil.png", &real_png())]);
        assert!(load_msframe(&z1).is_err());
        let z2 = make_zip(&[("assets/evil.svg", b"<svg onload=alert(1)></svg>")]);
        assert!(load_msframe(&z2).is_err());
        let z3 = make_zip(&[("assets/evil.webp", b"RIFFxxxxWEBP")]);
        assert!(load_msframe(&z3).is_err());
        let z4 = make_zip(&[("assets/nested/x.png", &real_png())]);
        assert!(load_msframe(&z4).is_err());
    }

    #[test]
    fn rejects_magic_spoofing_and_header_bombs() {
        let fake = make_zip(&[("assets/fake.png", b"MZ\x90\x00not-a-png")]);
        assert!(load_msframe(&fake).is_err());

        let mut bomb = real_png();
        bomb[16..20].copy_from_slice(&50000u32.to_be_bytes());
        bomb[20..24].copy_from_slice(&50000u32.to_be_bytes());
        let z = make_zip(&[("assets/bomb.png", &bomb)]);
        assert!(load_msframe(&z).is_err());

        let mut jpg = vec![
            0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x50, 0x00, 0x50, 0x00,
        ];
        jpg.resize(24, 0);
        assert!(validate_image_asset_bytes("assets/huge.jpg", &jpg).is_err());
    }
}
