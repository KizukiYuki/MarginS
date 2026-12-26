//! Placeholder variables for caption text.

use crate::camera::camera_display;
use crate::lens::lens_display;
use crate::metadata::PhotoMetadata;
use crate::template::MissingPolicy;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

pub const SUPPORTED_VARIABLES: [&str; 15] = [
    "camera",
    "make",
    "model",
    "lens",
    "lensRaw",
    "focal",
    "aperture",
    "shutter",
    "iso",
    "date",
    "dateDot",
    "dateCompact",
    "year",
    "time",
    "author",
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedText {
    pub text: String,
    /// Variables whose value was unavailable for this photo.
    pub missing: Vec<String>,
    /// Placeholders that are not part of the known variable set (left literal).
    pub unknown: Vec<String>,
    /// True when the resolved text had to use the preview placeholder (—).
    pub used_placeholder: bool,
}

/// Format focal length, e.g. `163` → `163mm`, `28.5` → `28.5mm`.
pub fn format_focal(mm: f64) -> String {
    if (mm - mm.round()).abs() < 0.05 {
        format!("{}mm", mm.round() as i64)
    } else {
        format!("{}mm", trim_float(mm, 1))
    }
}

/// Format aperture, e.g. `5.6` → `f/5.6`, `2.0` → `f/2`.
pub fn format_aperture(f: f64) -> String {
    format!("f/{}", trim_float(f, 1))
}

/// Format exposure time. Values below one second are shown as an approximate
/// reduced fraction: `0.0025` → `1/400s`, `2.0` → `2s`.
pub fn format_shutter(seconds: f64) -> String {
    if !seconds.is_finite() || seconds <= 0.0 {
        return String::new();
    }
    if seconds >= 1.0 {
        return format!("{}s", trim_float(seconds, 2));
    }
    let inv = 1.0 / seconds;
    let rounded = inv.round();
    if rounded >= 1.0 && ((inv - rounded).abs() / inv) < 0.015 {
        return format!("1/{}s", rounded as i64);
    }
    // Approximate with a reduced rational where the denominator stays modest.
    let (num, den) = approximate_fraction(seconds, 8000);
    if num <= 0 || den <= 0 {
        return format!("{}s", trim_float(seconds, 2));
    }
    format!("{num}/{den}s")
}

/// Continued-fraction approximation of a positive number with a bounded
/// denominator. The result is always reduced.
fn approximate_fraction(value: f64, max_den: i64) -> (i64, i64) {
    let mut x = value;
    let (mut h0, mut h1) = (0i64, 1i64);
    let (mut k0, mut k1) = (1i64, 0i64);
    for _ in 0..32 {
        let a = x.floor();
        if !a.is_finite() || a < 0.0 || a > 1.0e9 {
            break;
        }
        let ai = a as i64;
        let h2 = ai.saturating_mul(h1).saturating_add(h0);
        let k2 = ai.saturating_mul(k1).saturating_add(k0);
        if k2 <= 0 || k2 > max_den || h2 > 1_000_000 {
            break;
        }
        h0 = h1;
        h1 = h2;
        k0 = k1;
        k1 = k2;
        let frac = x - a;
        if frac.abs() < 1e-12 {
            break;
        }
        x = 1.0 / frac;
    }
    if k1 <= 0 {
        return (0, 1);
    }
    (h1, k1)
}

fn trim_float(v: f64, decimals: usize) -> String {
    let s = format!("{v:.decimals$}");
    if s.contains('.') {
        let s = s.trim_end_matches('0').trim_end_matches('.');
        s.to_string()
    } else {
        s
    }
}

fn parse_exif_date(raw: &str) -> Option<(String, String, String, Option<String>)> {
    let bytes = raw.trim().as_bytes();
    if bytes.len() < 10 {
        return None;
    }
    let (y, mo, d) = (&bytes[0..4], &bytes[5..7], &bytes[8..10]);
    if !y.iter().all(|b| b.is_ascii_digit())
        || !mo.iter().all(|b| b.is_ascii_digit())
        || !d.iter().all(|b| b.is_ascii_digit())
        || !(bytes[4] == b':' || bytes[4] == b'-')
        || !(bytes[7] == b':' || bytes[7] == b'-')
    {
        return None;
    }
    let y_str = String::from_utf8_lossy(y).to_string();
    let mo_str = String::from_utf8_lossy(mo).to_string();
    let d_str = String::from_utf8_lossy(d).to_string();
    let time = if bytes.len() >= 16 && (bytes[10] == b' ' || bytes[10] == b'T') {
        let hh = &bytes[11..13];
        let mm = &bytes[14..16];
        if hh.iter().all(|b| b.is_ascii_digit())
            && mm.iter().all(|b| b.is_ascii_digit())
            && bytes[13] == b':'
        {
            Some(format!(
                "{}:{}",
                String::from_utf8_lossy(hh),
                String::from_utf8_lossy(mm)
            ))
        } else {
            None
        }
    } else {
        None
    };
    Some((y_str, mo_str, d_str, time))
}

/// Format EXIF date `YYYY:MM:DD HH:MM:SS` as `YYYY.MM.DD`.
pub fn format_date(raw: &str) -> Option<String> {
    parse_exif_date(raw).map(|(y, m, d, _)| format!("{y}.{m}.{d}"))
}

/// Resolve a single variable name to its display value. `None` means the field
/// is missing for this photo/author.
pub fn variable_value(name: &str, meta: &PhotoMetadata, author: &str) -> Option<String> {
    match name {
        "camera" => camera_display(meta),
        "make" => meta
            .make
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        "model" => meta
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        "lens" => lens_display(meta),
        "lensRaw" => meta
            .lens
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        "focal" => meta.focal_length.filter(|v| *v > 0.0).map(format_focal),
        "aperture" => meta.f_number.filter(|v| *v > 0.0).map(format_aperture),
        "shutter" => meta
            .exposure_time
            .filter(|v| *v > 0.0)
            .map(format_shutter)
            .filter(|s| !s.is_empty()),
        "iso" => meta.iso.filter(|v| *v > 0).map(|v| format!("ISO {v}")),
        "date" | "dateDot" => meta.date_time_original.as_deref().and_then(format_date),
        "dateCompact" => meta
            .date_time_original
            .as_deref()
            .and_then(|s| parse_exif_date(s).map(|(y, m, d, _)| format!("{y}{m}{d}"))),
        "year" => meta
            .date_time_original
            .as_deref()
            .and_then(|s| parse_exif_date(s).map(|(y, _, _, _)| y)),
        "time" => meta
            .date_time_original
            .as_deref()
            .and_then(|s| parse_exif_date(s).and_then(|(_, _, _, t)| t)),
        "author" => {
            let a = author.trim();
            if a.is_empty() {
                None
            } else {
                Some(a.to_string())
            }
        }
        _ => None,
    }
}

/// Resolve placeholders in `template`. `preview` selects the missing-value
/// preview policy (`—`) versus export policy (`blank`) from `policy`.
pub fn resolve_text(
    template: &str,
    meta: &PhotoMetadata,
    author: &str,
    preview: bool,
    policy: &MissingPolicy,
) -> ResolvedText {
    let mut out = String::with_capacity(template.len() + 16);
    let mut missing = Vec::new();
    let mut unknown = Vec::new();
    let mut used_placeholder = false;
    let chars: Vec<char> = template.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c == '{' {
            if i + 1 < chars.len() && chars[i + 1] == '{' {
                out.push('{');
                i += 2;
                continue;
            }
            if let Some(rel_end) = chars[i + 1..].iter().position(|&ch| ch == '}') {
                let end = i + 1 + rel_end;
                let name: String = chars[i + 1..end].iter().collect();
                let trimmed = name.trim();
                if !trimmed.is_empty()
                    && trimmed
                        .chars()
                        .all(|ch| ch.is_ascii_alphabetic() || ch == '_')
                {
                    if SUPPORTED_VARIABLES.contains(&trimmed) {
                        match variable_value(trimmed, meta, author) {
                            Some(v) => out.push_str(&v),
                            None => {
                                if !missing.iter().any(|m| m == trimmed) {
                                    missing.push(trimmed.to_string());
                                }
                                if preview {
                                    let placeholder =
                                        if policy.preview == "blank" { "" } else { "—" };
                                    if !placeholder.is_empty() {
                                        used_placeholder = true;
                                    }
                                    out.push_str(placeholder);
                                } else if policy.export == "dash" {
                                    used_placeholder = true;
                                    out.push('—');
                                }
                            }
                        }
                    } else {
                        if !unknown.iter().any(|m| m == &name) {
                            unknown.push(name.clone());
                        }
                        out.push('{');
                        out.extend(chars[i + 1..=end].iter());
                    }
                    i = end + 1;
                    continue;
                }
            }
            out.push('{');
            i += 1;
            continue;
        }
        if c == '}' && i + 1 < chars.len() && chars[i + 1] == '}' {
            out.push('}');
            i += 2;
            continue;
        }
        out.push(c);
        i += 1;
    }
    ResolvedText {
        text: out,
        missing,
        unknown,
        used_placeholder,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_exif_meta() -> PhotoMetadata {
        PhotoMetadata {
            make: Some("SONY".into()),
            model: Some("ILCE-7RM3".into()),
            lens: Some("E 28-200mm F2.8-5.6 A071".into()),
            focal_length: Some(163.0),
            f_number: Some(5.6),
            exposure_time: Some(0.0025),
            iso: Some(400),
            date_time_original: Some("2026:12:23 16:40:12".into()),
            ..Default::default()
        }
    }

    #[test]
    fn reference_caption_formats_cleanly() {
        let r = resolve_text(
            "{camera}    ×    {author}",
            &sample_exif_meta(),
            "©Kizuki",
            true,
            &MissingPolicy::default(),
        );
        assert_eq!(r.text, "Sony a7RIII    ×    ©Kizuki");
        assert!(r.missing.is_empty());
    }

    #[test]
    fn formats_all_exif_variables() {
        let meta = sample_exif_meta();
        let r = resolve_text(
            "{make}|{model}|{lens}|{focal}|{aperture}|{shutter}|{iso}|{date}",
            &meta,
            "",
            true,
            &MissingPolicy::default(),
        );
        assert_eq!(
            r.text,
            "SONY|ILCE-7RM3|E 28-200mm F2.8-5.6 A071|163mm|f/5.6|1/400s|ISO 400|2026.12.23"
        );
    }

    #[test]
    fn shutter_edges() {
        assert_eq!(format_shutter(2.0), "2s");
        assert_eq!(format_shutter(0.5), "1/2s");
        assert_eq!(format_shutter(0.0025), "1/400s");
        assert_eq!(format_shutter(1.0 / 3.0), "1/3s");
    }

    #[test]
    fn missing_values_preview_vs_export() {
        let meta = PhotoMetadata::default();
        let policy = MissingPolicy::default();
        let p = resolve_text("{camera} × {author}", &meta, "", true, &policy);
        assert_eq!(p.text, "— × —");
        assert_eq!(p.missing, vec!["camera", "author"]);
        let e = resolve_text("{camera} × {author}", &meta, "", false, &policy);
        assert_eq!(e.text, " × ");
        assert_eq!(e.missing, vec!["camera", "author"]);
        assert_eq!(e.unknown.len(), 0);
    }

    #[test]
    fn escaped_braces_and_unknown_vars() {
        let r = resolve_text(
            "{{literal}} {nope} {author}",
            &PhotoMetadata::default(),
            "Kizuki",
            true,
            &MissingPolicy::default(),
        );
        assert_eq!(r.text, "{literal} {nope} Kizuki");
        assert_eq!(r.unknown, vec!["nope"]);
    }
}

#[cfg(test)]
mod d7_variable_tests {
    use super::*;

    #[test]
    fn date_formats_lens_raw_and_unicode_never_panic() {
        let meta = PhotoMetadata {
            lens: Some("MEKE FE 35mm F1.8 STM PRO".into()),
            date_time_original: Some("2026:12:25 09:05:30".into()),
            ..Default::default()
        };
        let pol = MissingPolicy::default();
        assert_eq!(
            variable_value("lens", &meta, "").as_deref(),
            Some("Meike 35mm F1.8")
        );
        assert_eq!(
            variable_value("lensRaw", &meta, "").as_deref(),
            Some("MEKE FE 35mm F1.8 STM PRO")
        );
        assert_eq!(
            variable_value("date", &meta, "").as_deref(),
            Some("2026.12.25")
        );
        assert_eq!(
            variable_value("dateDot", &meta, "").as_deref(),
            Some("2026.12.25")
        );
        assert_eq!(
            variable_value("dateCompact", &meta, "").as_deref(),
            Some("20261225")
        );
        assert_eq!(variable_value("year", &meta, "").as_deref(), Some("2026"));
        assert_eq!(variable_value("time", &meta, "").as_deref(), Some("09:05"));
        let r = resolve_text(
            "{lens} / {lensRaw} / {dateCompact} {time}",
            &meta,
            "",
            true,
            &pol,
        );
        assert_eq!(
            r.text,
            "Meike 35mm F1.8 / MEKE FE 35mm F1.8 STM PRO / 20261225 09:05"
        );
        assert!(r.unknown.is_empty());

        let mut override_meta = meta.clone();
        override_meta.lens_override = Some("我的挂机头".into());
        assert_eq!(
            variable_value("lens", &override_meta, "").as_deref(),
            Some("我的挂机头")
        );
        assert_eq!(
            variable_value("lensRaw", &override_meta, "").as_deref(),
            Some("MEKE FE 35mm F1.8 STM PRO")
        );

        let bad = PhotoMetadata {
            date_time_original: Some("２０２６年十二月".into()),
            ..Default::default()
        };
        assert!(variable_value("dateCompact", &bad, "").is_none());
        assert!(variable_value("date", &bad, "").is_none());
        let policy = MissingPolicy::default();
        let _ = resolve_text(
            "{date} {dateCompact} {year} {time} {lens}",
            &bad,
            "",
            true,
            &policy,
        );
    }
}
