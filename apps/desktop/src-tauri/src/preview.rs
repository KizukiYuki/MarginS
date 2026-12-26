//! Dedicated preview render thread: latest-wins scheduling, decoded photo LRU,
//! and binary frame packet assembly.

use crate::state::{FontManager, GpuInfoDto, GpuReady};
use crate::AppState;
use margin_domain::{solve_scene, SceneRequest, SolvedLayout};
use margin_media::{decode_jpeg_proxy, PhotoInfo};
use margin_render::{
    encode::encode_export_with_quality, fit_preview_size, ExportFormat, RenderInput, SceneRenderer,
    SourceBitmap, TextRenderInfo,
};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};

const PREVIEW_EDGE_CAP: u32 = 2560;
const PROXY_LONG_EDGE: u32 = 2048;
const PROXY_CACHE_BUDGET_BYTES: usize = 512 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct PreviewRequest {
    pub revision: u64,
    pub photo_path: String,
    pub scene: SceneRequest,
    pub max_width: u32,
    pub max_height: u32,
    pub neighbor_paths: Vec<String>,
    pub template_key: Option<String>,
    pub has_inline_template: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPreviewRequest {
    revision: u64,
    photo_path: String,
    scene: serde_json::Value,
    max_width: u32,
    max_height: u32,
    #[serde(default)]
    neighbor_paths: Vec<String>,
    #[serde(default)]
    template_key: Option<String>,
}

impl<'de> Deserialize<'de> for PreviewRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let raw = RawPreviewRequest::deserialize(deserializer)?;
        let mut scene_val = raw.scene;
        let has_inline = scene_val
            .get("template")
            .map(|t| !t.is_null())
            .unwrap_or(false);
        if !has_inline {
            let placeholder = margin_domain::builtin_template("blur-frame")
                .ok_or_else(|| serde::de::Error::custom("内置预览模板缺失"))?;
            let tpl_val = serde_json::to_value(placeholder).map_err(serde::de::Error::custom)?;
            if let Some(obj) = scene_val.as_object_mut() {
                obj.insert("template".to_string(), tpl_val);
            }
        }
        let scene: SceneRequest =
            serde_json::from_value(scene_val).map_err(serde::de::Error::custom)?;
        Ok(Self {
            revision: raw.revision,
            photo_path: raw.photo_path,
            scene,
            max_width: raw.max_width,
            max_height: raw.max_height,
            neighbor_paths: raw.neighbor_paths,
            template_key: raw.template_key,
            has_inline_template: has_inline,
        })
    }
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

#[derive(Clone)]
struct CachedPhoto {
    info: PhotoInfo,
    proxy: Arc<Vec<u8>>,
    proxy_w: u32,
    proxy_h: u32,
    last_used: u64,
}

impl CachedPhoto {
    fn byte_len(&self) -> usize {
        self.proxy.len()
    }
}

pub(crate) struct PhotoCache {
    entries: Vec<(String, Arc<CachedPhoto>)>,
    tick: u64,
}

pub(crate) fn new_shared_cache() -> Arc<Mutex<PhotoCache>> {
    Arc::new(Mutex::new(PhotoCache {
        entries: Vec::new(),
        tick: 0,
    }))
}

impl PhotoCache {
    fn total_bytes(&self) -> usize {
        self.entries.iter().map(|(_, e)| e.byte_len()).sum()
    }

    fn evict_to_budget(&mut self) {
        while self.total_bytes() > PROXY_CACHE_BUDGET_BYTES && !self.entries.is_empty() {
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
    }

    fn get_valid(&mut self, path: &str, disk_modified: u64) -> Option<Arc<CachedPhoto>> {
        self.tick += 1;
        if let Some(pos) = self.entries.iter().position(|(p, _)| p == path) {
            let valid = self.entries[pos].1.info.modified_ms == disk_modified && disk_modified != 0;
            if valid {
                let tick = self.tick;
                let (key, mut entry) = self.entries.remove(pos);
                Arc::make_mut(&mut entry).last_used = tick;
                let result = entry.clone();
                self.entries.push((key, entry));
                return Some(result);
            }
            self.entries.remove(pos);
        }
        None
    }

    fn insert(&mut self, path: &str, entry: Arc<CachedPhoto>) {
        self.entries.retain(|(p, _)| p != path);
        self.entries.push((path.to_string(), entry));
        self.evict_to_budget();
    }
}

fn load_shared(cache: &Arc<Mutex<PhotoCache>>, path: &str) -> Result<Arc<CachedPhoto>, String> {
    let disk_modified = std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    if let Ok(mut c) = cache.lock() {
        if let Some(found) = c.get_valid(path, disk_modified) {
            return Ok(found);
        }
    }

    // Slow decode/resize runs outside the cache lock so prefetch never blocks rendering.
    let (info, proxy_vec, pw, ph) =
        decode_jpeg_proxy(path, PROXY_LONG_EDGE).map_err(|e| format!("读取照片失败：{e}"))?;
    let entry = Arc::new(CachedPhoto {
        info,
        proxy: Arc::new(proxy_vec),
        proxy_w: pw,
        proxy_h: ph,
        last_used: 0,
    });
    let mut c = cache.lock().map_err(|_| "预览缓存锁异常".to_string())?;
    if let Some(found) = c.get_valid(path, disk_modified) {
        return Ok(found);
    }
    let tick = c.tick + 1;
    c.tick = tick;
    let entry = Arc::new(CachedPhoto {
        info: entry.info.clone(),
        proxy: entry.proxy.clone(),
        proxy_w: entry.proxy_w,
        proxy_h: entry.proxy_h,
        last_used: tick,
    });
    c.insert(path, entry.clone());
    Ok(entry)
}

pub fn prefetch_loop(
    rx: std::sync::mpsc::Receiver<(u64, Vec<String>)>,
    cache: Arc<Mutex<PhotoCache>>,
    latest: Arc<AtomicU64>,
) {
    while let Ok(mut hint) = rx.recv() {
        // Coalesce pending hints to the newest revision set.
        while let Ok(next) = rx.try_recv() {
            hint = next;
        }
        for path in hint.1 {
            if latest.load(Ordering::SeqCst) != hint.0 {
                break;
            }
            let _ = load_shared(&cache, &path);
        }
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
    fonts: Arc<FontManager>,
    gpu_ready: Arc<(Mutex<GpuReady>, Condvar)>,
    latest: Arc<AtomicU64>,
    cache: Arc<Mutex<PhotoCache>>,
    prefetch_tx: std::sync::mpsc::SyncSender<(u64, Vec<String>)>,
    image_ctx: crate::image_assets::ImageAssetContext,
) {
    let (catalog, mut font_generation) = fonts.get_or_init_with_gen();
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

    let mut template_cache: Vec<(String, margin_domain::Template)> = Vec::new();
    let mut pkg_bitmap_cache: std::collections::HashMap<
        String,
        std::collections::HashMap<String, crate::image_assets::SharedBitmap>,
    > = std::collections::HashMap::new();
    while let Ok(job) = rx.recv() {
        if job.revision < latest.load(Ordering::SeqCst) {
            let _ = job.respond.send(Ok(Vec::new()));
            continue;
        }
        let (latest_catalog, generation) = fonts.get_or_init_with_gen();
        if generation != font_generation {
            renderer.set_catalog((*latest_catalog).clone());
            font_generation = generation;
            tracing::info!(generation, "preview renderer font catalog refreshed");
        }
        let mut req_for_job = job.request.clone();
        let tpl_ok = if req_for_job.has_inline_template {
            if let Some(key) = &req_for_job.template_key {
                template_cache.retain(|(k, _)| k != key);
                template_cache.insert(0, (key.clone(), req_for_job.scene.template.clone()));
                template_cache.truncate(4);
            }
            true
        } else if let Some(key) = &req_for_job.template_key {
            if let Some((_, tpl)) = template_cache.iter().find(|(k, _)| k == key) {
                req_for_job.scene.template = tpl.clone();
                true
            } else {
                false
            }
        } else {
            true
        };
        if !tpl_ok {
            let _ = job.respond.send(Err("预览模板缓存未命中".into()));
            continue;
        }
        let pkg_key = image_ctx.package_cache_key(&req_for_job.scene.template);
        let pkg_bitmaps = if let Some(found) = pkg_bitmap_cache.get(&pkg_key) {
            found.clone()
        } else {
            let loaded = image_ctx.load_package_bitmaps(&req_for_job.scene.template);
            if pkg_bitmap_cache.len() >= 16 {
                pkg_bitmap_cache.clear();
            }
            pkg_bitmap_cache.insert(pkg_key, loaded.clone());
            loaded
        };
        let result = render_one(
            &mut renderer,
            &cache,
            &req_for_job,
            &image_ctx,
            &pkg_bitmaps,
        );
        let _ = job.respond.send(result);
        if !job.request.neighbor_paths.is_empty() {
            let _ = prefetch_tx.try_send((job.revision, job.request.neighbor_paths.clone()));
        }
    }
    tracing::info!("preview worker stopped");
}

fn render_one(
    renderer: &mut SceneRenderer,
    cache: &Arc<Mutex<PhotoCache>>,
    req: &PreviewRequest,
    image_ctx: &crate::image_assets::ImageAssetContext,
    pkg_bitmaps: &std::collections::HashMap<String, crate::image_assets::SharedBitmap>,
) -> Result<Vec<u8>, String> {
    let total_start = std::time::Instant::now();
    let photo = load_shared(cache, &req.photo_path)?;
    let mut scene = req.scene.clone();
    scene.preview = true;
    scene.source = margin_domain::SourceSize {
        width: photo.info.width,
        height: photo.info.height,
    };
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
    let image_map = image_ctx.compose_map(pkg_bitmaps);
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
            image_bitmaps: Some(&image_map),
        })
        .map_err(|e| format!("预览渲染失败：{e}"))?;
    let enc_start = std::time::Instant::now();
    // B7 benchmark: PNG lossless encode is faster than JPEG q90 and avoids text ringing.
    let encoded_img =
        encode_export_with_quality(&out.rgba, out.width, out.height, ExportFormat::Png, 100)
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
    let mut packet = Vec::with_capacity(4 + header_json.len() + encoded_img.len());
    packet.extend_from_slice(&(header_json.len() as u32).to_le_bytes());
    packet.extend_from_slice(&header_json);
    packet.extend_from_slice(&encoded_img);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_request_accepts_omitted_and_inline_template() {
        let tpl = margin_domain::builtin_template("cinema-black").unwrap();
        let scene = SceneRequest {
            template: tpl.clone(),
            params: Default::default(),
            text: Default::default(),
            author: String::new(),
            metadata: Default::default(),
            source: margin_domain::SourceSize {
                width: 4000,
                height: 3000,
            },
            composition: Default::default(),
            preview: true,
            max_dimension: None,
            text_layers: Default::default(),
            custom_logo: None,
        };
        let mut val = serde_json::to_value(&scene).unwrap();
        val.as_object_mut().unwrap().remove("template");
        let omitted: PreviewRequest = serde_json::from_value(serde_json::json!({
            "revision": 1, "photoPath": "C:/a.jpg", "scene": val, "maxWidth": 1000, "maxHeight": 800, "templateKey": "tk"
        })).unwrap();
        assert!(!omitted.has_inline_template);
        assert_eq!(omitted.template_key.as_deref(), Some("tk"));

        let inline: PreviewRequest = serde_json::from_value(serde_json::json!({
            "revision": 2, "photoPath": "C:/a.jpg", "scene": scene, "maxWidth": 1000, "maxHeight": 800
        })).unwrap();
        assert!(inline.has_inline_template);
        assert_eq!(inline.scene.template.id, "cinema-black");
        assert!(inline.neighbor_paths.is_empty());
    }

    #[test]
    fn neighbor_cache_hit_latency_and_512mb_byte_budget() {
        let dir = std::env::temp_dir().join(format!("margins-pcache-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut paths = Vec::new();
        for i in 0..3u32 {
            let mut rgb = vec![0u8; 4000 * 3000 * 3];
            for px in rgb.chunks_exact_mut(3) {
                px[0] = (i * 60) as u8;
                px[1] = 120;
                px[2] = 180;
            }
            let jpg = margin_media::encode_jpeg_rgb(&rgb, 4000, 3000, 85).unwrap();
            let p = dir.join(format!("n{i}.jpg"));
            std::fs::write(&p, &jpg).unwrap();
            paths.push(p.to_string_lossy().to_string());
        }
        let cache = new_shared_cache();
        for p in &paths {
            let warm = load_shared(&cache, p).expect("warm cache");
            assert!(warm.proxy_w <= 2048);
        }
        // Simulate A -> B -> C neighbor switches (warm cache hits).
        let mut max_hit_ms = 0.0f64;
        for round in 0..30 {
            for p in [&paths[0], &paths[1], &paths[2], &paths[1]] {
                let t = std::time::Instant::now();
                let hit = load_shared(&cache, p).expect("cache hit");
                let ms = t.elapsed().as_secs_f64() * 1000.0;
                max_hit_ms = max_hit_ms.max(ms);
                assert!(round >= 0);
                assert!(hit.proxy.len() == hit.proxy_w as usize * hit.proxy_h as usize * 4);
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
        println!("NEIGHBOR_CACHE_HIT_MAX_MS={max_hit_ms:.3}");
        assert!(
            max_hit_ms < 20.0,
            "cache hit decode should never run; hit took {max_hit_ms:.2} ms"
        );

        // 512 MB byte-budget LRU: inserting 400 x 2 MB proxies must stay within budget.
        let mut c = cache.lock().unwrap();
        for idx in 0..400usize {
            let key = format!("mem-{idx}");
            let info = margin_media::PhotoInfo {
                path: key.clone(),
                file_name: key.clone(),
                width: 2048,
                height: 512,
                metadata: Default::default(),
                format: margin_media::ImageFormat::Jpeg,
                file_size: 1,
                modified_ms: 1,
                icc_converted: false,
                has_alpha: false,
                warnings: vec![],
                thumbnail_path: None,
                source_bit_depth: Some(8),
            };
            c.insert(
                &key,
                std::sync::Arc::new(CachedPhoto {
                    info,
                    proxy: std::sync::Arc::new(vec![0u8; 2 * 1024 * 1024]),
                    proxy_w: 2048,
                    proxy_h: 512,
                    last_used: idx as u64,
                }),
            );
            assert!(
                c.total_bytes() <= PROXY_CACHE_BUDGET_BYTES,
                "cache exceeded 512 MB budget at insert {idx}"
            );
        }
        assert!(
            c.entries.len() < 300,
            "LRU must evict old entries to honor byte budget"
        );
    }
}
