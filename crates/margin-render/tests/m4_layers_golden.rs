use margin_domain::{solve_scene, CustomLogoRequest, LayerSpec, SceneRequest, TextLayerOverride};
use margin_render::logos::ImageBitmapData;
use margin_render::{enumerate_system_fonts, RenderInput, SceneRenderer};
use std::collections::HashMap;
use std::sync::Arc;

fn solid_rgba(w: u32, h: u32, c: [u8; 4]) -> Vec<u8> {
    let mut v = Vec::with_capacity(w as usize * h as usize * 4);
    for _ in 0..w * h {
        v.extend_from_slice(&c);
    }
    v
}

fn px(buf: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * w + x) * 4) as usize;
    [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
}

fn base_req(json: &str) -> SceneRequest {
    SceneRequest {
        template: serde_json::from_str(json).unwrap(),
        params: Default::default(),
        text: Default::default(),
        author: "Tester".into(),
        metadata: Default::default(),
        source: margin_domain::SourceSize {
            width: 200,
            height: 100,
        },
        composition: Default::default(),
        preview: false,
        max_dimension: None,
        text_layers: Default::default(),
        custom_logo: None,
    }
}

fn template_json(body: &str) -> String {
    let mut root: serde_json::Value = serde_json::from_str(
        r##"{"schema":"margins.frame/2","id":"m4-test","name":"M4","canvas":{"background":"#102030","width":"200","height":"100"},"layers":[{"id":"p","type":"photo","fit":"natural","frame":{"x":0,"y":0,"w":"SW","h":"SH"}}]}"##
    ).unwrap();
    let trimmed = body.trim().trim_start_matches(',').trim();
    if !trimmed.is_empty() {
        let extra: serde_json::Value = serde_json::from_str(&format!("[{trimmed}]")).unwrap();
        if let Some(arr) = root["layers"].as_array_mut() {
            for v in extra.as_array().unwrap() {
                arr.push(v.clone());
            }
        }
    }
    serde_json::to_string(&root).unwrap()
}

fn make_renderer() -> SceneRenderer {
    SceneRenderer::new(enumerate_system_fonts()).unwrap()
}

#[test]
fn image_layer_contain_opacity_and_tint_render_predictably() {
    let mut renderer = make_renderer();
    // 4x4 solid white source bitmap in a 40x40 frame at (10,10) on dark bg #102030.
    let src =
        Arc::new(ImageBitmapData::from_rgba(solid_rgba(4, 4, [255, 255, 255, 255]), 4, 4).unwrap());
    let mut map = HashMap::new();
    map.insert("assets/sticker.png".to_string(), src);

    // Untinted white image at opacity 0.5 over #102030 (16,32,48): expect ~ (135,143,151).
    let json = template_json(
        r##",{"id":"img","type":"image","source":"assets/sticker.png","frame":{"x":10,"y":10,"w":40,"h":40},"fit":"contain","opacity":0.5}"##,
    );
    let req = base_req(&json);
    let layout = solve_scene(&req).unwrap();
    let out = renderer
        .render(RenderInput {
            layout: &layout,
            source_size: req.source.clone(),
            source: margin_render::SourceBitmap {
                pixels: &solid_rgba(200, 100, [80, 90, 100, 255]),
                width: 200,
                height: 100,
            },
            target_width: 200,
            target_height: 100,
            cover_bitmap: None,
            preview: false,
            image_bitmaps: Some(&map),
        })
        .unwrap();
    let center = px(&out.rgba, 200, 30, 30);
    assert!(
        (center[0] as i32 - 167).abs() <= 2,
        "unexpected blended color {center:?}"
    );
    assert!(
        (center[2] as i32 - 177).abs() <= 2,
        "unexpected blended blue {center:?}"
    );

    // Tinted pure red 4:1 strip in a 40x40 frame: contain fits 40x10 centered at y=25..35.
    let json_tint = template_json(
        r##",{"id":"img","type":"image","source":"assets/tint-test.png","frame":{"x":10,"y":10,"w":40,"h":40},"fit":"contain","opacity":1,"tint":"#FF0000"}"##,
    );
    let mut tint_map = HashMap::new();
    tint_map.insert(
        "assets/tint-test.png".to_string(),
        Arc::new(ImageBitmapData::from_rgba(solid_rgba(4, 1, [255, 255, 255, 255]), 4, 1).unwrap()),
    );
    let req2 = base_req(&json_tint);
    let layout2 = solve_scene(&req2).unwrap();
    let out2 = renderer
        .render(RenderInput {
            layout: &layout2,
            source_size: req2.source.clone(),
            source: margin_render::SourceBitmap {
                pixels: &solid_rgba(200, 100, [10, 20, 30, 255]),
                width: 200,
                height: 100,
            },
            target_width: 200,
            target_height: 100,
            cover_bitmap: None,
            preview: false,
            image_bitmaps: Some(&tint_map),
        })
        .unwrap();
    let center = px(&out2.rgba, 200, 30, 30);
    assert!(
        center[0] > 230 && center[1] < 20 && center[2] < 20,
        "expected red tinted strip center, got {center:?}"
    );
    assert_eq!(
        px(&out2.rgba, 200, 30, 15),
        [10, 20, 30, 255],
        "letterbox area above contained strip must stay untouched"
    );
}

#[test]
fn shape_rounded_rect_and_photo_stroke_and_corner_sdf() {
    let mut renderer = make_renderer();
    // Use transparent canvas (#00000000) and skip photo via opacity? Photo always drawn, so set photo frame to 0? Use 1x1 photo far away or dark bg.
    // Shape test: draw a rounded rect shape over opaque photo of uniform green so outside corners remain photo green.
    let src_px = solid_rgba(200, 100, [20, 160, 40, 255]);
    let json = template_json(
        r##",{"id":"card","type":"shape","kind":"rect","frame":{"x":40,"y":20,"w":120,"h":60},"color":"#FF0000","opacity":1,"cornerRadius":18}"##,
    );
    let req = base_req(&json);
    let layout = solve_scene(&req).unwrap();
    let out = renderer
        .render(RenderInput {
            layout: &layout,
            source_size: req.source.clone(),
            source: margin_render::SourceBitmap {
                pixels: &src_px,
                width: 200,
                height: 100,
            },
            target_width: 200,
            target_height: 100,
            cover_bitmap: None,
            preview: false,
            image_bitmaps: None,
        })
        .unwrap();
    // Center is red.
    assert_eq!(px(&out.rgba, 200, 100, 50), [255, 0, 0, 255]);
    // Very corner of bounding rect (x=41,y=21) is outside radius -> still green.
    assert_eq!(px(&out.rgba, 200, 41, 21), [20, 160, 40, 255]);
    // Far outside shape is green.
    assert_eq!(px(&out.rgba, 200, 10, 10), [20, 160, 40, 255]);

    // Photo corner radius + stroke: rounded photo corners reveal background, stroke border visible.
    let json2 = r##"{"schema":"margins.frame/2","id":"pr","name":"PR","canvas":{"background":"#0000FF","width":"SW + 20","height":"SH + 20"},"layers":[{"id":"p","type":"photo","fit":"natural","frame":{"x":10,"y":10,"w":"SW","h":"SH"},"cornerRadius":24,"strokeWidth":4,"strokeColor":"#FFFFFF"}]}"##;
    let mut req2 = base_req(json2);
    req2.source.width = 100;
    req2.source.height = 80;
    let layout2 = solve_scene(&req2).unwrap();
    let photo_src = solid_rgba(100, 80, [10, 200, 30, 255]);
    let out2 = renderer
        .render(RenderInput {
            layout: &layout2,
            source_size: req2.source.clone(),
            source: margin_render::SourceBitmap {
                pixels: &photo_src,
                width: 100,
                height: 80,
            },
            target_width: 120,
            target_height: 100,
            cover_bitmap: None,
            preview: false,
            image_bitmaps: None,
        })
        .unwrap();
    assert_eq!(
        px(&out2.rgba, 120, 11, 11),
        [0, 0, 255, 255],
        "photo corner must expose blue background"
    );
    assert_eq!(
        px(&out2.rgba, 120, 60, 50),
        [10, 200, 30, 255],
        "photo interior intact"
    );
    let edge_px = px(&out2.rgba, 120, 11, 50);
    assert!(
        edge_px[0] > 200 && edge_px[2] > 200,
        "white stroke on left edge expected, got {edge_px:?}"
    );
}

#[test]
fn brand_auto_watermark_is_removed_and_custom_logo_still_works() {
    let mut frames = Vec::new();
    for make in ["SONY", "Canon", "FUJIFILM"] {
        let mut req = base_req(&template_json(""));
        req.metadata.make = Some(make.into());
        req.custom_logo = Some(CustomLogoRequest {
            position: "topLeft".into(),
            size_ratio: 0.1,
            aspect: 3.0,
            ..Default::default()
        });
        let layout = solve_scene(&req).unwrap();
        let image_ids: Vec<&str> = layout
            .layers
            .iter()
            .filter_map(|l| match l {
                margin_domain::ResolvedLayer::Image { id, .. } => Some(id.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            image_ids,
            vec!["__custom_logo"],
            "make {make} must only produce custom watermark"
        );
        let f = layout
            .layers
            .iter()
            .find_map(|l| match l {
                margin_domain::ResolvedLayer::Image { id, frame, .. } if id == "__custom_logo" => {
                    Some((frame.x, frame.y, frame.w, frame.h))
                }
                _ => None,
            })
            .unwrap();
        frames.push(f);
    }
    assert!(
        frames.windows(2).all(|w| w[0] == w[1]),
        "custom watermark geometry must not depend on camera make"
    );

    // Historical SceneRequest JSON carrying `brandLogo` deserializes and never renders a brand layer.
    let legacy_json = r##"{"template":{"schema":"margins.frame/1","id":"t","name":"T","canvas":{"background":"#102030","width":"SW","height":"SH"},"layers":[{"id":"p","type":"photo","fit":"natural","frame":{"x":0,"y":0,"w":"SW","h":"SH"}}]},"source":{"width":200,"height":100},"metadata":{"hasExif":true,"make":"SONY"},"brandLogo":{"enabled":true,"position":"topLeft","sizeRatio":0.05,"opacity":1}}"##;
    let legacy_req: SceneRequest = serde_json::from_str(legacy_json).unwrap();
    let legacy_layout = solve_scene(&legacy_req).unwrap();
    assert!(!legacy_layout
        .layers
        .iter()
        .any(|l| matches!(l, margin_domain::ResolvedLayer::Image { .. })));
}

#[test]
fn legacy_builtin_logo_template_layer_skips_with_warning_and_exports() {
    let mut renderer = make_renderer();
    let json = template_json(
        r##",{"id":"old-brand","type":"image","source":"builtin-logo:sony","frame":{"x":10,"y":10,"w":60,"h":20},"fit":"contain","opacity":1}"##,
    );
    let req = base_req(&json);
    let layout = solve_scene(&req).unwrap();
    assert!(layout
        .layers
        .iter()
        .all(|l| !matches!(l, margin_domain::ResolvedLayer::Image { .. })));
    assert!(layout
        .warnings
        .iter()
        .any(|w| w.code == "removedBuiltinLogo" && w.message.contains("内置相机品牌贴图已移除")));
    let out = renderer
        .render(RenderInput {
            layout: &layout,
            source_size: req.source.clone(),
            source: margin_render::SourceBitmap {
                pixels: &solid_rgba(200, 100, [40, 50, 60, 255]),
                width: 200,
                height: 100,
            },
            target_width: 200,
            target_height: 100,
            cover_bitmap: None,
            preview: false,
            image_bitmaps: None,
        })
        .unwrap();
    assert_eq!(px(&out.rgba, 200, 30, 20), [40, 50, 60, 255]);
}

#[test]
fn custom_watermark_uses_supplied_bitmap_and_grid_position() {
    let mut renderer = make_renderer();
    let mut map = HashMap::new();
    map.insert(
        "custom-watermark".to_string(),
        Arc::new(ImageBitmapData::from_rgba(solid_rgba(10, 2, [255, 220, 0, 255]), 10, 2).unwrap()),
    );
    let mut req = base_req(&template_json(""));
    req.custom_logo = Some(CustomLogoRequest {
        position: "bottomRight".into(),
        size_ratio: 0.1,
        aspect: 5.0,
        ..Default::default()
    });
    let layout = solve_scene(&req).unwrap();
    let out = renderer
        .render(RenderInput {
            layout: &layout,
            source_size: req.source.clone(),
            source: margin_render::SourceBitmap {
                pixels: &solid_rgba(200, 100, [10, 20, 30, 255]),
                width: 200,
                height: 100,
            },
            target_width: 200,
            target_height: 100,
            cover_bitmap: None,
            preview: false,
            image_bitmaps: Some(&map),
        })
        .unwrap();
    // Expected bottom-right yellow region around x~185..192, y~85..90.
    let mut yellow = 0;
    for y in 75..96 {
        for x in 175..196 {
            let p = px(&out.rgba, 200, x, y);
            if p[0] > 205 && p[1] > 175 && p[2] < 20 {
                yellow += 1;
            }
        }
    }
    assert!(
        yellow > 40,
        "expected yellow custom watermark in bottom-right, got {yellow}"
    );
}

#[test]
fn d5_multi_text_overrides_apply_per_layer_id() {
    let json = r##"{"schema":"margins.frame/2","id":"mt","name":"MT","canvas":{"background":"#000000","width":"SW","height":"SH"},"layers":[{"id":"p","type":"photo","fit":"natural","frame":{"x":0,"y":0,"w":"SW","h":"SH"}},{"id":"top","type":"text","text":"{date}","font":{"family":"Segoe UI","postscript":"SegoeUI"},"size":20,"color":"#FFFFFF","box":{"x":0,"y":10,"w":"SW","h":30}},{"id":"bottom","type":"text","text":"{camera}","font":{"family":"Segoe UI","postscript":"SegoeUI"},"size":20,"color":"#FFFFFF","box":{"x":0,"y":150,"w":"SW","h":30}}]}"##;
    let mut req = base_req(json);
    req.text.color = Some("#111111".into());
    req.text_layers.insert(
        "top".into(),
        TextLayerOverride {
            color: Some("#FF0000".into()),
            content: Some("TOP-{year}".into()),
            ..Default::default()
        },
    );
    req.text_layers.insert(
        "bottom".into(),
        TextLayerOverride {
            color: Some("#00FF00".into()),
            content: Some("BOT".into()),
            size_scale: Some(1.5),
            ..Default::default()
        },
    );
    req.metadata.date_time_original = Some("2026:12:25 10:20:30".into());
    let layout = solve_scene(&req).unwrap();
    let texts: Vec<_> = layout
        .layers
        .iter()
        .filter(|l| matches!(l, margin_domain::ResolvedLayer::Text { .. }))
        .collect();
    assert_eq!(texts.len(), 2);
    if let margin_domain::ResolvedLayer::Text {
        resolved,
        color,
        size,
        ..
    } = texts[0]
    {
        assert_eq!(resolved.text, "TOP-2026");
        assert_eq!(color, "#FF0000");
        assert!((*size - 20.0).abs() < 1e-6);
    }
    if let margin_domain::ResolvedLayer::Text {
        resolved,
        color,
        size,
        ..
    } = texts[1]
    {
        assert_eq!(resolved.text, "BOT");
        assert_eq!(color, "#00FF00");
        assert!((*size - 30.0).abs() < 1e-6);
    }

    // Ensure film-line built-in template exposes two independent text layers.
    let film = margin_domain::builtin_template("film-line").unwrap();
    let tc = film
        .layers
        .iter()
        .filter(|l| matches!(l, LayerSpec::Text(_)))
        .count();
    assert_eq!(tc, 2);
}

#[test]
fn m4_layers_preview_and_export_renderers_match_pixels() {
    let mut renderer = make_renderer();
    let src =
        Arc::new(ImageBitmapData::from_rgba(solid_rgba(6, 6, [255, 255, 255, 255]), 6, 6).unwrap());
    let mut map = HashMap::new();
    map.insert("assets/p.png".to_string(), src);
    let json = r##"{"schema":"margins.frame/2","id":"peq","name":"PEQ","canvas":{"background":"#203040","width":"SW + 40","height":"SH + 60"},"layers":[{"id":"p","type":"photo","fit":"natural","frame":{"x":20,"y":20,"w":"SW","h":"SH"},"cornerRadius":12,"strokeWidth":2,"strokeColor":"#FFFFFF"},{"id":"s","type":"shape","kind":"rect","frame":{"x":30,"y":30,"w":80,"h":40},"color":"#22AA88","opacity":0.8,"cornerRadius":8},{"id":"im","type":"image","source":"assets/p.png","frame":{"x":120,"y":30,"w":40,"h":40},"fit":"contain","opacity":0.9,"tint":"#FF3300"}]}"##;
    let req = base_req(json);
    let layout = solve_scene(&req).unwrap();
    let px_src = solid_rgba(200, 100, [90, 80, 70, 255]);
    let mut render_with = |preview: bool| {
        renderer
            .render(RenderInput {
                layout: &layout,
                source_size: req.source.clone(),
                source: margin_render::SourceBitmap {
                    pixels: &px_src,
                    width: 200,
                    height: 100,
                },
                target_width: layout.canvas.width,
                target_height: layout.canvas.height,
                cover_bitmap: None,
                preview,
                image_bitmaps: Some(&map),
            })
            .unwrap()
            .rgba
    };
    let a = render_with(true);
    let b = render_with(false);
    let max_diff = a
        .iter()
        .zip(b.iter())
        .map(|(x, y)| (*x as i32 - *y as i32).abs())
        .max()
        .unwrap_or(0);
    assert!(max_diff <= 1, "preview vs export max pixel diff {max_diff}");
}
