//! System font enumeration and lookup via Fontique + Swash.

use parley::fontique::{Collection, SourceCache};
use parley::FontContext;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use swash::scale::{Render, ScaleContext, Source, StrikeWith};
use swash::FontRef;
use swash::StringId;

/// One selectable system font face.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFont {
    /// Stable id used by the UI (PostScript name when available).
    pub id: String,
    pub family: String,
    pub postscript: String,
    pub style: String,
    pub weight: u16,
    pub italic: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub localized_family: Option<String>,
    pub path: String,
    pub index: u32,
}

#[derive(Debug, Clone, Default)]
pub struct FontCatalog {
    pub fonts: Vec<SystemFont>,
}

impl FontCatalog {
    /// Find the catalog entry matching a template/UI font request.
    pub fn find(&self, postscript: &str, family: &str, style: &str) -> Option<&SystemFont> {
        let ps = postscript.trim();
        if !ps.is_empty() {
            if let Some(f) = self
                .fonts
                .iter()
                .find(|f| f.postscript.eq_ignore_ascii_case(ps))
            {
                return Some(f);
            }
        }
        let fam = family.trim();
        let st = style.trim();
        if !fam.is_empty() {
            let by_family_and_style = self.fonts.iter().find(|f| {
                f.family.eq_ignore_ascii_case(fam)
                    && (st.is_empty() || f.style.eq_ignore_ascii_case(st))
            });
            if by_family_and_style.is_some() {
                return by_family_and_style;
            }
            if let Some(f) = self
                .fonts
                .iter()
                .find(|f| f.family.eq_ignore_ascii_case(fam))
            {
                return Some(f);
            }
        }
        None
    }

    pub fn find_family(&self, family: &str) -> Option<&SystemFont> {
        self.fonts
            .iter()
            .find(|f| f.family.eq_ignore_ascii_case(family.trim()))
    }

    pub fn find_postscript(&self, postscript: &str) -> Option<&SystemFont> {
        self.fonts
            .iter()
            .find(|f| f.postscript.eq_ignore_ascii_case(postscript.trim()))
    }

    /// True when the reference font requested by the built-in templates exists.
    pub fn has_ink_free(&self) -> bool {
        self.find_postscript("InkFree").is_some() || self.find_family("Ink Free").is_some()
    }

    pub fn len(&self) -> usize {
        self.fonts.len()
    }

    pub fn is_empty(&self) -> bool {
        self.fonts.is_empty()
    }
}

/// Enumerate installed system fonts through Fontique's DirectWrite backend and
/// resolve PostScript / localized family names with Swash.
pub fn enumerate_system_fonts() -> FontCatalog {
    let mut collection = Collection::new(Default::default());
    let mut source_cache = SourceCache::default();
    let family_ids: Vec<_> = collection.family_ids().collect();
    let mut families = Vec::with_capacity(family_ids.len());
    for id in family_ids {
        if let Some(family) = collection.family(id) {
            families.push(family);
        }
    }
    // Drop the collection borrow before loading font blobs.
    drop(collection);

    let mut fonts: Vec<SystemFont> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut blob_cache: HashMap<std::path::PathBuf, Arc<Vec<u8>>> = HashMap::new();

    for family in families {
        let family_name = family.name().to_string();
        for info in family.fonts() {
            let source = info.source();
            let (path_string, file_path, index) = match source.kind() {
                parley::fontique::SourceKind::Path(path) => (
                    path.to_string_lossy().to_string(),
                    Some(path.to_path_buf()),
                    info.index(),
                ),
                parley::fontique::SourceKind::Memory(_) => (String::new(), None, info.index()),
            };

            // Load data through Fontique's source cache; cache per file so
            // collections with many faces are only read once.
            let blob = info.load(Some(&mut source_cache));
            let owned_data: Option<Arc<Vec<u8>>> =
                blob.as_ref().map(|b| Arc::new(b.data().to_vec()));
            // Fall back to a direct read when loading via the cache failed.
            let owned_data = owned_data.or_else(|| {
                file_path.as_ref().and_then(|p| {
                    if let Some(v) = blob_cache.get(p) {
                        return Some(v.clone());
                    }
                    match std::fs::read(p) {
                        Ok(bytes) => {
                            let arc = Arc::new(bytes);
                            blob_cache.insert(p.clone(), arc.clone());
                            Some(arc)
                        }
                        Err(_) => None,
                    }
                })
            });
            let Some(data) = owned_data else { continue };
            let Some(font_ref) = FontRef::from_index(&data, index as usize) else {
                continue;
            };
            let postscript = font_ref
                .localized_strings()
                .find_by_id(StringId::PostScript, None)
                .map(|s| s.to_string())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| sanitize_postscript(&family_name, info));
            let localized_family = font_ref
                .localized_strings()
                .find_by_id(StringId::Family, Some("zh-CN"))
                .map(|s| s.to_string())
                .filter(|s| !s.trim().is_empty())
                .filter(|s| !s.eq_ignore_ascii_case(&family_name));
            let style = match info.style() {
                parley::fontique::FontStyle::Normal => "Regular",
                parley::fontique::FontStyle::Italic => "Italic",
                parley::fontique::FontStyle::Oblique(_) => "Oblique",
            }
            .to_string();
            let weight = info.weight().value().round().clamp(1.0, 1000.0) as u16;
            let italic = !matches!(info.style(), parley::fontique::FontStyle::Normal);
            let id = if postscript.trim().is_empty() {
                format!("{family_name}::{style}::{weight}")
            } else {
                postscript.clone()
            };
            // De-duplicate (some installations expose the same face twice).
            if let Some(existing_idx) = seen.get(&id.to_ascii_lowercase()).copied() {
                let existing: &mut SystemFont = &mut fonts[existing_idx];
                if existing.localized_family.is_none() {
                    existing.localized_family = localized_family;
                }
                continue;
            }
            seen.insert(id.to_ascii_lowercase(), fonts.len());
            fonts.push(SystemFont {
                id,
                family: family_name.clone(),
                postscript,
                style,
                weight,
                italic,
                localized_family,
                path: path_string,
                index,
            });
        }
    }

    fonts.sort_by(|a, b| {
        a.family
            .to_ascii_lowercase()
            .cmp(&b.family.to_ascii_lowercase())
            .then(a.weight.cmp(&b.weight))
            .then(a.style.cmp(&b.style))
            .then(a.postscript.cmp(&b.postscript))
    });
    FontCatalog { fonts }
}

fn sanitize_postscript(family: &str, _info: &parley::fontique::FontInfo) -> String {
    let mut out: String = family
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if out.is_empty() {
        out = "Font".into();
    }
    out
}

/// Render a quick test string with Swash (used by P0 diagnostics).
pub fn probe_font_render(
    catalog: &FontCatalog,
    family: &str,
    text: &str,
    size: f32,
) -> Option<(u32, u32)> {
    let entry = catalog.find_family(family)?;
    let data = std::fs::read(&entry.path).ok()?;
    let font = FontRef::from_index(&data, entry.index as usize)?;
    let mut scale_ctx = ScaleContext::new();
    let mut scaler = scale_ctx.builder(font).size(size).hint(true).build();
    let render = Render::new(&[
        Source::ColorOutline(0),
        Source::ColorBitmap(StrikeWith::BestFit),
        Source::Outline,
    ]);
    let mut width = 0u32;
    for ch in text.chars() {
        let gid = font.charmap().map(ch);
        if let Some(img) = render.render(&mut scaler, gid) {
            width = width.saturating_add(img.placement.left.unsigned_abs() + img.placement.width);
        }
    }
    Some((width, size.round() as u32))
}

#[allow(dead_code)]
fn _keep_font_context(_: FontContext) {}
