//! Lanczos3 resampling, alpha compositing and JPEG/PNG encoding helpers.

use crate::MediaError;
use fast_image_resize::images::Image;
use fast_image_resize::{PixelType, ResizeOptions, Resizer};

fn check_rgba(pixels: &[u8], w: u32, h: u32) -> Result<(), MediaError> {
    if w == 0 || h == 0 {
        return Err(MediaError::InvalidDimensions(w, h));
    }
    if pixels.len() != w as usize * h as usize * 4 {
        return Err(MediaError::InvalidDimensions(w, h));
    }
    Ok(())
}

/// Resize straight-alpha RGBA8 pixels to exactly `dst_w × dst_h` using Lanczos3.
pub fn lanczos_resize(
    pixels: &[u8],
    w: u32,
    h: u32,
    dst_w: u32,
    dst_h: u32,
) -> Result<Vec<u8>, MediaError> {
    check_rgba(pixels, w, h)?;
    if dst_w == 0 || dst_h == 0 {
        return Err(MediaError::InvalidDimensions(dst_w, dst_h));
    }
    if w == dst_w && h == dst_h {
        return Ok(pixels.to_vec());
    }
    let src = Image::from_vec_u8(w, h, pixels.to_vec(), PixelType::U8x4)
        .map_err(|e| MediaError::Decode(format!("缩放输入无效：{e}")))?;
    let mut dst = Image::new(dst_w, dst_h, PixelType::U8x4);
    let options = ResizeOptions::new().resize_alg(fast_image_resize::ResizeAlg::Convolution(
        fast_image_resize::FilterType::Lanczos3,
    ));
    Resizer::new()
        .resize(&src, &mut dst, Some(&options))
        .map_err(|e| MediaError::Encode(format!("Lanczos3 缩放失败：{e}")))?;
    Ok(dst.into_vec())
}

/// Crop a fractional source rectangle (in source pixels) and resize it to the
/// destination slot. This is the export-quality path for cover photo frames.
pub fn resize_cover_crop(
    pixels: &[u8],
    w: u32,
    h: u32,
    crop_x: f64,
    crop_y: f64,
    crop_w: f64,
    crop_h: f64,
    dst_w: u32,
    dst_h: u32,
) -> Result<Vec<u8>, MediaError> {
    check_rgba(pixels, w, h)?;
    if dst_w == 0 || dst_h == 0 {
        return Err(MediaError::InvalidDimensions(dst_w, dst_h));
    }
    let cx = crop_x.clamp(0.0, (w.saturating_sub(1)) as f64);
    let cy = crop_y.clamp(0.0, (h.saturating_sub(1)) as f64);
    let cw = crop_w.clamp(1.0, w as f64 - cx);
    let ch = crop_h.clamp(1.0, h as f64 - cy);
    let src = Image::from_vec_u8(w, h, pixels.to_vec(), PixelType::U8x4)
        .map_err(|e| MediaError::Decode(format!("缩放输入无效：{e}")))?;
    let mut dst = Image::new(dst_w, dst_h, PixelType::U8x4);
    let options = ResizeOptions::new()
        .resize_alg(fast_image_resize::ResizeAlg::Convolution(
            fast_image_resize::FilterType::Lanczos3,
        ))
        .crop(cx, cy, cw, ch);
    Resizer::new()
        .resize(&src, &mut dst, Some(&options))
        .map_err(|e| MediaError::Encode(format!("Lanczos3 裁切缩放失败：{e}")))?;
    Ok(dst.into_vec())
}

/// Composite RGBA8 over an opaque background into RGB8.
pub fn composite_over(pixels: &[u8], background: [u8; 3]) -> Vec<u8> {
    let mut out = Vec::with_capacity(pixels.len() / 4 * 3);
    for px in pixels.chunks_exact(4) {
        let a = px[3] as u32;
        if a == 255 {
            out.extend_from_slice(&[px[0], px[1], px[2]]);
        } else if a == 0 {
            out.extend_from_slice(&background);
        } else {
            let inv = 255 - a;
            let r = (px[0] as u32 * a + background[0] as u32 * inv + 127) / 255;
            let g = (px[1] as u32 * a + background[1] as u32 * inv + 127) / 255;
            let b = (px[2] as u32 * a + background[2] as u32 * inv + 127) / 255;
            out.extend_from_slice(&[r as u8, g as u8, b as u8]);
        }
    }
    out
}

/// Encode RGB8 pixels as JPEG with 4:4:4 chroma (no subsampling).
pub fn encode_jpeg_rgb(
    rgb: &[u8],
    width: u32,
    height: u32,
    quality: u8,
) -> Result<Vec<u8>, MediaError> {
    if width == 0 || height == 0 || width > u16::MAX as u32 || height > u16::MAX as u32 {
        return Err(MediaError::InvalidDimensions(width, height));
    }
    if rgb.len() != width as usize * height as usize * 3 {
        return Err(MediaError::Encode("RGB 缓冲区长度不匹配".into()));
    }
    let mut out = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut out, quality);
    encoder.set_sampling_factor(jpeg_encoder::SamplingFactor::F_1_1);
    encoder
        .encode(
            rgb,
            width as u16,
            height as u16,
            jpeg_encoder::ColorType::Rgb,
        )
        .map_err(|e| MediaError::Encode(format!("JPEG 编码失败：{e}")))?;
    Ok(out)
}

/// Encode RGBA8 pixels as PNG with an sRGB chunk. Alpha is preserved by this
/// low-level helper; MarginS exports are composited to opaque before calling it.
pub fn encode_png_rgba(pixels: &[u8], width: u32, height: u32) -> Result<Vec<u8>, MediaError> {
    check_rgba(pixels, width, height)?;
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
        let mut writer = encoder
            .write_header()
            .map_err(|e| MediaError::Encode(format!("PNG 写入失败：{e}")))?;
        writer
            .write_image_data(pixels)
            .map_err(|e| MediaError::Encode(format!("PNG 编码失败：{e}")))?;
        writer
            .finish()
            .map_err(|e| MediaError::Encode(format!("PNG 收尾失败：{e}")))?;
    }
    Ok(out)
}

/// Create a small opaque JPEG thumbnail (used in the photo list and for
/// session restore placeholders).
pub fn make_thumbnail_jpeg(
    pixels: &[u8],
    w: u32,
    h: u32,
    max_edge: u32,
    quality: u8,
) -> Result<Vec<u8>, MediaError> {
    check_rgba(pixels, w, h)?;
    let max_edge = max_edge.max(32);
    let long = w.max(h);
    let (tw, th) = if long <= max_edge {
        (w, h)
    } else {
        let scale = max_edge as f64 / long as f64;
        (
            ((w as f64 * scale).round() as u32).max(1),
            ((h as f64 * scale).round() as u32).max(1),
        )
    };
    let resized = if (tw, th) == (w, h) {
        pixels.to_vec()
    } else {
        lanczos_resize(pixels, w, h, tw, th)?
    };
    let rgb = composite_over(&resized, [0x1b, 0x1c, 0x1f]);
    encode_jpeg_rgb(&rgb, tw, th, quality)
}
