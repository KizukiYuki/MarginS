//! Dedicated preview render thread: latest-wins scheduling, decoded photo LRU,
//! and binary frame packet assembly.

use crate::state::{GpuInfoDto, GpuReady};
use crate::AppState;
use margin_domain::{solve_scene, SceneRequest, SolvedLayout};
use margin_media::{decode_file, lanczos_resize, PhotoInfo};
use margin_render::{
    encode_preview_jpeg, fit_preview_size, FontCatalog, RenderInput, SceneRenderer, SourceBitmap,
    TextRenderInfo,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

const PREVIEW_EDGE_CAP: u32 = 2560;
const PROXY_LONG_EDGE: u32 = 2048;
const CACHE_CAPACITY: usize = 2;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRequest {
    pub revision: u64,
    pub photo_path: String,
    pub scene: SceneRequest,
    pub max_width: u32,
    pub max_height: u32,
}

pub struct PreviewJob {
    pub revision: u64,
    pub request: PreviewRequest,
    pub respond: tokio::sync::oneshot::Sender<Result<Vec<u8>, String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewTimings {
    pub total_ms: f64,
    pub gpu_ms: f64,
    pub text_ms: f64,
    pub encode_ms: f64,
    pub backdrop_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewHeader {
    pub revision: u64,
    pub frame_id: u64,
    pub width: u32,
    pub height: u32,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub layout: SolvedLayout,
    pub texts: Vec<TextRenderInfo>,
    pub timings: PreviewTimings,
    pub backdrop_proxy: Option<[u32; 2]>,
}

struct CachedPhoto {
    info: PhotoInfo,
    full: Arc<Vec<u8>>,
    proxy: Arc<Vec<u8>>,
    proxy_w: u32,
    proxy_h: u32,
    last_used: u64,
}

struct PhotoCache {
    entries: Vec<(String, CachedPhoto)>,
    tick: u64,
}

impl PhotoCache {
    fn new() -> Self {
        Self {
            entries: Vec::new(),
            tick: 0,
        }
    }

    fn load(&mut self, path: &str) -> Result<Arc<CachedPhoto>, String> {
        let disk_modified = std::fs::metadata(path)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        self.tick += 1;
        if let Some(pos) = self.entries.iter().position(|(p, _)| p == path) {
            let valid = self.entries[pos].1.info.modified_ms == disk_modified && disk_modified != 0;
            if valid {
                let tick = self.tick;
                let (_, mut entry) = self.entries.remove(pos);
                entry.last_used = tick;
                let cloned = Arc::new(CachedPhoto {
                    info: entry.info.clone(),
                    full: entry.full.clone(),
                    proxy: entry.proxy.clone(),
                    proxy_w: entry.proxy_w,
                    proxy_h: entry.proxy_h,
                    last_used: entry.last_used,
                });
                self.entries.push((path.to_string(), entry));
                return Ok(cloned);
            }
            self.entries.remove(pos);
        }

        let decoded = decode_file(path).map_err(|e| format!("读取照片失败：{e}"))?;
        let w = decoded.info.width;
        let h = decoded.info.height;
        let full = Arc::new(decoded.pixels);
        let long = w.max(h);
        let (proxy, proxy_w, proxy_h) = if long > PROXY_LONG_EDGE {
            let scale = PROXY_LONG_EDGE as f64 / long as f64;
            let pw = ((w as f64 * scale).round() as u32).max(1);
            let ph = ((h as f64 * scale).round() as u32).max(1);
            let resized = lanczos_resize(&full, w, h, pw, ph)
                .map_err(|e| format!("生成预览代理失败：{e}"))?;
            (Arc::new(resized), pw, ph)
        } else {
            (full.clone(), w, h)
        };
        let tick = self.tick;
        let cached = CachedPhoto {
            info: decoded.info,
            full,
            proxy,
            proxy_w,
            proxy_h,
            last_used: tick,
        };
        let returned = Arc::new(CachedPhoto {
            info: cached.info.clone(),
            full: cached.full.clone(),
            proxy: cached.proxy.clone(),
            proxy_w: cached.proxy_w,
            proxy_h: cached.proxy_h,
            last_used: cached.last_used,
        });
        self.entries.push((path.to_string(), cached));
        while self.entries.len() > CACHE_CAPACITY {
            if let Some((idx, _)) = self
                .entries
                .iter()
                .enumerate()
                .min_by_key(|(_, (_, e))| e.last_used)
            {
                self.entries.remove(idx);
            } else {
                break;
            }
        }
        Ok(returned)
    }
}

fn gpu_info_dto(info: &margin_render::GpuInfo) -> GpuInfoDto {
    GpuInfoDto {
        name: info.name.clone(),
        backend: info.backend.clone(),
        device_type: info.device_type.clone(),
        driver: info.driver.clone(),
        is_software: info.is_software,
        max_texture_dimension_2d: info.max_texture_dimension_2d,
    }
}

pub fn worker_loop(
    rx: std::sync::mpsc::Receiver<PreviewJob>,
    fonts: Arc<OnceLock<Arc<FontCatalog>>>,
    gpu_ready: Arc<(Mutex<GpuReady>, Condvar)>,
    latest: Arc<AtomicU64>,
) {
    let catalog = fonts.get_or_init(|| Arc::new(margin_render::enumerate_system_fonts())).clone();
    let mut renderer = match SceneRenderer::new((*catalog).clone()) {
        Ok(r) => r,
        Err(e) => {
            let (lock, cv) = &*gpu_ready;
            if let Ok(mut guard) = lock.lock() {
                guard.error = Some(format!("渲染引擎初始化失败：{e}"));
            }
            cv.notify_all();
            tracing::error!("preview renderer init failed: {e}");
            return;
        }
    };
    {
        let info = gpu_info_dto(renderer.gpu_info());
        let (lock, cv) = &*gpu_ready;
        if let Ok(mut guard) = lock.lock() {
            guard.info = Some(info);
        }
        cv.notify_all();
    }
    tracing::info!("preview worker ready");

    let mut cache = PhotoCache::new();
    while let Ok(job) = rx.recv() {
        if job.revision < latest.load(Ordering::SeqCst) {
            let _ = job.respond.send(Ok(Vec::new()));
            continue;
        }
        let result = render_one(&mut renderer, &mut cache, &job.request);
        let _ = job.respond.send(result);
    }
    tracing::info!("preview worker stopped");
}

fn render_one(
    renderer: &mut SceneRenderer,
    cache: &mut PhotoCache,
    req: &PreviewRequest,
) -> Result<Vec<u8>, String> {
    let total_start = std::time::Instant::now();
    let photo = cache.load(&req.photo_path)?;
    let mut scene = req.scene.clone();
    scene.preview = true;
    // Preview never applies GPU-canvas shrink; natural geometry is shown and
    // the rendered target is scaled to fit the viewport.
    scene.max_dimension = Some(200_000);
    let layout = solve_scene(&scene).map_err(|e| format!("场景求解失败：{e}"))?;
    let canvas_w = layout.natural_canvas.width;
    let canvas_h = layout.natural_canvas.height;
    let max_w = req.max_width.clamp(64, PREVIEW_EDGE_CAP);
    let max_h = req.max_height.clamp(64, PREVIEW_EDGE_CAP);
    let (tw, th) = fit_preview_size(canvas_w, canvas_h, max_w, max_h);
    let source = SourceBitmap {
        pixels: &photo.proxy,
        width: photo.proxy_w,
        height: photo.proxy_h,
    };
    let out = renderer
        .render(RenderInput {
            layout: &layout,
            source_size: margin_domain::SourceSize {
                width: photo.info.width,
                height: photo.info.height,
            },
            source,
            target_width: tw,
            target_height: th,
            cover_bitmap: None,
            preview: true,
        })
        .map_err(|e| format!("预览渲染失败：{e}"))?;
    let enc_start = std::time::Instant::now();
    let jpeg = encode_preview_jpeg(&out.rgba, out.width, out.height, 90)
        .map_err(|e| format!("预览编码失败：{e}"))?;
    let encode_ms = enc_start.elapsed().as_secs_f64() * 1000.0;
    let total_ms = total_start.elapsed().as_secs_f64() * 1000.0;

    // Keep the header's layout canvas consistent with natural dimensions.
    let mut header_layout = layout;
    header_layout.canvas = header_layout.natural_canvas;
    header_layout.scale = 1.0;

    let header = PreviewHeader {
        revision: req.revision,
        frame_id: req.revision,
        width: out.width,
        height: out.height,
        canvas_width: canvas_w,
        canvas_height: canvas_h,
        layout: header_layout,
        texts: out.texts,
        timings: PreviewTimings {
            total_ms,
            gpu_ms: out.timings.total_gpu_ms,
            text_ms: out.text_raster_ms,
            encode_ms,
            backdrop_ms: out.timings.backdrop_ms,
        },
        backdrop_proxy: out.backdrop_proxy.map(|(w, h)| [w, h]),
    };
    let header_json = serde_json::to_vec(&header).map_err(|e| format!("预览头序列化失败：{e}"))?;
    let mut packet = Vec::with_capacity(4 + header_json.len() + jpeg.len());
    packet.extend_from_slice(&(header_json.len() as u32).to_le_bytes());
    packet.extend_from_slice(&header_json);
    packet.extend_from_slice(&jpeg);
    Ok(packet)
}

pub async fn request_preview(
    state: &AppState,
    req: PreviewRequest,
) -> Result<tauri::ipc::Response, String> {
    // Surface GPU/font initialization errors before queueing the job.
    state.wait_gpu()?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    state.preview_latest.store(req.revision, Ordering::SeqCst);
    let job = PreviewJob {
        revision: req.revision,
        request: req,
        respond: tx,
    };
    state
        .preview_tx
        .lock()
        .send(job)
        .map_err(|_| "预览渲染线程已停止".to_string())?;
    let bytes = rx
        .await
        .map_err(|_| "预览渲染线程未返回结果".to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[allow(dead_code)]
fn _keep(_: &Path) {}
