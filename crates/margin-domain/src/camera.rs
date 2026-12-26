//! Camera market-name normalization.
//!
//! EXIF stores engineering model identifiers (`SONY / ILCE-7RM3`) while the
//! reference frame displays the marketing name (`Sony a7RIII`). The built-in
//! dictionary is data-only and can be overridden by the user's per-camera
//! display name stored in the application settings.

use crate::metadata::PhotoMetadata;
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Debug, Deserialize)]
struct Entry {
    make: String,
    model: String,
    display: String,
}

static DICTIONARY: OnceLock<Vec<Entry>> = OnceLock::new();

fn dictionary() -> &'static Vec<Entry> {
    DICTIONARY.get_or_init(|| {
        serde_json::from_str(include_str!("camera_dictionary.json"))
            .expect("built-in camera dictionary must be valid JSON")
    })
}

fn clean_key(s: &str) -> String {
    s.trim_matches(|c: char| c == '\0' || c.is_whitespace())
        .to_ascii_uppercase()
}

fn brand_name(make: &str) -> String {
    let up = clean_key(make);
    let known = [
        ("SONY", "Sony"),
        ("CANON", "Canon"),
        ("NIKON", "Nikon"),
        ("FUJIFILM", "Fujifilm"),
        ("PANASONIC", "Panasonic"),
        ("OLYMPUS", "Olympus"),
        ("OM DIGITAL SOLUTIONS", "OM System"),
        ("LEICA", "Leica"),
        ("HASSELBLAD", "Hasselblad"),
        ("APPLE", "Apple"),
        ("SAMSUNG", "Samsung"),
        ("XIAOMI", "Xiaomi"),
        ("VIVO", "vivo"),
        ("OPPO", "OPPO"),
        ("HUAWEI", "Huawei"),
        ("RICOH IMAGING COMPANY, LTD.", "Ricoh"),
        ("PENTAX", "Pentax"),
        ("DJI", "DJI"),
        ("GOOGLE", "Google"),
        ("ONEPLUS", "OnePlus"),
        ("MEIZU", "MEIZU"),
        ("HONOR", "HONOR"),
        ("REALME", "realme"),
        ("NUBIA", "nubia"),
        ("ZTE", "ZTE"),
        ("MOTOROLA", "Motorola"),
        ("NOTHING", "Nothing"),
    ];
    for (prefix, display) in known {
        if up == prefix || up.starts_with(prefix) {
            return display.to_string();
        }
    }
    // Fallback: title-case each whitespace separated token.
    make.split_whitespace()
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => {
                    let mut out = first.to_uppercase().to_string();
                    out.push_str(&chars.as_str().to_lowercase());
                    out
                }
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn cleanup_model(model: &str) -> String {
    model
        .trim_matches(|c: char| c == '\0' || c.is_whitespace())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Normalize a camera label without user overrides.
pub fn normalize_camera(make: Option<&str>, model: Option<&str>) -> Option<String> {
    let make_clean = make.map(cleanup_model).filter(|s| !s.is_empty());
    let model_clean = model.map(cleanup_model).filter(|s| !s.is_empty());
    if make_clean.is_none() && model_clean.is_none() {
        return None;
    }
    if let (Some(mk), Some(md)) = (&make_clean, &model_clean) {
        let key_make = clean_key(mk);
        let key_model = clean_key(md);
        for entry in dictionary() {
            if clean_key(&entry.make) == key_make && clean_key(&entry.model) == key_model {
                return Some(entry.display.clone());
            }
        }
        // Some cameras already store the marketing name in Model.
        let brand = brand_name(mk);
        let brand_lower = brand.to_lowercase();
        let model_lower = md.to_lowercase();
        if model_lower.starts_with(&brand_lower) {
            return Some(md.clone());
        }
        // Avoid duplicated brand tokens such as "NIKON CORPORATION" + "NIKON D850".
        let first_token = md.split_whitespace().next().unwrap_or("").to_uppercase();
        let make_first = key_make.split_whitespace().next().unwrap_or("").to_string();
        if first_token == make_first || md.to_uppercase().starts_with(&key_make) {
            return Some(format!(
                "{brand} {}",
                md.split_once(' ').map(|x| x.1).unwrap_or(md)
            ));
        }
        return Some(format!("{brand} {md}"));
    }
    model_clean.or(make_clean)
}

/// Camera label shown by `{camera}`: user override, then dictionary, then
/// cleaned Make + Model fallback.
pub fn camera_display(meta: &PhotoMetadata) -> Option<String> {
    if let Some(custom) = meta
        .camera_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(custom.to_string());
    }
    normalize_camera(meta.make.as_deref(), meta.model.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sony_reference_maps_to_market_name() {
        assert_eq!(
            normalize_camera(Some("SONY"), Some("ILCE-7RM3")).as_deref(),
            Some("Sony a7RIII")
        );
    }

    #[test]
    fn fallback_cleans_unknown_camera() {
        assert_eq!(
            normalize_camera(Some("SONY"), Some("ILCE-9999")).as_deref(),
            Some("Sony ILCE-9999")
        );
        assert_eq!(
            normalize_camera(Some("NIKON CORPORATION"), Some("NIKON D850")).as_deref(),
            Some("Nikon D850")
        );
        assert_eq!(
            normalize_camera(None, Some("  X100  ")).as_deref(),
            Some("X100")
        );
        assert_eq!(normalize_camera(None, None), None);
    }

    #[test]
    fn override_wins() {
        let meta = PhotoMetadata {
            make: Some("SONY".into()),
            model: Some("ILCE-7RM3".into()),
            camera_override: Some("我的 A7R3".into()),
            ..Default::default()
        };
        assert_eq!(camera_display(&meta).as_deref(), Some("我的 A7R3"));
    }
}
