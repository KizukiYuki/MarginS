//! Image import pipeline: JPG/PNG decoding, EXIF metadata, Orientation 1–8,
//! ICC → sRGB conversion, thumbnails and high-quality Lanczos3 resampling.

mod decode;
mod exif_meta;
mod exif_write;
pub(crate) mod heic;
mod icc;
mod resize;

pub use decode::{
    apply_orientation, decode_bytes, decode_file, decode_jpeg_proxy, sniff_format, DecodedBytes,
    DecodedPhoto, ImageFormat, PhotoInfo,
};
pub use exif_meta::{read_exif_metadata, read_exif_tiff_bytes};
pub use exif_write::{build_exif_tiff, inject_jpeg_exif, inject_png_exif, inject_webp_exif};
pub use icc::{extract_jpeg_icc, extract_png_icc, is_srgb_profile};
pub use resize::{
    composite_over, encode_jpeg_rgb, encode_png_rgba, lanczos_resize, make_thumbnail_jpeg,
    render_photo_crop_pixels, resize_cover_crop,
};

use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Error)]
pub enum MediaError {
    #[error("无法读取文件：{0}")]
    Io(String),
    #[error("不支持的图片格式：{0}（支持 JPG、PNG、WebP、TIFF 与 HEIC）")]
    UnsupportedFormat(String),
    #[error("图片解码失败：{0}")]
    Decode(String),
    #[error("图片编码失败：{0}")]
    Encode(String),
    #[error("图片尺寸无效：{0}×{1}")]
    InvalidDimensions(u32, u32),
    #[error("图片过大：{0}×{1} 超出可处理范围")]
    TooLarge(u32, u32),
    #[error("内存不足，无法处理该图片")]
    OutOfMemory,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Vec<u8> {
        // 2x2: A red, B green / C blue, D yellow; one transparent pixel for alpha tests
        vec![
            255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255,
        ]
    }

    #[test]
    fn orientation_6_rotates_clockwise() {
        let (out, w, h) = apply_orientation(&sample(), 2, 2, 6);
        assert_eq!((w, h), (2, 2));
        // dest top-left = source bottom-left (blue)
        assert_eq!(&out[0..4], &[0, 0, 255, 255]);
        // dest top-right = source top-left (red)
        assert_eq!(&out[4..8], &[255, 0, 0, 255]);
        // dest bottom-left = source bottom-right (yellow)
        assert_eq!(&out[8..12], &[255, 255, 0, 255]);
        // dest bottom-right = source top-right (green)
        assert_eq!(&out[12..16], &[0, 255, 0, 255]);
    }

    #[test]
    fn orientation_2_flips_horizontally() {
        let (out, w, h) = apply_orientation(&sample(), 2, 2, 2);
        assert_eq!((w, h), (2, 2));
        assert_eq!(&out[0..4], &[0, 255, 0, 255]);
        assert_eq!(&out[4..8], &[255, 0, 0, 255]);
    }

    #[test]
    fn orientation_5_transposes_rectangular() {
        // 3x1: R G B -> transposed 1x3: R G B vertically, dims 1x3
        let src = vec![255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255];
        let (out, w, h) = apply_orientation(&src, 3, 1, 5);
        assert_eq!((w, h), (1, 3));
        assert_eq!(&out[0..4], &[255, 0, 0, 255]);
        assert_eq!(&out[4..8], &[0, 255, 0, 255]);
        assert_eq!(&out[8..12], &[0, 0, 255, 255]);
    }

    #[test]
    fn png_roundtrip_preserves_alpha_and_dimensions() {
        let mut src = sample();
        src[3] = 128; // semi-transparent red
        let png = encode_png_rgba(&src, 2, 2).unwrap();
        let decoded = decode_bytes(&png).unwrap();
        assert_eq!((decoded.width, decoded.height), (2, 2));
        assert_eq!(decoded.format, ImageFormat::Png);
        assert!(decoded.has_alpha);
        assert_eq!(&decoded.pixels[0..4], &[255, 0, 0, 128]);
    }

    #[test]
    fn jpeg_roundtrip_is_opaque() {
        let png = encode_png_rgba(&sample(), 2, 2).unwrap();
        let decoded = decode_bytes(&png).unwrap();
        let rgb = composite_over(&decoded.pixels, [32, 32, 32]);
        let jpg = encode_jpeg_rgb(&rgb, 2, 2, 95).unwrap();
        let out = decode_bytes(&jpg).unwrap();
        assert_eq!((out.width, out.height), (2, 2));
        assert_eq!(out.format, ImageFormat::Jpeg);
        assert!(!out.has_alpha);
    }

    #[test]
    fn webp_lossless_roundtrip_decodes() {
        use image::ImageEncoder;
        let rgba = image::RgbaImage::from_raw(
            4,
            3,
            vec![
                255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 200, 150, 100, 255,
            ]
            .into_iter()
            .cycle()
            .take(4 * 3 * 4)
            .collect(),
        )
        .unwrap();
        let mut buf = std::io::Cursor::new(Vec::new());
        image::codecs::webp::WebPEncoder::new_lossless(&mut buf)
            .write_image(rgba.as_raw(), 4, 3, image::ExtendedColorType::Rgba8)
            .unwrap();
        let decoded = decode_bytes(buf.get_ref()).unwrap();
        assert_eq!((decoded.width, decoded.height), (4, 3));
        assert_eq!(decoded.format, ImageFormat::Webp);
        assert_eq!(decoded.pixels, rgba.into_raw());
    }

    #[test]
    fn tiff_roundtrip_decodes() {
        let rgba = image::RgbaImage::from_raw(
            3,
            2,
            vec![
                10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 11, 22, 33, 255, 44, 55, 66,
                255, 77, 88, 99, 255,
            ],
        )
        .unwrap();
        let mut buf = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(rgba.clone())
            .write_to(&mut buf, image::ImageFormat::Tiff)
            .unwrap();
        let decoded = decode_bytes(buf.get_ref()).unwrap();
        assert_eq!((decoded.width, decoded.height), (3, 2));
        assert_eq!(decoded.format, ImageFormat::Tiff);
        assert_eq!(decoded.pixels, rgba.into_raw());
    }

    #[test]
    fn rejects_unsupported_extension() {
        let err = sniff_format(b"AVIF", Some(std::path::Path::new("a.avif"))).unwrap_err();
        assert!(matches!(err, MediaError::UnsupportedFormat(_)));
        assert_eq!(
            sniff_format(b"RIFFxxxxWEBP", Some(std::path::Path::new("a.webp"))).unwrap(),
            ImageFormat::Webp
        );
        assert_eq!(
            sniff_format(&[b'I', b'I', 42, 0], None).unwrap(),
            ImageFormat::Tiff
        );
    }
}
