//! Template management: built-in resources, user `.msframe` packages,
//! rename/delete/import/export.

use crate::image_assets::ImageAssetContext;
use crate::state::AppState;
use margin_domain::{is_builtin_id, Template};
use margin_io::{
    load_builtin_frames, load_msframe, load_user_msframe, pack_msframe_with_assets,
    write_bytes_atomic, LoadedFrame,
};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateEntry {
    pub template: Template,
    pub builtin: bool,
    pub has_preview: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateImportResult {
    pub path: String,
    pub ok: bool,
    pub template: Option<Template>,
    pub error: Option<String>,
}

fn builtin_frame(id: &str) -> Result<LoadedFrame, String> {
    let frames = load_builtin_frames().map_err(|e| e.to_string())?;
    frames
        .into_iter()
        .find(|f| f.template.id == id)
        .ok_or_else(|| format!("找不到内置模板 `{id}`"))
}

fn user_template_path(state: &AppState, id: &str) -> PathBuf {
    state.paths.templates_dir.join(format!("{id}.msframe"))
}

pub fn list_all_templates(state: &AppState) -> Result<Vec<TemplateEntry>, String> {
    let mut out: Vec<TemplateEntry> = Vec::new();
    let frames = load_builtin_frames().map_err(|e| e.to_string())?;
    for frame in frames {
        out.push(TemplateEntry {
            builtin: true,
            has_preview: !frame.preview_png.is_empty(),
            template: frame.template,
        });
    }
    let mut user: Vec<TemplateEntry> = Vec::new();
    if let Ok(dir) = std::fs::read_dir(&state.paths.templates_dir) {
        for entry in dir.flatten() {
            let path = entry.path();
            if path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("msframe"))
                != Some(true)
            {
                continue;
            }
            let Ok(bytes) = std::fs::read(&path) else {
                tracing::warn!(path = %path.display(), "failed to read user template");
                continue;
            };
            match load_msframe(&bytes) {
                Ok(frame) if !is_builtin_id(&frame.template.id) => {
                    user.push(TemplateEntry {
                        builtin: false,
                        has_preview: !frame.preview_png.is_empty(),
                        template: frame.template,
                    });
                }
                Ok(_) => {
                    tracing::warn!(path = %path.display(), "user template shadows a built-in id; ignored")
                }
                Err(e) => {
                    tracing::warn!(path = %path.display(), error = %e, "invalid user template skipped")
                }
            }
        }
    }
    user.sort_by(|a, b| {
        a.template
            .name
            .to_lowercase()
            .cmp(&b.template.name.to_lowercase())
    });
    out.extend(user);
    Ok(out)
}

pub fn template_preview(state: &AppState, id: &str) -> Result<tauri::ipc::Response, String> {
    let preview = if is_builtin_id(id) {
        builtin_frame(id)?.preview_png
    } else {
        let path = user_template_path(state, id);
        let bytes = std::fs::read(&path).map_err(|e| format!("读取模板预览失败：{e}"))?;
        let frame = load_msframe(&bytes).map_err(|e| e.to_string())?;
        frame.preview_png
    };
    if preview.is_empty() {
        return Err("该模板没有预览图".into());
    }
    Ok(tauri::ipc::Response::new(preview))
}

pub fn save_user_template(
    state: &AppState,
    template: &Template,
    preview_png: Option<Vec<u8>>,
) -> Result<Template, String> {
    if is_builtin_id(&template.id) {
        return Err("内置模板为只读，请另存为新的模板 id".into());
    }
    let path = user_template_path(state, &template.id);
    let preview = match preview_png {
        Some(p) if !p.is_empty() => p,
        _ => {
            // Preserve an existing preview on edits when none was supplied.
            std::fs::read(&path)
                .ok()
                .and_then(|bytes| load_msframe(&bytes).ok())
                .map(|f| f.preview_png)
                .unwrap_or_default()
        }
    };
    let mut to_save = template.clone();
    if to_save.uses_v2_layers() && to_save.schema != margin_domain::SCHEMA_V2 {
        to_save.schema = margin_domain::SCHEMA_V2.into();
    }
    let existing_assets: Vec<(String, Vec<u8>)> = std::fs::read(&path)
        .ok()
        .and_then(|bytes| load_msframe(&bytes).ok())
        .map(|f| ImageAssetContext::logo_package_pack_assets(&f.assets))
        .unwrap_or_default();
    let package = pack_msframe_with_assets(&to_save, &preview, &existing_assets)
        .map_err(|e| e.to_string())?;
    write_bytes_atomic(&path, &package).map_err(|e| e.to_string())?;
    Ok(to_save)
}

pub fn delete_user_template(state: &AppState, id: &str) -> Result<(), String> {
    if is_builtin_id(id) {
        return Err("内置模板不可删除".into());
    }
    let path = user_template_path(state, id);
    if !path.exists() {
        return Err(format!("找不到我的模板 `{id}`"));
    }
    std::fs::remove_file(&path).map_err(|e| format!("删除模板失败：{e}"))
}

pub fn rename_user_template(
    state: &AppState,
    id: &str,
    new_name: &str,
) -> Result<Template, String> {
    if is_builtin_id(id) {
        return Err("内置模板不可重命名".into());
    }
    let name = new_name.trim();
    if name.is_empty() {
        return Err("模板名称不能为空".into());
    }
    if name.chars().count() > 60 {
        return Err("模板名称过长（最多 60 个字符）".into());
    }
    let path = user_template_path(state, id);
    let bytes = std::fs::read(&path).map_err(|e| format!("读取模板失败：{e}"))?;
    let frame = load_msframe(&bytes).map_err(|e| e.to_string())?;
    let mut template = frame.template;
    template.name = name.to_string();
    let assets_vec = ImageAssetContext::logo_package_pack_assets(&frame.assets);
    let package = pack_msframe_with_assets(&template, &frame.preview_png, &assets_vec)
        .map_err(|e| e.to_string())?;
    write_bytes_atomic(&path, &package).map_err(|e| e.to_string())?;
    Ok(template)
}

fn sanitize_template_id(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if ch == '-' || ch == '_' {
            out.push(ch);
        } else if out.ends_with('-') == false {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches(['-', '_']).to_string();
    let trimmed = if trimmed.is_empty() {
        "template".into()
    } else {
        trimmed
    };
    trimmed.chars().take(36).collect()
}

fn unique_template_id(state: &AppState, base: &str) -> String {
    let base = sanitize_template_id(base);
    let mut candidate = base.clone();
    let mut n = 2u32;
    while is_builtin_id(&candidate) || user_template_path(state, &candidate).exists() {
        candidate = format!("{base}-{n}");
        n += 1;
    }
    candidate
}

pub fn import_template_files(state: &AppState, paths: Vec<String>) -> Vec<TemplateImportResult> {
    let mut results = Vec::new();
    for raw in paths {
        let path = PathBuf::from(&raw);
        let outcome = (|| -> Result<Template, String> {
            if raw.trim().is_empty() {
                return Err("路径为空".into());
            }
            let bytes = std::fs::read(&path).map_err(|e| format!("无法读取文件：{e}"))?;
            let frame = load_user_msframe(&bytes).map_err(|e| e.to_string())?;
            let mut template = frame.template;
            let exists =
                is_builtin_id(&template.id) || user_template_path(state, &template.id).exists();
            if exists {
                template.id = unique_template_id(state, &template.id);
            }
            let assets_vec = ImageAssetContext::logo_package_pack_assets(&frame.assets);
            let package = pack_msframe_with_assets(&template, &frame.preview_png, &assets_vec)
                .map_err(|e| e.to_string())?;
            let dest = user_template_path(state, &template.id);
            write_bytes_atomic(&dest, &package).map_err(|e| e.to_string())?;
            Ok(template)
        })();
        match outcome {
            Ok(template) => results.push(TemplateImportResult {
                path: raw,
                ok: true,
                template: Some(template),
                error: None,
            }),
            Err(error) => results.push(TemplateImportResult {
                path: raw,
                ok: false,
                template: None,
                error: Some(error),
            }),
        }
    }
    results
}

pub fn export_template_file(state: &AppState, id: &str, dest: &str) -> Result<String, String> {
    let bytes = if is_builtin_id(id) {
        let frame = builtin_frame(id)?;
        let assets_vec = ImageAssetContext::logo_package_pack_assets(&frame.assets);
        pack_msframe_with_assets(&frame.template, &frame.preview_png, &assets_vec)
            .map_err(|e| e.to_string())?
    } else {
        let path = user_template_path(state, id);
        std::fs::read(&path).map_err(|e| format!("读取模板失败：{e}"))?
    };
    let mut dest_path = PathBuf::from(dest);
    let has_ext = dest_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("msframe"))
        .unwrap_or(false);
    if !has_ext {
        let file_name = dest_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("template.msframe");
        dest_path.set_file_name(format!("{file_name}.msframe"));
    }
    if let Some(parent) = dest_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("无法创建目录：{e}"))?;
        }
    }
    std::fs::write(&dest_path, &bytes).map_err(|e| format!("写入模板文件失败：{e}"))?;
    Ok(dest_path.to_string_lossy().to_string())
}

#[allow(dead_code)]
fn _keep(_: &Path) {}
