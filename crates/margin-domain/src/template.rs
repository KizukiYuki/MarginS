//! Declarative `.msframe` template data model.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use ts_rs::TS;

pub const SCHEMA_V1: &str = "margins.frame/1";
pub const SCHEMA_V2: &str = "margins.frame/2";

#[derive(Debug, Clone, PartialEq, Error)]
pub enum TemplateError {
    #[error("模板 JSON 解析失败：{0}")]
    Json(String),
    #[error("不支持的模板版本 `{0}`，请升级 MarginS")]
    UnsupportedSchema(String),
    #[error("模板需要更新版本的 MarginS（未知图层类型 `{0}`）")]
    UnsupportedLayer(String),
    #[error("模板校验失败：{0}")]
    Invalid(String),
    #[error("不支持的表达式：{0}")]
    Expression(String),
}

/// A literal number or a template expression string.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum ExprValue {
    Bool(bool),
    Number(f64),
    Text(String),
}

impl ExprValue {
    pub fn source(&self) -> String {
        match self {
            ExprValue::Bool(b) => b.to_string(),
            ExprValue::Number(n) => {
                if n.fract() == 0.0 {
                    format!("{n:.1}")
                } else {
                    n.to_string()
                }
            }
            ExprValue::Text(s) => s.clone(),
        }
    }
    pub fn number(n: f64) -> Self {
        ExprValue::Number(n)
    }
    pub fn text(s: impl Into<String>) -> Self {
        ExprValue::Text(s.into())
    }
}

impl From<f64> for ExprValue {
    fn from(v: f64) -> Self {
        ExprValue::Number(v)
    }
}

pub fn default_true() -> bool {
    true
}
pub fn default_overscan() -> f64 {
    1.12
}
pub fn default_dim_color() -> String {
    "#000000".into()
}
pub fn default_align() -> String {
    "center".into()
}
pub fn default_valign() -> String {
    "middle".into()
}
pub fn default_source() -> String {
    "photo".into()
}
pub fn default_style() -> String {
    "Regular".into()
}
pub fn default_expand() -> String {
    "dash".into()
}
pub fn default_export_missing() -> String {
    "blank".into()
}
pub fn default_opacity() -> f64 {
    1.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct Template {
    pub schema: String,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub canvas: CanvasSpec,
    #[serde(default)]
    pub params: IndexMap<String, ParamSpec>,
    #[serde(default)]
    pub vars: IndexMap<String, ExprValue>,
    #[serde(default)]
    pub missing_policy: MissingPolicy,
    pub layers: Vec<LayerSpec>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CanvasSpec {
    pub background: String,
    pub width: ExprValue,
    pub height: ExprValue,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct ParamSpec {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(rename = "type", default = "default_param_type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub of: Option<String>,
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
}

fn default_param_type() -> String {
    "number".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MissingPolicy {
    #[serde(default = "default_expand")]
    pub preview: String,
    #[serde(default = "default_export_missing")]
    pub export: String,
    #[serde(default = "default_true")]
    pub warn: bool,
}

impl Default for MissingPolicy {
    fn default() -> Self {
        Self {
            preview: "dash".into(),
            export: "blank".into(),
            warn: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RectExpr {
    pub x: ExprValue,
    pub y: ExprValue,
    pub w: ExprValue,
    pub h: ExprValue,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct OffsetExpr {
    #[serde(default = "zero_expr")]
    pub x: ExprValue,
    #[serde(default = "zero_expr")]
    pub y: ExprValue,
}

fn zero_expr() -> ExprValue {
    ExprValue::Number(0.0)
}

impl Default for OffsetExpr {
    fn default() -> Self {
        Self {
            x: ExprValue::Number(0.0),
            y: ExprValue::Number(0.0),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct FontSpec {
    #[serde(default)]
    pub postscript: String,
    pub family: String,
    #[serde(default = "default_style")]
    pub style: String,
    #[serde(default)]
    pub fallback: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AutoFitSpec {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_min_scale")]
    pub min_scale: f64,
    #[serde(default = "default_max_lines")]
    pub max_lines: u32,
}

fn default_min_scale() -> f64 {
    0.55
}
fn default_max_lines() -> u32 {
    1
}

impl Default for AutoFitSpec {
    fn default() -> Self {
        Self {
            enabled: true,
            min_scale: 0.55,
            max_lines: 1,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct PhotoLayer {
    pub id: String,
    pub frame: RectExpr,
    /// `natural` keeps the photo at 1:1 source pixels; `cover` fills the slot
    /// with user-adjustable composition.
    pub fit: String,
    #[serde(default = "zero_expr")]
    pub corner_radius: ExprValue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_width: Option<ExprValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stroke_color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct BackdropLayer {
    pub id: String,
    #[serde(default = "default_source")]
    pub source: String,
    pub blur_radius: ExprValue,
    #[serde(default = "default_overscan")]
    pub overscan: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dim: Option<ExprValue>,
    #[serde(default = "default_dim_color")]
    pub dim_color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct TextLayer {
    pub id: String,
    pub text: String,
    pub font: FontSpec,
    pub size: ExprValue,
    pub color: String,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    #[serde(default = "default_align")]
    pub align: String,
    #[serde(default = "default_valign")]
    pub valign: String,
    #[serde(rename = "box")]
    pub bounds: RectExpr,
    #[serde(default)]
    pub offset: OffsetExpr,
    #[serde(default)]
    pub auto_fit: AutoFitSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<ExprValue>,
}

fn default_image_fit() -> String {
    "contain".into()
}

fn default_one_expr() -> ExprValue {
    ExprValue::Number(1.0)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(optional_fields = nullable)]
pub struct ImageLayer {
    pub id: String,
    /// `assets/...` inside the `.msframe` package. Legacy `builtin-logo:<key>` is accepted on import but skipped when solving.
    pub source: String,
    pub frame: RectExpr,
    #[serde(default = "default_image_fit")]
    pub fit: String,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    #[serde(default = "default_one_expr")]
    pub visible: ExprValue,
    /// Optional hex tint `#RRGGBB` or `"auto"` (contrast with canvas background).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tint: Option<String>,
    #[serde(default = "zero_expr")]
    pub corner_radius: ExprValue,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ShapeLayer {
    pub id: String,
    pub kind: String,
    pub frame: RectExpr,
    pub color: String,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    #[serde(default = "zero_expr")]
    pub corner_radius: ExprValue,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum LayerSpec {
    Photo(PhotoLayer),
    BlurredBackdrop(BackdropLayer),
    Text(TextLayer),
    Image(ImageLayer),
    Shape(ShapeLayer),
}

/// Validate an `image` layer `source` string for local-only, safe references.
pub fn validate_image_source(source: &str) -> Result<(), TemplateError> {
    if let Some(brand_key) = source.strip_prefix("builtin-logo:") {
        if brand_key.is_empty()
            || !brand_key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Err(TemplateError::Invalid(format!(
                "内置 Logo 标识 `{source}` 不合法"
            )));
        }
        return Ok(());
    }
    if !source.starts_with("assets/") {
        return Err(TemplateError::Invalid(format!(
            "贴图来源 `{source}` 必须是模板包内 assets/ 路径或内置 Logo 标识（禁止磁盘路径或 URL）"
        )));
    }
    if source.contains('\\')
        || source.contains("..")
        || source.contains(':')
        || source.starts_with('/')
        || source.len() > 120
    {
        return Err(TemplateError::Invalid(format!(
            "贴图路径 `{source}` 不合法"
        )));
    }
    let lower = source.to_ascii_lowercase();
    if !(lower.ends_with(".png") || lower.ends_with(".jpg") || lower.ends_with(".jpeg")) {
        return Err(TemplateError::Invalid(format!(
            "贴图 `{source}` 仅支持 PNG/JPEG 文件"
        )));
    }
    Ok(())
}

impl Template {
    pub fn from_json_str(src: &str) -> Result<Self, TemplateError> {
        let value: serde_json::Value =
            serde_json::from_str(src).map_err(|e| TemplateError::Json(e.to_string()))?;
        Self::from_value(value)
    }

    pub fn from_value(value: serde_json::Value) -> Result<Self, TemplateError> {
        if let Some(layers) = value.get("layers").and_then(|v| v.as_array()) {
            for layer in layers {
                if let Some(kind) = layer.get("type").and_then(|v| v.as_str()) {
                    if !matches!(
                        kind,
                        "photo" | "blurred-backdrop" | "text" | "image" | "shape"
                    ) {
                        return Err(TemplateError::UnsupportedLayer(kind.to_string()));
                    }
                } else {
                    return Err(TemplateError::Invalid("图层缺少 type 字段".into()));
                }
            }
        }
        let template: Template =
            serde_json::from_value(value).map_err(|e| TemplateError::Json(e.to_string()))?;
        template.validate()?;
        Ok(template)
    }

    pub fn validate(&self) -> Result<(), TemplateError> {
        if self.schema != SCHEMA_V1 && self.schema != SCHEMA_V2 {
            return Err(TemplateError::UnsupportedSchema(self.schema.clone()));
        }
        if self.schema != SCHEMA_V2
            && self
                .layers
                .iter()
                .any(|l| matches!(l, LayerSpec::Image(_) | LayerSpec::Shape(_)))
        {
            return Err(TemplateError::Invalid(
                "包含 image 或 shape 图层时模板 schema 必须为 margins.frame/2".into(),
            ));
        }
        if self.id.trim().is_empty() || self.name.trim().is_empty() {
            return Err(TemplateError::Invalid("模板 id 与名称不能为空".into()));
        }
        if !self
            .id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(TemplateError::Invalid(
                "模板 id 只能包含字母、数字、连字符和下划线".into(),
            ));
        }
        parse_color(&self.canvas.background)?;
        let mut param_names = std::collections::BTreeSet::new();
        for (name, p) in &self.params {
            if !is_ident(name) {
                return Err(TemplateError::Invalid(format!("参数名 `{name}` 不合法")));
            }
            if !param_names.insert(name.clone()) {
                return Err(TemplateError::Invalid(format!("参数 `{name}` 重复")));
            }
            for (label, v) in [
                ("default", p.default),
                ("min", p.min),
                ("max", p.max),
                ("step", p.step),
            ] {
                if !v.is_finite() {
                    return Err(TemplateError::Invalid(format!(
                        "参数 `{name}` 的 {label} 不是有限数值"
                    )));
                }
            }
            if p.min > p.max || p.default < p.min || p.default > p.max {
                return Err(TemplateError::Invalid(format!(
                    "参数 `{name}` 的默认值或范围不合法"
                )));
            }
            if p.step <= 0.0 {
                return Err(TemplateError::Invalid(format!(
                    "参数 `{name}` 的步进必须大于 0"
                )));
            }
            match p.kind.as_str() {
                "ratio" => match p.of.as_deref() {
                    Some("shortEdge" | "canvasHeight" | "canvasWidth") => {}
                    _ => {
                        return Err(TemplateError::Invalid(format!(
                            "参数 `{name}` 的 of 必须是 shortEdge/canvasHeight/canvasWidth"
                        )))
                    }
                },
                "number" => {}
                other => {
                    return Err(TemplateError::Invalid(format!(
                        "参数 `{name}` 使用了不支持的类型 `{other}`"
                    )))
                }
            }
        }
        for (name, val) in &self.vars {
            if !is_ident(name) {
                return Err(TemplateError::Invalid(format!("变量名 `{name}` 不合法")));
            }
            if matches!(name.as_str(), "SW" | "SH" | "W" | "H") {
                return Err(TemplateError::Invalid(format!("不能覆盖保留变量 `{name}`")));
            }
            if let Some(key) = self.params.get(name) {
                let _ = key;
                return Err(TemplateError::Invalid(format!("变量 `{name}` 与参数重名")));
            }
            if let ExprValue::Text(s) = val {
                crate::expr::parse(s)
                    .map_err(|e| TemplateError::Expression(format!("变量 `{name}`：{e}")))?;
            }
        }
        for (label, val) in [
            ("canvas.width", &self.canvas.width),
            ("canvas.height", &self.canvas.height),
        ] {
            if let ExprValue::Text(s) = val {
                crate::expr::parse(s)
                    .map_err(|e| TemplateError::Expression(format!("{label}：{e}")))?;
            }
        }
        let mut ids = std::collections::BTreeSet::new();
        let mut photos = 0usize;
        let mut backdrops = 0usize;
        for layer in &self.layers {
            let id = match layer {
                LayerSpec::Photo(p) => {
                    photos += 1;
                    validate_rect(&p.frame)?;
                    if !matches!(p.fit.as_str(), "natural" | "cover") {
                        return Err(TemplateError::Invalid(format!(
                            "照片层 `{}` 的 fit 必须是 natural 或 cover",
                            p.id
                        )));
                    }
                    validate_expr(&p.corner_radius)?;
                    if let Some(sw) = &p.stroke_width {
                        validate_expr(sw)?;
                    }
                    if let Some(sc) = &p.stroke_color {
                        parse_color(sc)?;
                    }
                    &p.id
                }
                LayerSpec::Image(im) => {
                    validate_image_source(&im.source)?;
                    validate_rect(&im.frame)?;
                    validate_expr(&im.corner_radius)?;
                    if !matches!(im.fit.as_str(), "contain" | "cover") {
                        return Err(TemplateError::Invalid(format!(
                            "贴图层 `{}` 的 fit 必须是 contain 或 cover",
                            im.id
                        )));
                    }
                    if !(0.0..=1.0).contains(&im.opacity) {
                        return Err(TemplateError::Invalid(format!(
                            "贴图层 `{}` 的 opacity 必须在 0–1 之间",
                            im.id
                        )));
                    }
                    if let Some(t) = &im.tint {
                        if t != "auto" {
                            parse_color(t)?;
                        }
                    }
                    validate_expr(&im.visible)?;
                    &im.id
                }
                LayerSpec::Shape(s) => {
                    if !matches!(s.kind.as_str(), "rect" | "line") {
                        return Err(TemplateError::Invalid(format!(
                            "形状层 `{}` 的 kind 必须是 rect 或 line",
                            s.id
                        )));
                    }
                    validate_rect(&s.frame)?;
                    validate_expr(&s.corner_radius)?;
                    parse_color(&s.color)?;
                    if !(0.0..=1.0).contains(&s.opacity) {
                        return Err(TemplateError::Invalid(format!(
                            "形状层 `{}` 的 opacity 必须在 0–1 之间",
                            s.id
                        )));
                    }
                    &s.id
                }
                LayerSpec::BlurredBackdrop(b) => {
                    backdrops += 1;
                    validate_expr(&b.blur_radius)?;
                    if b.overscan < 1.0 || b.overscan > 2.0 {
                        return Err(TemplateError::Invalid(format!(
                            "模糊层 `{}` 的 overscan 必须在 1.0–2.0 之间",
                            b.id
                        )));
                    }
                    if let Some(dim) = &b.dim {
                        validate_expr(dim)?;
                    }
                    parse_color(&b.dim_color)?;
                    &b.id
                }
                LayerSpec::Text(t) => {
                    validate_rect(&t.bounds)?;
                    validate_expr(&t.size)?;
                    validate_expr(&t.offset.x)?;
                    validate_expr(&t.offset.y)?;
                    if let Some(ls) = &t.letter_spacing {
                        validate_expr(ls)?;
                    }
                    parse_color(&t.color)?;
                    if !(0.0..=1.0).contains(&t.opacity) {
                        return Err(TemplateError::Invalid(format!(
                            "文字层 `{}` 的 opacity 必须在 0–1 之间",
                            t.id
                        )));
                    }
                    if !matches!(t.align.as_str(), "left" | "center" | "right") {
                        return Err(TemplateError::Invalid(format!(
                            "文字层 `{}` 的 align 不支持 `{}`",
                            t.id, t.align
                        )));
                    }
                    if !matches!(t.valign.as_str(), "top" | "middle" | "bottom") {
                        return Err(TemplateError::Invalid(format!(
                            "文字层 `{}` 的 valign 不支持 `{}`",
                            t.id, t.valign
                        )));
                    }
                    if t.auto_fit.enabled
                        && (t.auto_fit.min_scale <= 0.0
                            || t.auto_fit.min_scale > 1.0
                            || t.auto_fit.max_lines == 0)
                    {
                        return Err(TemplateError::Invalid(format!(
                            "文字层 `{}` 的 autoFit 配置不合法",
                            t.id
                        )));
                    }
                    &t.id
                }
            };
            if id.trim().is_empty() {
                return Err(TemplateError::Invalid("图层 id 不能为空".into()));
            }
            if !ids.insert(id.clone()) {
                return Err(TemplateError::Invalid(format!("图层 id `{id}` 重复")));
            }
        }
        if photos != 1 {
            return Err(TemplateError::Invalid(
                "模板必须且只能包含一个主照片槽".into(),
            ));
        }
        if backdrops > 1 {
            return Err(TemplateError::Invalid("模板最多包含一个模糊背景层".into()));
        }
        Ok(())
    }

    /// Return a clone with the given parameter defaults replaced.
    /// True when the template declares v2-only layer types (`image` / `shape`).
    pub fn uses_v2_layers(&self) -> bool {
        self.layers
            .iter()
            .any(|l| matches!(l, LayerSpec::Image(_) | LayerSpec::Shape(_)))
    }

    pub fn with_param_defaults(&self, overrides: &IndexMap<String, f64>) -> Self {
        let mut next = self.clone();
        for (k, v) in overrides {
            if let Some(p) = next.params.get_mut(k) {
                p.default = *v;
            }
        }
        next
    }
}

pub fn is_ident(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn validate_expr(v: &ExprValue) -> Result<(), TemplateError> {
    if let ExprValue::Text(s) = v {
        crate::expr::parse(s).map_err(|e| TemplateError::Expression(e.to_string()))?;
    }
    Ok(())
}

fn validate_rect(r: &RectExpr) -> Result<(), TemplateError> {
    validate_expr(&r.x)?;
    validate_expr(&r.y)?;
    validate_expr(&r.w)?;
    validate_expr(&r.h)?;
    Ok(())
}

/// Parse `#RRGGBB` or `#RRGGBBAA` into straight-alpha RGBA8.
pub fn parse_color(src: &str) -> Result<[u8; 4], TemplateError> {
    let s = src.trim();
    let hex = s
        .strip_prefix('#')
        .ok_or_else(|| TemplateError::Invalid(format!("颜色 `{src}` 必须形如 #RRGGBB")))?;
    let parse = |range: std::ops::Range<usize>| -> Result<u8, TemplateError> {
        u8::from_str_radix(&hex[range], 16)
            .map_err(|_| TemplateError::Invalid(format!("颜色 `{src}` 不是有效的十六进制颜色")))
    };
    match hex.len() {
        6 => Ok([parse(0..2)?, parse(2..4)?, parse(4..6)?, 255]),
        8 => Ok([parse(0..2)?, parse(2..4)?, parse(4..6)?, parse(6..8)?]),
        _ => Err(TemplateError::Invalid(format!(
            "颜色 `{src}` 必须形如 #RRGGBB 或 #RRGGBBAA"
        ))),
    }
}
