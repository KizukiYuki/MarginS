//! JPG/PNG decoding, orientation correction and import metadata.

use crate::exif_meta::{read_exif_metadata, read_exif_tiff_bytes};
use crate::icc::{convert_rgba_to_srgb, is_srgb_profile};
use crate::lanczos_resize;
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
    Webp,
    Tiff,
    Heic,
}

impl ImageFormat {
    pub fn as_str(&self) -> &'static str {
        match self {
            ImageFormat::Jpeg => "JPEG",
            ImageFormat::Png => "PNG",
            ImageFormat::Webp => "WEBP",
            ImageFormat::Tiff => "TIFF",
            ImageFormat::Heic => "HEIC",
        }
    }
    pub fn extension(&self) -> &'static str {
        match self {
            ImageFormat::Jpeg => "jpg",
            ImageFormat::Png => "png",
            ImageFormat::Webp => "webp",
            ImageFormat::Tiff => "tif",
            ImageFormat::Heic => "heic",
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_bit_depth: Option<u8>,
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
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok(ImageFormat::Webp);
    }
    if bytes.len() >= 4 && (bytes[..4] == [b'I', b'I', 42, 0] || bytes[..4] == [b'M', b'M', 0, 42])
    {
        return Ok(ImageFormat::Tiff);
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if matches!(
            brand,
            b"heic" | b"heix" | b"hevc" | b"hevx" | b"mif1" | b"msf1"
        ) {
            return Ok(ImageFormat::Heic);
        }
    }
    let ext = path
        .and_then(|p| p.extension())
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let ext_label = if ext.is_empty() {
        "未知".to_string()
    } else {
        ext.clone()
    };
    let hint = match ext.as_str() {
        "heic" | "heif" => {
            return Err(MediaError::UnsupportedFormat(
                crate::heic::heif_extension_guidance("文件头无效或不是完整的 HEIC 容器"),
            ));
        }
        "avif" | "raw" | "cr2" | "cr3" | "nef" | "arw" | "dng" | "raf" | "orf" | "rw2" | "gif"
        | "bmp" => {
            format!("{ext_label} 暂不支持（支持 JPG / PNG / WebP / TIFF）")
        }
        "jpg" | "jpeg" | "png" | "webp" | "tif" | "tiff" => {
            format!(".{ext_label} 文件头无效或已损坏，无法作为图片解码")
        }
        _ => format!("无法识别的格式（.{ext_label}）"),
    };
    Err(MediaError::UnsupportedFormat(hint))
}

/// Decode a JPEG or PNG from memory. Does not touch the filesystem.
pub fn decode_bytes(bytes: &[u8]) -> Result<DecodedBytes, MediaError> {
    decode_bytes_inner(bytes, None)
}

fn decode_bytes_inner(bytes: &[u8], path: Option<&Path>) -> Result<DecodedBytes, MediaError> {
    let format = sniff_format(bytes, path)?;
    let (metadata, orientation) = match format {
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::Tiff | ImageFormat::Heic => {
            read_exif_metadata(bytes)
        }
        ImageFormat::Webp => {
            let (meta, orientation, _) = read_webp_metadata(bytes);
            (meta, orientation)
        }
    };

    let (mut pixels, mut width, mut height, icc, has_alpha, mut warnings) = match format {
        ImageFormat::Jpeg => decode_jpeg(bytes)?,
        ImageFormat::Png => decode_png(bytes)?,
        ImageFormat::Webp | ImageFormat::Tiff => decode_with_image_crate(bytes, format)?,
        ImageFormat::Heic => crate::heic::decode_heic_wic(path)?,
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
    let has_alpha = has_alpha && pixels.chunks_exact(4).any(|px| px[3] < 255);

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
    let meta =
        std::fs::metadata(path).map_err(|e| MediaError::Io(format!("{}：{e}", path.display())))?;
    let bytes =
        std::fs::read(path).map_err(|e| MediaError::Io(format!("{}：{e}", path.display())))?;
    let mut decoded = decode_bytes_with_hint(&bytes, Some(path))?;
    let png_bit_depth =
        if decoded.format == ImageFormat::Png && bytes.len() > 24 && &bytes[12..16] == b"IHDR" {
            Some(bytes[24])
        } else {
            None
        };
    if png_bit_depth == Some(16) {
        let w = "16-bit 源图当前按 8-bit 处理（导出可能有细微色带）".to_string();
        if !decoded.warnings.contains(&w) {
            decoded.warnings.push(w);
        }
    }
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
        thumbnail_path: None,
        source_bit_depth: if matches!(decoded.format, ImageFormat::Jpeg) {
            Some(8)
        } else {
            png_bit_depth
        },
    };
    Ok(DecodedPhoto {
        info,
        pixels: decoded.pixels,
    })
}

fn decode_bytes_with_hint(bytes: &[u8], path: Option<&Path>) -> Result<DecodedBytes, MediaError> {
    // Validate format with the path hint first so unsupported extensions get
    // a precise message, then reuse `decode_bytes` for the actual work.
    decode_bytes_inner(bytes, path)
}

fn webp_chunk<'a>(bytes: &'a [u8], fourcc: &[u8; 4]) -> Option<&'a [u8]> {
    if bytes.len() < 12 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return None;
    }
    let mut pos = 12usize;
    while pos + 8 <= bytes.len() {
        let cc = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().ok()?) as usize;
        let start = pos + 8;
        let end = start.checked_add(size)?;
        if end > bytes.len() {
            return None;
        }
        if cc == fourcc {
            return Some(&bytes[start..end]);
        }
        pos = end + (size & 1);
    }
    None
}

fn read_webp_metadata(bytes: &[u8]) -> (margin_domain::PhotoMetadata, u16, bool) {
    if let Some(exif) = webp_chunk(bytes, b"EXIF") {
        let tiff = exif.strip_prefix(b"Exif\0\0").unwrap_or(exif);
        let (meta, orientation) = read_exif_tiff_bytes(tiff);
        return (meta, orientation, true);
    }
    (margin_domain::PhotoMetadata::default(), 1, false)
}

fn decode_with_image_crate(
    bytes: &[u8],
    format: ImageFormat,
) -> Result<(Vec<u8>, u32, u32, Option<Vec<u8>>, bool, Vec<String>), MediaError> {
    let img_format = match format {
        ImageFormat::Webp => image::ImageFormat::WebP,
        _ => image::ImageFormat::Tiff,
    };
    let dyn_img = image::load_from_memory_with_format(bytes, img_format)
        .map_err(|e| MediaError::Decode(format!("{} 解码失败：{e}", format.as_str())))?;
    let rgba = dyn_img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let icc = if format == ImageFormat::Webp {
        webp_chunk(bytes, b"ICCP").map(|v| v.to_vec())
    } else {
        None
    };
    let mut warnings = Vec::new();
    if format == ImageFormat::Webp && w > 0 && webp_chunk(bytes, b"EXIF").is_some() {
        let (meta, _, _) = read_webp_metadata(bytes);
        if !meta.has_exif {
            warnings.push("WebP 内含 EXIF 数据块，但部分参数未能解析，已按普通照片导入".into());
        }
    }
    Ok((rgba.into_raw(), w, h, icc, true, warnings))
}

fn decode_jpeg(
    bytes: &[u8],
) -> Result<(Vec<u8>, u32, u32, Option<Vec<u8>>, bool, Vec<String>), MediaError> {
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

fn decode_png(
    bytes: &[u8],
) -> Result<(Vec<u8>, u32, u32, Option<Vec<u8>>, bool, Vec<String>), MediaError> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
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
    let warnings = if reader.info().bit_depth == png::BitDepth::Sixteen {
        vec!["16-bit 源图当前按 8-bit 处理，导出可能出现细微色带".into()]
    } else {
        Vec::new()
    };
    Ok((rgba, w, h, icc, has_alpha_channel, warnings))
}

/// Apply EXIF Orientation 1–8 to RGBA8 pixels, returning the rotated buffer
/// and the new dimensions.
pub fn apply_orientation(pixels: &[u8], w: u32, h: u32, orientation: u16) -> (Vec<u8>, u32, u32) {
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

/// Decode a preview proxy without materializing the full 42MP RGBA buffer.
/// JPEGs with long edge >= ~3.5x target use libjpeg-compatible 1/4 scaled IDCT
/// (`JpegScale::Quarter`) or 1/2 scaled IDCT via zune-jpeg, then orientation,
/// Lanczos3 to `max_edge` and ICC→sRGB. Non-JPEG formats fall back to decode_file.
/// Returns `(PhotoInfo with original logical dims, proxy_rgba, proxy_w, proxy_h)`.
pub fn decode_jpeg_proxy(
    path: impl AsRef<Path>,
    max_edge: u32,
) -> Result<(PhotoInfo, Vec<u8>, u32, u32), MediaError> {
    let path = path.as_ref();
    let meta =
        std::fs::metadata(path).map_err(|e| MediaError::Io(format!("{}：{e}", path.display())))?;
    let bytes =
        std::fs::read(path).map_err(|e| MediaError::Io(format!("{}：{e}", path.display())))?;
    let is_jpeg = bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF;
    if !is_jpeg {
        let full = decode_file(path)?;
        let (w, h) = (full.info.width, full.info.height);
        let long = w.max(h);
        let (pw, ph, proxy) = if long > max_edge {
            let s = max_edge as f64 / long as f64;
            let pw = ((w as f64 * s).round() as u32).max(1);
            let ph = ((h as f64 * s).round() as u32).max(1);
            (pw, ph, lanczos_resize(&full.pixels, w, h, pw, ph)?)
        } else {
            (w, h, full.pixels)
        };
        return Ok((full.info, proxy, pw, ph));
    }

    use zune_jpeg::zune_core::bytestream::ZCursor;
    use zune_jpeg::zune_core::options::{DecoderOptions, JpegScale};
    use zune_jpeg::JpegDecoder;

    let (orig_w, orig_h) = {
        let mut hdr = JpegDecoder::new(ZCursor::new(&bytes));
        hdr.decode_headers()
            .map_err(|e| MediaError::Decode(format!("JPEG 头解析失败：{e}")))?;
        hdr.output_dimensions()
            .map(|(w, h)| (w as u32, h as u32))
            .ok_or_else(|| MediaError::Decode("JPEG 尺寸信息缺失".into()))?
    };
    let orig_long = orig_w.max(orig_h);
    let scale_opt = if orig_long as f64 >= max_edge as f64 * 3.5
        && (orig_w / 4).max(orig_h / 4) as f64 >= max_edge as f64 * 0.85
    {
        Some(JpegScale::Quarter)
    } else if orig_long as f64 >= max_edge as f64 * 1.6 {
        Some(JpegScale::Half)
    } else {
        None
    };

    let mut decoder = match scale_opt {
        Some(sc) => JpegDecoder::new_with_options(
            ZCursor::new(&bytes),
            DecoderOptions::default().jpeg_set_scale(sc),
        ),
        None => JpegDecoder::new(ZCursor::new(&bytes)),
    };
    decoder
        .decode_headers()
        .map_err(|e| MediaError::Decode(format!("JPEG 头解析失败：{e}")))?;
    let (dw, dh) = decoder
        .output_dimensions()
        .ok_or_else(|| MediaError::Decode("JPEG 缩放尺寸缺失".into()))?;
    let color_space = decoder.output_colorspace();
    let raw = decoder
        .decode()
        .map_err(|e| MediaError::Decode(format!("JPEG 解码失败：{e}")))?;
    let pixel_count = dw * dh;
    let channels = raw.len() / pixel_count.max(1);
    let mut scaled_rgba = Vec::with_capacity(pixel_count * 4);
    match (channels, color_space) {
        (1, _) => {
            for &g in raw.iter().take(pixel_count) {
                scaled_rgba.extend_from_slice(&[g, g, g, 255]);
            }
        }
        (3, _) => {
            for px in raw.chunks_exact(3).take(pixel_count) {
                scaled_rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
        }
        (4, _) => {
            scaled_rgba.extend_from_slice(&raw[..pixel_count * 4]);
        }
        _ => {
            return Err(MediaError::Decode(format!(
                "不支持的 JPEG 通道数：{channels}"
            )))
        }
    }

    let (metadata, orientation) = read_exif_metadata(&bytes);
    if orientation != 1 {
        let (rot, rw, rh) = apply_orientation(&scaled_rgba, dw as u32, dh as u32, orientation);
        scaled_rgba = rot;
        let (fw, fh) = if orientation >= 5 {
            (orig_h, orig_w)
        } else {
            (orig_w, orig_h)
        };
        return finish_proxy(
            path,
            &meta,
            bytes,
            scaled_rgba,
            rw,
            rh,
            fw,
            fh,
            metadata,
            max_edge,
        );
    }
    let (fw, fh) = (orig_w, orig_h);
    finish_proxy(
        path,
        &meta,
        bytes,
        scaled_rgba,
        dw as u32,
        dh as u32,
        fw,
        fh,
        metadata,
        max_edge,
    )
}

#[allow(clippy::too_many_arguments)]
fn finish_proxy(
    path: &Path,
    meta: &std::fs::Metadata,
    raw_bytes: Vec<u8>,
    mut pixels: Vec<u8>,
    sw: u32,
    sh: u32,
    full_w: u32,
    full_h: u32,
    metadata: margin_domain::PhotoMetadata,
    max_edge: u32,
) -> Result<(PhotoInfo, Vec<u8>, u32, u32), MediaError> {
    let long = full_w.max(full_h);
    let (pw, ph) = if long > max_edge {
        let s = max_edge as f64 / long as f64;
        (
            ((full_w as f64 * s).round() as u32).max(1),
            ((full_h as f64 * s).round() as u32).max(1),
        )
    } else {
        (full_w, full_h)
    };
    if (sw, sh) != (pw, ph) {
        pixels = lanczos_resize(&pixels, sw, sh, pw, ph)?;
    }
    let mut warnings = Vec::new();
    let mut icc_converted = false;
    if let Some(icc) = crate::icc::extract_jpeg_icc(&raw_bytes) {
        if !icc.is_empty() {
            let looked_srgb = crate::icc::is_srgb_profile(&icc);
            icc_converted = crate::icc::convert_rgba_to_srgb(&mut pixels, &icc);
            if !looked_srgb && !icc_converted {
                warnings.push("内嵌色彩配置无法解析，已按 sRGB 处理".into());
            }
        }
    }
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
        width: full_w,
        height: full_h,
        metadata,
        format: ImageFormat::Jpeg,
        file_size: meta.len(),
        modified_ms,
        icc_converted,
        has_alpha: false,
        warnings,
        thumbnail_path: None,
        source_bit_depth: Some(8),
    };
    Ok((info, pixels, pw, ph))
}

#[cfg(test)]
mod proxy_tests {
    use super::*;
    use crate::encode_jpeg_rgb;

    #[test]
    fn jpeg_downscale_proxy_preserves_logical_dimensions_and_pixels() {
        // 4800x3600 gradient with distinct colors (requires Half scale path).
        let (w, h) = (4800u32, 3600u32);
        let mut rgb = Vec::with_capacity((w * h * 3) as usize);
        for y in 0..h {
            for x in 0..w {
                rgb.extend_from_slice(&[(x / 20) as u8, (y / 16) as u8, 140u8]);
            }
        }
        let jpg = encode_jpeg_rgb(&rgb, w, h, 92).unwrap();
        let dir = std::env::temp_dir().join(format!("margins-proxy-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("grad.jpg");
        std::fs::write(&p, &jpg).unwrap();

        let (info, proxy, pw, ph) = decode_jpeg_proxy(&p, 1200).unwrap();
        assert_eq!((info.width, info.height), (w, h));
        assert_eq!(pw.max(ph), 1200);
        let full = decode_file(&p).unwrap();
        // Compare average RGB difference to full-res decode mean (must be tiny).
        let mean = |buf: &[u8]| -> (f64, f64, f64) {
            let n = (buf.len() / 4) as f64;
            let mut s = [0f64; 3];
            for px in buf.chunks_exact(4) {
                s[0] += px[0] as f64;
                s[1] += px[1] as f64;
                s[2] += px[2] as f64;
            }
            (s[0] / n, s[1] / n, s[2] / n)
        };
        let m_proxy = mean(&proxy);
        let m_full = mean(&full.pixels);
        for c in 0..3 {
            assert!(
                ((m_proxy.0 as f64 - m_full.0 as f64).abs()).abs() < 1.5,
                "channel {c} means {m_proxy:?} vs {m_full:?}"
            );
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
