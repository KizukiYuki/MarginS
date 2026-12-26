use ts_rs::TS;
use serde::{Deserialize, Serialize};

/// EXIF fields used by text variables. All fields are optional because many
/// PNGs and exported JPEGs carry no camera metadata.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct PhotoMetadata {
    #[serde(default)]
    pub make: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub lens: Option<String>,
    /// User's fixed display name for this lens (affects `{lens}` only, never `{lensRaw}`).
    #[serde(default)]
    pub lens_override: Option<String>,
    #[serde(default)]
    pub focal_length: Option<f64>,
    #[serde(default)]
    pub f_number: Option<f64>,
    /// Exposure time in seconds.
    #[serde(default)]
    pub exposure_time: Option<f64>,
    #[serde(default)]
    pub iso: Option<u32>,
    /// EXIF `DateTimeOriginal`, kept in EXIF form (`YYYY:MM:DD HH:MM:SS`).
    #[serde(default)]
    pub date_time_original: Option<String>,
    /// User's fixed display name for this camera, overriding the dictionary.
    #[serde(default)]
    pub camera_override: Option<String>,
    /// Copyright field read from EXIF, if present.
    #[serde(default)]
    pub copyright: Option<String>,
    /// True when at least one camera/photo field was present.
    #[serde(default)]
    pub has_exif: bool,
}
