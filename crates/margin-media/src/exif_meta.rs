//! EXIF field extraction with `kamadak-exif`.

use exif::{In, Reader, Tag, Value};
use margin_domain::PhotoMetadata;

fn ascii_to_string(field: &exif::Field) -> Option<String> {
    match &field.value {
        Value::Ascii(parts) => {
            let text = parts
                .first()
                .map(|b| String::from_utf8_lossy(b).to_string())
                .unwrap_or_default();
            let cleaned = text
                .trim_matches(|c: char| c == '\0' || c.is_whitespace())
                .to_string();
            if cleaned.is_empty() {
                None
            } else {
                Some(cleaned)
            }
        }
        _ => None,
    }
}

fn value_to_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Rational(items) => {
            items
                .first()
                .and_then(|r| if r.denom == 0 { None } else { Some(r.to_f64()) })
        }
        Value::SRational(items) => {
            items
                .first()
                .and_then(|r| if r.denom == 0 { None } else { Some(r.to_f64()) })
        }
        Value::Byte(items) => items.first().map(|v| *v as f64),
        Value::Short(items) => items.first().map(|v| *v as f64),
        Value::Long(items) => items.first().map(|v| *v as f64),
        Value::SShort(items) => items.first().map(|v| *v as f64),
        Value::SLong(items) => items.first().map(|v| *v as f64),
        Value::Float(items) => items.first().map(|v| *v as f64),
        Value::Double(items) => items.first().copied(),
        _ => None,
    }
}

fn value_to_u16(v: &Value) -> Option<u16> {
    match v {
        Value::Byte(items) => items.first().map(|v| *v as u16),
        Value::Short(items) => items.first().copied(),
        Value::Long(items) => items.first().map(|v| *v as u16),
        _ => None,
    }
}

/// Read EXIF metadata and orientation. Returns `(metadata, orientation)`.
/// Unreadable or missing EXIF is not an error: orientation defaults to 1 and
/// metadata fields remain `None`.
pub fn read_exif_metadata(bytes: &[u8]) -> (PhotoMetadata, u16) {
    let mut cursor = std::io::Cursor::new(bytes);
    match Reader::new().read_from_container(&mut cursor) {
        Ok(exif) => extract_exif_metadata(&exif),
        Err(_) => (PhotoMetadata::default(), 1),
    }
}

pub fn read_exif_tiff_bytes(bytes: &[u8]) -> (PhotoMetadata, u16) {
    match Reader::new().read_raw(bytes.to_vec()) {
        Ok(exif) => extract_exif_metadata(&exif),
        Err(_) => (PhotoMetadata::default(), 1),
    }
}

fn extract_exif_metadata(exif: &exif::Exif) -> (PhotoMetadata, u16) {
    let mut meta = PhotoMetadata::default();
    let mut orientation = 1u16;

    if let Some(field) = exif.get_field(Tag::Orientation, In::PRIMARY) {
        if let Some(o) = value_to_u16(&field.value) {
            if (1..=8).contains(&o) {
                orientation = o;
            }
        }
    }
    meta.make = exif
        .get_field(Tag::Make, In::PRIMARY)
        .and_then(ascii_to_string);
    meta.model = exif
        .get_field(Tag::Model, In::PRIMARY)
        .and_then(ascii_to_string);
    meta.lens = exif
        .get_field(Tag::LensModel, In::PRIMARY)
        .and_then(ascii_to_string);
    meta.focal_length = exif
        .get_field(Tag::FocalLength, In::PRIMARY)
        .and_then(|f| value_to_f64(&f.value))
        .filter(|v| *v > 0.0);
    meta.f_number = exif
        .get_field(Tag::FNumber, In::PRIMARY)
        .and_then(|f| value_to_f64(&f.value))
        .filter(|v| *v > 0.0);
    meta.exposure_time = exif
        .get_field(Tag::ExposureTime, In::PRIMARY)
        .and_then(|f| value_to_f64(&f.value))
        .filter(|v| *v > 0.0);
    meta.iso = exif
        .get_field(Tag::PhotographicSensitivity, In::PRIMARY)
        .and_then(|f| value_to_f64(&f.value))
        .filter(|v| *v >= 1.0)
        .map(|v| v.round() as u32);
    meta.date_time_original = exif
        .get_field(Tag::DateTimeOriginal, In::PRIMARY)
        .and_then(ascii_to_string)
        .or_else(|| {
            exif.get_field(Tag::DateTimeOriginal, In::PRIMARY)
                .and_then(ascii_to_string)
        });
    meta.copyright = exif
        .get_field(Tag::Copyright, In::PRIMARY)
        .and_then(ascii_to_string);
    meta.has_exif = meta.make.is_some()
        || meta.model.is_some()
        || meta.lens.is_some()
        || meta.focal_length.is_some()
        || meta.f_number.is_some()
        || meta.exposure_time.is_some()
        || meta.iso.is_some()
        || meta.date_time_original.is_some();
    (meta, orientation)
}
