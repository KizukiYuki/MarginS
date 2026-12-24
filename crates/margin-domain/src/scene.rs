//! Scene snapshot → resolved layout (canvas size, layer rectangles, text, etc.).
//!
//! `margin-domain` has no GPU or window dependency. Preview and export both
//! solve the same `SceneRequest`; only the rasterization scale differs.

use crate::expr::{parse, ExprError};
use crate::template::{
    parse_color, AutoFitSpec, ExprValue, FontSpec, LayerSpec, MissingPolicy, Template, TemplateError,
};
use crate::variables::{resolve_text, ResolvedText};
use crate::metadata::PhotoMetadata;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use thiserror::Error;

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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CanvasSize {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RectF {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Composition {
    #[serde(default = "default_zoom")]
    pub zoom: f64,
    #[serde(default = "default_center")]
    pub center_x: f64,
    #[serde(default = "default_center")]
    pub center_y: f64,
}

impl Default for Composition {
    fn default() -> Self {
        Self {
            zoom: 1.0,
            center_x: 0.5,
            center_y: 0.5,
        }
    }
}

/// The visible source rectangle (in source pixel coordinates) of a cover photo.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverTransform {
    pub src_x: f64,
    pub src_y: f64,
    pub src_w: f64,
    pub src_h: f64,
}

/// Font selection override sent by the UI. When absent the template font is used.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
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
        }
    }
}

/// Self-contained scene snapshot. The renderer only needs the referenced photo
/// pixels plus this snapshot, which makes preview, export and tests replayable.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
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
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

/// Compute the visible source crop for a cover photo.
pub fn cover_transform(
    source_w: f64,
    source_h: f64,
    slot_w: f64,
    slot_h: f64,
    composition: &Composition,
) -> CoverTransform {
    let zoom = if composition.zoom.is_finite() {
        composition.zoom.clamp(1.0, 8.0)
    } else {
        1.0
    };
    let cx = if composition.center_x.is_finite() {
        composition.center_x.clamp(0.0, 1.0)
    } else {
        0.5
    };
    let cy = if composition.center_y.is_finite() {
        composition.center_y.clamp(0.0, 1.0)
    } else {
        0.5
    };
    let scale0 = (slot_w / source_w).max(slot_h / source_h);
    let scale = scale0 * zoom;
    let crop_w = (slot_w / scale).min(source_w).max(1.0);
    let crop_h = (slot_h / scale).min(source_h).max(1.0);
    let center_src_x = cx * source_w;
    let center_src_y = cy * source_h;
    let src_x = (center_src_x - crop_w / 2.0).clamp(0.0, (source_w - crop_w).max(0.0));
    let src_y = (center_src_y - crop_h / 2.0).clamp(0.0, (source_h - crop_h).max(0.0));
    CoverTransform {
        src_x,
        src_y,
        src_w: crop_w,
        src_h: crop_h,
    }
}

/// Solve a scene snapshot into concrete geometry and resolved text.
pub fn solve_scene(req: &SceneRequest) -> Result<SolvedLayout, SolveError> {
    req.template.validate()?;
    if req.source.width == 0 || req.source.height == 0 {
        return Err(SolveError::InvalidSource(req.source.width, req.source.height));
    }
    let sw = req.source.width as f64;
    let sh = req.source.height as f64;
    let short_edge = sw.min(sh);

    // 1. Parameter values: defaults overlaid with clamped user overrides.
    let mut base = HashMap::new();
    base.insert("SW".to_string(), sw);
    base.insert("SH".to_string(), sh);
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
                let frame = eval_rect(&p.id, &p.frame, &mut resolver)?;
                if frame.w < 1.0 || frame.h < 1.0 {
                    return Err(SolveError::InvalidGeometry {
                        id: p.id.clone(),
                        reason: "照片槽尺寸必须大于 0".into(),
                    });
                }
                let cover = if p.fit == "cover" {
                    has_cover = true;
                    Some(cover_transform(sw, sh, frame.w, frame.h, &req.composition))
                } else {
                    None
                };
                natural_layers.push(ResolvedLayer::Photo {
                    id: p.id.clone(),
                    frame,
                    fit: p.fit.clone(),
                    cover,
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
                let font = req
                    .text
                    .font
                    .clone()
                    .unwrap_or_else(|| FontRequest::from(&t.font));
                if requested_font.is_none() {
                    requested_font = Some(font.clone());
                }
                let raw_text = req.text.content.clone().unwrap_or_else(|| t.text.clone());
                let resolved = resolve_text(&raw_text, &req.metadata, &req.author, req.preview, &missing_policy);
                if !req.text.visible {
                    continue;
                }
                let color = req.text.color.clone().unwrap_or_else(|| t.color.clone());
                parse_color(&color)?;
                let opacity = req.text.opacity.unwrap_or(t.opacity).clamp(0.0, 1.0);
                let mut auto_fit = t.auto_fit.clone();
                if let Some(enabled) = req.text.auto_fit {
                    auto_fit.enabled = enabled;
                }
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
                    align: if t.align.is_empty() { default_align() } else { t.align.clone() },
                    valign: if t.valign.is_empty() { default_valign() } else { t.valign.clone() },
                    auto_fit,
                    letter_spacing: req.text.letter_spacing.unwrap_or(letter_spacing),
                });
            }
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
