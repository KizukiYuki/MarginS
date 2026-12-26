//! Pure domain layer: templates, safe expressions, canvas solving, variables
//! and camera normalization. No window, GPU or filesystem dependencies.

pub mod camera;
pub mod expr;
pub mod lens;
pub mod metadata;
pub mod scene;
pub mod template;
pub mod variables;

pub use camera::{camera_display, normalize_camera};
pub use lens::{lens_display, simplify_lens};
pub use metadata::PhotoMetadata;
pub use scene::{
    cover_transform, cover_window_ratio, is_default_composition, normalize_angle_degrees,
    solve_scene, CanvasSize, Composition, CoverTransform, CustomLogoRequest, FontRequest,
    LayoutWarning, RectF, ResolvedLayer, ResolvedParam, SceneRequest, SolveError, SolvedLayout,
    SourceSize, TextLayerOverride, TextOverrides,
};
pub use template::{
    parse_color, AutoFitSpec, BackdropLayer, CanvasSpec, ExprValue, FontSpec, ImageLayer,
    LayerSpec, MissingPolicy, OffsetExpr, ParamSpec, PhotoLayer, RectExpr, ShapeLayer, Template,
    TemplateError, TextLayer, SCHEMA_V1, SCHEMA_V2,
};
pub use variables::{resolve_text, variable_value, ResolvedText, SUPPORTED_VARIABLES};

pub const BUILTIN_IDS: [&str; 5] = [
    "blur-frame",
    "white-paper",
    "cinema-black",
    "mat-card",
    "film-line",
];

const BLUR_FRAME_JSON: &str = include_str!("../../../templates/blur-frame/template.json");
const WHITE_PAPER_JSON: &str = include_str!("../../../templates/white-paper/template.json");
const CINEMA_BLACK_JSON: &str = include_str!("../../../templates/cinema-black/template.json");
const MAT_CARD_JSON: &str = include_str!("../../../templates/mat-card/template.json");
const FILM_LINE_JSON: &str = include_str!("../../../templates/film-line/template.json");

/// Built-in templates, parsed and validated from the same JSON that is packed
/// into `templates/*.msframe`.
pub fn builtin_templates() -> Vec<Template> {
    [
        ("blur-frame", BLUR_FRAME_JSON),
        ("white-paper", WHITE_PAPER_JSON),
        ("cinema-black", CINEMA_BLACK_JSON),
        ("mat-card", MAT_CARD_JSON),
        ("film-line", FILM_LINE_JSON),
    ]
    .into_iter()
    .map(|(id, src)| {
        Template::from_json_str(src)
            .unwrap_or_else(|e| panic!("invalid built-in template {id}: {e}"))
    })
    .collect()
}

pub fn builtin_template(id: &str) -> Option<Template> {
    let src = match id {
        "blur-frame" => BLUR_FRAME_JSON,
        "white-paper" => WHITE_PAPER_JSON,
        "cinema-black" => CINEMA_BLACK_JSON,
        "mat-card" => MAT_CARD_JSON,
        "film-line" => FILM_LINE_JSON,
        _ => return None,
    };
    Some(Template::from_json_str(src).expect("built-in template must be valid"))
}

pub fn is_builtin_id(id: &str) -> bool {
    BUILTIN_IDS.contains(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use indexmap::IndexMap;

    fn req(id: &str, sw: u32, sh: u32) -> SceneRequest {
        SceneRequest {
            template: builtin_template(id).unwrap(),
            params: IndexMap::new(),
            text: TextOverrides::default(),
            author: "©Kizuki".into(),
            metadata: PhotoMetadata::default(),
            source: SourceSize {
                width: sw,
                height: sh,
            },
            composition: Composition::default(),
            preview: true,
            max_dimension: None,
            text_layers: Default::default(),
            custom_logo: None,
        }
    }

    fn photo_frame(layout: &SolvedLayout) -> (u32, u32, u32, u32) {
        for l in &layout.layers {
            if let ResolvedLayer::Photo { frame, .. } = l {
                return (
                    frame.x.round() as u32,
                    frame.y.round() as u32,
                    frame.w.round() as u32,
                    frame.h.round() as u32,
                );
            }
        }
        panic!("missing photo layer")
    }

    fn text_size(layout: &SolvedLayout) -> f64 {
        for l in &layout.layers {
            if let ResolvedLayer::Text { size, .. } = l {
                return *size;
            }
        }
        panic!("missing text layer")
    }

    #[test]
    fn builtins_parse() {
        let list = builtin_templates();
        assert_eq!(list.len(), 5);
        assert_eq!(list[0].id, "blur-frame");
    }

    #[test]
    fn blur_frame_matches_planning_table() {
        let cases = [
            (6000, 4000, 6480, 4720, 240, 240, 480, 112.0),
            (7952, 5304, 8588, 6258, 318, 318, 636, 148.512),
            (3000, 4000, 3360, 4540, 180, 180, 360, 84.0),
            (3840, 2160, 4100, 2549, 130, 130, 259, 60.48),
        ];
        for (sw, sh, w, h, side, top, bottom, size) in cases {
            let l = solve_scene(&req("blur-frame", sw, sh)).unwrap();
            assert_eq!((l.canvas.width, l.canvas.height), (w, h), "{sw}x{sh}");
            let (x, y, fw, fh) = photo_frame(&l);
            assert_eq!((x, y, fw, fh), (side, top, sw, sh), "{sw}x{sh}");
            assert_eq!(
                l.params
                    .iter()
                    .find(|p| p.key == "bottomRatio")
                    .unwrap()
                    .pixel_value
                    .unwrap()
                    .round() as u32,
                bottom
            );
            assert!((text_size(&l) - size).abs() < 1e-6, "{sw}x{sh}");
        }
    }

    #[test]
    fn white_paper_matches_planning_table() {
        let cases = [
            (6000, 4000, 6400, 4620, 200, 200, 420, 104.0),
            (7952, 5304, 8482, 6126, 265, 265, 557, 137.904),
            (3000, 4000, 3300, 4465, 150, 150, 315, 78.0),
            (3840, 2160, 4056, 2495, 108, 108, 227, 56.16),
        ];
        for (sw, sh, w, h, side, top, bottom, size) in cases {
            let l = solve_scene(&req("white-paper", sw, sh)).unwrap();
            assert_eq!((l.canvas.width, l.canvas.height), (w, h), "{sw}x{sh}");
            let (x, y, fw, fh) = photo_frame(&l);
            assert_eq!((x, y, fw, fh), (side, top, sw, sh), "{sw}x{sh}");
            assert_eq!(
                l.params
                    .iter()
                    .find(|p| p.key == "bottomRatio")
                    .unwrap()
                    .pixel_value
                    .unwrap()
                    .round() as u32,
                bottom
            );
            assert!((text_size(&l) - size).abs() < 1e-6, "{sw}x{sh}");
            assert_eq!(l.background, "#FFFFFF");
        }
    }

    #[test]
    fn cinema_black_matches_planning_table() {
        let cases = [
            (6000, 4000, 6000, 3375, 410, 6000, 2555, 113.179),
            (7952, 5304, 7952, 4473, 544, 7952, 3385, 150.0),
            (3000, 4000, 3000, 1688, 205, 3000, 1278, 56.607),
            (3840, 2160, 3840, 2160, 263, 3840, 1634, 72.435),
        ];
        for (sw, sh, w, h, bar, slot_w, slot_h, size) in cases {
            let l = solve_scene(&req("cinema-black", sw, sh)).unwrap();
            assert_eq!((l.canvas.width, l.canvas.height), (w, h), "{sw}x{sh}");
            let (x, y, fw, fh) = photo_frame(&l);
            assert_eq!((x, y, fw, fh), (0, bar, slot_w, slot_h), "{sw}x{sh}");
            assert!((text_size(&l) - size).abs() < 1e-2, "{sw}x{sh}");
            let has_portrait_warning = l.warnings.iter().any(|w| w.code == "portraitCrop");
            assert_eq!(has_portrait_warning, sw < sh, "{sw}x{sh}");
        }
    }

    #[test]
    fn cinema_geometry_and_text_match() {
        let mut r = req("cinema-black", 7952, 5304);
        r.metadata = PhotoMetadata {
            make: Some("SONY".into()),
            model: Some("ILCE-7RM3".into()),
            ..Default::default()
        };
        let l = solve_scene(&r).unwrap();
        assert_eq!((l.canvas.width, l.canvas.height), (7952, 4473));
        let bar_top = l
            .params
            .iter()
            .find(|p| p.key == "barRatio")
            .unwrap()
            .pixel_value
            .unwrap()
            .round();
        assert_eq!(bar_top, 544.0);
        let caption = l
            .layers
            .iter()
            .find_map(|layer| match layer {
                ResolvedLayer::Text {
                    resolved,
                    size,
                    bounds,
                    offset_y,
                    ..
                } => Some((resolved.text.clone(), *size, *bounds, *offset_y)),
                _ => None,
            })
            .unwrap();
        assert_eq!(caption.0, "Sony a7RIII    ×    ©Kizuki");
        assert!((caption.1 - 150.0).abs() < 1e-6);
        assert_eq!(
            (caption.2.x, caption.2.y, caption.2.w, caption.2.h),
            (0.0, 3929.0, 7952.0, 544.0)
        );
        assert!((caption.3 - 9.5).abs() < 1e-6);
    }

    #[test]
    fn max_dimension_scales_canvas_and_layers() {
        let mut r = req("blur-frame", 6000, 4000);
        r.max_dimension = Some(4096);
        let l = solve_scene(&r).unwrap();
        assert!(l.max_dimension_applied);
        assert_eq!(l.canvas.width, 4096);
        assert!(l.canvas.height <= 4096);
        assert_eq!(l.natural_canvas.width, 6480);
        let (x, y, fw, fh) = photo_frame(&l);
        assert!(x < 160 && y < 160 && fw < 3900 && fh < 2600);
        assert!(l.warnings.iter().any(|w| w.code == "canvasScaled"));
    }

    #[test]
    fn cover_transform_respects_zoom_and_center() {
        let mut r = req("cinema-black", 6000, 4000);
        r.composition = Composition {
            zoom: 1.0,
            center_x: 0.5,
            center_y: 0.5,
            ..Default::default()
        };
        let l = solve_scene(&r).unwrap();
        let cover = l
            .layers
            .iter()
            .find_map(|x| match x {
                ResolvedLayer::Photo { cover, .. } => *cover,
                _ => None,
            })
            .unwrap();
        // 6000x2555 slot from 6000x4000: width limiting, crop_h = 2555.
        assert!((cover.src_w - 6000.0).abs() < 1e-6);
        assert!((cover.src_h - 2555.0).abs() < 0.1);
        assert!((cover.src_y - (4000.0 - cover.src_h) / 2.0).abs() < 0.1);
        // Shift to the bottom edge.
        r.composition = Composition {
            zoom: 1.0,
            center_x: 0.5,
            center_y: 1.0,
            ..Default::default()
        };
        let l = solve_scene(&r).unwrap();
        let cover = l
            .layers
            .iter()
            .find_map(|x| match x {
                ResolvedLayer::Photo { cover, .. } => *cover,
                _ => None,
            })
            .unwrap();
        assert!((cover.src_y + cover.src_h - 4000.0).abs() < 0.1);
    }

    #[test]
    fn text_hidden_or_empty() {
        let mut r = req("white-paper", 600, 400);
        r.text.visible = false;
        let l = solve_scene(&r).unwrap();
        assert!(!l
            .layers
            .iter()
            .any(|x| matches!(x, ResolvedLayer::Text { .. })));
        let mut r = req("white-paper", 600, 400);
        r.text.content = Some(String::new());
        let l = solve_scene(&r).unwrap();
        let text = l.layers.iter().find_map(|x| match x {
            ResolvedLayer::Text { resolved, .. } => Some(resolved.text.clone()),
            _ => None,
        });
        assert_eq!(text.as_deref(), Some(""));
    }

    #[test]
    fn invalid_custom_template_rejected() {
        let bad = r##"{"schema":"margins.frame/99","id":"x","name":"X","canvas":{"background":"#000000","width":"100","height":"100"},"layers":[{"id":"p","type":"photo","frame":{"x":0,"y":0,"w":10,"h":10},"fit":"natural"}]}"##;
        assert!(Template::from_json_str(bad).is_err());
        let unknown_layer = r##"{"schema":"margins.frame/1","id":"x","name":"X","canvas":{"background":"#000000","width":"100","height":"100"},"layers":[{"id":"s","type":"vector-path"}]}"##;
        let err = Template::from_json_str(unknown_layer).unwrap_err();
        assert!(matches!(err, TemplateError::UnsupportedLayer(_)));
    }
}
