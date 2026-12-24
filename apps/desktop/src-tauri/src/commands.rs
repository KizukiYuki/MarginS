//! Tauri command surface exposed to the React frontend.

use crate::export::{self, ExportRequest, ExportSummary};
use crate::import::{self, ImportOutcome};
use crate::preview::{self, PreviewRequest};
use crate::state::{AppInfo, AppState};
use crate::templates::{self, TemplateEntry, TemplateImportResult};
use margin_domain::Template;
use margin_io::{load_json_file, save_json_file_atomic};
use margin_media::PhotoInfo;
use margin_render::{enumerate_system_fonts, SystemFont};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, State};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontListResponse {
    pub fonts: Vec<SystemFont>,
    pub ink_free: bool,
    pub count: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTemplateRequest {
    pub template: Template,
    #[serde(default)]
    pub preview_png: Option<Vec<u8>>,
}

#[tauri::command]
pub async fn get_fonts(state: State<'_, AppState>) -> Result<FontListResponse, String> {
    let fonts = state.fonts.clone();
    let catalog = tauri::async_runtime::spawn_blocking(move || {
        fonts
            .get_or_init(|| Arc::new(enumerate_system_fonts()))
            .clone()
    })
    .await
    .map_err(|e| format!("字体枚举任务失败：{e}"))?;
    Ok(FontListResponse {
        ink_free: catalog.has_ink_free(),
        count: catalog.len(),
        fonts: (*catalog).clone().fonts,
    })
}

#[tauri::command]
pub fn get_app_info(state: State<'_, AppState>) -> Result<AppInfo, String> {
    let (gpu, catalog) = state.wait_gpu()?;
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        gpu,
        ink_free: catalog.has_ink_free(),
        fonts_count: catalog.len(),
        default_export_dir: margin_io::default_export_dir().to_string_lossy().to_string(),
        data_dir: state.paths.data_dir.to_string_lossy().to_string(),
        templates_dir: state.paths.templates_dir.to_string_lossy().to_string(),
        default_author: String::new(),
    })
}

#[tauri::command]
pub async fn render_preview(
    state: State<'_, AppState>,
    request: PreviewRequest,
) -> Result<tauri::ipc::Response, String> {
    preview::request_preview(state.inner(), request).await
}

#[tauri::command]
pub async fn import_paths(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<ImportOutcome, String> {
    let store = state.photos.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || import::import_blocking(paths, store))
        .await
        .map_err(|e| format!("导入任务失败：{e}"))?;
    Ok(outcome)
}

#[tauri::command]
pub fn get_thumbnail(
    state: State<'_, AppState>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let entry = state.photo(&path).ok_or_else(|| "照片不在当前会话中".to_string())?;
    Ok(tauri::ipc::Response::new((*entry.thumb).clone()))
}

#[tauri::command]
pub fn get_photo_info(state: State<'_, AppState>, path: String) -> Result<Option<PhotoInfo>, String> {
    Ok(state.photo(&path).map(|e| e.info.clone()))
}

#[tauri::command]
pub fn forget_photo(state: State<'_, AppState>, path: String) {
    state.forget_photo(&path);
}

#[tauri::command]
pub async fn export_photos(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ExportRequest,
) -> Result<ExportSummary, String> {
    export::start_export(app, state.inner(), request).await
}

#[tauri::command]
pub fn cancel_export(state: State<'_, AppState>) -> bool {
    export::cancel_current(state.inner())
}

#[tauri::command]
pub fn list_templates(state: State<'_, AppState>) -> Result<Vec<TemplateEntry>, String> {
    templates::list_all_templates(state.inner())
}

#[tauri::command]
pub fn get_template_preview(
    state: State<'_, AppState>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    templates::template_preview(state.inner(), &id)
}

#[tauri::command]
pub fn save_user_template(
    state: State<'_, AppState>,
    request: SaveTemplateRequest,
) -> Result<Template, String> {
    templates::save_user_template(state.inner(), &request.template, request.preview_png)
}

#[tauri::command]
pub fn delete_user_template(state: State<'_, AppState>, id: String) -> Result<(), String> {
    templates::delete_user_template(state.inner(), &id)
}

#[tauri::command]
pub fn rename_user_template(
    state: State<'_, AppState>,
    id: String,
    new_name: String,
) -> Result<Template, String> {
    templates::rename_user_template(state.inner(), &id, &new_name)
}

#[tauri::command]
pub fn import_template_files(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Vec<TemplateImportResult>, String> {
    Ok(templates::import_template_files(state.inner(), paths))
}

#[tauri::command]
pub fn export_template_file(
    state: State<'_, AppState>,
    id: String,
    dest: String,
) -> Result<String, String> {
    templates::export_template_file(state.inner(), &id, &dest)
}

fn state_file_path(state: &AppState, name: &str) -> Result<PathBuf, String> {
    match name {
        "settings" => Ok(state.paths.settings_path.clone()),
        "session" => Ok(state.paths.session_path.clone()),
        _ => Err(format!("未知的状态文件 `{name}`")),
    }
}

#[tauri::command]
pub fn load_state_file(state: State<'_, AppState>, name: String) -> Result<Option<Value>, String> {
    let path = state_file_path(state.inner(), &name)?;
    match load_json_file::<Value>(&path) {
        Ok(v) => Ok(v),
        Err(e) => {
            // Corrupted state must never prevent startup: keep a .bak copy and continue fresh.
            tracing::warn!(path = %path.display(), error = %e, "state file unreadable; starting fresh");
            let _ = std::fs::rename(&path, path.with_extension("json.corrupt"));
            Ok(None)
        }
    }
}

#[tauri::command]
pub fn save_state_file(
    state: State<'_, AppState>,
    name: String,
    value: Value,
) -> Result<(), String> {
    let path = state_file_path(state.inner(), &name)?;
    save_json_file_atomic(&path, &value).map_err(|e| format!("保存状态失败：{e}"))
}

#[tauri::command]
pub fn open_folder(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let target = if p.is_file() {
        p.parent().map(|d| d.to_path_buf()).unwrap_or(p.clone())
    } else {
        p
    };
    if !target.exists() {
        return Err(format!("文件夹不存在：{}", target.display()));
    }
    std::process::Command::new("explorer.exe")
        .arg(&target)
        .spawn()
        .map_err(|e| format!("无法打开资源管理器：{e}"))?;
    Ok(())
}

#[tauri::command]
pub fn reveal_file(file: String) -> Result<(), String> {
    let p = PathBuf::from(&file);
    if !p.exists() {
        return Err(format!("文件不存在：{}", p.display()));
    }
    std::process::Command::new("explorer.exe")
        .arg(format!("/select,{}", p.display()))
        .spawn()
        .map_err(|e| format!("无法在资源管理器中定位文件：{e}"))?;
    Ok(())
}
