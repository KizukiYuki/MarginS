//! B2 cache correctness: frames rendered with warm caches must match frames
//! rendered by a brand-new renderer pixel-for-pixel (tolerance <= 1/255).

use margin_domain::{
    builtin_template, solve_scene, Composition, PhotoMetadata, SceneRequest, SourceSize,
    TextOverrides,
};
use margin_render::{enumerate_system_fonts, RenderInput, SceneRenderer, SourceBitmap};

fn source(w: u32, h: u32) -> Vec<u8> {
    let mut px = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let shade = ((x + y) % 37 == 0) as u8 * 40;
            px.extend_from_slice(&[
                (40 + x % 160) as u8,
                (60 + y % 140) as u8,
                120u8.saturating_add(shade),
                255,
            ]);
        }
    }
    px
}

fn render_once(
    renderer: &mut SceneRenderer,
    template_id: &str,
    radius: f64,
    text_color: &str,
    text: &str,
    px_data: &[u8],
    sw: u32,
    sh: u32,
) -> Vec<u8> {
    let mut template = builtin_template(template_id).unwrap();
    if let Some(p) = template.params.get_mut("blurRatio") {
        p.default = radius;
    }
    let req = SceneRequest {
        template,
        params: Default::default(),
        text: TextOverrides {
            color: Some(text_color.into()),
            content: Some(text.into()),
            ..Default::default()
        },
        author: "©CacheTest".into(),
        metadata: PhotoMetadata {
            make: Some("SONY".into()),
            model: Some("a7M4".into()),
            has_exif: true,
            ..Default::default()
        },
        source: SourceSize {
            width: sw,
            height: sh,
        },
        composition: Composition::default(),
        preview: false,
        max_dimension: None,
        text_layers: Default::default(),
        custom_logo: None,
    };
    let layout = solve_scene(&req).unwrap();
    let (tw, th) = (960u32, 720u32);
    let out = renderer
        .render(RenderInput {
            layout: &layout,
            source_size: req.source.clone(),
            source: SourceBitmap {
                pixels: px_data,
                width: sw,
                height: sh,
            },
            target_width: tw,
            target_height: th,
            cover_bitmap: None,
            preview: true,
            image_bitmaps: None,
        })
        .unwrap();
    out.rgba
}

#[test]
fn warm_gpu_caches_match_fresh_renderer_within_one_lsb() {
    let catalog = enumerate_system_fonts();
    let mut cached = SceneRenderer::new(catalog.clone()).unwrap();
    let (sw, sh) = (1600u32, 1200u32);
    let src_a = source(sw, sh);
    let src_b: Vec<u8> = src_a.iter().map(|b| 255u8.saturating_sub(*b)).collect();

    for (color, txt, rad, img) in [
        ("#FFFFFF", "{camera} first", 0.045, &src_a),
        ("#FFFFFF", "{camera} second", 0.045, &src_a), // text-only change: blur cache hits
        ("#F5D76E", "{camera} third", 0.045, &src_a),  // text color change: blur cache hits
        ("#111111", "changed blur", 0.08, &src_a),     // blur sigma change
        ("#222222", "new photo", 0.08, &src_b),        // source texture change
    ] {
        let got = render_once(&mut cached, "blur-frame", rad, color, txt, img, sw, sh);
        let mut fresh = SceneRenderer::new(catalog.clone()).unwrap();
        let expected = render_once(&mut fresh, "blur-frame", rad, color, txt, img, sw, sh);
        let max_diff = got
            .iter()
            .zip(expected.iter())
            .map(|(a, b)| (*a as i32 - *b as i32).unsigned_abs())
            .max()
            .unwrap_or(0);
        assert!(
            max_diff <= 1,
            "warm vs fresh max pixel diff {max_diff} for '{txt}'"
        );
    }
}
