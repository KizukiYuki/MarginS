//! Scene snapshot → resolved layout (canvas size, layer rectangles, text, etc.).
//!
//! `margin-domain` has no GPU or window dependency. Preview and export both
//! solve the same `SceneRequest`; only the rasterization scale differs.

use crate::expr::{parse, ExprError};
use crate::metadata::PhotoMetadata;
use crate::template::{
    parse_color, AutoFitSpec, ExprValue, FontSpec, LayerSpec, MissingPolicy, Template,
    TemplateError,
};
use crate::variables::{resolve_text, ResolvedText};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use thiserror::Error;
use ts_rs::TS;

pub const DEFAULT_MAX_DIMENSION: u32 = 16384;

#[derive(Debug, Clone, PartialEq, Error)]
pub enum SolveError {
    #[error("模板错误：{0}")]
    Template(#[from] TemplateError),
    #[error("场景表达式错误：{0}")]
    Expression(#[from] ExprError),
    #[error("画布尺寸无效（{0}×{1}），必须为正整数像素")]
    InvalidCanvas(f64, f64),
    #[error("照片尺寸无效：{0}×{1}")]
    InvalidSource(u32, u32),
    #[error("图层 `{id}` 的几何无效：{reason}")]
    InvalidGeometry { id: String, reason: String },
    #[error("不支持的函数或设置：{0}")]
    Unsupported(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase")]
pub struct CanvasSize {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase")]
pub struct RectF {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SourceSize {
    pub width: u32,
    pub height: u32,
}

fn default_zoom() -> f64 {
    1.0
}
fn default_center() -> f64 {
    0.5
}

/// Composition of a `cover` photo inside its slot. `center_x` / `center_y`
/// are the visible crop centre in normalized source coordinates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct Composition {
    #[serde(default = "default_zoom")]
    pub zoom: f64,
    #[serde(default = "default_center")]
    pub center_x: f64,
    #[serde(default = "default_center")]
    pub center_y: f64,
    /// Clockwise rotation angle in degrees, normalized to (-180, 180]. Default 0.
    #[serde(default)]
    pub angle: f64,
    /// Explicit target crop width/height ratio; `None` follows the photo/slot ratio.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crop_ratio: Option<f64>,
}

impl Default for Composition {
    fn default() -> Self {
        Self {
            zoom: 1.0,
            center_x: 0.5,
            center_y: 0.5,
            angle: 0.0,
            crop_ratio: None,
        }
    }
}

/// The visible source window of a photo. Axis-aligned legacy fields hold the
/// bounding box; `quad_src` holds exact TL/TR/BR/BL corners when rotated.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct CoverTransform {
    pub src_x: f64,
    pub src_y: f64,
    pub src_w: f64,
    pub src_h: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quad_src: Option<[[f64; 2]; 4]>,
}

/// Font selection override sent by the UI. When absent the template font is used.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FontRequest {
    #[serde(default)]
    pub postscript: String,
    pub family: String,
    #[serde(default = "crate::template::default_style")]
    pub style: String,
    #[serde(default)]
    pub fallback: Vec<String>,
}

impl From<&FontSpec> for FontRequest {
    fn from(f: &FontSpec) -> Self {
        Self {
            postscript: f.postscript.clone(),
            family: f.family.clone(),
            style: f.style.clone(),
            fallback: f.fallback.clone(),
        }
    }
}

fn default_true() -> bool {
    true
}

/// Editable text controls shared by all photos. Every field is optional so a
/// scene can inherit template defaults; the UI normally sends all fields.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct TextOverrides {
    #[serde(default = "default_true")]
    pub visible: bool,
    /// `Some("")` intentionally hides text content; `None` uses template text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<FontRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_fit: Option<bool>,
    /// Extra letter spacing in canvas pixels at natural scale.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub valign: Option<String>,
}

impl Default for TextOverrides {
    fn default() -> Self {
        Self {
            visible: true,
            content: None,
            font: None,
            color: None,
            opacity: None,
            auto_fit: None,
            letter_spacing: None,
            align: None,
            valign: None,
        }
    }
}

/// Partial override for a specific `text` layer id (D5). All fields optional.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct TextLayerOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<FontRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_fit: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub valign: Option<String>,
}

fn default_true_bool() -> bool {
    true
}
fn default_logo_size_ratio() -> f64 {
    0.032
}
fn default_logo_opacity() -> f64 {
    0.85
}
fn default_logo_position() -> String {
    "topLeft".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct CustomLogoRequest {
    #[serde(default = "default_true_bool")]
    pub enabled: bool,
    #[serde(default = "default_logo_position")]
    pub position: String,
    #[serde(default = "default_logo_size_ratio")]
    pub size_ratio: f64,
    #[serde(default = "default_logo_opacity")]
    pub opacity: f64,
    #[serde(default)]
    pub tint: Option<String>,
    /// Source width / height aspect; defaults to 3:1 if omitted.
    #[serde(default = "default_custom_aspect")]
    pub aspect: f64,
}

fn default_custom_aspect() -> f64 {
    3.0
}

impl Default for CustomLogoRequest {
    fn default() -> Self {
        Self {
            enabled: true,
            position: default_logo_position(),
            size_ratio: default_logo_size_ratio(),
            opacity: default_logo_opacity(),
            tint: None,
            aspect: default_custom_aspect(),
        }
    }
}

/// Nine-grid frame placement for global overlay logos.
fn grid_frame(pos: &str, w: f64, h: f64, cw: f64, ch: f64) -> RectF {
    let margin = (cw.min(ch) * 0.025).max(8.0);
    let (col, row) = match pos {
        "topCenter" => (1, 0),
        "topRight" => (2, 0),
        "middleLeft" => (0, 1),
        "center" => (1, 1),
        "middleRight" => (2, 1),
        "bottomLeft" => (0, 2),
        "bottomCenter" => (1, 2),
        "bottomRight" => (2, 2),
        _ => (0, 0),
    };
    let x = match col {
        0 => margin,
        1 => (cw - w) * 0.5,
        _ => cw - w - margin,
    };
    let y = match row {
        0 => margin,
        1 => (ch - h) * 0.5,
        _ => ch - h - margin,
    };
    RectF { x, y, w, h }
}

fn auto_tint_hex(bg: &str) -> String {
    let [r, g, b, _] = parse_color(bg).unwrap_or([128, 128, 128, 255]);
    let luma = 0.2126 * r as f64 + 0.7152 * g as f64 + 0.0722 * b as f64;
    if luma > 145.0 {
        "#1C1917".into()
    } else {
        "#FAFAF9".into()
    }
}

fn resolve_tint(tint: Option<&String>, bg: &str) -> Option<String> {
    match tint {
        None => None,
        Some(t) if t == "auto" => Some(auto_tint_hex(bg)),
        Some(t) => Some(t.clone()),
    }
}

/// Self-contained scene snapshot. The renderer only needs the referenced photo
/// pixels plus this snapshot, which makes preview, export and tests replayable.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct SceneRequest {
    pub template: Template,
    /// Parameter overrides on top of the template defaults.
    #[serde(default)]
    pub params: IndexMap<String, f64>,
    #[serde(default)]
    pub text: TextOverrides,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub metadata: PhotoMetadata,
    pub source: SourceSize,
    #[serde(default)]
    pub composition: Composition,
    /// Preview uses the missing-value preview policy (`—`); export uses blank.
    #[serde(default = "default_true")]
    pub preview: bool,
    /// Optional hard limit applied to the solved canvas (export protects
    /// against GPU texture limits with this).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_dimension: Option<u32>,
    /// Per-layer text overrides keyed by `layerId` (applied after `text`).
    #[serde(default)]
    pub text_layers: IndexMap<String, TextLayerOverride>,
    /// Optional global custom watermark logo overlay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_logo: Option<CustomLogoRequest>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct ResolvedParam {
    pub key: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub of: Option<String>,
    pub value: f64,
    pub default: f64,
    pub min: f64,
    pub max: f64,
    pub step: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub advanced: bool,
    /// Value converted to natural canvas pixels for ratio parameters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pixel_value: Option<f64>,
    /// Short pixel description produced by the solver (`240 px`, `σ≈180 px`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pixel_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LayoutWarning {
    pub code: String,
    pub message: String,
}

fn default_align() -> String {
    "center".into()
}
fn default_valign() -> String {
    "middle".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ResolvedLayer {
    #[serde(rename_all = "camelCase")]
    Backdrop {
        id: String,
        radius: f64,
        overscan: f64,
        dim: f64,
        dim_color: String,
        /// Long edge of the GPU blur proxy; derived from the natural canvas.
        proxy_long_edge: u32,
    },
    #[serde(rename_all = "camelCase")]
    Photo {
        id: String,
        frame: RectF,
        fit: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cover: Option<CoverTransform>,
        #[serde(default)]
        corner_radius: f64,
        #[serde(default)]
        stroke_width: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stroke_color: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Image {
        id: String,
        frame: RectF,
        source: String,
        fit: String,
        opacity: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tint: Option<String>,
        #[serde(default)]
        corner_radius: f64,
    },
    #[serde(rename_all = "camelCase")]
    Shape {
        id: String,
        frame: RectF,
        #[serde(rename = "shapeKind")]
        shape_kind: String,
        color: String,
        opacity: f64,
        #[serde(default)]
        corner_radius: f64,
    },
    #[serde(rename_all = "camelCase")]
    Text {
        id: String,
        raw_text: String,
        resolved: ResolvedText,
        size: f64,
        color: String,
        opacity: f64,
        font: FontRequest,
        bounds: RectF,
        offset_x: f64,
        offset_y: f64,
        align: String,
        valign: String,
        auto_fit: AutoFitSpec,
        letter_spacing: f64,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SolvedLayout {
    /// Final canvas size after applying `max_dimension` (if any).
    pub canvas: CanvasSize,
    /// Canvas size before any max-dimension protection.
    pub natural_canvas: CanvasSize,
    /// Uniform scale applied to natural geometry to reach `canvas`.
    pub scale: f64,
    pub background: String,
    pub layers: Vec<ResolvedLayer>,
    pub params: Vec<ResolvedParam>,
    pub warnings: Vec<LayoutWarning>,
    #[serde(default)]
    pub max_dimension_applied: bool,
    /// Template font spec (for missing-font diagnostics) and the actually
    /// requested font from text overrides.
    pub requested_font: FontRequest,
    pub missing_policy: MissingPolicy,
}

struct Resolver<'a> {
    raw_vars: &'a IndexMap<String, ExprValue>,
    base: HashMap<String, f64>,
    cache: HashMap<String, f64>,
    stack: Vec<String>,
}

impl<'a> Resolver<'a> {
    fn eval_value(&mut self, value: &ExprValue) -> Result<f64, ExprError> {
        match value {
            ExprValue::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
            ExprValue::Number(n) => Ok(*n),
            ExprValue::Text(src) => {
                let expr = parse(src)?;
                expr.eval(&mut |name| self.resolve_ident(name))
            }
        }
    }

    fn resolve_ident(&mut self, name: &str) -> Result<f64, ExprError> {
        if let Some(v) = self.cache.get(name) {
            return Ok(*v);
        }
        if let Some(v) = self.base.get(name) {
            return Ok(*v);
        }
        if self.stack.iter().any(|s| s == name) {
            let mut chain = self.stack.clone();
            chain.push(name.to_string());
            return Err(ExprError::Cycle(chain.join(" → ")));
        }
        let Some(raw) = self.raw_vars.get(name).cloned() else {
            return Err(ExprError::UnknownVariable(name.to_string()));
        };
        self.stack.push(name.to_string());
        let value = self.eval_value(&raw);
        self.stack.pop();
        let value = value?;
        self.cache.insert(name.to_string(), value);
        Ok(value)
    }

    fn eval_expr(&mut self, value: &ExprValue) -> Result<f64, ExprError> {
        self.eval_value(value)
    }
}

fn eval_rect(
    id: &str,
    r: &crate::template::RectExpr,
    resolver: &mut Resolver,
) -> Result<RectF, SolveError> {
    let x = resolver.eval_expr(&r.x)?;
    let y = resolver.eval_expr(&r.y)?;
    let w = resolver.eval_expr(&r.w)?;
    let h = resolver.eval_expr(&r.h)?;
    if w < 0.0 || h < 0.0 {
        return Err(SolveError::InvalidGeometry {
            id: id.to_string(),
            reason: "宽高不能为负数".into(),
        });
    }
    Ok(RectF { x, y, w, h })
}

pub fn normalize_angle_degrees(angle: f64) -> f64 {
    if !angle.is_finite() {
        return 0.0;
    }
    let mut a = angle % 360.0;
    if a <= -180.0 {
        a += 360.0;
    } else if a > 180.0 {
        a -= 360.0;
    }
    if a.abs() < 1e-12 {
        0.0
    } else {
        a
    }
}

pub fn is_default_composition(c: &Composition) -> bool {
    let angle = normalize_angle_degrees(c.angle);
    (c.zoom - 1.0).abs() < 1e-9
        && (c.center_x - 0.5).abs() < 1e-9
        && (c.center_y - 0.5).abs() < 1e-9
        && angle.abs() < 1e-9
        && c.crop_ratio.is_none()
}

fn finite_or(v: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        fallback
    }
}

fn compute_crop_with_ratio(
    source_w: f64,
    source_h: f64,
    default_ratio: f64,
    composition: &Composition,
) -> (CoverTransform, f64, f64) {
    let sw = source_w.max(1.0);
    let sh = source_h.max(1.0);
    let zoom = finite_or(composition.zoom, 1.0).clamp(1.0, 8.0);
    let cx = finite_or(composition.center_x, 0.5).clamp(0.0, 1.0);
    let cy = finite_or(composition.center_y, 0.5).clamp(0.0, 1.0);
    let angle = normalize_angle_degrees(composition.angle);
    let ratio = composition
        .crop_ratio
        .filter(|r| r.is_finite() && *r > 0.0)
        .unwrap_or(default_ratio)
        .clamp(0.2, 5.0);

    let theta = angle.to_radians();
    let (sin_t, cos_t) = theta.sin_cos();
    let c = cos_t.abs();
    let s = sin_t.abs();

    // Largest axis-aligned rectangle of ratio `ratio` inside the rotated source.
    let base_w = (sw / (c + s / ratio)).min(sh / (s + c / ratio));
    let crop_w = (base_w / zoom).max(1.0);
    let crop_h = (crop_w / ratio).max(1.0);
    let hw = crop_w * 0.5;
    let hh = crop_h * 0.5;

    // Projection half-extents of the window in unrotated source coordinates.
    let ext_x = c * hw + s * hh;
    let ext_y = s * hw + c * hh;

    // Rotate window-center offset into source coordinates, then clamp so all
    // four source corners stay strictly inside [0, SW] × [0, SH].
    let ox = (cx - 0.5) * sw;
    let oy = (cy - 0.5) * sh;
    let want_x = sw * 0.5 + (cos_t * ox + sin_t * oy);
    let want_y = sh * 0.5 + (-sin_t * ox + cos_t * oy);
    let min_cx = ext_x.min(sw * 0.5);
    let max_cx = (sw - ext_x).max(min_cx);
    let min_cy = ext_y.min(sh * 0.5);
    let max_cy = (sh - ext_y).max(min_cy);
    let center_x = want_x.clamp(min_cx, max_cx);
    let center_y = want_y.clamp(min_cy, max_cy);

    let to_source = |dx: f64, dy: f64| -> [f64; 2] {
        [
            (center_x + cos_t * dx + sin_t * dy).clamp(0.0, sw),
            (center_y - sin_t * dx + cos_t * dy).clamp(0.0, sh),
        ]
    };
    let quad = [
        to_source(-hw, -hh), // TL
        to_source(hw, -hh),  // TR
        to_source(hw, hh),   // BR
        to_source(-hw, hh),  // BL
    ];
    let rotated = angle.abs() > 1e-9;
    let src_x = quad.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
    let src_y = quad.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
    let src_w = quad.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max) - src_x;
    let src_h = quad.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max) - src_y;

    (
        CoverTransform {
            src_x,
            src_y,
            src_w,
            src_h,
            quad_src: if rotated { Some(quad) } else { None },
        },
        crop_w,
        crop_h,
    )
}

/// Compute the visible source crop for a cover photo (supports angle/ratio).
pub fn cover_transform(
    source_w: f64,
    source_h: f64,
    slot_w: f64,
    slot_h: f64,
    composition: &Composition,
) -> CoverTransform {
    compute_crop_with_ratio(source_w, source_h, slot_w / slot_h.max(1.0), composition).0
}

/// Logical width/height ratio of the sampled window in `CoverTransform`.
pub fn cover_window_ratio(cover: &CoverTransform) -> f64 {
    if let Some(q) = cover.quad_src {
        let dx = q[1][0] - q[0][0];
        let dy = q[1][1] - q[0][1];
        let top = (dx * dx + dy * dy).sqrt();
        let lx = q[3][0] - q[0][0];
        let ly = q[3][1] - q[0][1];
        let left = (lx * lx + ly * ly).sqrt();
        if left > 1e-9 {
            return top / left;
        }
    }
    cover.src_w / cover.src_h.max(1e-9)
}

fn contain_rect(frame: RectF, ratio: f64) -> RectF {
    let r = ratio.clamp(0.2, 5.0);
    let frame_ratio = frame.w / frame.h.max(1e-9);
    if (frame_ratio - r).abs() < 1e-9 {
        return frame;
    }
    let (w, h) = if frame_ratio > r {
        (frame.h * r, frame.h)
    } else {
        (frame.w, frame.w / r)
    };
    RectF {
        x: frame.x + (frame.w - w) * 0.5,
        y: frame.y + (frame.h - h) * 0.5,
        w,
        h,
    }
}

/// Solve a scene snapshot into concrete geometry and resolved text.
pub fn solve_scene(req: &SceneRequest) -> Result<SolvedLayout, SolveError> {
    req.template.validate()?;
    if req.source.width == 0 || req.source.height == 0 {
        return Err(SolveError::InvalidSource(
            req.source.width,
            req.source.height,
        ));
    }
    let sw = req.source.width as f64;
    let sh = req.source.height as f64;
    let primary_photo_fit = req.template.layers.iter().find_map(|l| match l {
        LayerSpec::Photo(p) => Some(p.fit.as_str()),
        _ => None,
    });
    let natural_crop_active =
        primary_photo_fit == Some("natural") && !is_default_composition(&req.composition);
    let (template_sw, template_sh) = if natural_crop_active {
        let (_, cw, ch) = compute_crop_with_ratio(sw, sh, sw / sh, &req.composition);
        (cw.round().max(1.0), ch.round().max(1.0))
    } else {
        (sw, sh)
    };
    let short_edge = template_sw.min(template_sh);

    // 1. Parameter values: defaults overlaid with clamped user overrides.
    let mut base = HashMap::new();
    base.insert("SW".to_string(), template_sw);
    base.insert("SH".to_string(), template_sh);
    let mut param_values: IndexMap<String, f64> = IndexMap::new();
    for (key, spec) in &req.template.params {
        let raw = req.params.get(key).copied().unwrap_or(spec.default);
        if !raw.is_finite() {
            return Err(SolveError::Template(TemplateError::Invalid(format!(
                "参数 `{key}` 不是有限数值"
            ))));
        }
        let value = raw.clamp(spec.min, spec.max);
        param_values.insert(key.clone(), value);
        base.insert(key.clone(), value);
    }
    // Unknown override keys are ignored rather than breaking an existing session.

    // 2. Canvas width, then height; W/H are only visible at their stage.
    let mut resolver = Resolver {
        raw_vars: &req.template.vars,
        base,
        cache: HashMap::new(),
        stack: Vec::new(),
    };
    let width_raw = resolver.eval_expr(&req.template.canvas.width)?;
    if !width_raw.is_finite() || width_raw < 1.0 || width_raw > 200_000.0 {
        return Err(SolveError::InvalidCanvas(width_raw, 0.0));
    }
    let width = width_raw.round();
    resolver.base.insert("W".to_string(), width);
    let height_raw = resolver.eval_expr(&req.template.canvas.height)?;
    if !height_raw.is_finite() || height_raw < 1.0 || height_raw > 200_000.0 {
        return Err(SolveError::InvalidCanvas(width, height_raw));
    }
    let height = height_raw.round();
    resolver.base.insert("H".to_string(), height);

    // Validate every declared variable eagerly so malformed templates do not
    // silently pass just because a variable is unused by the layers.
    let var_names: Vec<String> = req.template.vars.keys().cloned().collect();
    for name in &var_names {
        resolver.resolve_ident(name)?;
    }

    let w_nat = width;
    let h_nat = height;
    let short_natural = w_nat.min(h_nat);

    // 3. Resolve layers at natural scale.
    let mut natural_layers: Vec<ResolvedLayer> = Vec::new();
    let mut warnings: Vec<LayoutWarning> = Vec::new();
    let mut requested_font: Option<FontRequest> = None;
    let mut has_cover = false;
    let missing_policy = req.template.missing_policy.clone();

    for layer in &req.template.layers {
        match layer {
            LayerSpec::BlurredBackdrop(b) => {
                if b.source != "photo" {
                    return Err(SolveError::Unsupported(format!(
                        "模糊层 `{}` 的来源 `{}` 不受支持",
                        b.id, b.source
                    )));
                }
                let radius = resolver.eval_expr(&b.blur_radius)?.max(0.0);
                let dim = match &b.dim {
                    Some(v) => resolver.eval_expr(v)?.clamp(0.0, 1.0),
                    None => 0.0,
                };
                let long_edge = w_nat.max(h_nat);
                let proxy_long_edge = long_edge.round().clamp(256.0, 1600.0) as u32;
                natural_layers.push(ResolvedLayer::Backdrop {
                    id: b.id.clone(),
                    radius,
                    overscan: b.overscan,
                    dim,
                    dim_color: b.dim_color.clone(),
                    proxy_long_edge,
                });
            }
            LayerSpec::Photo(p) => {
                let slot_frame = eval_rect(&p.id, &p.frame, &mut resolver)?;
                if slot_frame.w < 1.0 || slot_frame.h < 1.0 {
                    return Err(SolveError::InvalidGeometry {
                        id: p.id.clone(),
                        reason: "照片槽尺寸必须大于 0".into(),
                    });
                }
                let needs_cover = p.fit == "cover"
                    || (p.fit == "natural" && !is_default_composition(&req.composition));
                if p.fit == "cover" {
                    has_cover = true;
                }
                let (cover, frame) = if needs_cover {
                    let default_ratio = if p.fit == "cover" {
                        slot_frame.w / slot_frame.h
                    } else {
                        sw / sh
                    };
                    let (cov, _, _) =
                        compute_crop_with_ratio(sw, sh, default_ratio, &req.composition);
                    let draw_ratio = if p.fit == "cover" {
                        req.composition
                            .crop_ratio
                            .filter(|r| r.is_finite() && *r > 0.0)
                            .unwrap_or(slot_frame.w / slot_frame.h)
                    } else {
                        cover_window_ratio(&cov)
                    };
                    (Some(cov), contain_rect(slot_frame, draw_ratio))
                } else {
                    (None, slot_frame)
                };
                let corner_radius = resolver
                    .eval_expr(&p.corner_radius)?
                    .max(0.0)
                    .min(frame.w.min(frame.h) * 0.5);
                let stroke_width = p
                    .stroke_width
                    .as_ref()
                    .map(|v| resolver.eval_expr(v))
                    .transpose()?
                    .unwrap_or(0.0)
                    .max(0.0);
                let stroke_color = match (&p.stroke_color, stroke_width > 0.0) {
                    (Some(sc), true) => {
                        parse_color(sc)?;
                        Some(sc.clone())
                    }
                    _ => None,
                };
                natural_layers.push(ResolvedLayer::Photo {
                    id: p.id.clone(),
                    frame,
                    fit: p.fit.clone(),
                    cover,
                    corner_radius,
                    stroke_width,
                    stroke_color,
                });
            }
            LayerSpec::Image(im) => {
                if im.source.starts_with("builtin-logo:") {
                    warnings.push(LayoutWarning {
                        code: "removedBuiltinLogo".into(),
                        message: "模板引用的内置相机品牌贴图已移除，可改用自定义水印图片".into(),
                    });
                    continue;
                }
                let visible_val = resolver.eval_expr(&im.visible)?;
                if visible_val < 0.5 || im.opacity <= 0.001 {
                    continue;
                }
                let frame = eval_rect(&im.id, &im.frame, &mut resolver)?;
                let cr = resolver
                    .eval_expr(&im.corner_radius)?
                    .max(0.0)
                    .min(frame.w.min(frame.h) * 0.5);
                natural_layers.push(ResolvedLayer::Image {
                    id: im.id.clone(),
                    frame,
                    source: im.source.clone(),
                    fit: im.fit.clone(),
                    opacity: im.opacity.clamp(0.0, 1.0),
                    tint: resolve_tint(im.tint.as_ref(), &req.template.canvas.background),
                    corner_radius: cr,
                });
            }
            LayerSpec::Shape(s) => {
                if s.opacity <= 0.001 {
                    continue;
                }
                let frame = eval_rect(&s.id, &s.frame, &mut resolver)?;
                let cr = resolver
                    .eval_expr(&s.corner_radius)?
                    .max(0.0)
                    .min(frame.w.min(frame.h) * 0.5);
                natural_layers.push(ResolvedLayer::Shape {
                    id: s.id.clone(),
                    frame,
                    shape_kind: s.kind.clone(),
                    color: s.color.clone(),
                    opacity: s.opacity.clamp(0.0, 1.0),
                    corner_radius: cr,
                });
            }
            LayerSpec::Text(t) => {
                let bounds = eval_rect(&t.id, &t.bounds, &mut resolver)?;
                let size = resolver.eval_expr(&t.size)?;
                if size <= 0.0 || !size.is_finite() {
                    return Err(SolveError::InvalidGeometry {
                        id: t.id.clone(),
                        reason: "字号必须大于 0".into(),
                    });
                }
                let offset_x = resolver.eval_expr(&t.offset.x)?;
                let offset_y = resolver.eval_expr(&t.offset.y)?;
                let letter_spacing = match &t.letter_spacing {
                    Some(v) => resolver.eval_expr(v)?,
                    None => 0.0,
                };
                let ov = req.text_layers.get(&t.id);
                let visible = ov.and_then(|o| o.visible).unwrap_or(req.text.visible);
                let font = ov
                    .and_then(|o| o.font.clone())
                    .or_else(|| req.text.font.clone())
                    .unwrap_or_else(|| FontRequest::from(&t.font));
                if requested_font.is_none() {
                    requested_font = Some(font.clone());
                }
                let raw_text = ov
                    .and_then(|o| o.content.clone())
                    .or_else(|| req.text.content.clone())
                    .unwrap_or_else(|| t.text.clone());
                let resolved = resolve_text(
                    &raw_text,
                    &req.metadata,
                    &req.author,
                    req.preview,
                    &missing_policy,
                );
                if !visible {
                    continue;
                }
                let color = ov
                    .and_then(|o| o.color.clone())
                    .or_else(|| req.text.color.clone())
                    .unwrap_or_else(|| t.color.clone());
                parse_color(&color)?;
                let opacity = ov
                    .and_then(|o| o.opacity)
                    .or(req.text.opacity)
                    .unwrap_or(t.opacity)
                    .clamp(0.0, 1.0);
                let mut auto_fit = t.auto_fit.clone();
                if let Some(enabled) = ov.and_then(|o| o.auto_fit).or(req.text.auto_fit) {
                    auto_fit.enabled = enabled;
                }
                let size = (size * ov.and_then(|o| o.size_scale).unwrap_or(1.0)).max(1.0);
                let align = ov
                    .and_then(|o| o.align.clone())
                    .or_else(|| req.text.align.clone())
                    .unwrap_or_else(|| {
                        if t.align.is_empty() {
                            default_align()
                        } else {
                            t.align.clone()
                        }
                    });
                let valign = ov
                    .and_then(|o| o.valign.clone())
                    .or_else(|| req.text.valign.clone())
                    .unwrap_or_else(|| {
                        if t.valign.is_empty() {
                            default_valign()
                        } else {
                            t.valign.clone()
                        }
                    });
                natural_layers.push(ResolvedLayer::Text {
                    id: t.id.clone(),
                    raw_text,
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
                    letter_spacing: ov
                        .and_then(|o| o.letter_spacing)
                        .or(req.text.letter_spacing)
                        .unwrap_or(letter_spacing),
                });
            }
        }
    }

    // Optional global custom watermark overlay (drawn in an independent corner slot).
    if let Some(cl) = &req.custom_logo {
        if cl.enabled {
            let aspect = if cl.aspect.is_finite() && cl.aspect > 0.0 {
                cl.aspect
            } else {
                3.0
            };
            let chh = (w_nat.min(h_nat) * cl.size_ratio.clamp(0.01, 0.3)).max(8.0);
            let cww = (chh * aspect).min(w_nat * 0.8);
            let frame = grid_frame(&cl.position, cww, chh, w_nat, h_nat);
            natural_layers.push(ResolvedLayer::Image {
                id: "__custom_logo".into(),
                frame,
                source: "custom-watermark".into(),
                fit: "contain".into(),
                opacity: cl.opacity.clamp(0.0, 1.0),
                tint: resolve_tint(cl.tint.as_ref(), &req.template.canvas.background),
                corner_radius: 0.0,
            });
        }
    }

    // 4. GPU bitmap limit / max_dimension protection.
    let limit = req.max_dimension.unwrap_or(DEFAULT_MAX_DIMENSION).max(16);
    let mut scale = 1.0f64;
    let mut max_applied = false;
    if w_nat > limit as f64 || h_nat > limit as f64 {
        scale = (limit as f64 / w_nat).min(limit as f64 / h_nat).min(1.0);
        max_applied = true;
        warnings.push(LayoutWarning {
            code: "canvasScaled".into(),
            message: format!(
                "画布超过 {} px 上限，已按比例缩小到 {}×{}",
                limit,
                (w_nat * scale).round().max(1.0) as u32,
                (h_nat * scale).round().max(1.0) as u32
            ),
        });
    }
    let final_w = if max_applied {
        ((w_nat * scale).round() as u32).clamp(1, limit)
    } else {
        w_nat as u32
    };
    let final_h = if max_applied {
        ((h_nat * scale).round() as u32).clamp(1, limit)
    } else {
        h_nat as u32
    };

    // Portrait / extreme aspect warning for cover templates (e.g. cinema black).
    if has_cover && sh > sw {
        warnings.push(LayoutWarning {
            code: "portraitCrop".into(),
            message: "此边框会大幅裁切竖图，可拖动调整构图或换用高斯模糊/白纸边框".into(),
        });
    }

    // Scale layers when max_dimension protection kicked in.
    let layers: Vec<ResolvedLayer> = natural_layers
        .into_iter()
        .map(|layer| {
            if !max_applied {
                return layer;
            }
            match layer {
                ResolvedLayer::Backdrop {
                    id,
                    radius,
                    overscan,
                    dim,
                    dim_color,
                    proxy_long_edge,
                } => ResolvedLayer::Backdrop {
                    id,
                    radius: (radius * scale).max(0.0),
                    overscan,
                    dim,
                    dim_color,
                    proxy_long_edge: proxy_long_edge.min(final_w.max(final_h)).max(32),
                },
                ResolvedLayer::Photo {
                    id,
                    frame,
                    fit,
                    cover,
                    corner_radius,
                    stroke_width,
                    stroke_color,
                } => ResolvedLayer::Photo {
                    id,
                    frame: RectF {
                        x: frame.x * scale,
                        y: frame.y * scale,
                        w: frame.w * scale,
                        h: frame.h * scale,
                    },
                    fit,
                    cover,
                    corner_radius: corner_radius * scale,
                    stroke_width: stroke_width * scale,
                    stroke_color,
                },
                ResolvedLayer::Image {
                    id,
                    frame,
                    source,
                    fit,
                    opacity,
                    tint,
                    corner_radius,
                } => ResolvedLayer::Image {
                    id,
                    frame: RectF {
                        x: frame.x * scale,
                        y: frame.y * scale,
                        w: frame.w * scale,
                        h: frame.h * scale,
                    },
                    source,
                    fit,
                    opacity,
                    tint,
                    corner_radius: corner_radius * scale,
                },
                ResolvedLayer::Shape {
                    id,
                    frame,
                    shape_kind,
                    color,
                    opacity,
                    corner_radius,
                } => ResolvedLayer::Shape {
                    id,
                    frame: RectF {
                        x: frame.x * scale,
                        y: frame.y * scale,
                        w: frame.w * scale,
                        h: frame.h * scale,
                    },
                    shape_kind,
                    color,
                    opacity,
                    corner_radius: corner_radius * scale,
                },
                ResolvedLayer::Text {
                    id,
                    raw_text,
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
                } => ResolvedLayer::Text {
                    id,
                    raw_text,
                    resolved,
                    size: size * scale,
                    color,
                    opacity,
                    font,
                    bounds: RectF {
                        x: bounds.x * scale,
                        y: bounds.y * scale,
                        w: bounds.w * scale,
                        h: bounds.h * scale,
                    },
                    offset_x: offset_x * scale,
                    offset_y: offset_y * scale,
                    align,
                    valign,
                    auto_fit,
                    letter_spacing: letter_spacing * scale,
                },
            }
        })
        .collect();

    // 5. Resolved params for the UI (natural pixel conversion).
    let mut params = Vec::with_capacity(req.template.params.len());
    for (key, spec) in &req.template.params {
        let value = *param_values.get(key).unwrap_or(&spec.default);
        let (pixel_value, pixel_label) = if spec.kind == "ratio" {
            let px = match spec.of.as_deref() {
                Some("shortEdge") => value * short_edge,
                Some("canvasHeight") => value * h_nat,
                Some("canvasWidth") => value * w_nat,
                _ => value * short_natural,
            };
            let label = if key.to_lowercase().contains("blur") {
                format!("σ≈{:.0} px", px.max(0.0))
            } else {
                format!("{:.0} px", px.max(0.0))
            };
            (Some(px), Some(label))
        } else {
            (None, None)
        };
        params.push(ResolvedParam {
            key: key.clone(),
            label: spec.label.clone(),
            group: spec.group.clone(),
            kind: spec.kind.clone(),
            of: spec.of.clone(),
            value,
            default: spec.default,
            min: spec.min,
            max: spec.max,
            step: spec.step,
            unit: spec.unit.clone(),
            description: spec.description.clone(),
            advanced: spec.advanced,
            pixel_value,
            pixel_label,
        });
    }

    Ok(SolvedLayout {
        canvas: CanvasSize {
            width: final_w,
            height: final_h,
        },
        natural_canvas: CanvasSize {
            width: w_nat as u32,
            height: h_nat as u32,
        },
        scale,
        background: req.template.canvas.background.clone(),
        layers,
        params,
        warnings,
        max_dimension_applied: max_applied,
        requested_font: requested_font.unwrap_or_else(|| FontRequest {
            postscript: String::new(),
            family: String::new(),
            style: "Regular".into(),
            fallback: Vec::new(),
        }),
        missing_policy,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn angle_normalization_and_default_detection() {
        assert_eq!(normalize_angle_degrees(0.0), 0.0);
        assert_eq!(normalize_angle_degrees(190.0), -170.0);
        assert_eq!(normalize_angle_degrees(-180.0), 180.0);
        assert_eq!(normalize_angle_degrees(540.0), 180.0);
        assert_eq!(normalize_angle_degrees(f64::NAN), 0.0);
        assert!(is_default_composition(&Composition::default()));
        assert!(!is_default_composition(&Composition {
            angle: 0.2,
            ..Default::default()
        }));
    }

    #[test]
    fn thousand_random_crop_windows_stay_inside_and_keep_ratio() {
        let mut seed: u64 = 0x9E3779B97F4A7C15;
        let mut next = || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((seed >> 11) as f64) / ((1u64 << 53) as f64)
        };
        for i in 0..1500 {
            let sw = 2000.0 + next() * 6000.0;
            let sh = 1500.0 + next() * 5000.0;
            let angle = next() * 90.0 - 45.0;
            let ratio = if i % 3 == 0 {
                None
            } else {
                Some(0.25 + next() * 4.0)
            };
            let comp = Composition {
                zoom: 1.0 + next() * 5.0,
                center_x: next(),
                center_y: next(),
                angle,
                crop_ratio: ratio,
            };
            let cov = cover_transform(sw, sh, sw, sh, &comp);
            let r = ratio.unwrap_or(sw / sh).clamp(0.2, 5.0);
            if let Some(q) = cov.quad_src {
                for p in q {
                    assert!(
                        p[0] >= -1e-6 && p[0] <= sw + 1e-6,
                        "x out of bounds: {p:?} sw={sw}"
                    );
                    assert!(
                        p[1] >= -1e-6 && p[1] <= sh + 1e-6,
                        "y out of bounds: {p:?} sh={sh}"
                    );
                }
                let (w, h) = {
                    let q = q;
                    let top = (q[1][0] - q[0][0]).hypot(q[1][1] - q[0][1]);
                    let left = (q[3][0] - q[0][0]).hypot(q[3][1] - q[0][1]);
                    (top, left)
                };
                assert!((w / h - r).abs() < 1e-6, "ratio mismatch: {} vs {r}", w / h);
            } else {
                assert!(angle.abs() < 1e-9);
                assert!((cov.src_w / cov.src_h - r).abs() < 1e-6);
            }
        }
    }

    #[test]
    fn cover_transform_angle_zero_matches_legacy_axis_aligned() {
        for (zoom, cx, cy) in [(1.0, 0.5, 0.5), (2.0, 0.2, 0.8), (1.4, 1.0, 0.0)] {
            let comp = Composition {
                zoom,
                center_x: cx,
                center_y: cy,
                angle: 0.0,
                crop_ratio: None,
            };
            let cov = cover_transform(6000.0, 4000.0, 6000.0, 2555.0, &comp);
            let scale0 = (6000.0f64 / 6000.0).max(2555.0 / 4000.0);
            let cw = (6000.0 / (scale0 * zoom)).min(6000.0);
            let ch = (2555.0 / (scale0 * zoom)).min(4000.0);
            assert!((cov.src_w - cw).abs() < 1e-9);
            assert!((cov.src_h - ch).abs() < 1e-9);
            assert_eq!(cov.quad_src, None);
        }
    }

    fn test_req(template_id: &str, comp: Composition) -> SceneRequest {
        SceneRequest {
            template: crate::builtin_template(template_id).unwrap(),
            params: Default::default(),
            text: TextOverrides::default(),
            author: "Kizuki".into(),
            metadata: PhotoMetadata::default(),
            source: SourceSize {
                width: 6000,
                height: 4000,
            },
            composition: comp,
            preview: false,
            max_dimension: None,
            text_layers: Default::default(),
            custom_logo: None,
        }
    }

    #[test]
    fn natural_white_paper_one_to_one_wraps_crop_and_rotates_without_changing_cover_slot() {
        let base_layout = solve_scene(&test_req("white-paper", Composition::default())).unwrap();
        let comp = Composition {
            crop_ratio: Some(1.0),
            ..Default::default()
        };
        let sq = solve_scene(&test_req("white-paper", comp)).unwrap();
        let photo = sq
            .layers
            .iter()
            .find_map(|l| match l {
                ResolvedLayer::Photo { frame, cover, .. } => Some((*frame, cover)),
                _ => None,
            })
            .unwrap();
        assert!((photo.0.w - photo.0.h).abs() < 1e-6);
        assert!(photo.1.is_some());
        assert!(sq.natural_canvas.width.abs_diff(sq.natural_canvas.height) < 260);

        let rot = solve_scene(&test_req(
            "white-paper",
            Composition {
                angle: 15.0,
                crop_ratio: Some(1.0),
                ..Default::default()
            },
        ))
        .unwrap();
        let rphoto = rot
            .layers
            .iter()
            .find_map(|l| match l {
                ResolvedLayer::Photo { frame, cover, .. } => Some((*frame, cover)),
                _ => None,
            })
            .unwrap();
        assert!(rphoto.1.unwrap().quad_src.is_some());
        assert!((rphoto.0.w - rphoto.0.h).abs() < 2.0);
        let _ = base_layout;

        let c0 = solve_scene(&test_req("cinema-black", Composition::default())).unwrap();
        let c1 = solve_scene(&test_req(
            "cinema-black",
            Composition {
                angle: 17.0,
                crop_ratio: Some(1.0),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(c0.natural_canvas, c1.natural_canvas);
        let cf0 = c0
            .layers
            .iter()
            .find_map(|l| match l {
                ResolvedLayer::Photo { frame, .. } => Some(*frame),
                _ => None,
            })
            .unwrap();
        let cf1 = c1
            .layers
            .iter()
            .find_map(|l| match l {
                ResolvedLayer::Photo { frame, .. } => Some(*frame),
                _ => None,
            })
            .unwrap();
        assert!(cf1.w <= cf0.w + 1e-6 && cf1.h <= cf0.h + 1e-6);
    }

    #[test]
    fn cross_language_golden_vectors_match_frontend() {
        let a = cover_transform(
            6000.0,
            4000.0,
            6000.0,
            4000.0,
            &Composition {
                angle: 15.0,
                crop_ratio: Some(1.0),
                ..Default::default()
            },
        )
        .quad_src
        .unwrap();
        let exp_a = [
            [1000.0, 845.299462],
            [4154.700538, 0.0],
            [5000.0, 3154.700538],
            [1845.299462, 4000.0],
        ];
        for i in 0..4 {
            assert!((a[i][0] - exp_a[i][0]).abs() < 1e-5, "a[{i}] x {}", a[i][0]);
            assert!((a[i][1] - exp_a[i][1]).abs() < 1e-5, "a[{i}] y {}", a[i][1]);
        }
        let b = cover_transform(
            6000.0,
            4000.0,
            6000.0,
            2555.0,
            &Composition {
                angle: -12.5,
                crop_ratio: None,
                zoom: 1.4,
                center_x: 0.3,
                center_y: 0.6,
            },
        )
        .quad_src
        .unwrap();
        let exp_b = [
            [369.691995, 862.923833],
            [4285.714286, 1731.085074],
            [3916.022291, 3398.657899],
            [0.0, 2530.496659],
        ];
        for i in 0..4 {
            assert!((b[i][0] - exp_b[i][0]).abs() < 1e-5, "b[{i}] x {}", b[i][0]);
            assert!((b[i][1] - exp_b[i][1]).abs() < 1e-5, "b[{i}] y {}", b[i][1]);
        }
        let c = cover_transform(
            6000.0,
            4000.0,
            6000.0,
            4000.0,
            &Composition {
                angle: 0.0,
                crop_ratio: Some(2.35),
                ..Default::default()
            },
        )
        .quad_src;
        let c_w = cover_transform(
            6000.0,
            4000.0,
            6000.0,
            4000.0,
            &Composition {
                angle: 0.0,
                crop_ratio: Some(2.35),
                ..Default::default()
            },
        );
        assert!(c.is_none());
        assert!((c_w.src_w / c_w.src_h - 2.35).abs() < 1e-9);
        let d = cover_transform(
            6000.0,
            4000.0,
            6000.0,
            4000.0,
            &Composition {
                angle: 12.0,
                crop_ratio: Some(1.0 / 2.35),
                ..Default::default()
            },
        )
        .quad_src
        .unwrap();
        let exp_d = [
            [1829.678188, 331.788285],
            [3390.619343, 0.0],
            [4170.321812, 3668.211715],
            [2609.380657, 4000.0],
        ];
        for i in 0..4 {
            assert!((d[i][0] - exp_d[i][0]).abs() < 1e-5, "d[{i}] x {}", d[i][0]);
            assert!((d[i][1] - exp_d[i][1]).abs() < 1e-5, "d[{i}] y {}", d[i][1]);
        }
    }
}
