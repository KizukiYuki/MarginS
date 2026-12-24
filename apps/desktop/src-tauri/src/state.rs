use crate::preview::{self, PreviewJob};
use margin_media::PhotoInfo;
use margin_render::{enumerate_system_fonts, FontCatalog};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex as StdMutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfoDto {
    pub name: String,
    pub backend: String,
    pub device_type: String,
    pub driver: String,
    pub is_software: bool,
    pub max_texture_dimension_2d: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub gpu: GpuInfoDto,
    pub ink_free: bool,
    pub fonts_count: usize,
    pub default_export_dir: String,
    pub data_dir: String,
    pub templates_dir: String,
    pub default_author: String,
}

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub templates_dir: PathBuf,
    pub settings_path: PathBuf,
    pub session_path: PathBuf,
}

impl AppPaths {
    pub fn from_app(app: &AppHandle) -> Result<Self, String> {
        let data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法获取应用数据目录：{e}"))?;
        let templates_dir = data_dir.join("templates");
        std::fs::create_dir_all(&templates_dir)
            .map_err(|e| format!("无法创建应用数据目录：{e}"))?;
        Ok(Self {
            settings_path: data_dir.join("settings.json"),
            session_path: data_dir.join("session.json"),
            data_dir,
            templates_dir,
        })
    }
}

pub struct PhotoEntry {
    pub info: PhotoInfo,
    pub thumb: Arc<Vec<u8>>,
}

pub type PhotoStore = Arc<RwLock<HashMap<String, Arc<PhotoEntry>>>>;

#[derive(Default)]
pub struct GpuReady {
    pub info: Option<GpuInfoDto>,
    pub error: Option<String>,
}

pub struct AppState {
    pub app: AppHandle,
    pub paths: AppPaths,
    pub fonts: Arc<OnceLock<Arc<FontCatalog>>>,
    pub gpu_ready: Arc<(StdMutex<GpuReady>, Condvar)>,
    pub preview_tx: Mutex<std::sync::mpsc::Sender<PreviewJob>>,
    pub preview_latest: Arc<AtomicU64>,
    pub photos: PhotoStore,
    pub export_cancel: Mutex<Option<Arc<std::sync::atomic::AtomicBool>>>,
}

impl AppState {
    pub fn new(app: AppHandle) -> Result<Self, String> {
        let paths = AppPaths::from_app(&app)?;
        let fonts: Arc<OnceLock<Arc<FontCatalog>>> = Arc::new(OnceLock::new());
        let gpu_ready = Arc::new((StdMutex::new(GpuReady::default()), Condvar::new()));
        let preview_latest = Arc::new(AtomicU64::new(0));

        // Start font enumeration in parallel with window creation; commands and
        // the preview worker block on the OnceLock only if they need it early.
        let fonts_bg = fonts.clone();
        let _ = std::thread::Builder::new()
            .name("margins-fonts".into())
            .spawn(move || {
                let started = std::time::Instant::now();
                let catalog = fonts_bg.get_or_init(|| Arc::new(enumerate_system_fonts()));
                tracing::info!(
                    fonts = catalog.len(),
                    ink_free = catalog.has_ink_free(),
                    elapsed_ms = started.elapsed().as_secs_f64() * 1000.0,
                    "system fonts enumerated"
                );
            });

        let (tx, rx) = std::sync::mpsc::channel::<PreviewJob>();
        let photos: PhotoStore = Arc::new(RwLock::new(HashMap::new()));
        {
            let fonts = fonts.clone();
            let gpu_ready = gpu_ready.clone();
            let latest = preview_latest.clone();
            let _ = std::thread::Builder::new()
                .name("margins-preview".into())
                .spawn(move || {
                    preview::worker_loop(rx, fonts, gpu_ready, latest);
                });
        }

        Ok(Self {
            app,
            paths,
            fonts,
            gpu_ready,
            preview_tx: Mutex::new(tx),
            preview_latest,
            photos,
            export_cancel: Mutex::new(None),
        })
    }

    pub fn catalog(&self) -> Arc<FontCatalog> {
        self.fonts
            .get_or_init(|| Arc::new(enumerate_system_fonts()))
            .clone()
    }

    /// Wait until the renderer thread has reported its GPU (or an init error).
    pub fn wait_gpu(&self) -> Result<(GpuInfoDto, Arc<FontCatalog>), String> {
        let (lock, cv) = &*self.gpu_ready;
        let mut guard = lock.lock().map_err(|_| "渲染初始化状态锁异常".to_string())?;
        loop {
            if let Some(info) = &guard.info {
                let info = info.clone();
                drop(guard);
                let catalog = self.catalog();
                return Ok((info, catalog));
            }
            if let Some(err) = &guard.error {
                return Err(err.clone());
            }
            guard = cv.wait(guard).map_err(|_| "渲染初始化状态锁异常".to_string())?;
        }
    }

    pub fn photo(&self, path: &str) -> Option<Arc<PhotoEntry>> {
        let key = normalize_key(path);
        self.photos.read().get(&key).cloned()
    }

    pub fn insert_photo(&self, entry: PhotoEntry) {
        let key = normalize_key(&entry.info.path);
        self.photos.write().insert(key, Arc::new(entry));
    }

    pub fn forget_photo(&self, path: &str) {
        let key = normalize_key(path);
        self.photos.write().remove(&key);
    }
}

/// Case-insensitive, separator-normalized key for photo lookups on Windows.
pub fn normalize_key(path: &str) -> String {
    path.replace('/', "\\").to_ascii_lowercase()
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn next_job_id(prefix: &str) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(1);
    format!("{prefix}-{}-{}", now_ms(), COUNTER.fetch_add(1, Ordering::Relaxed))
}

#[allow(dead_code)]
fn _keep(_: &AppState) {}
