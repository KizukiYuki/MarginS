//! Camera brand indicator logos (simplified monochrome wordmarks).
//! Trademarks belong to their owners and are used only to identify camera metadata.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BrandLogoAsset {
    pub key: &'static str,
    pub name: &'static str,
    pub source: &'static str,
    pub png: &'static [u8],
}

macro_rules! brand_assets {
    ($(($key:expr, $name:expr, $file:expr)),+ $(,)?) => {
        pub const BRAND_LOGO_ASSETS: &[BrandLogoAsset] = &[
            $(BrandLogoAsset {
                key: $key,
                name: $name,
                source: concat!("builtin-logo:", $key),
                png: include_bytes!(concat!("../../margin-render/assets/logos/", $file)),
            }),+
        ];
    };
}

brand_assets!(
    ("sony", "Sony", "sony.png"),
    ("canon", "Canon", "canon.png"),
    ("nikon", "Nikon", "nikon.png"),
    ("fujifilm", "Fujifilm", "fujifilm.png"),
    ("leica", "Leica", "leica.png"),
    ("panasonic", "Panasonic", "panasonic.png"),
    ("om-system", "OM System", "om-system.png"),
    ("ricoh", "Ricoh", "ricoh.png"),
    ("hasselblad", "Hasselblad", "hasselblad.png"),
    ("dji", "DJI", "dji.png"),
);

pub fn brand_asset_by_source(source: &str) -> Option<BrandLogoAsset> {
    let key = source.strip_prefix("builtin-logo:").unwrap_or(source);
    BRAND_LOGO_ASSETS.iter().copied().find(|a| a.key == key)
}

pub fn brand_logo_for_make(make: &str) -> Option<BrandLogoAsset> {
    let m = make.trim().to_ascii_lowercase();
    if m.is_empty() {
        return None;
    }
    let key = if m.contains("sony") {
        "sony"
    } else if m.contains("canon") {
        "canon"
    } else if m.contains("nikon") {
        "nikon"
    } else if m.contains("fujifilm") || m.contains("fuji") {
        "fujifilm"
    } else if m.contains("leica") {
        "leica"
    } else if m.contains("panasonic") || m.contains("lumix") {
        "panasonic"
    } else if m.contains("om system") || m.contains("om digital") || m.contains("omdigital") || m.contains("omsystem") || m.contains("olympus") {
        "om-system"
    } else if m.contains("ricoh") {
        "ricoh"
    } else if m.contains("hasselblad") {
        "hasselblad"
    } else if m.contains("dji") {
        "dji"
    } else {
        return None;
    };
    BRAND_LOGO_ASSETS.iter().copied().find(|a| a.key == key)
}

/// Read pixel dimensions from a PNG's IHDR header without decoding pixels.
pub fn png_header_dimensions(png: &[u8]) -> Option<(u32, u32)> {
    if png.len() < 24 || !png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return None;
    }
    if &png[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
    let h = u32::from_be_bytes([png[20], png[21], png[22], png[23]]);
    if w == 0 || h == 0 {
        None
    } else {
        Some((w, h))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_brand_pngs_have_valid_headers_and_make_matching_works() {
        assert_eq!(BRAND_LOGO_ASSETS.len(), 10);
        for asset in BRAND_LOGO_ASSETS {
            let dims = png_header_dimensions(asset.png).expect("valid png header");
            assert!(dims.0 < 4096 && dims.1 < 4096);
            assert_eq!(brand_asset_by_source(asset.source).map(|a| a.key), Some(asset.key));
        }
        assert_eq!(brand_logo_for_make("SONY").unwrap().key, "sony");
        assert_eq!(brand_logo_for_make("FUJIFILM Corporation").unwrap().key, "fujifilm");
        assert_eq!(brand_logo_for_make("Canon").unwrap().key, "canon");
        assert_eq!(brand_logo_for_make("NIKON CORPORATION").unwrap().key, "nikon");
        assert_eq!(brand_logo_for_make("OM Digital Solutions").unwrap().key, "om-system");
        assert_eq!(brand_logo_for_make("UnknownCameraCo"), None);
        assert_eq!(brand_logo_for_make(""), None);
    }
}
