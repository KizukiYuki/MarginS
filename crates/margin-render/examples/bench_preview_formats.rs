//! B7 spike benchmark: compare JPEG q90 vs raw RGBA vs lossless PNG for preview
//! return at 991x720 and 1920x1080. Measures encode, decode, payload size and
//! mean absolute pixel error vs the unencoded rendered RGBA.

use margin_domain::{
    builtin_template, solve_scene, PhotoMetadata, SceneRequest, SourceSize, TextOverrides,
};
use margin_media::{decode_bytes, decode_file, lanczos_resize};
use margin_render::{
    encode_preview_jpeg, enumerate_system_fonts, RenderInput, SceneRenderer, SourceBitmap,
};

fn mean_abs_diff(a: &[u8], b: &[u8]) -> f64 {
    let mut sum = 0f64;
    for (pa, pb) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
        for c in 0..3 {
            sum += (pa[c] as f64 - pb[c] as f64).abs();
        }
    }
    sum / (a.len() / 4) as f64 / 3.0
}

fn main() {
    let input = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "test-output/input6000.jpg".into());
    let catalog = enumerate_system_fonts();
    let mut renderer = SceneRenderer::new(catalog).expect("gpu");
    let decoded = decode_file(&input).expect("decode");
    let (w, h) = (decoded.info.width, decoded.info.height);
    let s = 2048.0 / w.max(h) as f64;
    let (pw, ph) = ((w as f64 * s).round() as u32, (h as f64 * s).round() as u32);
    let proxy = lanczos_resize(&decoded.pixels, w, h, pw, ph).expect("proxy");

    for (tw, th) in [(991u32, 720u32), (1920u32, 1080u32)] {
        let mut warm_rgba = Vec::new();
        for i in 0..30u32 {
            let mut template = builtin_template("blur-frame").unwrap();
            if let Some(p) = template.params.get_mut("bottomRatio") {
                p.default += (i % 7) as f64 * 0.001;
            }
            let req = SceneRequest {
                template,
                params: Default::default(),
                text: TextOverrides::default(),
                author: "©Bench".into(),
                metadata: PhotoMetadata::default(),
                source: SourceSize {
                    width: w,
                    height: h,
                },
                composition: Default::default(),
                preview: true,
                max_dimension: None,
                text_layers: Default::default(),
                custom_logo: None,
            };
            let layout = solve_scene(&req).unwrap();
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
                .unwrap();
            if i == 29 {
                warm_rgba = out.rgba;
            }
        }
        let raw_mb = warm_rgba.len() as f64 / (1024.0 * 1024.0);

        // PNG lossless encode/decode timing.
        let png_t = std::time::Instant::now();
        let mut png_bytes = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut png_bytes, tw, th);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut wr = enc.write_header().unwrap();
            wr.write_image_data(&warm_rgba).unwrap();
            wr.finish().unwrap();
        }
        let png_ms = png_t.elapsed().as_secs_f64() * 1000.0;

        for q in [85u8, 90] {
            let mut enc_sum = 0.0;
            let mut dec_sum = 0.0;
            let mut jpg = Vec::new();
            for _ in 0..20 {
                let t0 = std::time::Instant::now();
                jpg = encode_preview_jpeg(&warm_rgba, tw, th, q).unwrap();
                enc_sum += t0.elapsed().as_secs_f64() * 1000.0;
                let t1 = std::time::Instant::now();
                let _ = decode_bytes(&jpg).unwrap();
                dec_sum += t1.elapsed().as_secs_f64() * 1000.0;
            }
            let decoded = decode_bytes(&jpg).unwrap();
            let mad = mean_abs_diff(&warm_rgba, &decoded.pixels);
            println!(
                "{tw}x{th} JPEG q{q}: encode {:.2} ms, decode(zune) {:.2} ms, payload {:.3} MB (raw {:.2} MB), mean_abs_err {:.3}/255",
                enc_sum / 20.0, dec_sum / 20.0, jpg.len() as f64 / (1024.0 * 1024.0), raw_mb, mad
            );
        }
        println!(
            "{tw}x{th} PNG lossless: encode {png_ms:.2} ms, payload {:.3} MB, mean_abs_err 0; raw RGBA: payload {raw_mb:.2} MB (0 encode ms, WebView putImageData path needs no JPEG decode)",
            png_bytes.len() as f64 / (1024.0 * 1024.0)
        );
    }
}
