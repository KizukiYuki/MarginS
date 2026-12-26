//! End-to-end D4 test: pack an image asset into `.msframe`, relocate the package
//! to a different folder, reload it from disk and render it via `SceneRenderer`.

use margin_domain::solve_scene;
use margin_io::{load_msframe, pack_msframe_with_assets};
use margin_media::decode_bytes;
use margin_render::logos::ImageBitmapData;
use margin_render::{enumerate_system_fonts, RenderInput, SceneRenderer, SourceBitmap};
use std::collections::HashMap;
use std::sync::Arc;

fn test_png_bytes() -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, 4, 4);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().unwrap();
        let mut rgba = Vec::with_capacity(4 * 4 * 4);
        for _ in 0..16 {
            rgba.extend_from_slice(&[255, 255, 255, 255]);
        }
        writer.write_image_data(&rgba).unwrap();
    }
    out
}

#[test]
fn relocated_msframe_embedded_asset_renders_independently_of_source_dir() {
    let template_json = r##"{
        "schema": "margins.frame/2",
        "id": "pkg-logo-demo",
        "name": "包内贴图演示",
        "canvas": { "background": "#101010", "width": "SW + 40", "height": "SH + 40" },
        "layers": [
            { "id": "p", "type": "photo", "fit": "natural", "frame": { "x": 20, "y": 20, "w": "SW", "h": "SH" } },
            { "id": "mark", "type": "image", "source": "assets/brand.png", "fit": "contain",
              "frame": { "x": 40, "y": "H - 45", "w": 180, "h": 30 }, "tint": "#FF0000", "opacity": 1 }
        ]
    }"##;
    let template = margin_domain::Template::from_json_str(template_json).unwrap();
    let png_bytes = test_png_bytes();
    let pkg = pack_msframe_with_assets(&template, &[], &[("assets/brand.png".into(), png_bytes)])
        .unwrap();

    let root_a = std::env::temp_dir().join(format!("margins-pkg-src-{}", std::process::id()));
    let root_b = std::env::temp_dir().join(format!("margins-pkg-relocated-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root_a);
    let _ = std::fs::remove_dir_all(&root_b);
    std::fs::create_dir_all(&root_a).unwrap();
    std::fs::create_dir_all(&root_b).unwrap();
    let orig_path = root_a.join("original.msframe");
    std::fs::write(&orig_path, &pkg).unwrap();

    // Copy to another directory and remove the original directory entirely (simulating relocation / cache clear).
    let moved_path = root_b.join("renamed-copy.msframe");
    std::fs::copy(&orig_path, &moved_path).unwrap();
    std::fs::remove_dir_all(&root_a).unwrap();

    let loaded = load_msframe(&std::fs::read(&moved_path).unwrap()).unwrap();
    let raw_asset = loaded
        .assets
        .get("assets/brand.png")
        .expect("embedded asset present");
    let decoded = decode_bytes(raw_asset).unwrap();
    let mut map = HashMap::new();
    map.insert(
        "assets/brand.png".to_string(),
        Arc::new(
            ImageBitmapData::from_rgba(decoded.pixels, decoded.width, decoded.height).unwrap(),
        ),
    );

    let mut renderer = SceneRenderer::new(enumerate_system_fonts()).unwrap();
    let scene_req = margin_domain::SceneRequest {
        template: loaded.template.clone(),
        params: Default::default(),
        text: Default::default(),
        author: "Tester".into(),
        metadata: Default::default(),
        source: margin_domain::SourceSize {
            width: 400,
            height: 200,
        },
        composition: Default::default(),
        preview: false,
        max_dimension: None,
        text_layers: Default::default(),
        custom_logo: None,
    };
    let layout = solve_scene(&scene_req).unwrap();
    let tw = layout.canvas.width;
    let th = layout.canvas.height;
    let src_pixels = vec![30u8; 400 * 200 * 4];
    let out = renderer
        .render(RenderInput {
            layout: &layout,
            source_size: scene_req.source.clone(),
            source: SourceBitmap {
                pixels: &src_pixels,
                width: 400,
                height: 200,
            },
            target_width: tw,
            target_height: th,
            cover_bitmap: None,
            preview: false,
            image_bitmaps: Some(&map),
        })
        .unwrap();

    let mut red_pixels = 0;
    for y in 0..th {
        for x in 0..tw {
            let i = ((y * tw + x) * 4) as usize;
            if out.rgba[i] > 220 && out.rgba[i + 1] < 25 && out.rgba[i + 2] < 25 {
                red_pixels += 1;
            }
        }
    }
    assert!(
        red_pixels > 80,
        "expected red tinted embedded logo pixels after relocation, got {red_pixels}"
    );
    let _ = std::fs::remove_dir_all(&root_b);
}
