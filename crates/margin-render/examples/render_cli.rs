//! Small render CLI used for P0/golden comparisons and performance checks.
//!
//! Usage:
//!   cargo run -p margin-render --example render_cli -- <input> <template> <out> \
//!       [author] [export|preview] [maxEdge] [textOverride] [fontFamily] [angle] [cropRatio]

use margin_domain::{
    builtin_template, solve_scene, Composition, PhotoMetadata, ResolvedLayer, SceneRequest,
    SourceSize, TextOverrides,
};
use margin_media::{decode_file, render_photo_crop_pixels};
use margin_render::{
    encode::ExportFormat, encode_preview_jpeg, enumerate_system_fonts, fit_preview_size,
    render_scene_export, RenderInput, SceneRenderer, SourceBitmap,
};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: render_cli <input> <template> <out> [author] [export|preview] [maxEdge] [textOverride] [fontFamily]");
        std::process::exit(2);
    }
    let input = &args[1];
    let template_id = &args[2];
    let out_path = &args[3];
    let author = args.get(4).cloned().unwrap_or_else(|| "©Kizuki".into());
    let mode = args.get(5).cloned().unwrap_or_else(|| "export".into());
    let max_edge: u32 = args.get(6).and_then(|s| s.parse().ok()).unwrap_or(1280);
    let text_override = args.get(7).cloned();
    let font_family = args.get(8).cloned();
    let angle = args
        .get(9)
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let crop_ratio = args.get(10).and_then(|s| s.parse::<f64>().ok());

    let t0 = std::time::Instant::now();
    let catalog = enumerate_system_fonts();
    println!(
        "fonts: {} in {:.0} ms, ink_free={}",
        catalog.len(),
        t0.elapsed().as_secs_f64() * 1000.0,
        catalog.has_ink_free()
    );
    let mut renderer = SceneRenderer::new(catalog).expect("gpu init");
    println!("gpu: {:?}", renderer.gpu_info());

    let decoded = decode_file(input).expect("decode");
    println!(
        "photo: {}x{} format={:?} meta={:?} warnings={:?}",
        decoded.info.width,
        decoded.info.height,
        decoded.info.format,
        decoded.info.metadata,
        decoded.info.warnings
    );
    let template = builtin_template(template_id).expect("builtin template");
    let mut text = TextOverrides::default();
    if let Some(t) = text_override {
        text.content = Some(t);
    }
    if let Some(fam) = font_family {
        text.font = Some(margin_domain::FontRequest {
            postscript: String::new(),
            family: fam,
            style: "Regular".into(),
            fallback: vec!["Segoe Print".into(), "Microsoft YaHei".into()],
        });
    }
    let mut req = SceneRequest {
        template,
        params: Default::default(),
        text,
        author,
        metadata: decoded.info.metadata.clone(),
        source: SourceSize {
            width: decoded.info.width,
            height: decoded.info.height,
        },
        composition: Composition {
            angle,
            crop_ratio,
            ..Default::default()
        },
        preview: mode == "preview",
        max_dimension: None,
        text_layers: Default::default(),
        custom_logo: None,
    };

    if mode == "preview" {
        let mut preview_req = req.clone();
        preview_req.max_dimension = None;
        let layout = solve_scene(&preview_req).expect("solve");
        let (tw, th) = fit_preview_size(
            layout.canvas.width,
            layout.canvas.height,
            max_edge,
            max_edge,
        );
        let out = renderer
            .render(RenderInput {
                layout: &layout,
                source_size: preview_req.source.clone(),
                source: SourceBitmap {
                    pixels: &decoded.pixels,
                    width: decoded.info.width,
                    height: decoded.info.height,
                },
                target_width: tw,
                target_height: th,
                cover_bitmap: None,
                preview: true,
                image_bitmaps: None,
            })
            .expect("render");
        let jpeg = encode_preview_jpeg(&out.rgba, out.width, out.height, 90).unwrap();
        std::fs::write(out_path, &jpeg).unwrap();
        println!(
            "preview: canvas {}x{} target {}x{} jpeg={} bytes gpu={:.1}ms text={:.1}ms texts={:?}",
            layout.canvas.width,
            layout.canvas.height,
            tw,
            th,
            jpeg.len(),
            out.timings.total_gpu_ms,
            out.text_raster_ms,
            out.texts.iter().map(|t| &t.diagnostics).collect::<Vec<_>>()
        );
    } else {
        let max_dim = renderer.max_texture_dimension().min(16384);
        req.max_dimension = Some(max_dim);
        let layout = solve_scene(&req).expect("solve");
        // Prepare a CPU Lanczos3 cover bitmap at slot dimensions.
        let mut cover_data: Option<(Vec<u8>, u32, u32)> = None;
        for layer in &layout.layers {
            if let ResolvedLayer::Photo { frame, cover, .. } = layer {
                if let Some(cov) = cover {
                    let dst_w = frame.w.round().max(1.0) as u32;
                    let dst_h = frame.h.round().max(1.0) as u32;
                    let t = std::time::Instant::now();
                    let pixels = render_photo_crop_pixels(
                        &decoded.pixels,
                        decoded.info.width,
                        decoded.info.height,
                        cov,
                        dst_w,
                        dst_h,
                    )
                    .expect("photo crop resize");
                    println!(
                        "cover crop src=({:.1},{:.1},{:.1},{:.1}) -> {}x{} in {:.1} ms",
                        cov.src_x,
                        cov.src_y,
                        cov.src_w,
                        cov.src_h,
                        dst_w,
                        dst_h,
                        t.elapsed().as_secs_f64() * 1000.0
                    );
                    cover_data = Some((pixels, dst_w, dst_h));
                }
            }
        }
        let cover_bitmap = cover_data.as_ref().map(|(p, w, h)| SourceBitmap {
            pixels: p,
            width: *w,
            height: *h,
        });
        let t = std::time::Instant::now();
        let fmt = if out_path.to_lowercase().ends_with(".png") {
            ExportFormat::Png
        } else {
            ExportFormat::Jpeg
        };
        let (bytes, out) = render_scene_export(
            &mut renderer,
            &req,
            &layout,
            SourceBitmap {
                pixels: &decoded.pixels,
                width: decoded.info.width,
                height: decoded.info.height,
            },
            cover_bitmap,
            fmt,
        )
        .expect("export");
        std::fs::write(out_path, &bytes).unwrap();
        println!(
            "export: canvas {}x{} (natural {}x{}, scaled={}) bytes={} total={:.1}ms gpu={:.1}ms text={:.1}ms texts={:?}",
            layout.canvas.width,
            layout.canvas.height,
            layout.natural_canvas.width,
            layout.natural_canvas.height,
            layout.max_dimension_applied,
            bytes.len(),
            t.elapsed().as_secs_f64() * 1000.0,
            out.timings.total_gpu_ms,
            out.text_raster_ms,
            out.texts.iter().map(|t| &t.diagnostics).collect::<Vec<_>>()
        );
        if tw_check(decoded.info.width, decoded.info.height) {
            println!(
                "params: {:?}",
                layout
                    .params
                    .iter()
                    .map(|p| (&p.key, p.value, p.pixel_label.clone()))
                    .collect::<Vec<_>>()
            );
        }
    }
}

fn tw_check(_w: u32, _h: u32) -> bool {
    false
}

#[allow(dead_code)]
fn _unused(_: PhotoMetadata) {}
