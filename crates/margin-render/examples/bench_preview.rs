//! Preview latency benchmark (P0): 100 consecutive interactive frames on a
//! 42MP JPG through the same SceneRenderer path used by the Tauri preview
//! worker. Reports p50/p95 of raster + GPU + readback + lossless PNG encode
//! (matching production preview; set MARGINS_BENCH_ENCODE=jpeg for JPEG comparison).
//!
//! Usage:
//!   cargo run --release -p margin-render --example bench_preview -- <input> [template] [frames]

use margin_domain::{builtin_template, solve_scene, SceneRequest, SourceSize, TextOverrides};
use margin_media::{decode_file, lanczos_resize};
use margin_render::{
    encode_preview_jpeg, enumerate_system_fonts, fit_preview_size, RenderInput, SceneRenderer,
    SourceBitmap,
};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let input = args
        .get(1)
        .map(String::as_str)
        .unwrap_or(r"C:\Users\Kizuki\Desktop\_DSC8663.jpg");
    let template_id = args.get(2).map(String::as_str).unwrap_or("blur-frame");
    let frames: usize = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(100);

    let t = std::time::Instant::now();
    let catalog = enumerate_system_fonts();
    println!(
        "fonts={} in {:.0} ms",
        catalog.len(),
        t.elapsed().as_secs_f64() * 1000.0
    );
    let mut renderer = SceneRenderer::new(catalog).expect("gpu init");
    println!(
        "gpu={} ({:?})",
        renderer.gpu_info().name,
        renderer.gpu_info().device_type
    );

    let t = std::time::Instant::now();
    let decoded = decode_file(input).expect("decode input");
    println!(
        "decode {}x{} in {:.0} ms",
        decoded.info.width,
        decoded.info.height,
        t.elapsed().as_secs_f64() * 1000.0
    );
    let w = decoded.info.width;
    let h = decoded.info.height;
    let long = w.max(h);
    let (pw, ph) = if long > 2048 {
        let s = 2048.0 / long as f64;
        (
            ((w as f64 * s).round() as u32).max(1),
            ((h as f64 * s).round() as u32).max(1),
        )
    } else {
        (w, h)
    };
    let t = std::time::Instant::now();
    let proxy = if (pw, ph) == (w, h) {
        decoded.pixels.clone()
    } else {
        lanczos_resize(&decoded.pixels, w, h, pw, ph).expect("proxy")
    };
    println!(
        "proxy {}x{} in {:.0} ms",
        pw,
        ph,
        t.elapsed().as_secs_f64() * 1000.0
    );

    let author = "©Kizuki";
    let mut durations = Vec::with_capacity(frames);
    let mut gpu_times = Vec::with_capacity(frames);
    let mut text_times = Vec::with_capacity(frames);
    let mut backdrop_times = Vec::with_capacity(frames);

    for i in 0..frames {
        let mut template = builtin_template(template_id).expect("template");
        // Small parameter variation each frame so every frame is a genuinely
        // new scene (no accidental reuse of previous frame state).
        if let Some(spec) = template.params.get_mut("bottomRatio") {
            let v = spec.default + ((i as f64 % 17.0) - 8.0) * 0.0004;
            spec.default = v.clamp(spec.min, spec.max);
        }
        let req = SceneRequest {
            template,
            params: Default::default(),
            text: TextOverrides::default(),
            author: author.into(),
            metadata: decoded.info.metadata.clone(),
            source: SourceSize {
                width: w,
                height: h,
            },
            composition: Default::default(),
            preview: true,
            max_dimension: Some(200_000),
            text_layers: Default::default(),
            custom_logo: None,
        };
        let layout = solve_scene(&req).expect("solve");
        let (tw, th) = fit_preview_size(layout.canvas.width, layout.canvas.height, 1280, 720);
        let start = std::time::Instant::now();
        let out = renderer
            .render(RenderInput {
                layout: &layout,
                source_size: req.source.clone(),
                source: SourceBitmap {
                    pixels: &proxy,
                    width: pw,
                    height: ph,
                },
                target_width: tw,
                target_height: th,
                cover_bitmap: None,
                preview: true,
                image_bitmaps: None,
            })
            .expect("render");
        let png_mode = std::env::var_os("MARGINS_BENCH_ENCODE")
            .map(|v| v != "jpeg")
            .unwrap_or(true);
        let jpeg = if png_mode {
            margin_render::encode::encode_export_with_quality(
                &out.rgba,
                out.width,
                out.height,
                margin_render::encode::ExportFormat::Png,
                100,
            )
            .expect("encode png")
        } else {
            encode_preview_jpeg(&out.rgba, out.width, out.height, 90).expect("encode")
        };
        durations.push(start.elapsed().as_secs_f64() * 1000.0);
        gpu_times.push(out.timings.total_gpu_ms);
        text_times.push(out.text_raster_ms);
        backdrop_times.push(out.timings.backdrop_ms);
        if i == 0 {
            println!(
                "target {tw}x{th} jpeg={} bytes gpu={:?}",
                jpeg.len(),
                out.timings
            );
        }
    }

    let stats = |name: &str, mut vals: Vec<f64>| {
        vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let n = vals.len();
        let pct = |p: f64| vals[((n as f64 - 1.0) * p).round() as usize];
        let mean = vals.iter().sum::<f64>() / n as f64;
        println!(
            "{name}: mean {mean:.1} ms, p50 {:.1} ms, p95 {:.1} ms, min {:.1} ms, max {:.1} ms",
            pct(0.5),
            pct(0.95),
            vals[0],
            vals[n - 1]
        );
    };
    stats("frame_total(render+readback+encode)", durations);
    stats("gpu_stage", gpu_times);
    stats("text_raster", text_times);
    stats("backdrop_stage", backdrop_times);
}
