//! Built-in brand logo bitmaps and RGBA image helpers shared by image layers.

use crate::gpu::RenderError;
use margin_domain::BRAND_LOGO_ASSETS;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

#[derive(Debug, Clone, PartialEq)]
pub struct ImageBitmapData {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl ImageBitmapData {
    pub fn from_rgba(pixels: Vec<u8>, width: u32, height: u32) -> Result<Self, RenderError> {
        if width == 0 || height == 0 || pixels.len() != width as usize * height as usize * 4 {
            return Err(RenderError::InvalidSource(pixels.len(), width as usize * height as usize * 4));
        }
        Ok(Self { width, height, pixels })
    }
}

pub fn decode_png_rgba(bytes: &[u8]) -> Result<ImageBitmapData, RenderError> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|e| RenderError::Stage(format!("PNG 读取失败：{e}")))?;
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|e| RenderError::Stage(format!("PNG 解码失败：{e}")))?;
    let w = info.width;
    let h = info.height;
    let data = &buf[..info.buffer_size()];
    let mut out = Vec::with_capacity(w as usize * h as usize * 4);
    match info.color_type {
        png::ColorType::Rgba => out.extend_from_slice(data),
        png::ColorType::Rgb => {
            for px in data.chunks_exact(3) {
                out.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for px in data.chunks_exact(2) {
                out.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
            }
        }
        png::ColorType::Grayscale => {
            for &v in data {
                out.extend_from_slice(&[v, v, v, 255]);
            }
        }
        png::ColorType::Indexed => {
            return Err(RenderError::Stage("未展开的索引色 PNG".into()));
        }
    }
    ImageBitmapData::from_rgba(out, w, h)
}

pub fn builtin_logo_bitmaps() -> &'static HashMap<String, Arc<ImageBitmapData>> {
    static MAP: OnceLock<HashMap<String, Arc<ImageBitmapData>>> = OnceLock::new();
    MAP.get_or_init(|| {
        let mut m = HashMap::new();
        for asset in BRAND_LOGO_ASSETS {
            if let Ok(bmp) = decode_png_rgba(asset.png) {
                m.insert(asset.source.to_string(), Arc::new(bmp));
            }
        }
        m
    })
}
