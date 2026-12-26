//! Lanczos3 resampling, alpha compositing and JPEG/PNG encoding helpers.

use crate::MediaError;
use fast_image_resize::images::Image;
use fast_image_resize::{PixelType, ResizeOptions, Resizer};
use rayon::prelude::*;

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

fn catmull_rom_weight(x: f32) -> f32 {
    let a = x.abs();
    if a < 1.0 {
        1.5 * a * a * a - 2.5 * a * a + 1.0
    } else if a < 2.0 {
        -0.5 * a * a * a + 2.5 * a * a - 4.0 * a + 2.0
    } else {
        0.0
    }
}

/// Sample a photo window described by `CoverTransform` into `dst_w × dst_h` RGBA.
/// Axis-aligned windows reuse `resize_cover_crop` unchanged; rotated windows
/// (`quad_src` TL/TR/BR/BL) are sampled directly with a 4×4 Catmull-Rom kernel so
/// preview UV affine mapping and export share identical geometry and direction.
pub fn render_photo_crop_pixels(
    pixels: &[u8],
    w: u32,
    h: u32,
    cover: &margin_domain::CoverTransform,
    dst_w: u32,
    dst_h: u32,
) -> Result<Vec<u8>, MediaError> {
    let Some(q) = cover.quad_src else {
        return resize_cover_crop(
            pixels,
            w,
            h,
            cover.src_x,
            cover.src_y,
            cover.src_w,
            cover.src_h,
            dst_w,
            dst_h,
        );
    };
    check_rgba(pixels, w, h)?;
    if dst_w == 0 || dst_h == 0 {
        return Err(MediaError::InvalidDimensions(dst_w, dst_h));
    }
    let row_bytes = dst_w as usize * 4;
    let mut out = vec![0u8; dst_h as usize * row_bytes];
    let (wf, hf) = (w as i64 - 1, h as i64 - 1);
    out.par_chunks_mut(row_bytes)
        .enumerate()
        .for_each(|(y, row)| {
            let v = (y as f32 + 0.5) / dst_h as f32;
            for x in 0..dst_w {
                let u = (x as f32 + 0.5) / dst_w as f32;
                let top_x = (1.0 - u) * q[0][0] as f32 + u * q[1][0] as f32;
                let top_y = (1.0 - u) * q[0][1] as f32 + u * q[1][1] as f32;
                let bot_x = (1.0 - u) * q[3][0] as f32 + u * q[2][0] as f32;
                let bot_y = (1.0 - u) * q[3][1] as f32 + u * q[2][1] as f32;
                let fx = ((1.0 - v) * top_x + v * bot_x) - 0.5;
                let fy = ((1.0 - v) * top_y + v * bot_y) - 0.5;

                let ix0 = fx.floor() as i64;
                let iy0 = fy.floor() as i64;
                let tx = fx - ix0 as f32;
                let ty = fy - iy0 as f32;
                let wx = [
                    catmull_rom_weight(tx + 1.0),
                    catmull_rom_weight(tx),
                    catmull_rom_weight(tx - 1.0),
                    catmull_rom_weight(tx - 2.0),
                ];
                let wy = [
                    catmull_rom_weight(ty + 1.0),
                    catmull_rom_weight(ty),
                    catmull_rom_weight(ty - 1.0),
                    catmull_rom_weight(ty - 2.0),
                ];
                let cols = [
                    (ix0 - 1).clamp(0, wf) as usize,
                    ix0.clamp(0, wf) as usize,
                    (ix0 + 1).clamp(0, wf) as usize,
                    (ix0 + 2).clamp(0, wf) as usize,
                ];
                let mut pr = 0.0f32;
                let mut pg = 0.0f32;
                let mut pb = 0.0f32;
                let mut pa = 0.0f32;
                for j in 0..4usize {
                    let iy = (iy0 - 1 + j as i64).clamp(0, hf) as usize;
                    let row_base = iy * w as usize;
                    let wj = wy[j];
                    for i in 0..4usize {
                        let wt = wx[i] * wj;
                        let off = (row_base + cols[i]) * 4;
                        let a = pixels[off + 3] as f32 * (wt * (1.0 / 255.0));
                        pr += pixels[off] as f32 * a;
                        pg += pixels[off + 1] as f32 * a;
                        pb += pixels[off + 2] as f32 * a;
                        pa += a;
                    }
                }
                let pa_c = pa.clamp(0.0, 1.0);
                let inv_pa = if pa > 1e-5 { 1.0 / pa } else { 0.0 };
                let idx = x as usize * 4;
                row[idx] = (pr * inv_pa).clamp(0.0, 255.0) as u8;
                row[idx + 1] = (pg * inv_pa).clamp(0.0, 255.0) as u8;
                row[idx + 2] = (pb * inv_pa).clamp(0.0, 255.0) as u8;
                row[idx + 3] = (pa_c * 255.0) as u8;
            }
        });
    Ok(out)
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

#[cfg(test)]
mod crop_tests {
    use super::*;
    use margin_domain::{cover_transform, Composition};

    #[test]
    fn clockwise_positive_angle_moves_left_marker_to_top() {
        // 400x300 source: red block on the left, blue block on the right.
        let (w, h) = (400u32, 300u32);
        let mut src = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let i = ((y * w + x) * 4) as usize;
                let red = x < 120 && y > 90 && y < 210;
                let blue = x >= 280 && y > 90 && y < 210;
                src[i] = if red {
                    255
                } else if blue {
                    10
                } else {
                    40
                };
                src[i + 1] = 40;
                src[i + 2] = if blue {
                    255
                } else if red {
                    20
                } else {
                    40
                };
                src[i + 3] = 255;
            }
        }
        // 90° clockwise: left half moves to the top, right half to the bottom.
        let comp = Composition {
            angle: 90.0,
            crop_ratio: Some(1.0),
            ..Default::default()
        };
        let cov = cover_transform(w as f64, h as f64, w as f64, h as f64, &comp);
        let out = render_photo_crop_pixels(&src, w, h, &cov, 100, 100).unwrap();
        let mean_r = |y0: u32, y1: u32| -> f64 {
            let mut s = 0f64;
            for y in y0..y1 {
                for x in 0..100 {
                    s += out[((y * 100 + x) * 4) as usize] as f64;
                }
            }
            s / ((y1 - y0) as f64 * 100.0)
        };
        assert!(
            mean_r(5, 30) > mean_r(70, 95) + 50.0,
            "top should hold the rotated left red marker"
        );
        for px in out.chunks_exact(4) {
            assert_eq!(
                px[3], 255,
                "inscribed crop must never sample transparent corners"
            );
        }
    }
}
