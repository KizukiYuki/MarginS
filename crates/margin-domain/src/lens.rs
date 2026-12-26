//! Lens name simplification dictionary and structured fallback.
//!
//! `{lens}` uses the user lens override (if set), then dictionary entries, then
//! a conservative brand+focal+aperture normalizer for well-known brands.
//! Unrecognized strings are returned verbatim; `{lensRaw}` always returns the
//! untouched EXIF string.

use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Debug, Deserialize)]
struct LensEntry {
    raw: String,
    display: String,
}

static DICTIONARY: OnceLock<Vec<LensEntry>> = OnceLock::new();

fn dictionary() -> &'static Vec<LensEntry> {
    DICTIONARY.get_or_init(|| {
        serde_json::from_str(include_str!("lens_dictionary.json"))
            .expect("built-in lens dictionary must be valid JSON")
    })
}

fn norm_key(s: &str) -> String {
    s.trim_matches(|c: char| c == '\0' || c.is_whitespace())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_uppercase()
}

fn brand_for_prefix(raw: &str) -> Option<&'static str> {
    let up = norm_key(raw);
    const BRANDS: [(&str, &str); 21] = [
        ("SONY", "Sony"),
        ("CANON", "Canon"),
        ("NIKON", "Nikon"),
        ("NIKKOR", "Nikon"),
        ("FUJIFILM", "Fujifilm"),
        ("FUJI ", "Fujifilm"),
        ("PANASONIC", "Panasonic"),
        ("LUMIX", "Panasonic"),
        ("OLYMPUS", "Olympus"),
        ("OM SYSTEM", "OM System"),
        ("OM DIGITAL", "OM System"),
        ("LEICA", "Leica"),
        ("SIGMA", "Sigma"),
        ("TAMRON", "Tamron"),
        ("MEKE", "Meike"),
        ("VILTROX", "Viltrox"),
        ("SAMYANG", "Samyang"),
        ("ROKINON", "Rokinon"),
        ("ZEISS", "Zeiss"),
        ("PENTAX", "Pentax"),
        ("TOKINA", "Tokina"),
    ];
    for (prefix, name) in BRANDS {
        if up.starts_with(prefix) {
            return Some(name);
        }
    }
    None
}

fn find_focal_token(text: &str) -> Option<String> {
    // Scan for `<digits>(-<digits>)?mm` allowing spaces around the hyphen.
    let tokens: Vec<&str> = text.split_whitespace().collect();
    for w in &tokens {
        let clean = w
            .trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '/');
        if let Some(pos) = clean.to_ascii_lowercase().find("mm") {
            let head = &clean[..pos];
            if !head.is_empty()
                && head
                    .chars()
                    .all(|c| c.is_ascii_digit() || c == '.' || c == '-')
                && head.chars().any(|c| c.is_ascii_digit())
            {
                return Some(format!("{}mm", head));
            }
        }
    }
    // Handle compact strings like `XF35mmF1.4` (no space before mm/F).
    let lower = text.to_ascii_lowercase();
    let mm_pos = lower.find("mm")?;
    let mut start = mm_pos;
    let bytes = lower.as_bytes();
    while start > 0 {
        let b = bytes[start - 1];
        if b.is_ascii_digit() || b == b'.' || b == b'-' {
            start -= 1;
        } else {
            break;
        }
    }
    if start < mm_pos {
        Some(format!("{}mm", &text[start..mm_pos]))
    } else {
        None
    }
}

fn find_aperture_token(text: &str) -> Option<String> {
    let upper = text.to_ascii_uppercase();
    let bytes = upper.as_bytes();
    let mut i = 0usize;
    while i + 1 < bytes.len() {
        let is_f = bytes[i] == b'F';
        let next = bytes[i + 1];
        let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphabetic();
        if is_f
            && prev_ok
            && (next.is_ascii_digit()
                || (next == b'/' && i + 2 < bytes.len() && bytes[i + 2].is_ascii_digit()))
        {
            let mut end = if next == b'/' { i + 2 } else { i + 1 };
            while end < bytes.len()
                && (bytes[end].is_ascii_digit()
                    || bytes[end] == b'.'
                    || bytes[end] == b'-'
                    || bytes[end] == b'/')
            {
                end += 1;
            }
            let raw = &upper[i..end];
            let cleaned = raw
                .trim_start_matches("F/")
                .trim_start_matches('F')
                .to_string();
            if cleaned.chars().any(|c| c.is_ascii_digit()) {
                return Some(format!("F{cleaned}"));
            }
        }
        i += 1;
    }
    None
}

pub fn simplify_lens(raw: &str) -> String {
    let trimmed = raw
        .trim_matches(|c: char| c == '\0' || c.is_whitespace())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if trimmed.is_empty() {
        return String::new();
    }
    let key = norm_key(&trimmed);
    for entry in dictionary() {
        if norm_key(&entry.raw) == key {
            return entry.display.clone();
        }
    }
    let Some(brand) = brand_for_prefix(&trimmed) else {
        // Preserve unbranded or unknown labels (e.g. `E 28-200mm F2.8-5.6 A071`) verbatim.
        return trimmed;
    };
    // Olympus M.ZUIKO 45mm 1:1.8 notation -> convert `1:1.8` to F1.8.
    let normalized_aperture_text = trimmed.replace("1:", "F");
    let focal = find_focal_token(&normalized_aperture_text);
    let aperture = find_aperture_token(&normalized_aperture_text);
    if let (Some(focal), Some(aperture)) = (focal, aperture) {
        let upper = trimmed.to_ascii_uppercase();
        let suffix = if upper.contains(" ART") || upper.contains("| ART") {
            if brand == "Sigma" {
                " Art"
            } else {
                ""
            }
        } else if brand == "Sony" && (upper.contains(" GM")) {
            " GM"
        } else if brand == "Sony"
            && upper
                .split_whitespace()
                .any(|w| w == "G" || w.starts_with("G "))
        {
            " G"
        } else {
            ""
        };
        return format!("{brand} {focal} {aperture}{suffix}");
    }
    trimmed
}

pub fn lens_display(meta: &crate::metadata::PhotoMetadata) -> Option<String> {
    if let Some(custom) = meta
        .lens_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(custom.to_string());
    }
    meta.lens
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(simplify_lens)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_dictionary_entries_match_exactly() {
        let entries = dictionary();
        assert!(
            entries.len() >= 80,
            "expected >=80 curated lens dictionary entries"
        );
        for e in entries {
            assert_eq!(
                simplify_lens(&e.raw),
                e.display,
                "dictionary entry {}",
                e.raw
            );
        }
    }

    #[test]
    fn rule_fallback_and_unknown_preservation() {
        assert_eq!(
            simplify_lens("Sigma 85mm F1.4 DG DN | Art 016"),
            "Sigma 85mm F1.4 Art"
        );
        assert_eq!(
            simplify_lens("MEKE FE 50mm F1.8 STM PRO"),
            "Meike 50mm F1.8"
        );
        assert_eq!(simplify_lens("SONY FE 24mm F1.4 GM"), "Sony 24mm F1.4 GM");
        assert_eq!(
            simplify_lens("OLYMPUS M.ZUIKO DIGITAL 45mm 1:1.8"),
            "Olympus 45mm F1.8"
        );
        assert_eq!(
            simplify_lens("E 28-200mm F2.8-5.6 A071"),
            "E 28-200mm F2.8-5.6 A071"
        );
        assert_eq!(
            simplify_lens("未知镜头 ３５ｍｍ 全角"),
            "未知镜头 ３５ｍｍ 全角"
        );
        assert_eq!(simplify_lens(""), "");
    }
}
