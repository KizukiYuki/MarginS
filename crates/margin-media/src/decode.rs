//! JPG/PNG decoding, orientation correction and import metadata.

use crate::exif_meta::read_exif_metadata;
use crate::icc::{convert_rgba_to_srgb, is_srgb_profile};
use crate::MediaError;
use margin_domain::PhotoMetadata;
use serde::{Deserialize, Serialize};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

const MAX_PIXELS: u64 = 400_000_000; // 400 MP safety guard (memory ≈ 1.6 GB RGBA)

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImageFormat {
    Jpeg,
    Png,
}

impl ImageFormat {
    pub fn as_str(&self) -> &'static str {
        match self {
            ImageFormat::Jpeg => "JPEG",
            ImageFormat::Png => "PNG",
        }
    }
    pub fn extension(&self) -> &'static str {
        match self {
            ImageFormat::Jpeg => "jpg",
            ImageFormat::Png => "png",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoInfo {
    pub path: String,
    pub file_name: String,
    /// Dimensions after EXIF orientation correction.
    pub width: u32,
    pub height: u32,
    pub metadata: PhotoMetadata,
    pub format: ImageFormat,
    pub file_size: u64,
    pub modified_ms: u64,
    pub icc_converted: bool,
    pub has_alpha: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct DecodedBytes {
    pub pixels: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub metadata: PhotoMetadata,
    pub format: ImageFormat,
    pub icc_converted: bool,
    pub has_alpha: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct DecodedPhoto {
    pub info: PhotoInfo,
    /// Straight-alpha RGBA8, sRGB, EXIF orientation already applied.
    pub pixels: Vec<u8>,
}

/// Sniff format from magic bytes first, then extension. Unsupported formats
/// return a user-facing error so the importer can skip them gracefully.
pub fn sniff_format(bytes: &[u8], path: Option<&Path>) -> Result<ImageFormat, MediaError> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Ok(ImageFormat::Jpeg);
    }
    if bytes.len() >= 8 && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        return Ok(ImageFormat::Png);
    }
    let ext = path
        .and_then(|p| p.extension())
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let ext_label = if ext.is_empty() { "未知".to_string() } else { ext.clone() };
    // Known-but-unsupported formats get an explicit reason.
    let hint = match ext.as_str() {
        "webp" | "heic" | "heif" | "avif" | "raw" | "cr2" | "cr3" | "nef" | "arw" | "dng" | "raf" | "orf" | "rw2" | "tif" | "tiff" | "gif" | "bmp" => {
            format!("{ext_label} 不在首版支持范围")
        }
        "jpg" | "jpeg" | "png" => "文件内容不是有效的 JPG/PNG".to_string(),
        _ => format!("无法识别的格式（.{ext_label}）"),
    };
    Err(MediaError::UnsupportedFormat(hint))
}

/// Decode a JPEG or PNG from memory. Does not touch the filesystem.
pub fn decode_bytes(bytes: &[u8]) -> Result<DecodedBytes, MediaError> {
    let format = sniff_format(bytes, None)?;
    let (metadata, orientation) = read_exif_metadata(bytes);

    let (mut pixels, mut width, mut height, icc, has_alpha, mut warnings) = match format {
        ImageFormat::Jpeg => decode_jpeg(bytes)?,
        ImageFormat::Png => decode_png(bytes)?,
    };
    if width == 0 || height == 0 {
        return Err(MediaError::InvalidDimensions(width, height));
    }
    let pixel_count = width as u64 * height as u64;
    if pixel_count > MAX_PIXELS {
        return Err(MediaError::TooLarge(width, height));
    }
    let expected = pixel_count as usize * 4;
    if pixels.len() != expected {
        return Err(MediaError::Decode(format!(
            "解码数据长度不匹配（期望 {expected} 字节，实际 {}）",
            pixels.len()
        )));
    }

    let mut icc_converted = false;
    if let Some(profile) = icc.as_deref() {
        if !profile.is_empty() {
            let looked_srgb = is_srgb_profile(profile);
            icc_converted = convert_rgba_to_srgb(&mut pixels, profile);
            if !looked_srgb && !icc_converted {
                warnings.push("内嵌色彩配置无法解析，已按 sRGB 处理".into());
            }
        }
    }

    // Has alpha is only meaningful after decode; PNG alpha is preserved.
    let has_alpha = has_alpha
        && pixels
            .chunks_exact(4)
            .any(|px| px[3] < 255);

    if orientation != 1 {
        let (rotated, ow, oh) = apply_orientation(&pixels, width, height, orientation);
        pixels = rotated;
        width = ow;
        height = oh;
    }

    Ok(DecodedBytes {
        pixels,
        width,
        height,
        metadata,
        format,
        icc_converted,
        has_alpha,
        warnings,
    })
}

/// Decode a file and attach its path/size metadata.
pub fn decode_file(path: impl AsRef<Path>) -> Result<DecodedPhoto, MediaError> {
    let path = path.as_ref();
    let meta = std::fs::metadata(path).map_err(|e| MediaError::Io(format!("{}：{e}", path.display())))?;
    let bytes = std::fs::read(path).map_err(|e| MediaError::Io(format!("{}：{e}", path.display())))?;
    let decoded = decode_bytes_with_hint(&bytes, Some(path))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名")
        .to_string();
    let info = PhotoInfo {
        path: path.to_string_lossy().to_string(),
        file_name,
        width: decoded.width,
        height: decoded.height,
        metadata: decoded.metadata,
        format: decoded.format,
        file_size: meta.len(),
        modified_ms,
        icc_converted: decoded.icc_converted,
        has_alpha: decoded.has_alpha,
        warnings: decoded.warnings,
    };
    Ok(DecodedPhoto {
        info,
        pixels: decoded.pixels,
    })
}

fn decode_bytes_with_hint(bytes: &[u8], path: Option<&Path>) -> Result<DecodedBytes, MediaError> {
    // Validate format with the path hint first so unsupported extensions get
    // a precise message, then reuse `decode_bytes` for the actual work.
    let _ = sniff_format(bytes, path)?;
    decode_bytes(bytes)
}

fn decode_jpeg(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32, Option<Vec<u8>>, bool, Vec<String>), MediaError> {
    use zune_jpeg::zune_core::bytestream::ZCursor;
    use zune_jpeg::zune_core::colorspace::ColorSpace;
    use zune_jpeg::JpegDecoder;

    let mut decoder = JpegDecoder::new(ZCursor::new(bytes));
    decoder
        .decode_headers()
        .map_err(|e| MediaError::Decode(format!("JPEG 头解析失败：{e}")))?;
    let (w, h) = decoder
        .output_dimensions()
        .ok_or_else(|| MediaError::Decode("JPEG 尺寸信息缺失".into()))?;
    if w == 0 || h == 0 {
        return Err(MediaError::InvalidDimensions(w as u32, h as u32));
    }
    if (w as u64) * (h as u64) > MAX_PIXELS {
        return Err(MediaError::TooLarge(w as u32, h as u32));
    }
    let color_space = decoder.output_colorspace();
    let raw = decoder
        .decode()
        .map_err(|e| MediaError::Decode(format!("JPEG 解码失败：{e}")))?;
    let pixel_count = w * h;
    let channels = raw.len() / pixel_count.max(1);
    let mut rgba = Vec::with_capacity(pixel_count * 4);
    match (channels, color_space) {
        (1, _) => {
            for &g in &raw[..pixel_count] {
                rgba.extend_from_slice(&[g, g, g, 255]);
            }
        }
        (3, _) => {
            for px in raw.chunks_exact(3) {
                rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
        }
        (4, Some(ColorSpace::RGBA)) => {
            rgba.extend_from_slice(&raw[..pixel_count * 4]);
        }
        (4, _) => {
            // RGBX or CMYK-converted four channel output: treat the fourth as
            // padding unless the decoder explicitly reported RGBA.
            for px in raw.chunks_exact(4) {
                rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
        }
        _ => {
            return Err(MediaError::Decode(format!(
                "不支持的 JPEG 输出通道数：{channels}（{} 字节）",
                raw.len()
            )));
        }
    }
    let icc = crate::icc::extract_jpeg_icc(bytes);
    let warnings = Vec::new();
    Ok((rgba, w as u32, h as u32, icc, false, warnings))
}

fn decode_png(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32, Option<Vec<u8>>, bool, Vec<String>), MediaError> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(
        png::Transformations::EXPAND | png::Transformations::STRIP_16,
    );
    let mut reader = decoder
        .read_info()
        .map_err(|e| MediaError::Decode(format!("PNG 头解析失败：{e}")))?;
    let icc = reader.info().icc_profile.as_ref().map(|p| p.to_vec());
    let buf_size = reader.output_buffer_size();
    let mut buf = vec![0u8; buf_size];
    let frame = reader
        .next_frame(&mut buf)
        .map_err(|e| MediaError::Decode(format!("PNG 解码失败：{e}")))?;
    let w = frame.width;
    let h = frame.height;
    let pixel_count = w as usize * h as usize;
    let data = &buf[..frame.buffer_size()];
    let mut rgba = Vec::with_capacity(pixel_count * 4);
    let mut has_alpha_channel = false;
    match frame.color_type {
        png::ColorType::Rgba => {
            has_alpha_channel = true;
            if data.len() < pixel_count * 4 {
                return Err(MediaError::Decode("PNG RGBA 数据不完整".into()));
            }
            rgba.extend_from_slice(&data[..pixel_count * 4]);
        }
        png::ColorType::Rgb => {
            if data.len() < pixel_count * 3 {
                return Err(MediaError::Decode("PNG RGB 数据不完整".into()));
            }
            for px in data.chunks_exact(3) {
                rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            has_alpha_channel = true;
            for px in data.chunks_exact(2) {
                rgba.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
            }
        }
        png::ColorType::Grayscale => {
            for &g in data.iter().take(pixel_count) {
                rgba.extend_from_slice(&[g, g, g, 255]);
            }
        }
        png::ColorType::Indexed => {
            return Err(MediaError::Decode("PNG 调色板数据未被展开".into()));
        }
    }
    let warnings = Vec::new();
    Ok((rgba, w, h, icc, has_alpha_channel, warnings))
}

/// Apply EXIF Orientation 1–8 to RGBA8 pixels, returning the rotated buffer
/// and the new dimensions.
pub fn apply_orientation(
    pixels: &[u8],
    w: u32,
    h: u32,
    orientation: u16,
) -> (Vec<u8>, u32, u32) {
    if orientation <= 1 || orientation > 8 {
        return (pixels.to_vec(), w, h);
    }
    let (wu, hu) = (w as usize, h as usize);
    if pixels.len() != wu * hu * 4 {
        return (pixels.to_vec(), w, h);
    }
    let swap = orientation >= 5;
    let (dw, dh) = if swap { (hu, wu) } else { (wu, hu) };
    let mut out = vec![0u8; pixels.len()];
    let mut src = [0u8; 4];
    for y in 0..hu {
        for x in 0..wu {
            let (dx, dy) = match orientation {
                2 => (wu - 1 - x, y),
                3 => (wu - 1 - x, hu - 1 - y),
                4 => (x, hu - 1 - y),
                5 => (y, x),
                6 => (hu - 1 - y, x),
                7 => (hu - 1 - y, wu - 1 - x),
                8 => (y, wu - 1 - x),
                _ => (x, y),
            };
            let si = (y * wu + x) * 4;
            let di = (dy * dw + dx) * 4;
            src.copy_from_slice(&pixels[si..si + 4]);
            out[di..di + 4].copy_from_slice(&src);
        }
    }
    (out, dw as u32, dh as u32)
}

#[allow(dead_code)]
fn _keep(_: PathBuf) {}
