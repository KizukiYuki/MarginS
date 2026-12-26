//! Tauri command surface exposed to the React frontend.

use crate::export::{self, ExportSummary, WireExportRequest};
use crate::import::{self, ImportOutcome};
use crate::preview::{self, PreviewRequest};
use crate::state::{remove_temp_image_if_owned, AppState};
use crate::templates::{self, TemplateEntry, TemplateImportResult};
use margin_domain::{SceneRequest, Template};
use margin_io::{load_json_file, save_json_file_atomic};
use margin_media::PhotoInfo;
use margin_render::SystemFont;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontListResponse {
    pub fonts: Vec<SystemFont>,
    pub ink_free: bool,
    pub count: usize,
    pub generation: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTemplateRequest {
    pub template: Template,
    #[serde(default)]
    pub preview_png: Option<Vec<u8>>,
}

fn font_response(
    catalog: std::sync::Arc<margin_render::FontCatalog>,
    generation: u64,
) -> FontListResponse {
    FontListResponse {
        ink_free: catalog.has_ink_free(),
        count: catalog.len(),
        fonts: catalog.fonts.clone(),
        generation,
    }
}

#[tauri::command]
pub async fn get_fonts(state: State<'_, AppState>) -> Result<FontListResponse, String> {
    let fonts = state.fonts.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (catalog, generation) = fonts.get_or_init_with_gen();
        font_response(catalog, generation)
    })
    .await
    .map_err(|e| format!("字体枚举任务失败：{e}"))
}

#[tauri::command]
pub async fn rescan_fonts(state: State<'_, AppState>) -> Result<FontListResponse, String> {
    let fonts = state.fonts.clone();
    let response = tauri::async_runtime::spawn_blocking(move || {
        let (catalog, generation) = fonts.rescan();
        font_response(catalog, generation)
    })
    .await
    .map_err(|e| format!("字体重新扫描任务失败：{e}"))?;
    Ok(response)
}

#[tauri::command]
pub async fn get_app_info(state: State<'_, AppState>) -> Result<crate::state::AppInfo, String> {
    let app = state.app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let (gpu, catalog) = state.wait_gpu()?;
        Ok(crate::state::AppInfo {
            version: env!("CARGO_PKG_VERSION").to_string(),
            gpu,
            ink_free: catalog.has_ink_free(),
            fonts_count: catalog.len(),
            default_export_dir: margin_io::default_export_dir()
                .to_string_lossy()
                .to_string(),
            data_dir: state.paths.data_dir.to_string_lossy().to_string(),
            templates_dir: state.paths.templates_dir.to_string_lossy().to_string(),
            default_author: String::new(),
        })
    })
    .await
    .map_err(|e| format!("读取应用信息任务失败：{e}"))?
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
    let thumb_dir = state.paths.thumb_cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || import::import_blocking(paths, store, &thumb_dir))
        .await
        .map_err(|e| format!("导入任务失败：{e}"))
}

#[tauri::command]
pub async fn get_thumbnail(
    state: State<'_, AppState>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let entry = state
        .photo(&path)
        .ok_or_else(|| "照片不在当前会话中".to_string())?;
    let cache_file = import::thumb_cache_file(
        &state.paths.thumb_cache_dir,
        &entry.info.path,
        entry.info.modified_ms,
    );
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = match std::fs::read(&cache_file) {
            Ok(b) => Ok(b),
            Err(_) => import::decode_one(&path)
                .map_err(|e| format!("缩略图重生成失败：{e}"))
                .map(|(_, jpeg)| {
                    let _ = std::fs::write(&cache_file, &jpeg);
                    jpeg
                }),
        }
        .map_err(|e| format!("缩略图读取失败：{e}"))?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| format!("缩略图读取任务失败：{e}"))?
}

#[tauri::command]
pub fn get_photo_info(
    state: State<'_, AppState>,
    path: String,
) -> Result<Option<PhotoInfo>, String> {
    Ok(state.photo(&path).map(|e| e.info.clone()))
}

#[tauri::command]
pub async fn forget_photo(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let photos = state.photos.clone();
    let temp_dir = state.paths.temp_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        photos.write().remove(&crate::state::normalize_key(&path));
        remove_temp_image_if_owned(&temp_dir, &path);
        Ok(())
    })
    .await
    .map_err(|e| format!("移除照片缓存任务失败：{e}"))?
}

#[tauri::command]
pub async fn copy_photo_to_clipboard(
    app: AppHandle,
    path: String,
    scene: SceneRequest,
    max_dimension: Option<u32>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::clipboard::copy_photo_to_clipboard_sync(state.inner(), path, scene, max_dimension)
    })
    .await
    .map_err(|e| format!("复制成品任务失败：{e}"))?
}

#[tauri::command]
pub async fn read_clipboard_image(app: AppHandle) -> Result<PhotoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::clipboard::read_clipboard_image_sync(state.inner())
    })
    .await
    .map_err(|e| format!("读取剪贴板任务失败：{e}"))?
}

#[tauri::command]
pub async fn export_photos(
    app: AppHandle,
    state: State<'_, AppState>,
    request: WireExportRequest,
) -> Result<ExportSummary, String> {
    export::start_export(app, state.inner(), request).await
}

#[tauri::command]
pub fn cancel_export(state: State<'_, AppState>) -> bool {
    export::cancel_current(state.inner())
}

#[tauri::command]
pub async fn list_templates(app: AppHandle) -> Result<Vec<TemplateEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        templates::list_all_templates(state.inner())
    })
    .await
    .map_err(|e| format!("读取模板列表失败：{e}"))?
}

#[tauri::command]
pub async fn get_template_preview(
    app: AppHandle,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        templates::template_preview(state.inner(), &id)
    })
    .await
    .map_err(|e| format!("模板预览读取任务失败：{e}"))?
}

#[tauri::command]
pub async fn save_user_template(
    app: AppHandle,
    request: SaveTemplateRequest,
) -> Result<Template, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        templates::save_user_template(state.inner(), &request.template, request.preview_png)
    })
    .await
    .map_err(|e| format!("保存模板任务失败：{e}"))?
}

#[tauri::command]
pub async fn delete_user_template(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        templates::delete_user_template(state.inner(), &id)
    })
    .await
    .map_err(|e| format!("删除模板任务失败：{e}"))?
}

#[tauri::command]
pub async fn rename_user_template(
    app: AppHandle,
    id: String,
    new_name: String,
) -> Result<Template, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        templates::rename_user_template(state.inner(), &id, &new_name)
    })
    .await
    .map_err(|e| format!("重命名模板任务失败：{e}"))?
}

#[tauri::command]
pub async fn import_template_files(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<TemplateImportResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        Ok(templates::import_template_files(state.inner(), paths))
    })
    .await
    .map_err(|e| format!("导入模板任务失败：{e}"))?
}

#[tauri::command]
pub async fn export_template_file(
    app: AppHandle,
    id: String,
    dest: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        templates::export_template_file(state.inner(), &id, &dest)
    })
    .await
    .map_err(|e| format!("导出模板任务失败：{e}"))?
}

fn state_file_path(state: &AppState, name: &str) -> Result<PathBuf, String> {
    match name {
        "settings" => Ok(state.paths.settings_path.clone()),
        "session" => Ok(state.paths.session_path.clone()),
        "presets" => Ok(state.paths.data_dir.join("presets.json")),
        _ => Err(format!("未知的状态文件 `{name}`")),
    }
}

#[tauri::command]
pub async fn load_state_file(app: AppHandle, name: String) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let path = state_file_path(state.inner(), &name)?;
        match load_json_file::<Value>(&path) {
            Ok(v) => Ok(v),
            Err(e) => {
                tracing::warn!(path = %path.display(), error = %e, "state file unreadable; starting fresh");
                let _ = std::fs::rename(&path, path.with_extension("json.corrupt"));
                Ok(None)
            }
        }
    })
    .await
    .map_err(|e| format!("读取状态文件任务失败：{e}"))?
}

#[tauri::command]
pub async fn save_state_file(app: AppHandle, name: String, value: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let path = state_file_path(state.inner(), &name)?;
        save_json_file_atomic(&path, &value).map_err(|e| format!("保存状态失败：{e}"))
    })
    .await
    .map_err(|e| format!("保存状态任务失败：{e}"))?
}

#[tauri::command]
pub async fn open_folder(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .map_err(|e| format!("打开文件夹任务失败：{e}"))?
}

#[tauri::command]
pub async fn reveal_file(file: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&file);
        if !p.exists() {
            return Err(format!("文件不存在：{}", p.display()));
        }
        let normalized = p.to_string_lossy().replace('/', "\\");
        std::process::Command::new("explorer.exe")
            .arg("/select,")
            .arg(normalized)
            .spawn()
            .map_err(|e| format!("无法在资源管理器中定位文件：{e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| format!("定位文件任务失败：{e}"))?
}

#[tauri::command]
pub async fn set_custom_logo(
    app: AppHandle,
    path: String,
) -> Result<crate::image_assets::CustomLogoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state
            .image_assets
            .import_custom_logo(std::path::Path::new(&path))
    })
    .await
    .map_err(|e| format!("设置自定义水印任务失败：{e}"))?
}

#[tauri::command]
pub async fn clear_custom_logo(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<AppState>().image_assets.clear_custom_logo()
    })
    .await
    .map_err(|e| format!("清除自定义水印任务失败：{e}"))?
}

#[tauri::command]
pub async fn get_custom_logo(
    app: AppHandle,
) -> Result<Option<crate::image_assets::CustomLogoInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(app.state::<AppState>().image_assets.custom_logo_info())
    })
    .await
    .map_err(|e| format!("读取自定义水印任务失败：{e}"))?
}
