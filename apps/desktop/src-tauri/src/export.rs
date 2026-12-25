//! Batch export worker: sequential decode → solve → cover resize → wgpu render
//! → encode → atomic write, with per-photo error isolation and cancellation.

use crate::state::{next_job_id, AppState};
use margin_domain::{solve_scene, ResolvedLayer, SceneRequest, SourceSize};
use margin_io::{default_export_base, sanitize_file_component, write_export_atomic};
use margin_media::{
    build_exif_tiff, decode_file, inject_jpeg_exif, inject_png_exif, inject_webp_exif, render_photo_crop_pixels,
};
use margin_render::{
    encode::{encode_export_with_quality, ExportFormat},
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
pub struct WireExportItem {
    pub path: String,
    pub scene: serde_json::Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireExportRequest {
    pub items: Vec<WireExportItem>,
    #[serde(default)]
    pub template: Option<margin_domain::Template>,
    pub dir: String,
    pub format: String,
    pub template_name: String,
    #[serde(default)]
    pub preserve_camera: bool,
    #[serde(default)]
    pub preserve_copyright: bool,
    #[serde(default)]
    pub max_dimension: Option<u32>,
    #[serde(default)]
    pub max_width: Option<u32>,
    #[serde(default)]
    pub target_bytes: Option<u64>,
    #[serde(default)]
    pub jpeg_quality: Option<u8>,
    #[serde(default)]
    pub naming_mode: Option<String>,
    #[serde(default)]
    pub naming_template: Option<String>,
}

impl WireExportRequest {
    pub fn resolve(self) -> Result<ExportRequest, String> {
        let mut typed = Vec::with_capacity(self.items.len());
        for item in self.items {
            let mut val = item.scene;
            let has_tpl = val.get("template").map(|t| !t.is_null()).unwrap_or(false);
            if !has_tpl {
                let tpl = self.template.as_ref().ok_or_else(|| "导出请求缺少模板定义".to_string())?;
                let tpl_val = serde_json::to_value(tpl).map_err(|e| format!("模板序列化失败：{e}"))?;
                val.as_object_mut().ok_or_else(|| "导出 scene 字段格式无效".to_string())?.insert("template".to_string(), tpl_val);
            }
            let scene: SceneRequest = serde_json::from_value(val).map_err(|e| format!("导出场景解析失败：{e}"))?;
            typed.push(ExportItem { path: item.path, scene });
        }
        Ok(ExportRequest {
            items: typed,
            dir: self.dir,
            format: self.format,
            template_name: self.template_name,
            preserve_camera: self.preserve_camera,
            preserve_copyright: self.preserve_copyright,
            max_dimension: self.max_dimension,
            max_width: self.max_width,
            target_bytes: self.target_bytes,
            jpeg_quality: self.jpeg_quality,
            naming_mode: self.naming_mode,
            naming_template: self.naming_template,
        })
    }
}

#[derive(Debug, Clone)]
pub struct ExportRequest {
    pub items: Vec<ExportItem>,
    pub dir: String,
    /// `jpeg`/`jpg` or `png`
    pub format: String,
    pub template_name: String,
    pub preserve_camera: bool,
    pub preserve_copyright: bool,
    /// Maximum long-edge pixels of the solved canvas (still bounded by GPU max).
    pub max_dimension: Option<u32>,
    /// Optional exact pixel cap on canvas width (used by Instagram presets).
    pub max_width: Option<u32>,
    /// Optional target file size in bytes for JPEG output.
    pub target_bytes: Option<u64>,
    /// JPEG quality (75–100 in UI, default 95).
    pub jpeg_quality: Option<u8>,
    /// `template` (`原名_模板名`), `original` (`原名`), or `custom`.
    pub naming_mode: Option<String>,
    /// Pattern supporting `{date}` and `{seq}` for `custom` naming.
    pub naming_template: Option<String>,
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
        "webp" => (ExportFormat::Webp, "webp"),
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

    if req.target_bytes.is_none() {
        run_pipelined_items(
            Some(&app),
            &mut renderer,
            gpu_max,
            &dir,
            ext,
            format,
            &req,
            &cancel,
            &job_id,
            &mut items,
        );
    } else {
    for (idx, item) in req.items.iter().enumerate() {
        let index = idx + 1;
        let source_label = Path::new(&item.path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("未命名")
            .to_string();
        if cancel.load(Ordering::SeqCst) {
            items.push(empty_result(
                index,
                &item.path,
                source_label,
                0.0,
                true,
                Some("已取消".into()),
            ));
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
            idx + 1,
            &req,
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
                empty_result(
                    index,
                    &item.path,
                    source_label.clone(),
                    elapsed_ms,
                    true,
                    Some(reason),
                )
            }
            Err(ItemFailure::Failed(reason)) => empty_result(
                index,
                &item.path,
                source_label.clone(),
                elapsed_ms,
                false,
                Some(reason),
            ),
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
    }

    succeeded = items.iter().filter(|i| i.success).count();
    failed = items.iter().filter(|i| !i.success && !i.skipped).count();
    skipped_count = items.iter().filter(|i| i.skipped).count();
    let cancelled = items.iter().any(|i| i.skipped) && (cancel.load(Ordering::SeqCst) || items.iter().all(|i| i.skipped || i.error.as_deref() == Some("已取消")));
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


struct PreparedItem {
    idx: usize,
    path: String,
    source_name: String,
    seq: usize,
    elapsed_before_render: f64,
    decoded: margin_media::DecodedPhoto,
    layout: margin_domain::SolvedLayout,
    cover_data: Option<(Vec<u8>, u32, u32)>,
}

struct RenderedItem {
    prep: Box<PreparedItem>,
    rgba: Vec<u8>,
    out_w: u32,
    out_h: u32,
}

enum PrepMsg {
    Ready(Box<PreparedItem>),
    Failed { idx: usize, path: String, label: String, reason: String, elapsed_ms: f64 },
}

enum OutMsg {
    Ready(Box<RenderedItem>),
    Failed { idx: usize, path: String, label: String, reason: String, elapsed_ms: f64 },
}

fn emit_progress_opt(app: Option<&AppHandle>, progress: &ExportProgress) {
    if let Some(app) = app {
        emit_progress(app, progress);
    }
}

fn prepare_item_cpu(
    idx: usize,
    item: &ExportItem,
    gpu_max: u32,
    req: &ExportRequest,
    cancel: &Arc<AtomicBool>,
) -> Result<Box<PreparedItem>, ItemFailure> {
    let t0 = std::time::Instant::now();
    if cancel.load(Ordering::SeqCst) {
        return Err(ItemFailure::Skipped("已取消".into()));
    }
    let decoded = decode_file(&item.path).map_err(|e| ItemFailure::Failed(e.to_string()))?;
    let source_w = decoded.info.width;
    let source_h = decoded.info.height;
    let source_name = decoded.info.file_name.clone();

    let mut scene = item.scene.clone();
    let camera_override = scene.metadata.camera_override.clone();
    scene.metadata = decoded.info.metadata.clone();
    scene.metadata.camera_override = camera_override;
    scene.source = SourceSize { width: source_w, height: source_h };
    scene.preview = false;
    scene.max_dimension = Some(req.max_dimension.map(|d| d.min(gpu_max)).unwrap_or(gpu_max).max(16));

    let mut layout = solve_scene(&scene).map_err(|e| ItemFailure::Failed(format!("场景求解失败：{e}")))?;
    if let Some(max_w) = req.max_width.filter(|w| *w > 0) {
        if layout.canvas.width > max_w {
            let scaled_limit = ((layout.canvas.height as f64 * max_w as f64) / layout.canvas.width.max(1) as f64)
                .floor()
                .max(16.0) as u32;
            scene.max_dimension = Some(scene.max_dimension.unwrap_or(gpu_max).min(scaled_limit).max(16));
            layout = solve_scene(&scene).map_err(|e| ItemFailure::Failed(format!("尺寸预设求解失败：{e}")))?;
        }
    }

    let mut cover_data: Option<(Vec<u8>, u32, u32)> = None;
    for layer in &layout.layers {
        if let ResolvedLayer::Photo { frame, fit, cover, .. } = layer {
            if let Some(cov) = cover {
                if cancel.load(Ordering::SeqCst) {
                    return Err(ItemFailure::Skipped("已取消".into()));
                }
                let dst_w = frame.w.round().max(1.0) as u32;
                let dst_h = frame.h.round().max(1.0) as u32;
                let pixels = render_photo_crop_pixels(&decoded.pixels, source_w, source_h, cov, dst_w, dst_h)
                    .map_err(|e| ItemFailure::Failed(format!("裁切缩放失败：{e}")))?;
                cover_data = Some((pixels, dst_w, dst_h));
            } else if fit == "cover" {
                return Err(ItemFailure::Failed("缺少 cover 裁切参数".into()));
            }
        }
    }
    let elapsed_before_render = t0.elapsed().as_secs_f64() * 1000.0;
    Ok(Box::new(PreparedItem {
        idx,
        path: item.path.clone(),
        source_name,
        seq: idx + 1,
        elapsed_before_render,
        decoded,
        layout,
        cover_data,
    }))
}

fn run_pipelined_items(
    app: Option<&AppHandle>,
    renderer: &mut SceneRenderer,
    gpu_max: u32,
    dir: &Path,
    ext: &str,
    format: ExportFormat,
    req: &ExportRequest,
    cancel: &Arc<AtomicBool>,
    job_id: &str,
    items: &mut Vec<ExportItemResult>,
) {
    let total = req.items.len();
    emit_progress_opt(app, &ExportProgress {
        job_id: job_id.to_string(), current: 0, total, current_name: String::new(), phase: "start".into(),
        success_count: 0, failed_count: 0, skipped_count: 0, output_path: None, message: None, estimated_remaining_ms: None,
    });

    std::thread::scope(|scope| {
        // Bounded channels of capacity 2 keep peak working set bounded (~≤1.2 GB).
        let (prep_tx, prep_rx) = std::sync::mpsc::sync_channel::<PrepMsg>(2);
        let (out_tx, out_rx) = std::sync::mpsc::sync_channel::<OutMsg>(2);

        scope.spawn(move || {
            for (idx, item) in req.items.iter().enumerate() {
                if cancel.load(Ordering::SeqCst) {
                    break;
                }
                let label = Path::new(&item.path).file_name().and_then(|s| s.to_str()).unwrap_or("未命名").to_string();
                match prepare_item_cpu(idx, item, gpu_max, req, cancel) {
                    Ok(prep) => {
                        if prep_tx.send(PrepMsg::Ready(prep)).is_err() { break; }
                    }
                    Err(ItemFailure::Skipped(reason)) => {
                        if prep_tx.send(PrepMsg::Failed { idx, path: item.path.clone(), label, reason, elapsed_ms: 0.0 }).is_err() { break; }
                        break;
                    }
                    Err(ItemFailure::Failed(reason)) => {
                        if prep_tx.send(PrepMsg::Failed { idx, path: item.path.clone(), label, reason, elapsed_ms: 0.0 }).is_err() { break; }
                    }
                }
            }
        });

        scope.spawn(move || {
            let renderer = renderer;
            while let Ok(msg) = prep_rx.recv() {
                match msg {
                    PrepMsg::Ready(prep) => {
                        if cancel.load(Ordering::SeqCst) { break; }
                        let cover_bitmap = prep.cover_data.as_ref().map(|(p, w, h)| SourceBitmap { pixels: p, width: *w, height: *h });
                        let render_res = renderer.render(RenderInput {
                            layout: &prep.layout,
                            source_size: SourceSize { width: prep.decoded.info.width, height: prep.decoded.info.height },
                            source: SourceBitmap { pixels: &prep.decoded.pixels, width: prep.decoded.info.width, height: prep.decoded.info.height },
                            target_width: prep.layout.canvas.width,
                            target_height: prep.layout.canvas.height,
                            cover_bitmap,
                            preview: false,
                        });
                        match render_res {
                            Ok(out) => {
                                if cancel.load(Ordering::SeqCst) { break; }
                                let msg = OutMsg::Ready(Box::new(RenderedItem {
                                    prep, rgba: out.rgba, out_w: out.width, out_h: out.height,
                                }));
                                if out_tx.send(msg).is_err() { break; }
                            }
                            Err(e) => {
                                let label = prep.source_name.clone();
                                if out_tx.send(OutMsg::Failed { idx: prep.idx, path: prep.path.clone(), label, reason: format!("渲染失败：{e}"), elapsed_ms: prep.elapsed_before_render }).is_err() { break; }
                            }
                        }
                    }
                    PrepMsg::Failed { idx, path, label, reason, elapsed_ms } => {
                        if out_tx.send(OutMsg::Failed { idx, path, label, reason, elapsed_ms }).is_err() { break; }
                    }
                }
            }
        });

        // Encoder/writer stage on this thread: strictly FIFO so filenames and summary indices
        // follow photo list order and never race on unique name allocation.
        let quality = req.jpeg_quality.unwrap_or(95).clamp(75, 100);
        let mut seen = vec![false; total];
        let (mut succeeded, mut failed, mut skipped) = (0usize, 0usize, 0usize);
        let mut elapsed_total = 0.0f64;
        let batch_start = std::time::Instant::now();
        while let Ok(msg) = out_rx.recv() {
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            let item_start = std::time::Instant::now();
            let result: ExportItemResult = match msg {
                OutMsg::Failed { idx, path, label, reason, elapsed_ms } => {
                    seen[idx] = true;
                    empty_result(idx + 1, &path, label, elapsed_ms, false, Some(reason))
                }
                OutMsg::Ready(r) => {
                    seen[r.prep.idx] = true;
                    if cancel.load(Ordering::SeqCst) {
                        empty_result(r.prep.idx + 1, &r.prep.path, r.prep.source_name.clone(), r.prep.elapsed_before_render, true, Some("已取消".into()))
                    } else {
                        let encoded_res = encode_export_with_quality(&r.rgba, r.out_w, r.out_h, format, quality);
                        drop(r.rgba);
                        match encoded_res {
                            Ok(encoded) => {
                                let final_bytes = if req.preserve_camera || req.preserve_copyright {
                                    match build_exif_tiff(&r.prep.decoded.info.metadata, req.preserve_camera, req.preserve_copyright) {
                                        Some(tiff) => match format {
                                            ExportFormat::Jpeg => inject_jpeg_exif(&encoded, &tiff),
                                            ExportFormat::Png => inject_png_exif(&encoded, &tiff),
                                            ExportFormat::Webp => inject_webp_exif(&encoded, r.out_w, r.out_h, &tiff),
                                        },
                                        None => encoded,
                                    }
                                } else { encoded };
                                if cancel.load(Ordering::SeqCst) {
                                    empty_result(r.prep.idx + 1, &r.prep.path, r.prep.source_name.clone(), r.prep.elapsed_before_render, true, Some("已取消".into()))
                                } else {
                                    let base = resolve_export_base(
                                        &r.prep.source_name, &req.template_name, req.naming_mode.as_deref(), req.naming_template.as_deref(), r.prep.seq, r.prep.decoded.info.metadata.date_time_original.as_deref(),
                                    );
                                    match write_export_atomic(dir, &base, ext, &final_bytes) {
                                        Ok(path) => ExportItemResult {
                                            index: r.prep.idx + 1,
                                            source_name: r.prep.source_name.clone(),
                                            source_path: r.prep.path.clone(),
                                            success: true,
                                            skipped: false,
                                            output_path: Some(path.to_string_lossy().to_string()),
                                            width: Some(r.out_w),
                                            height: Some(r.out_h),
                                            natural_width: Some(r.prep.layout.natural_canvas.width),
                                            natural_height: Some(r.prep.layout.natural_canvas.height),
                                            scaled: r.prep.layout.max_dimension_applied,
                                            error: None,
                                            elapsed_ms: r.prep.elapsed_before_render + item_start.elapsed().as_secs_f64() * 1000.0,
                                        },
                                        Err(e) => empty_result(r.prep.idx + 1, &r.prep.path, r.prep.source_name.clone(), r.prep.elapsed_before_render, false, Some(format!("写入失败：{e}"))),
                                    }
                                }
                            }
                            Err(e) => empty_result(r.prep.idx + 1, &r.prep.path, r.prep.source_name.clone(), r.prep.elapsed_before_render, false, Some(format!("编码失败：{e}"))),
                        }
                    }
                }
            };
            if result.success { succeeded += 1; } else if result.skipped { skipped += 1; } else { failed += 1; }
            elapsed_total += result.elapsed_ms;
            emit_progress_opt(app, &ExportProgress {
                job_id: job_id.to_string(), current: result.index, total, current_name: result.source_name.clone(),
                phase: if result.success { "done".into() } else if result.skipped { "skipped".into() } else { "failed".into() },
                success_count: succeeded, failed_count: failed, skipped_count: skipped,
                output_path: result.output_path.clone(), message: result.error.clone(),
                estimated_remaining_ms: if succeeded + failed > 0 && result.index < total {
                    Some((elapsed_total / (succeeded + failed) as f64) * (total - result.index) as f64)
                } else { Some(0.0) },
            });
            items.push(result);
        }
        drop(out_rx);

        // Any items not processed (cancelled) are recorded as skipped and appended in order.
        let mut missing: Vec<ExportItemResult> = Vec::new();
        for idx in 0..total {
            if !seen[idx] {
                let path = &req.items[idx].path;
                let label = Path::new(path).file_name().and_then(|s| s.to_str()).unwrap_or("未命名").to_string();
                missing.push(empty_result(idx + 1, path, label, 0.0, true, Some("已取消".into())));
            }
        }
        items.extend(missing);
        items.sort_by_key(|r| r.index);
        let _ = batch_start;
    });
}

enum ItemFailure {
    Failed(String),
    Skipped(String),
}

pub(crate) fn resolve_export_base(
    source_name: &str,
    template_name: &str,
    naming_mode: Option<&str>,
    naming_template: Option<&str>,
    seq: usize,
    date_time_original: Option<&str>,
) -> String {
    match naming_mode.unwrap_or("template") {
        "original" => {
            let stem = Path::new(source_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("照片");
            sanitize_file_component(stem)
        }
        "custom" => {
            let date = date_time_original
                .and_then(|s| s.get(..10))
                .map(|s| s.replace(':', "-"))
                .filter(|s| s.len() == 10 && s.as_bytes()[4] == b'-')
                .unwrap_or_else(|| "unknown-date".into());
            let pattern = naming_template
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("MarginS_{seq}");
            let expanded = pattern
                .replace("{date}", &date)
                .replace("{seq}", &format!("{seq:03}"));
            let clean = sanitize_file_component(&expanded);
            if clean.is_empty() {
                default_export_base(source_name, template_name)
            } else {
                clean
            }
        }
        _ => default_export_base(source_name, template_name),
    }
}

#[allow(clippy::too_many_arguments)]
fn render_and_encode_item(
    renderer: &mut SceneRenderer,
    layout: &margin_domain::SolvedLayout,
    decoded: &margin_media::DecodedPhoto,
    format: ExportFormat,
    quality: u8,
    preserve_camera: bool,
    preserve_copyright: bool,
) -> Result<Vec<u8>, ItemFailure> {
    let source_w = decoded.info.width;
    let source_h = decoded.info.height;
    let mut cover_data: Option<(Vec<u8>, u32, u32)> = None;
    for layer in &layout.layers {
        if let ResolvedLayer::Photo {
            frame, fit, cover, ..
        } = layer
        {
            if let Some(cov) = cover {
                let dst_w = frame.w.round().max(1.0) as u32;
                let dst_h = frame.h.round().max(1.0) as u32;
                let pixels = render_photo_crop_pixels(
                    &decoded.pixels,
                    source_w,
                    source_h,
                    cov,
                    dst_w,
                    dst_h,
                )
                .map_err(|e| ItemFailure::Failed(format!("裁切缩放失败：{e}")))?;
                cover_data = Some((pixels, dst_w, dst_h));
            } else if fit == "cover" {
                return Err(ItemFailure::Failed("缺少 cover 裁切参数".into()));
            }
        }
    }
    let cover_bitmap = cover_data.as_ref().map(|(p, w, h)| SourceBitmap {
        pixels: p,
        width: *w,
        height: *h,
    });
    let out = renderer
        .render(RenderInput {
            layout,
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
    let encoded = encode_export_with_quality(&out.rgba, out.width, out.height, format, quality)
        .map_err(|e| ItemFailure::Failed(format!("编码失败：{e}")))?;
    let out_w = out.width;
    let out_h = out.height;
    drop(out);
    let final_bytes = if preserve_camera || preserve_copyright {
        match build_exif_tiff(&decoded.info.metadata, preserve_camera, preserve_copyright) {
            Some(tiff) => match format {
                ExportFormat::Jpeg => inject_jpeg_exif(&encoded, &tiff),
                ExportFormat::Png => inject_png_exif(&encoded, &tiff),
                ExportFormat::Webp => inject_webp_exif(&encoded, out_w, out_h, &tiff),
            },
            None => encoded,
        }
    } else {
        encoded
    };
    Ok(final_bytes)
}

#[allow(clippy::too_many_arguments)]
fn process_item(
    renderer: &mut SceneRenderer,
    gpu_max: u32,
    dir: &Path,
    ext: &str,
    format: ExportFormat,
    item: &ExportItem,
    seq: usize,
    req: &ExportRequest,
    cancel: &Arc<AtomicBool>,
) -> Result<ExportItemResult, ItemFailure> {
    if cancel.load(Ordering::SeqCst) {
        return Err(ItemFailure::Skipped("已取消".into()));
    }
    let decoded = decode_file(&item.path).map_err(|e| ItemFailure::Failed(e.to_string()))?;
    let source_w = decoded.info.width;
    let source_h = decoded.info.height;
    let source_name = decoded.info.file_name.clone();
    let quality = req.jpeg_quality.unwrap_or(95).clamp(75, 100);

    let mut scene = item.scene.clone();
    let camera_override = scene.metadata.camera_override.clone();
    scene.metadata = decoded.info.metadata.clone();
    scene.metadata.camera_override = camera_override;
    scene.source = SourceSize {
        width: source_w,
        height: source_h,
    };
    scene.preview = false;
    let mut limit = req
        .max_dimension
        .map(|d| d.min(gpu_max))
        .unwrap_or(gpu_max)
        .max(16);
    scene.max_dimension = Some(limit);

    let mut layout =
        solve_scene(&scene).map_err(|e| ItemFailure::Failed(format!("场景求解失败：{e}")))?;
    if let Some(max_w) = req.max_width.filter(|w| *w > 0) {
        if layout.canvas.width > max_w {
            let scaled_limit = ((layout.canvas.height as f64 * max_w as f64)
                / layout.canvas.width.max(1) as f64)
                .floor()
                .max(16.0) as u32;
            limit = limit.min(scaled_limit);
            scene.max_dimension = Some(limit);
            layout = solve_scene(&scene)
                .map_err(|e| ItemFailure::Failed(format!("尺寸预设求解失败：{e}")))?;
        }
    }

    let mut encoded = render_and_encode_item(
        renderer,
        &layout,
        &decoded,
        format,
        quality,
        req.preserve_camera,
        req.preserve_copyright,
    )?;

    if format == ExportFormat::Jpeg || format == ExportFormat::Webp {
        if let Some(target) = req.target_bytes.filter(|t| *t > 0) {
            if encoded.len() as u64 > target {
                if cancel.load(Ordering::SeqCst) {
                    return Err(ItemFailure::Skipped("已取消".into()));
                }
                let mut lo = 50u8;
                let mut hi = quality;
                let mut best: Option<Vec<u8>> = None;
                while lo <= hi {
                    let mid = lo + (hi - lo) / 2;
                    let candidate = render_and_encode_item(
                        renderer,
                        &layout,
                        &decoded,
                        format,
                        mid,
                        req.preserve_camera,
                        req.preserve_copyright,
                    )?;
                    if candidate.len() as u64 <= target {
                        hi = mid.saturating_sub(1);
                        best = Some(candidate);
                    } else if mid == 0 {
                        break;
                    } else {
                        lo = mid + 1;
                    }
                }
                if let Some(best_bytes) = best {
                    encoded = best_bytes;
                } else {
                    for _ in 0..6 {
                        if cancel.load(Ordering::SeqCst) {
                            return Err(ItemFailure::Skipped("已取消".into()));
                        }
                        limit = ((limit as f64) * 0.85).round().max(16.0) as u32;
                        scene.max_dimension = Some(limit);
                        layout = solve_scene(&scene).map_err(|e| {
                            ItemFailure::Failed(format!("目标体积缩放求解失败：{e}"))
                        })?;
                        encoded = render_and_encode_item(
                            renderer,
                            &layout,
                            &decoded,
                            format,
                            75,
                            req.preserve_camera,
                            req.preserve_copyright,
                        )?;
                        if encoded.len() as u64 <= target {
                            break;
                        }
                    }
                }
            }
        }
    }

    if cancel.load(Ordering::SeqCst) {
        return Err(ItemFailure::Skipped("已取消".into()));
    }
    let natural_w = layout.natural_canvas.width;
    let natural_h = layout.natural_canvas.height;
    let scaled = layout.max_dimension_applied;
    let base = resolve_export_base(
        &source_name,
        &req.template_name,
        req.naming_mode.as_deref(),
        req.naming_template.as_deref(),
        seq,
        decoded.info.metadata.date_time_original.as_deref(),
    );
    let final_path = write_export_atomic(dir, &base, ext, &encoded)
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
    wire_req: WireExportRequest,
) -> Result<ExportSummary, String> {
    let req = wire_req.resolve()?;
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

#[cfg(test)]
mod tests {
    use super::{encode_export_with_quality, resolve_export_base, ExportFormat};

    #[test]
    fn naming_modes_and_variables_work() {
        assert_eq!(
            resolve_export_base("DSC_001.JPG", "白边", Some("template"), None, 1, None),
            "DSC_001_白边"
        );
        assert_eq!(
            resolve_export_base("DSC_001.JPG", "白边", Some("original"), None, 1, None),
            "DSC_001"
        );
        assert_eq!(
            resolve_export_base(
                "DSC_001.JPG",
                "白边",
                Some("custom"),
                Some("Kizuki_{date}_{seq}"),
                12,
                Some("2026:12:25 10:20:30")
            ),
            "Kizuki_2026-12-25_012"
        );
    }

    #[test]
    fn jpeg_quality_is_clamped_and_changes_size() {
        let rgba = vec![120u8; 64 * 64 * 4];
        let low = encode_export_with_quality(&rgba, 64, 64, ExportFormat::Jpeg, 10).unwrap();
        let high = encode_export_with_quality(&rgba, 64, 64, ExportFormat::Jpeg, 100).unwrap();
        assert_ne!(low, high);
    }
}

pub fn cancel_current(state: &AppState) -> bool {
    if let Some(token) = state.export_cancel.lock().as_ref() {
        token.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}
#[cfg(test)]
mod webp_tests {
    #[test]
    fn webp_export_with_exif_roundtrips() {
        use margin_render::{encode::ExportFormat, encode::encode_export_with_quality};
        let mut rgba = Vec::with_capacity(32 * 32 * 4);
        for i in 0..(32 * 32) {
            rgba.extend_from_slice(&[(i % 255) as u8, 120, 200, 255]);
        }
        let webp = encode_export_with_quality(&rgba, 32, 32, ExportFormat::Webp, 90).unwrap();
        let meta = margin_domain::PhotoMetadata {
            make: Some("SONY".into()), model: Some("ILCE-7RM3".into()), has_exif: true, ..Default::default()
        };
        let tiff = margin_media::build_exif_tiff(&meta, true, false).unwrap();
        let with_exif = margin_media::inject_webp_exif(&webp, 32, 32, &tiff);
        let dir = std::env::temp_dir().join(format!("margins-webp-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("out.webp");
        std::fs::write(&p, &with_exif).unwrap();
        let decoded = margin_media::decode_file(&p).unwrap();
        assert_eq!((decoded.info.width, decoded.info.height), (32, 32));
        assert_eq!(decoded.info.format, margin_media::ImageFormat::Webp);
        assert_eq!(decoded.info.metadata.make.as_deref(), Some("SONY"));
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod pipeline_tests {
    use super::*;

    fn make_scene(path: &str) -> ExportItem {
        ExportItem {
            path: path.to_string(),
            scene: SceneRequest {
                template: margin_domain::builtin_template("white-paper").unwrap(),
                params: Default::default(),
                text: Default::default(),
                author: "test".into(),
                metadata: Default::default(),
                source: SourceSize { width: 64, height: 48 },
                composition: Default::default(),
                preview: false,
                max_dimension: None,
            },
        }
    }

    #[test]
    fn pipelined_export_orders_names_isolates_errors_and_never_overwrites() {
        let catalog = std::sync::Arc::new(margin_render::enumerate_system_fonts());
        let mut renderer = SceneRenderer::new((*catalog).clone()).unwrap();
        let dir = std::env::temp_dir().join(format!("margins-pipe-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let mut items_req = Vec::new();
        for i in 1..=5u32 {
            let rgba = vec![(i * 30) as u8; 64 * 48 * 4];
            let png = margin_media::encode_png_rgba(&rgba, 64, 48).unwrap();
            let p = dir.join(format!("{i:02}.png"));
            std::fs::write(&p, &png).unwrap();
            items_req.push(make_scene(&p.to_string_lossy()));
        }
        // Corrupt #3 bytes.
        std::fs::write(dir.join("03.png"), b"not an image").unwrap();
        let existing = margin_io::write_export_atomic(&dir, "01_white-paper", "jpg", b"existing").unwrap();

        let out_dir = dir.join("out");
        std::fs::create_dir_all(&out_dir).unwrap();
        let pre = margin_io::write_export_atomic(&out_dir, "01_纯白相纸边框", "jpg", b"keep me").unwrap();
        let req = ExportRequest {
            items: items_req,
            dir: out_dir.to_string_lossy().to_string(),
            format: "jpeg".into(),
            template_name: "纯白相纸边框".into(),
            preserve_camera: false,
            preserve_copyright: false,
            max_dimension: Some(512),
            max_width: None,
            target_bytes: None,
            jpeg_quality: Some(95),
            naming_mode: Some("template".into()),
            naming_template: None,
        };
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let mut items = Vec::new();
        run_pipelined_items(None, &mut renderer, 4096, &out_dir, "jpg", ExportFormat::Jpeg, &req, &cancel, "test-job", &mut items);

        assert_eq!(items.len(), 5);
        assert_eq!(items.iter().map(|i| i.index).collect::<Vec<_>>(), vec![1, 2, 3, 4, 5]);
        assert!(items[0].success && items[1].success);
        assert!(!items[2].success && !items[2].skipped);
        assert!(items[3].success && items[4].success);
        assert_eq!(std::fs::read(&pre).unwrap(), b"keep me");
        assert_eq!(std::fs::read(&existing).unwrap(), b"existing");
        let o0 = items[0].output_path.as_deref().unwrap();
        assert!(o0.ends_with("01_纯白相纸边框 (2).jpg"), "got {o0}");
        assert!(items[1].output_path.as_deref().unwrap().ends_with("02_纯白相纸边框.jpg"));

        // Pre-cancelled run writes nothing and reports skipped.
        let cancel2 = std::sync::Arc::new(AtomicBool::new(true));
        let mut items2 = Vec::new();
        let before_count = std::fs::read_dir(&out_dir).unwrap().count();
        run_pipelined_items(None, &mut renderer, 4096, &out_dir, "jpg", ExportFormat::Jpeg, &req, &cancel2, "test-cancel", &mut items2);
        assert!(items2.iter().all(|i| i.skipped && !i.success));
        assert_eq!(std::fs::read_dir(&out_dir).unwrap().count(), before_count);
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod perf_tests {
    use super::*;

    #[test]
    #[ignore]
    fn bench_12x24mp_pipelined_export() {
        let catalog = std::sync::Arc::new(margin_render::enumerate_system_fonts());
        let mut renderer = SceneRenderer::new((*catalog).clone()).unwrap();
        let gpu_max = renderer.max_texture_dimension().min(16384);
        let dir = std::env::temp_dir().join(format!("margins-bench12-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out_dir = dir.join("out");
        std::fs::create_dir_all(&out_dir).unwrap();

        let mut items_req = Vec::new();
        for i in 1..=12u32 {
            let mut rgb = Vec::with_capacity(6000 * 4000 * 3);
            for k in 0..(6000 * 4000) {
                let v = ((k % 255) as u8).wrapping_add(i as u8);
                rgb.extend_from_slice(&[v, 120, 200]);
            }
            let jpg = margin_media::encode_jpeg_rgb(&rgb, 6000, 4000, 88).unwrap();
            let p = dir.join(format!("p{i:02}.jpg"));
            std::fs::write(&p, &jpg).unwrap();
            items_req.push(ExportItem {
                path: p.to_string_lossy().to_string(),
                scene: SceneRequest {
                    template: margin_domain::builtin_template("blur-frame").unwrap(),
                    params: Default::default(),
                    text: Default::default(),
                    author: "©Bench".into(),
                    metadata: Default::default(),
                    source: SourceSize { width: 6000, height: 4000 },
                    composition: Default::default(),
                    preview: false,
                    max_dimension: None,
                },
            });
        }
        let req = ExportRequest {
            items: items_req, dir: out_dir.to_string_lossy().to_string(), format: "jpeg".into(), template_name: "blur".into(),
            preserve_camera: false, preserve_copyright: false, max_dimension: Some(16384), max_width: None, target_bytes: None,
            jpeg_quality: Some(95), naming_mode: Some("template".into()), naming_template: None,
        };
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let mut items = Vec::new();
        let t = std::time::Instant::now();
        run_pipelined_items(None, &mut renderer, gpu_max, &out_dir, "jpg", ExportFormat::Jpeg, &req, &cancel, "bench12", &mut items);
        let total_ms = t.elapsed().as_secs_f64() * 1000.0;
        let ok = items.iter().filter(|i| i.success).count();
        println!("BENCH_12x24MP: succeeded={ok}/12 total={total_ms:.0} ms avg={:.0} ms/item", total_ms / 12.0);
        assert_eq!(ok, 12);
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod wire_tests {
    use super::*;

    #[test]
    fn wire_request_injects_top_level_template_and_validates_missing() {
        let tpl = margin_domain::builtin_template("white-paper").unwrap();
        let mut scene_val = serde_json::to_value(SceneRequest {
            template: tpl.clone(), params: Default::default(), text: Default::default(), author: "A".into(),
            metadata: Default::default(), source: SourceSize { width: 600, height: 400 }, composition: Default::default(),
            preview: false, max_dimension: None,
        }).unwrap();
        scene_val.as_object_mut().unwrap().remove("template");
        let wire = WireExportRequest {
            items: vec![WireExportItem { path: "C:/a.jpg".into(), scene: scene_val.clone() }],
            template: Some(tpl), dir: "D:/out".into(), format: "jpeg".into(), template_name: "白纸".into(),
            preserve_camera: false, preserve_copyright: false, max_dimension: None, max_width: None, target_bytes: None,
            jpeg_quality: None, naming_mode: None, naming_template: None,
        };
        let resolved = wire.resolve().unwrap();
        assert_eq!(resolved.items[0].scene.template.id, "white-paper");

        let missing = WireExportRequest {
            items: vec![WireExportItem { path: "C:/a.jpg".into(), scene: scene_val }], template: None,
            dir: "D:/out".into(), format: "jpeg".into(), template_name: "白纸".into(),
            preserve_camera: false, preserve_copyright: false, max_dimension: None, max_width: None, target_bytes: None,
            jpeg_quality: None, naming_mode: None, naming_template: None,
        };
        assert!(missing.resolve().is_err());
    }
}
