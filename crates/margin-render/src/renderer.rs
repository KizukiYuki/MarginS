//! High-level scene renderer combining Parley/Swash text rasterization with
//! the wgpu compositor. Preview and export both call `SceneRenderer::render`;
//! only target dimensions and the uploaded source bitmap differ.

use crate::encode::{encode_export, encode_preview_jpeg, ExportFormat};
use crate::fonts::FontCatalog;
use crate::gpu::{GpuInfo, GpuRenderer, RenderError, RenderTimings, SourceBitmap};
use crate::logos::ImageBitmapData;
use crate::text::{RasterizedText, TextDiagnostics, TextEngine};
use margin_domain::{RectF, ResolvedLayer, SceneRequest, SolvedLayout, SourceSize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRenderInfo {
    pub id: String,
    pub text_rect: RectF,
    pub diagnostics: TextDiagnostics,
}

pub struct RenderInput<'a> {
    pub layout: &'a SolvedLayout,
    pub source_size: SourceSize,
    /// Full-resolution image for export, or a preview proxy for preview.
    pub source: SourceBitmap<'a>,
    pub target_width: u32,
    pub target_height: u32,
    /// Export-quality pre-cropped slot bitmap for `cover` photo layers.
    pub cover_bitmap: Option<SourceBitmap<'a>>,
    pub preview: bool,
    /// Optional extra image bitmaps keyed by layer `source` (package assets or custom watermark).
    pub image_bitmaps: Option<&'a HashMap<String, Arc<ImageBitmapData>>>,
}

#[derive(Debug, Clone)]
pub struct SceneRenderOutput {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub timings: RenderTimings,
    pub backdrop_proxy: Option<(u32, u32)>,
    pub texts: Vec<TextRenderInfo>,
    pub text_raster_ms: f64,
}

pub struct SceneRenderer {
    gpu: GpuRenderer,
    text: TextEngine,
}

impl SceneRenderer {
    pub fn new(catalog: FontCatalog) -> Result<Self, RenderError> {
        let gpu = GpuRenderer::new()?;
        Ok(Self {
            gpu,
            text: TextEngine::new(catalog),
        })
    }

    pub fn gpu_info(&self) -> &GpuInfo {
        self.gpu.info()
    }

    pub fn max_texture_dimension(&self) -> u32 {
        self.gpu.max_texture_dimension()
    }

    pub fn catalog(&self) -> &FontCatalog {
        self.text.catalog()
    }

    /// Replace the font catalog and rebuild Parley's FontContext so newly
    /// installed fonts are picked up without restarting the GPU device.
    pub fn set_catalog(&mut self, catalog: FontCatalog) {
        self.text = crate::text::TextEngine::new(catalog);
    }

    /// Render a solved scene. Text layers are rasterized at the target scale
    /// with Swash, then composited by wgpu.
    pub fn render(&mut self, input: RenderInput<'_>) -> Result<SceneRenderOutput, RenderError> {
        if input.target_width == 0 || input.target_height == 0 {
            return Err(RenderError::InvalidTarget(
                input.target_width,
                input.target_height,
            ));
        }
        let t0 = std::time::Instant::now();
        let scale_x = input.target_width as f64 / input.layout.canvas.width.max(1) as f64;
        let mut texts: Vec<RasterizedText> = Vec::new();
        for layer in &input.layout.layers {
            if matches!(layer, ResolvedLayer::Text { .. }) {
                if let Some(t) = self.text.rasterize_layer(
                    layer,
                    scale_x,
                    input.target_width,
                    input.target_height,
                ) {
                    texts.push(t);
                }
            }
        }
        let text_raster_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let out = self.gpu.render(
            input.layout,
            (input.source_size.width, input.source_size.height),
            input.source,
            input.target_width,
            input.target_height,
            input.cover_bitmap,
            &texts,
            input.image_bitmaps,
            input.preview,
        )?;
        let text_infos: Vec<TextRenderInfo> = texts
            .iter()
            .map(|t| TextRenderInfo {
                id: t.id.clone(),
                text_rect: t.text_rect,
                diagnostics: t.diagnostics.clone(),
            })
            .collect();
        Ok(SceneRenderOutput {
            rgba: out.rgba,
            width: out.width,
            height: out.height,
            timings: out.timings,
            backdrop_proxy: out.backdrop_proxy,
            texts: text_infos,
            text_raster_ms,
        })
    }
}

/// Compute target preview dimensions that fit within `max_width × max_height`.
pub fn fit_preview_size(canvas_w: u32, canvas_h: u32, max_w: u32, max_h: u32) -> (u32, u32) {
    if canvas_w == 0 || canvas_h == 0 || max_w == 0 || max_h == 0 {
        return (1, 1);
    }
    let scale = (max_w as f64 / canvas_w as f64)
        .min(max_h as f64 / canvas_h as f64)
        .min(1.0);
    (
        ((canvas_w as f64 * scale).round() as u32).max(1),
        ((canvas_h as f64 * scale).round() as u32).max(1),
    )
}

/// Convenience wrapper used by CLI tests and benchmark binaries.
pub fn render_scene_preview_jpeg(
    renderer: &mut SceneRenderer,
    request: &SceneRequest,
    source: SourceBitmap<'_>,
    max_w: u32,
    max_h: u32,
    quality: u8,
) -> Result<(Vec<u8>, SceneRenderOutput), RenderError> {
    let mut preview_request = request.clone();
    preview_request.max_dimension = None;
    let solved = margin_domain::solve_scene(&preview_request)
        .map_err(|e| RenderError::Stage(e.to_string()))?;
    let (tw, th) = fit_preview_size(solved.canvas.width, solved.canvas.height, max_w, max_h);
    let out = renderer.render(RenderInput {
        layout: &solved,
        source_size: request.source.clone(),
        source,
        target_width: tw,
        target_height: th,
        cover_bitmap: None,
        preview: true,
        image_bitmaps: None,
    })?;
    let jpeg = encode_preview_jpeg(&out.rgba, out.width, out.height, quality)?;
    Ok((jpeg, out))
}

/// Export a solved layout to JPEG/PNG bytes. `cover_bitmap` must be supplied
/// when the template has a `cover` photo layer.
pub fn render_scene_export(
    renderer: &mut SceneRenderer,
    request: &SceneRequest,
    layout: &SolvedLayout,
    source: SourceBitmap<'_>,
    cover_bitmap: Option<SourceBitmap<'_>>,
    format: ExportFormat,
) -> Result<(Vec<u8>, SceneRenderOutput), RenderError> {
    let out = renderer.render(RenderInput {
        layout,
        source_size: request.source.clone(),
        source,
        target_width: layout.canvas.width,
        target_height: layout.canvas.height,
        cover_bitmap,
        preview: false,
        image_bitmaps: None,
    })?;
    let bytes = encode_export(&out.rgba, out.width, out.height, format)?;
    Ok((bytes, out))
}
