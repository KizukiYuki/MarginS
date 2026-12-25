//! JPEG/PNG encoders for preview frames and exported images.

use crate::gpu::RenderError;

fn rgba_to_rgb(rgba: &[u8]) -> Vec<u8> {
    let mut rgb = Vec::with_capacity(rgba.len() / 4 * 3);
    for px in rgba.chunks_exact(4) {
        rgb.extend_from_slice(&[px[0], px[1], px[2]]);
    }
    rgb
}

/// Encode an RGBA8 preview frame as a baseline JPEG (4:4:4).
pub fn encode_preview_jpeg(
    rgba: &[u8],
    width: u32,
    height: u32,
    quality: u8,
) -> Result<Vec<u8>, RenderError> {
    if width == 0 || height == 0 || width > u16::MAX as u32 || height > u16::MAX as u32 {
        return Err(RenderError::InvalidTarget(width, height));
    }
    if rgba.len() != width as usize * height as usize * 4 {
        return Err(RenderError::Stage("预览 RGBA 缓冲区长度不匹配".into()));
    }
    let rgb = rgba_to_rgb(rgba);
    let mut out = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut out, quality);
    encoder.set_sampling_factor(jpeg_encoder::SamplingFactor::F_1_1);
    encoder
        .encode(
            &rgb,
            width as u16,
            height as u16,
            jpeg_encoder::ColorType::Rgb,
        )
        .map_err(|e| RenderError::Stage(format!("预览 JPEG 编码失败：{e}")))?;
    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Jpeg,
    Png,
    Webp,
}

/// Encode an exported opaque RGBA8 frame. JPEG uses quality 95 / 4:4:4; PNG
/// is lossless and carries an sRGB chunk.
pub fn encode_export(
    rgba: &[u8],
    width: u32,
    height: u32,
    format: ExportFormat,
) -> Result<Vec<u8>, RenderError> {
    encode_export_with_quality(rgba, width, height, format, 95)
}

/// Encode an exported frame with a caller-supplied JPEG quality (1–100).
pub fn encode_export_with_quality(
    rgba: &[u8],
    width: u32,
    height: u32,
    format: ExportFormat,
    jpeg_quality: u8,
) -> Result<Vec<u8>, RenderError> {
    if width == 0 || height == 0 {
        return Err(RenderError::InvalidTarget(width, height));
    }
    if rgba.len() != width as usize * height as usize * 4 {
        return Err(RenderError::Stage("导出 RGBA 缓冲区长度不匹配".into()));
    }
    match format {
        ExportFormat::Jpeg => encode_preview_jpeg(rgba, width, height, jpeg_quality.clamp(1, 100)),
        ExportFormat::Webp => encode_webp_lossy(rgba, width, height, jpeg_quality),
        ExportFormat::Png => {
            let mut out = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut out, width, height);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
                let mut writer = encoder
                    .write_header()
                    .map_err(|e| RenderError::Stage(format!("PNG 头写入失败：{e}")))?;
                writer
                    .write_image_data(rgba)
                    .map_err(|e| RenderError::Stage(format!("PNG 编码失败：{e}")))?;
                writer
                    .finish()
                    .map_err(|e| RenderError::Stage(format!("PNG 收尾失败：{e}")))?;
            }
            Ok(out)
        }
    }
}

fn encode_webp_lossy(rgba: &[u8], width: u32, height: u32, quality: u8) -> Result<Vec<u8>, RenderError> {
    let mut out = Vec::new();
    {
        let mut encoder = image_webp::WebPEncoder::new(&mut out);
        let mut params = image_webp::EncoderParams::default();
        params.use_lossy = true;
        params.lossy_quality = quality.clamp(1, 100);
        encoder.set_params(params);
        encoder
            .encode(rgba, width, height, image_webp::ColorType::Rgba8)
            .map_err(|e| RenderError::Stage(format!("WebP 编码失败：{e}")))?;
    }
    Ok(out)
}
