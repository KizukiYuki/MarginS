//! JPEG/PNG encoders for preview frames and exported images.

use crate::gpu::RenderError;
use std::sync::OnceLock;

pub fn srgb_icc_bytes() -> &'static [u8] {
    static ICC: OnceLock<Vec<u8>> = OnceLock::new();
    ICC.get_or_init(|| {
        lcms2::Profile::new_srgb()
            .icc()
            .unwrap_or_else(|_| Vec::new())
    })
}

/// Inject an ICC_PROFILE APP2 segment right after the JPEG SOI marker.
pub fn inject_jpeg_icc_app2(jpeg: &[u8], icc: &[u8]) -> Vec<u8> {
    if icc.is_empty() || jpeg.len() < 2 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return jpeg.to_vec();
    }
    let seg_len = 14usize + icc.len();
    if seg_len > 65535 {
        return jpeg.to_vec();
    }
    let mut out = Vec::with_capacity(jpeg.len() + seg_len + 4);
    out.extend_from_slice(&jpeg[..2]);
    out.extend_from_slice(&[0xFF, 0xE2]);
    out.extend_from_slice(&(seg_len as u16).to_be_bytes());
    out.extend_from_slice(b"ICC_PROFILE\0");
    out.push(1);
    out.push(1);
    out.extend_from_slice(icc);
    out.extend_from_slice(&jpeg[2..]);
    out
}

fn adler32(data: &[u8]) -> u32 {
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + byte as u32) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

/// Build a valid zlib stream using uncompressed deflate stored blocks (no extra crates).
fn zlib_store(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    if data.is_empty() {
        out.extend_from_slice(&[0x01, 0x00, 0x00, 0xFF, 0xFF]);
    } else {
        let chunks = data.chunks(65535);
        let count = chunks.len();
        for (idx, chunk) in chunks.enumerate() {
            let final_block = idx + 1 == count;
            out.push(if final_block { 1 } else { 0 });
            let len = chunk.len() as u16;
            out.extend_from_slice(&len.to_le_bytes());
            out.extend_from_slice(&(!len).to_le_bytes());
            out.extend_from_slice(chunk);
        }
    }
    out.extend_from_slice(&adler32(data).to_be_bytes());
    out
}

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
    Ok(inject_jpeg_icc_app2(&out, srgb_icc_bytes()))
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
                let icc = srgb_icc_bytes();
                if !icc.is_empty() {
                    let mut iccp = Vec::with_capacity(6 + icc.len());
                    iccp.extend_from_slice(b"sRGB\0\0");
                    iccp.extend_from_slice(&zlib_store(icc));
                    writer
                        .write_chunk(png::chunk::iCCP, &iccp)
                        .map_err(|e| RenderError::Stage(format!("PNG iCCP 写入失败：{e}")))?;
                }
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

fn encode_webp_lossy(
    rgba: &[u8],
    width: u32,
    height: u32,
    quality: u8,
) -> Result<Vec<u8>, RenderError> {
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

#[cfg(test)]
mod icc_tests {
    use super::*;

    fn inflate_zlib_stored(z: &[u8]) -> Vec<u8> {
        assert!(z.len() > 6);
        let mut i = 2usize;
        let mut out = Vec::new();
        loop {
            let hdr = z[i];
            i += 1;
            let len = u16::from_le_bytes([z[i], z[i + 1]]) as usize;
            let nlen = u16::from_le_bytes([z[i + 2], z[i + 3]]);
            assert_eq!(len as u16, !nlen);
            i += 4;
            out.extend_from_slice(&z[i..i + len]);
            i += len;
            if hdr & 1 == 1 {
                break;
            }
        }
        out
    }

    #[test]
    fn jpeg_carries_valid_srgb_app2_profile() {
        let rgba = vec![120u8; 16 * 16 * 4];
        let jpg = encode_export(&rgba, 16, 16, ExportFormat::Jpeg).unwrap();
        assert_eq!(&jpg[..4], &[0xFF, 0xD8, 0xFF, 0xE2]);
        let seg_len = u16::from_be_bytes([jpg[4], jpg[5]]) as usize;
        assert_eq!(&jpg[6..18], b"ICC_PROFILE\0");
        assert_eq!(&jpg[18..20], &[1, 1]);
        let profile_bytes = &jpg[20..4 + seg_len];
        let prof = lcms2::Profile::new_icc(profile_bytes).expect("valid embedded ICC");
        assert_eq!(prof.color_space(), lcms2::Profile::new_srgb().color_space());
    }

    #[test]
    fn png_carries_iccp_chunk_with_srgb_profile_and_decodes_cleanly() {
        let rgba = vec![180u8; 8 * 8 * 4];
        let png_bytes = encode_export(&rgba, 8, 8, ExportFormat::Png).unwrap();
        let mut pos = 8usize;
        let mut found_iccp = false;
        let mut found_srgb = false;
        while pos + 8 <= png_bytes.len() {
            let len = u32::from_be_bytes([
                png_bytes[pos],
                png_bytes[pos + 1],
                png_bytes[pos + 2],
                png_bytes[pos + 3],
            ]) as usize;
            let ty = &png_bytes[pos + 4..pos + 8];
            if ty == b"sRGB" {
                found_srgb = true;
            }
            if ty == b"iCCP" {
                let data = &png_bytes[pos + 8..pos + 8 + len];
                assert_eq!(&data[..6], b"sRGB\0\0");
                let raw = inflate_zlib_stored(&data[6..]);
                assert_eq!(raw, srgb_icc_bytes());
                assert!(lcms2::Profile::new_icc(&raw).is_ok());
                found_iccp = true;
            }
            pos += 12 + len;
            if ty == b"IEND" {
                break;
            }
        }
        assert!(found_iccp && found_srgb);
        let dec = png::Decoder::new(std::io::Cursor::new(&png_bytes));
        let mut r = dec.read_info().unwrap();
        let mut buf = vec![0u8; r.output_buffer_size()];
        let info = r.next_frame(&mut buf).unwrap();
        assert_eq!((info.width, info.height), (8, 8));
    }
}
