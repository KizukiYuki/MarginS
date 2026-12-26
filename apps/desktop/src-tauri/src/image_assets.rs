//! Runtime image-layer bitmap resolution for package `assets/...` files and
//! the user's global custom watermark logo.

use margin_domain::{is_builtin_id, LayerSpec, Template};
use margin_io::{load_builtin_frames, load_msframe};
use margin_render::logos::ImageBitmapData;
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

pub type SharedBitmap = Arc<ImageBitmapData>;

#[derive(Debug, Clone)]
pub struct CustomLogoCache {
    pub mtime_ms: u64,
    pub bitmap: SharedBitmap,
}

#[derive(Clone)]
pub struct ImageAssetContext {
    pub data_dir: PathBuf,
    pub templates_dir: PathBuf,
    pub custom_cache: Arc<Mutex<Option<CustomLogoCache>>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomLogoInfo {
    pub width: u32,
    pub height: u32,
    pub aspect: f64,
}

impl ImageAssetContext {
    pub fn new(data_dir: PathBuf, templates_dir: PathBuf) -> Self {
        Self {
            data_dir,
            templates_dir,
            custom_cache: Arc::new(Mutex::new(None)),
        }
    }

    pub fn custom_logo_path(&self) -> PathBuf {
        self.data_dir.join("assets").join("custom-logo.png")
    }

    /// Load (or return cached) custom watermark RGBA bitmap and its aspect ratio.
    pub fn load_custom_logo(&self) -> Option<(SharedBitmap, f64)> {
        let path = self.custom_logo_path();
        let meta = std::fs::metadata(&path).ok()?;
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        {
            let guard = self.custom_cache.lock();
            if let Some(c) = guard.as_ref() {
                if c.mtime_ms == mtime_ms {
                    let b = c.bitmap.clone();
                    return Some((b.clone(), b.width as f64 / b.height.max(1) as f64));
                }
            }
        }
        let bytes = std::fs::read(&path).ok()?;
        let decoded = margin_media::decode_bytes(&bytes).ok()?;
        let bmp = ImageBitmapData::from_rgba(decoded.pixels, decoded.width, decoded.height).ok()?;
        let aspect = bmp.width as f64 / bmp.height.max(1) as f64;
        let shared = Arc::new(bmp);
        *self.custom_cache.lock() = Some(CustomLogoCache {
            mtime_ms,
            bitmap: shared.clone(),
        });
        Some((shared, aspect))
    }

    pub fn custom_logo_info(&self) -> Option<CustomLogoInfo> {
        self.load_custom_logo().map(|(b, aspect)| CustomLogoInfo {
            width: b.width,
            height: b.height,
            aspect,
        })
    }

    /// Import a local image as the global custom watermark: decode, downscale to
    /// long edge <= 1024, strip EXIF by re-encoding RGBA PNG into app data dir.
    pub fn import_custom_logo(&self, src_path: &Path) -> Result<CustomLogoInfo, String> {
        let bytes = std::fs::read(src_path).map_err(|e| format!("无法读取所选图片：{e}"))?;
        let decoded = margin_media::decode_bytes(&bytes).map_err(|e| e.to_string())?;
        let mut w = decoded.width;
        let mut h = decoded.height;
        let mut pixels = decoded.pixels;
        let max_edge = w.max(h);
        if max_edge > 1024 {
            let scale = 1024.0 / max_edge as f64;
            let nw = ((w as f64 * scale).round() as u32).max(1);
            let nh = ((h as f64 * scale).round() as u32).max(1);
            pixels =
                margin_media::lanczos_resize(&pixels, w, h, nw, nh).map_err(|e| e.to_string())?;
            w = nw;
            h = nh;
        }
        let png = margin_media::encode_png_rgba(&pixels, w, h).map_err(|e| e.to_string())?;
        let dest = self.custom_logo_path();
        margin_io::write_bytes_atomic(&dest, &png).map_err(|e| e.to_string())?;
        *self.custom_cache.lock() = None;
        Ok(CustomLogoInfo {
            width: w,
            height: h,
            aspect: w as f64 / h.max(1) as f64,
        })
    }

    pub fn clear_custom_logo(&self) -> Result<(), String> {
        let path = self.custom_logo_path();
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| format!("删除自定义水印失败：{e}"))?;
        }
        *self.custom_cache.lock() = None;
        Ok(())
    }

    fn package_assets_raw(&self, template: &Template) -> HashMap<String, Vec<u8>> {
        if is_builtin_id(&template.id) {
            return load_builtin_frames()
                .ok()
                .and_then(|list| list.into_iter().find(|f| f.template.id == template.id))
                .map(|f| f.assets)
                .unwrap_or_default();
        }
        let direct = self.templates_dir.join(format!("{}.msframe", template.id));
        if let Ok(bytes) = std::fs::read(&direct) {
            if let Ok(frame) = load_msframe(&bytes) {
                if frame.template.id == template.id {
                    return frame.assets;
                }
            }
        }
        // Fallback: locate any user .msframe whose inner template id matches.
        if let Ok(rd) = std::fs::read_dir(&self.templates_dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) != Some("msframe") {
                    continue;
                }
                if let Ok(bytes) = std::fs::read(&p) {
                    if let Ok(frame) = load_msframe(&bytes) {
                        if frame.template.id == template.id {
                            return frame.assets;
                        }
                    }
                }
            }
        }
        HashMap::new()
    }

    /// Build a fresh map of decoded package image assets (keyed by `assets/...` source).
    pub fn load_package_bitmaps(&self, template: &Template) -> HashMap<String, SharedBitmap> {
        let mut out = HashMap::new();
        let wanted: Vec<&String> = template
            .layers
            .iter()
            .filter_map(|l| match l {
                LayerSpec::Image(im) if im.source.starts_with("assets/") => Some(&im.source),
                _ => None,
            })
            .collect();
        if wanted.is_empty() {
            return out;
        }
        let raw = self.package_assets_raw(template);
        for source in wanted {
            if let Some(bytes) = raw.get(source) {
                if let Ok(decoded) = margin_media::decode_bytes(bytes) {
                    if let Ok(bmp) =
                        ImageBitmapData::from_rgba(decoded.pixels, decoded.width, decoded.height)
                    {
                        out.insert(source.clone(), Arc::new(bmp));
                    }
                }
            }
        }
        out
    }

    /// Merge package bitmaps (from cache) and the custom watermark bitmap (if present).
    pub fn compose_map(
        &self,
        package_bitmaps: &HashMap<String, SharedBitmap>,
    ) -> HashMap<String, SharedBitmap> {
        let mut map = package_bitmaps.clone();
        if let Some((custom, _)) = self.load_custom_logo() {
            map.insert("custom-watermark".to_string(), custom);
        }
        map
    }

    /// Cache key for package bitmaps that changes when the user package changes.
    pub fn package_cache_key(&self, template: &Template) -> String {
        if is_builtin_id(&template.id) {
            return format!("builtin:{}", template.id);
        }
        let p = self.templates_dir.join(format!("{}.msframe", template.id));
        let mtime = std::fs::metadata(&p)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);
        format!("user:{}:{mtime}", template.id)
    }

    pub fn logo_package_pack_assets(
        frame_assets: &HashMap<String, Vec<u8>>,
    ) -> Vec<(String, Vec<u8>)> {
        let mut v: Vec<(String, Vec<u8>)> = frame_assets
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        v.sort_by(|a, b| a.0.cmp(&b.0));
        v
    }
}
