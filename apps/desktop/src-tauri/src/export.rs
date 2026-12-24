//! Batch export worker: sequential decode → solve → cover resize → wgpu render
//! → encode → atomic write, with per-photo error isolation and cancellation.

use crate::state::{next_job_id, AppState};
use margin_domain::{solve_scene, ResolvedLayer, SceneRequest, SourceSize};
use margin_io::{default_export_base, write_export_atomic};
use margin_media::{build_exif_tiff, decode_file, inject_jpeg_exif, inject_png_exif, resize_cover_crop};
use margin_render::{
    encode::{encode_export, ExportFormat},
    FontCatalog, RenderInput, SceneRenderer, SourceBitmap,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportItem {
    pub path: String,
    pub scene: SceneRequest,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub items: Vec<ExportItem>,
    pub dir: String,
    /// `jpeg`/`jpg` or `png`
    pub format: String,
    pub template_name: String,
    #[serde(default)]
    pub preserve_camera: bool,
    #[serde(default)]
    pub preserve_copyright: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportItemResult {
    pub index: usize,
    pub source_name: String,
    pub source_path: String,
    pub success: bool,
    pub skipped: bool,
    pub output_path: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub natural_width: Option<u32>,
    pub natural_height: Option<u32>,
    pub scaled: bool,
    pub error: Option<String>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSummary {
    pub job_id: String,
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub skipped: usize,
    pub cancelled: bool,
    pub dir: String,
    pub format: String,
    pub total_elapsed_ms: f64,
    pub items: Vec<ExportItemResult>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    pub job_id: String,
    /// 1-based index of the item being processed (0 for start/complete).
    pub current: usize,
    pub total: usize,
    pub current_name: String,
    /// start | rendering | done | failed | skipped | complete
    pub phase: String,
    pub success_count: usize,
    pub failed_count: usize,
    pub skipped_count: usize,
    pub output_path: Option<String>,
    pub message: Option<String>,
    pub estimated_remaining_ms: Option<f64>,
}

fn empty_result(
    index: usize,
    path: &str,
    source_name: String,
    elapsed_ms: f64,
    skipped: bool,
    error: Option<String>,
) -> ExportItemResult {
    ExportItemResult {
        index,
        source_name,
        source_path: path.to_string(),
        success: false,
        skipped,
        output_path: None,
        width: None,
        height: None,
        natural_width: None,
        natural_height: None,
        scaled: false,
        error,
        elapsed_ms,
    }
}

fn emit_progress(app: &AppHandle, progress: &ExportProgress) {
    let _ = app.emit("export-progress", progress);
}

/// Blocking batch export body. Called from a blocking worker thread.
pub fn run_export_blocking(
    app: AppHandle,
    catalog: Arc<FontCatalog>,
    cancel: Arc<AtomicBool>,
    job_id: String,
    req: ExportRequest,
) -> Result<ExportSummary, String> {
    let total_start = std::time::Instant::now();
    let total = req.items.len();
    let format_lower = req.format.to_ascii_lowercase();
    let (format, ext) = match format_lower.as_str() {
        "jpeg" | "jpg" => (ExportFormat::Jpeg, "jpg"),
        "png" => (ExportFormat::Png, "png"),
        other => return Err(format!("不支持的导出格式：{other}")),
    };
    let dir = if req.dir.trim().is_empty() {
        margin_io::default_export_dir()
    } else {
        std::path::PathBuf::from(req.dir.trim())
    };
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("无法创建导出目录 {}：{e}", dir.display()))?;

    let mut renderer = SceneRenderer::new((*catalog).clone())
        .map_err(|e| format!("导出渲染引擎初始化失败：{e}"))?;
    let gpu_max = renderer.max_texture_dimension().min(16384).max(16);

    let mut items: Vec<ExportItemResult> = Vec::with_capacity(total);
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let mut skipped_count = 0usize;
    let mut cancelled = false;
    let mut elapsed_total = 0.0f64;

    emit_progress(
        &app,
        &ExportProgress {
            job_id: job_id.clone(),
            current: 0,
            total,
            current_name: String::new(),
            phase: "start".into(),
            success_count: 0,
            failed_count: 0,
            skipped_count: 0,
            output_path: None,
            message: None,
            estimated_remaining_ms: None,
        },
    );

    for (idx, item) in req.items.iter().enumerate() {
        let index = idx + 1;
        let source_label = Path::new(&item.path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("未命名")
            .to_string();
        if cancel.load(Ordering::SeqCst) {
            cancelled = true;
            items.push(empty_result(index, &item.path, source_label, 0.0, true, Some("已取消".into())));
            skipped_count += 1;
            continue;
        }
        emit_progress(
            &app,
            &ExportProgress {
                job_id: job_id.clone(),
                current: index,
                total,
                current_name: source_label.clone(),
                phase: "rendering".into(),
                success_count: succeeded,
                failed_count: failed,
                skipped_count,
                output_path: None,
                message: None,
                estimated_remaining_ms: if succeeded + failed > 0 {
                    Some((elapsed_total / (succeeded + failed) as f64) * (total - idx) as f64)
                } else {
                    None
                },
            },
        );

        let item_start = std::time::Instant::now();
        let result = process_item(
            &mut renderer,
            gpu_max,
            &dir,
            ext,
            format,
            item,
            &req.template_name,
            req.preserve_camera,
            req.preserve_copyright,
            &cancel,
        );
        let elapsed_ms = item_start.elapsed().as_secs_f64() * 1000.0;
        let result = match result {
            Ok(mut r) => {
                r.index = index;
                r.source_name = source_label.clone();
                r.elapsed_ms = elapsed_ms;
                r
            }
            Err(ItemFailure::Skipped(reason)) => {
                cancelled = true;
                empty_result(index, &item.path, source_label.clone(), elapsed_ms, true, Some(reason))
            }
            Err(ItemFailure::Failed(reason)) => {
                empty_result(index, &item.path, source_label.clone(), elapsed_ms, false, Some(reason))
            }
        };
        if result.success {
            succeeded += 1;
        } else if result.skipped {
            skipped_count += 1;
        } else {
            failed += 1;
        }
        elapsed_total += elapsed_ms;

        emit_progress(
            &app,
            &ExportProgress {
                job_id: job_id.clone(),
                current: index,
                total,
                current_name: source_label,
                phase: if result.success {
                    "done".into()
                } else if result.skipped {
                    "skipped".into()
                } else {
                    "failed".into()
                },
                success_count: succeeded,
                failed_count: failed,
                skipped_count,
                output_path: result.output_path.clone(),
                message: result.error.clone(),
                estimated_remaining_ms: if succeeded + failed > 0 && index < total {
                    Some((elapsed_total / (succeeded + failed) as f64) * (total - index) as f64)
                } else if index >= total {
                    Some(0.0)
                } else {
                    None
                },
            },
        );
        items.push(result);
    }

    let total_elapsed_ms = total_start.elapsed().as_secs_f64() * 1000.0;
    emit_progress(
        &app,
        &ExportProgress {
            job_id: job_id.clone(),
            current: total,
            total,
            current_name: String::new(),
            phase: "complete".into(),
            success_count: succeeded,
            failed_count: failed,
            skipped_count,
            output_path: None,
            message: None,
            estimated_remaining_ms: Some(0.0),
        },
    );
    tracing::info!(
        job = %job_id,
        total,
        succeeded,
        failed,
        skipped = skipped_count,
        elapsed_ms = total_elapsed_ms,
        "export finished"
    );
    Ok(ExportSummary {
        job_id,
        total,
        succeeded,
        failed,
        skipped: skipped_count,
        cancelled,
        dir: dir.to_string_lossy().to_string(),
        format: ext.to_string(),
        total_elapsed_ms,
        items,
    })
}

enum ItemFailure {
    Failed(String),
    Skipped(String),
}

#[allow(clippy::too_many_arguments)]
fn process_item(
    renderer: &mut SceneRenderer,
    max_dim: u32,
    dir: &Path,
    ext: &str,
    format: ExportFormat,
    item: &ExportItem,
    template_name: &str,
    preserve_camera: bool,
    preserve_copyright: bool,
    cancel: &Arc<AtomicBool>,
) -> Result<ExportItemResult, ItemFailure> {
    if cancel.load(Ordering::SeqCst) {
        return Err(ItemFailure::Skipped("已取消".into()));
    }
    let decoded = decode_file(&item.path).map_err(|e| ItemFailure::Failed(e.to_string()))?;
    let source_w = decoded.info.width;
    let source_h = decoded.info.height;
    let source_name = decoded.info.file_name.clone();

    // Backend is the source of truth for pixel dimensions and EXIF; preserve a
    // user camera alias supplied by the scene snapshot.
    let mut scene = item.scene.clone();
    let camera_override = scene.metadata.camera_override.clone();
    scene.metadata = decoded.info.metadata.clone();
    scene.metadata.camera_override = camera_override;
    scene.source = SourceSize {
        width: source_w,
        height: source_h,
    };
    scene.preview = false;
    scene.max_dimension = Some(max_dim);

    let layout = solve_scene(&scene).map_err(|e| ItemFailure::Failed(format!("场景求解失败：{e}")))?;
    let natural_w = layout.natural_canvas.width;
    let natural_h = layout.natural_canvas.height;
    let scaled = layout.max_dimension_applied;

    // Export-quality cover crop via CPU Lanczos3, then 1:1 GPU upload.
    let mut cover_data: Option<(Vec<u8>, u32, u32)> = None;
    for layer in &layout.layers {
        if let ResolvedLayer::Photo {
            frame, fit, cover, ..
        } = layer
        {
            if fit == "cover" {
                let Some(cov) = cover else {
                    return Err(ItemFailure::Failed("缺少 cover 裁切参数".into()));
                };
                let dst_w = frame.w.round().max(1.0) as u32;
                let dst_h = frame.h.round().max(1.0) as u32;
                let pixels = resize_cover_crop(
                    &decoded.pixels,
                    source_w,
                    source_h,
                    cov.src_x,
                    cov.src_y,
                    cov.src_w,
                    cov.src_h,
                    dst_w,
                    dst_h,
                )
                .map_err(|e| ItemFailure::Failed(format!("裁切缩放失败：{e}")))?;
                cover_data = Some((pixels, dst_w, dst_h));
            }
        }
    }
    if cancel.load(Ordering::SeqCst) {
        return Err(ItemFailure::Skipped("已取消".into()));
    }
    let cover_bitmap = cover_data.as_ref().map(|(p, w, h)| SourceBitmap {
        pixels: p,
        width: *w,
        height: *h,
    });
    let out = renderer
        .render(RenderInput {
            layout: &layout,
            source_size: SourceSize {
                width: source_w,
                height: source_h,
            },
            source: SourceBitmap {
                pixels: &decoded.pixels,
                width: source_w,
                height: source_h,
            },
            target_width: layout.canvas.width,
            target_height: layout.canvas.height,
            cover_bitmap,
            preview: false,
        })
        .map_err(|e| ItemFailure::Failed(format!("渲染失败：{e}")))?;
    drop(cover_data);
    if cancel.load(Ordering::SeqCst) {
        return Err(ItemFailure::Skipped("已取消".into()));
    }
    let encoded = encode_export(&out.rgba, out.width, out.height, format)
        .map_err(|e| ItemFailure::Failed(format!("编码失败：{e}")))?;
    drop(out);
    // Optional metadata: only camera/shooting fields and copyright; GPS is
    // never written (the EXIF builder has no GPS tags at all).
    let final_bytes = if preserve_camera || preserve_copyright {
        match build_exif_tiff(&decoded.info.metadata, preserve_camera, preserve_copyright) {
            Some(tiff) => match format {
                ExportFormat::Jpeg => inject_jpeg_exif(&encoded, &tiff),
                ExportFormat::Png => inject_png_exif(&encoded, &tiff),
            },
            None => encoded,
        }
    } else {
        encoded
    };
    let base = default_export_base(&source_name, template_name);
    let final_path = write_export_atomic(dir, &base, ext, &final_bytes)
        .map_err(|e| ItemFailure::Failed(format!("写入失败：{e}")))?;

    Ok(ExportItemResult {
        index: 0,
        source_name,
        source_path: item.path.clone(),
        success: true,
        skipped: false,
        output_path: Some(final_path.to_string_lossy().to_string()),
        width: Some(layout.canvas.width),
        height: Some(layout.canvas.height),
        natural_width: Some(natural_w),
        natural_height: Some(natural_h),
        scaled,
        error: None,
        elapsed_ms: 0.0,
    })
}

/// Start a background export and await its completion. Only one export job can
/// run at a time; cancellation is exposed via `cancel_current`.
pub async fn start_export(
    app: AppHandle,
    state: &AppState,
    req: ExportRequest,
) -> Result<ExportSummary, String> {
    let (_, catalog) = state.wait_gpu()?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state.export_cancel.lock();
        if guard.is_some() {
            return Err("已有导出任务正在进行，请等待完成或先取消".into());
        }
        *guard = Some(cancel.clone());
    }
    let job_id = next_job_id("exp");
    let app_for_task = app.clone();
    let handle = tauri::async_runtime::spawn_blocking(move || {
        run_export_blocking(app_for_task, catalog, cancel, job_id, req)
    });
    let result = match handle.await {
        Ok(r) => r,
        Err(e) => Err(format!("导出任务异常结束：{e}")),
    };
    // Always clear the cancel slot, even if the worker panicked.
    {
        let mut guard = state.export_cancel.lock();
        *guard = None;
    }
    result
}

pub fn cancel_current(state: &AppState) -> bool {
    if let Some(token) = state.export_cancel.lock().as_ref() {
        token.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}
