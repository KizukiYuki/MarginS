//! Text layout (Parley) and glyph rasterization (Swash).
//!
//! The output of this module is a straight-alpha RGBA text bitmap that is
//! composited by the same wgpu pipeline for preview and export.

use crate::fonts::FontCatalog;
use margin_domain::{parse_color, FontRequest, RectF, ResolvedLayer};
use parley::{
    FontContext, FontFamily, FontFamilyName, FontStyle, FontWeight, GenericFamily, Layout,
    LayoutContext, PositionedLayoutItem, RangedBuilder, StyleProperty,
};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::HashMap;
use swash::scale::image::Content;
use swash::scale::{Render, ScaleContext, Source};
use swash::{FontRef, StringId};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TextDiagnostics {
    pub requested_family: String,
    pub requested_postscript: String,
    /// Whether the primary requested font was found in the system font catalog.
    pub primary_found: bool,
    /// Family names actually used to rasterize glyphs (primary + fallbacks).
    pub used_families: Vec<String>,
    /// True if any fallback family (or a replacement for a missing primary) was used.
    pub fallback_used: bool,
    pub missing_glyphs: u32,
    /// True if the text exceeded the available box even at `minScale`.
    pub overflow: bool,
    pub rendered_font_size: f64,
    pub lines: u32,
}

#[derive(Debug, Clone)]
pub struct RasterizedText {
    pub id: String,
    /// Target pixel position of the bitmap's top-left corner.
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: u32,
    pub height: u32,
    pub bitmap: Vec<u8>,
    /// Ink bounds in final canvas coordinates (used for hit-testing/overlays).
    pub text_rect: RectF,
    pub diagnostics: TextDiagnostics,
}

pub struct TextEngine {
    font_cx: FontContext,
    layout_cx: LayoutContext,
    scale_ctx: ScaleContext,
    catalog: FontCatalog,
    /// Cache of font blob id → family name read from the font itself.
    family_cache: HashMap<u64, String>,
}

impl TextEngine {
    pub fn new(catalog: FontCatalog) -> Self {
        Self {
            font_cx: FontContext::new(),
            layout_cx: LayoutContext::new(),
            scale_ctx: ScaleContext::new(),
            catalog,
            family_cache: HashMap::new(),
        }
    }

    pub fn catalog(&self) -> &FontCatalog {
        &self.catalog
    }

    fn build_layout(
        &mut self,
        text: &str,
        families: &[FontFamilyName<'static>],
        font_px: f32,
        weight: f32,
        style: FontStyle,
        letter_spacing: f32,
        max_width: Option<f32>,
    ) -> Layout<[u8; 4]> {
        let mut builder: RangedBuilder<'_, [u8; 4]> =
            self.layout_cx
                .ranged_builder(&mut self.font_cx, text, 1.0, true);
        let family_list: FontFamily<'static> = FontFamily::List(Cow::Owned(families.to_vec()));
        builder.push_default(StyleProperty::FontFamily(family_list));
        builder.push_default(StyleProperty::FontSize(font_px.max(1.0)));
        builder.push_default(StyleProperty::FontWeight(FontWeight::new(weight)));
        builder.push_default(StyleProperty::FontStyle(style));
        if letter_spacing.abs() > 0.001 {
            builder.push_default(StyleProperty::LetterSpacing(letter_spacing));
        }
        let mut layout = builder.build(text);
        layout.break_all_lines(max_width);
        layout
    }

    fn family_for_font(&mut self, font_data: &parley::FontData) -> String {
        let key = font_data.data.id();
        if let Some(name) = self.family_cache.get(&key) {
            return name.clone();
        }
        let name = FontRef::from_index(font_data.data.data(), font_data.index as usize)
            .and_then(|f| {
                f.localized_strings()
                    .find_by_id(StringId::Family, None)
                    .map(|s| s.to_string())
            })
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "未知字体".to_string());
        self.family_cache.insert(key, name.clone());
        name
    }

    /// Resolve the font list for Parley. The first entry is the primary
    /// family, followed by the template fallback list and a generic fallback.
    fn resolve_request(
        &self,
        req: &FontRequest,
    ) -> (Option<String>, Vec<FontFamilyName<'static>>, f32, FontStyle) {
        let matched = self.catalog.find(&req.postscript, &req.family, &req.style);
        let primary_family = matched
            .map(|m| m.family.clone())
            .unwrap_or_else(|| req.family.trim().to_string());
        let weight = matched.map(|m| m.weight as f32).unwrap_or(400.0);
        let style = match matched
            .map(|m| m.style.as_str())
            .unwrap_or(req.style.as_str())
        {
            "Italic" => FontStyle::Italic,
            "Oblique" => FontStyle::Oblique(None),
            _ => FontStyle::Normal,
        };
        let mut names: Vec<String> = Vec::new();
        let mut push = |name: &str| {
            let n = name.trim();
            if !n.is_empty() && !names.iter().any(|x| x.eq_ignore_ascii_case(n)) {
                names.push(n.to_string());
            }
        };
        push(&primary_family);
        for fb in &req.fallback {
            push(fb);
        }
        let mut list: Vec<FontFamilyName<'static>> = names
            .iter()
            .map(|n| FontFamilyName::Named(Cow::Owned(n.clone())))
            .collect();
        if list.is_empty() {
            list.push(FontFamilyName::Named(Cow::Owned("Segoe UI".to_string())));
        }
        list.push(FontFamilyName::Generic(GenericFamily::SansSerif));
        (matched.map(|m| m.family.clone()), list, weight, style)
    }

    /// Rasterize one text layer at the given scale. Returns `None` for
    /// non-text layers.
    pub fn rasterize_layer(
        &mut self,
        layer: &ResolvedLayer,
        scale: f64,
        target_w: u32,
        target_h: u32,
    ) -> Option<RasterizedText> {
        let ResolvedLayer::Text {
            id,
            resolved,
            size,
            color,
            opacity,
            font,
            bounds,
            offset_x,
            offset_y,
            align,
            valign,
            auto_fit,
            letter_spacing,
            ..
        } = layer
        else {
            return None;
        };

        let rgba_color = parse_color(color).unwrap_or([255, 255, 255, 255]);
        let opacity = opacity.clamp(0.0, 1.0) as f32;
        let scale = scale.max(0.0001);
        let bounds_px_x = bounds.x * scale;
        let bounds_px_y = bounds.y * scale;
        let origin_x = bounds_px_x.round() as i32;
        let origin_y = bounds_px_y.round() as i32;
        let max_w = target_w.saturating_sub(origin_x.max(0) as u32).max(1);
        let max_h = target_h.saturating_sub(origin_y.max(0) as u32).max(1);
        let width = ((bounds.w * scale).ceil() as u32).max(1).min(max_w);
        let height = ((bounds.h * scale).ceil() as u32).max(1).min(max_h);
        let shift_x = (bounds_px_x - origin_x as f64) as f32;
        let shift_y = (bounds_px_y - origin_y as f64) as f32;
        let avail_w = (bounds.w * scale) as f32;
        let box_h = (bounds.h * scale) as f32;
        let offset_x_px = (*offset_x * scale) as f32;
        let offset_y_px = (*offset_y * scale) as f32;
        let letter_spacing_px = (*letter_spacing * scale) as f32;

        let (primary_family, families, weight, style) = self.resolve_request(font);
        let primary_found = primary_family.is_some();
        let requested_family = font.family.clone();
        let requested_postscript = font.postscript.clone();

        let text = resolved.text.clone();
        let mut font_px = (*size * scale) as f32;
        let min_px = (font_px * auto_fit.min_scale as f32).max(1.0);

        // Build at natural width first; shrink until it fits or minScale is hit.
        let mut layout = self.build_layout(
            &text,
            &families,
            font_px,
            weight,
            style,
            letter_spacing_px,
            None,
        );
        let mut guard = 0;
        if auto_fit.enabled && avail_w > 1.0 {
            while layout.width() > avail_w + 0.25 && font_px > min_px + 0.01 && guard < 12 {
                let factor = (avail_w / layout.width().max(1.0)).clamp(0.5, 1.0) * 0.997;
                font_px = (font_px * factor).max(min_px);
                layout = self.build_layout(
                    &text,
                    &families,
                    font_px,
                    weight,
                    style,
                    letter_spacing_px,
                    None,
                );
                guard += 1;
            }
        }
        // Multi-line templates: wrap at the box width if one line still overflows.
        let mut lines_count = layout.lines().count() as u32;
        let mut lines_over_limit = lines_count > auto_fit.max_lines.max(1);
        let mut overflow = layout.width() > avail_w + 0.5;
        if overflow && auto_fit.max_lines > 1 {
            layout = self.build_layout(
                &text,
                &families,
                font_px,
                weight,
                style,
                letter_spacing_px,
                Some(avail_w.max(1.0)),
            );
            lines_count = layout.lines().count() as u32;
            lines_over_limit = lines_count > auto_fit.max_lines;
            overflow = lines_over_limit || layout.width() > avail_w + 0.5;
        }
        if !auto_fit.enabled && auto_fit.max_lines > 1 && layout.width() > avail_w + 0.5 {
            layout = self.build_layout(
                &text,
                &families,
                font_px,
                weight,
                style,
                letter_spacing_px,
                Some(avail_w.max(1.0)),
            );
            lines_count = layout.lines().count() as u32;
            overflow = lines_over_limit || layout.width() > avail_w + 0.5;
        }

        if std::env::var_os("MARGINS_DEBUG_TEXT").is_some() {
            for line in layout.lines() {
                eprintln!("[text metrics] size={} {:?}", font_px, line.metrics());
            }
        }
        let text_w = layout.width();
        let text_h = layout.height();
        let align_offset = match align.as_str() {
            "left" => 0.0,
            "right" => avail_w - text_w,
            _ => (avail_w - text_w) * 0.5,
        };
        let valign_offset = match valign.as_str() {
            "top" => 0.0,
            "bottom" => box_h - text_h,
            _ => (box_h - text_h) * 0.5,
        };
        let mut x0 = shift_x + align_offset + offset_x_px;
        let mut y0 = shift_y + valign_offset + offset_y_px;

        // Pass 1: measure the actual ink bounds so `center`/`middle` align
        // visible pixels (not typographic side bearings) to the box centre.
        // Keep caption ink centered at the template reference position
        // regardless of the font's ascent/descent metrics.
        {
            let measure_render = Render::new(&[Source::Outline]);
            let mut m_min_x = i32::MAX;
            let mut m_min_y = i32::MAX;
            let mut m_max_x = i32::MIN;
            let mut m_max_y = i32::MIN;
            for line in layout.lines() {
                for item in line.items() {
                    let PositionedLayoutItem::GlyphRun(glyph_run) = item else {
                        continue;
                    };
                    let run = glyph_run.run();
                    let font_data = run.font();
                    let run_size = run.font_size();
                    if run_size <= 0.0 {
                        continue;
                    }
                    let Some(font_ref) =
                        FontRef::from_index(font_data.data.data(), font_data.index as usize)
                    else {
                        continue;
                    };
                    let mut scaler = self
                        .scale_ctx
                        .builder(font_ref)
                        .size(run_size)
                        .hint(true)
                        .build();
                    for g in glyph_run.positioned_glyphs() {
                        let gid = g.id as u16;
                        if gid == 0 {
                            continue;
                        }
                        let Some(img) = measure_render.render(&mut scaler, gid) else {
                            continue;
                        };
                        if img.content != Content::Mask
                            || img.placement.width == 0
                            || img.placement.height == 0
                        {
                            continue;
                        }
                        let px0 = (x0 + g.x).round() as i32 + img.placement.left;
                        let py0 = (y0 + g.y).round() as i32 - img.placement.top;
                        m_min_x = m_min_x.min(px0);
                        m_min_y = m_min_y.min(py0);
                        m_max_x = m_max_x.max(px0 + img.placement.width as i32 - 1);
                        m_max_y = m_max_y.max(py0 + img.placement.height as i32 - 1);
                    }
                }
            }
            if m_min_x <= m_max_x {
                if align == "center" {
                    let ink_cx = (m_min_x + m_max_x + 1) as f32 * 0.5;
                    let target_cx = avail_w * 0.5 + offset_x_px;
                    x0 += (target_cx - ink_cx).round();
                }
                if valign == "middle" {
                    let ink_cy = (m_min_y + m_max_y + 1) as f32 * 0.5;
                    let target_cy = box_h * 0.5 + offset_y_px;
                    y0 += (target_cy - ink_cy).round();
                }
            }
        }

        let mut bitmap = vec![0u8; width as usize * height as usize * 4];
        let mut used_families: Vec<String> = Vec::new();
        let mut missing_glyphs = 0u32;
        let mut ink_min_x = i32::MAX;
        let mut ink_min_y = i32::MAX;
        let mut ink_max_x = i32::MIN;
        let mut ink_max_y = i32::MIN;

        let render = Render::new(&[Source::Outline]);
        let bw = width as i32;
        let bh = height as i32;
        let cr = rgba_color[0];
        let cg = rgba_color[1];
        let cb = rgba_color[2];

        for line in layout.lines() {
            for item in line.items() {
                let PositionedLayoutItem::GlyphRun(glyph_run) = item else {
                    continue;
                };
                let run = glyph_run.run();
                let font_data = run.font();
                let run_size = run.font_size();
                if run_size <= 0.0 {
                    continue;
                }
                let family = self.family_for_font(font_data);
                if !used_families.iter().any(|f| f == &family) {
                    used_families.push(family);
                }
                let Some(font_ref) =
                    FontRef::from_index(font_data.data.data(), font_data.index as usize)
                else {
                    missing_glyphs += glyph_run.clone().glyphs().count() as u32;
                    continue;
                };
                let mut scaler = self
                    .scale_ctx
                    .builder(font_ref)
                    .size(run_size)
                    .hint(true)
                    .build();
                for g in glyph_run.positioned_glyphs() {
                    let gid = g.id as u16;
                    if gid == 0 {
                        missing_glyphs += 1;
                        continue;
                    }
                    let Some(img) = render.render(&mut scaler, gid) else {
                        continue;
                    };
                    if img.content != Content::Mask {
                        continue;
                    }
                    let px0 = (x0 + g.x).round() as i32 + img.placement.left;
                    let py0 = (y0 + g.y).round() as i32 - img.placement.top;
                    let gw = img.placement.width as i32;
                    let gh = img.placement.height as i32;
                    for row in 0..gh {
                        let dy = py0 + row;
                        if dy < 0 || dy >= bh {
                            continue;
                        }
                        for col in 0..gw {
                            let dx = px0 + col;
                            if dx < 0 || dx >= bw {
                                continue;
                            }
                            let cov = img.data[(row * gw + col) as usize];
                            if cov == 0 {
                                continue;
                            }
                            let src_a = (cov as f32 * opacity + 0.5).floor().clamp(0.0, 255.0);
                            let idx = ((dy * bw + dx) * 4) as usize;
                            let old_a = bitmap[idx + 3] as f32;
                            let new_a = src_a + old_a * (1.0 - src_a / 255.0);
                            bitmap[idx] = cr;
                            bitmap[idx + 1] = cg;
                            bitmap[idx + 2] = cb;
                            bitmap[idx + 3] = new_a.round().clamp(0.0, 255.0) as u8;
                            ink_min_x = ink_min_x.min(dx);
                            ink_min_y = ink_min_y.min(dy);
                            ink_max_x = ink_max_x.max(dx);
                            ink_max_y = ink_max_y.max(dy);
                        }
                    }
                }
            }
        }

        let primary_cmp = primary_family
            .clone()
            .unwrap_or_else(|| requested_family.clone())
            .to_lowercase();
        // Font family names reported by the font's name table may include the
        // style/weight suffix (e.g. "Microsoft YaHei Light" for the Light face
        // of the "Microsoft YaHei" family). Treat those as the same family.
        let same_family = |name: &str| -> bool {
            let n = name.to_lowercase();
            n == primary_cmp
                || n.starts_with(&format!("{primary_cmp} "))
                || primary_cmp.starts_with(&format!("{n} "))
        };
        let fallback_used = !primary_found || used_families.iter().any(|f| !same_family(f));

        // `origin_*` and the ink bounds are in target pixels; convert the full
        // box to natural canvas coordinates (the coordinate space used by
        // layout layers and the frontend hit-testing/interactive overlays).
        let text_rect = if ink_min_x <= ink_max_x {
            RectF {
                x: (origin_x + ink_min_x) as f64 / scale,
                y: (origin_y + ink_min_y) as f64 / scale,
                w: (ink_max_x - ink_min_x + 1) as f64 / scale,
                h: (ink_max_y - ink_min_y + 1) as f64 / scale,
            }
        } else {
            RectF {
                x: (origin_x as f64 + avail_w as f64 / 2.0) / scale,
                y: (origin_y as f64 + box_h as f64 / 2.0) / scale,
                w: 0.0,
                h: 0.0,
            }
        };

        Some(RasterizedText {
            id: id.clone(),
            origin_x,
            origin_y,
            width,
            height,
            bitmap,
            text_rect,
            diagnostics: TextDiagnostics {
                requested_family,
                requested_postscript,
                primary_found,
                used_families,
                fallback_used,
                missing_glyphs,
                overflow: overflow || lines_over_limit,
                rendered_font_size: font_px as f64,
                lines: lines_count,
            },
        })
    }
}
