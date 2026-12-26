//! GPU golden checks on synthetic input. These tests do not depend on any
//! private photo: a bright procedural RGBA bitmap lets us verify exact canvas
//! geometry, black/white borders, caption placement, blur edge coverage and
//! preview/export sizing without committing user media.

use margin_domain::{
    builtin_template, solve_scene, Composition, PhotoMetadata, ResolvedLayer, SceneRequest,
    SourceSize, TextOverrides,
};
use margin_media::encode_png_rgba;
use margin_render::{
    encode::ExportFormat, enumerate_system_fonts, fit_preview_size, RenderInput, SceneRenderer,
    SourceBitmap,
};

fn synthetic(w: u32, h: u32) -> Vec<u8> {
    let mut px = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let r = (40 + (x * 200) / w.max(1)) as u8;
            let g = (60 + (y * 160) / h.max(1)) as u8;
            let b = if ((x / 90) + (y / 70)) % 2 == 0 {
                190
            } else {
                90
            };
            px.extend_from_slice(&[r, g, b, 255]);
        }
    }
    px
}

fn request(template_id: &str, w: u32, h: u32) -> SceneRequest {
    SceneRequest {
        template: builtin_template(template_id).unwrap(),
        params: Default::default(),
        text: TextOverrides::default(),
        author: "©Kizuki".into(),
        metadata: PhotoMetadata {
            make: Some("SONY".into()),
            model: Some("ILCE-7RM3".into()),
            lens: Some("E 28-200mm F2.8-5.6 A071".into()),
            focal_length: Some(163.0),
            f_number: Some(5.6),
            exposure_time: Some(0.0025),
            iso: Some(400),
            date_time_original: Some("2026:12:23 16:40:25".into()),
            has_exif: true,
            ..Default::default()
        },
        source: SourceSize {
            width: w,
            height: h,
        },
        composition: Composition::default(),
        preview: false,
        max_dimension: Some(16384),
        text_layers: Default::default(),
        custom_logo: None,
    }
}

fn decode_png(bytes: &[u8]) -> (u32, u32, Vec<u8>) {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().unwrap();
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut buf).unwrap();
    assert_eq!(frame.color_type, png::ColorType::Rgba);
    (
        frame.width,
        frame.height,
        buf[..frame.buffer_size()].to_vec(),
    )
}

fn px(rgba: &[u8], w: u32, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * w + x) * 4) as usize;
    [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

fn count_bright_in_band(rgba: &[u8], w: u32, h: u32, y0: u32, y1: u32, min: u8) -> usize {
    let mut n = 0;
    for y in y0..y1.min(h) {
        for x in 0..w {
            let p = px(rgba, w, x, y);
            if p[0] > min && p[1] > min && p[2] > min {
                n += 1;
            }
        }
    }
    n
}

fn count_dark_in_band(rgba: &[u8], w: u32, h: u32, y0: u32, y1: u32, max: u8) -> usize {
    let mut n = 0;
    for y in y0..y1.min(h) {
        for x in 0..w {
            let p = px(rgba, w, x, y);
            if p[0] < max && p[1] < max && p[2] < max {
                n += 1;
            }
        }
    }
    n
}

#[test]
fn gpu_golden_three_templates_on_synthetic_input() {
    let catalog = enumerate_system_fonts();
    let mut renderer = match SceneRenderer::new(catalog.clone()) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("skipping GPU golden test: {e}");
            return;
        }
    };
    let (sw, sh) = (1200u32, 800u32);
    let source = synthetic(sw, sh);

    // ---------------- white-paper ----------------
    {
        let req = request("white-paper", sw, sh);
        let layout = solve_scene(&req).unwrap();
        assert_eq!((layout.canvas.width, layout.canvas.height), (1280, 924));
        let out = renderer
            .render(RenderInput {
                layout: &layout,
                source_size: req.source.clone(),
                source: SourceBitmap {
                    pixels: &source,
                    width: sw,
                    height: sh,
                },
                target_width: layout.canvas.width,
                target_height: layout.canvas.height,
                cover_bitmap: None,
                preview: false,
                image_bitmaps: None,
            })
            .expect("render white");
        let png = margin_render::encode_export(&out.rgba, out.width, out.height, ExportFormat::Png)
            .unwrap();
        let (w, h, rgba) = decode_png(&png);
        assert_eq!((w, h), (1280, 924));
        // Pure white margins all around.
        for (x, y) in [
            (0, 0),
            (1279, 0),
            (0, 923),
            (1279, 923),
            (20, 400),
            (1260, 400),
            (640, 10),
            (640, 900),
        ] {
            assert_eq!(px(&rgba, w, x, y), [255, 255, 255, 255], "white at {x},{y}");
        }
        // Photo starts at (40, 40) and is preserved 1:1 for opaque pixels.
        let expect = px(&source, sw, 0, 0);
        let actual = px(&rgba, w, 40, 40);
        for c in 0..3 {
            assert!(
                (actual[c] as i32 - expect[c] as i32).abs() <= 2,
                "photo pixel {actual:?} vs {expect:?}"
            );
        }
        // Bottom signature area contains dark caption ink (Ink Free → #111111).
        let dark = count_dark_in_band(&rgba, w, h, 884, 920, 90);
        assert!(dark > 120, "expected dark caption pixels, got {dark}");
        // Text hit-box must be reported in natural canvas coordinates inside
        // the bottom caption strip (used by click/double-click hit testing).
        let tr = out.texts[0].text_rect;
        assert!(
            tr.x > 40.0 && tr.x + tr.w < 1240.0,
            "hit rect x out of caption area: {tr:?}"
        );
        assert!(
            tr.y > 840.0 && tr.y + tr.h < 924.0,
            "hit rect y out of caption strip: {tr:?}"
        );
        assert!(
            (tr.y + tr.h / 2.0 - 882.0).abs() < 6.0,
            "caption not vertically centered in bottom strip: {tr:?}"
        );
        assert!(
            (tr.x + tr.w / 2.0 - 640.0).abs() < 12.0,
            "caption not centered: {tr:?}"
        );
        // Text diagnostics for the reference template.
        if catalog.has_ink_free() {
            let d = &out.texts[0].diagnostics;
            assert!(d.primary_found && d.used_families.iter().any(|f| f == "Ink Free"));
            assert!(!d.overflow);
            assert_eq!(d.lines, 1);
        }
    }

    // ---------------- blur-frame ----------------
    {
        let req = request("blur-frame", sw, sh);
        let layout = solve_scene(&req).unwrap();
        // shortEdge 800 -> side 48, top 48, bottom 96 => 1296×944.
        assert_eq!((layout.canvas.width, layout.canvas.height), (1296, 944));
        let out = renderer
            .render(RenderInput {
                layout: &layout,
                source_size: req.source.clone(),
                source: SourceBitmap {
                    pixels: &source,
                    width: sw,
                    height: sh,
                },
                target_width: layout.canvas.width,
                target_height: layout.canvas.height,
                cover_bitmap: None,
                preview: false,
                image_bitmaps: None,
            })
            .expect("render blur");
        assert!(out.backdrop_proxy.is_some());
        let png = margin_render::encode_export(&out.rgba, out.width, out.height, ExportFormat::Png)
            .unwrap();
        let (w, h, rgba) = decode_png(&png);
        assert_eq!((w, h), (1296, 944));
        // Output is opaque everywhere.
        for (x, y) in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (640, 460)] {
            assert_eq!(px(&rgba, w, x, y)[3], 255, "opaque at {x},{y}");
        }
        // Blurred border is not a flat/transparent/black fallback: synthetic
        // source is colourful, so border corners and edges carry real colour.
        for (x, y) in [
            (0, 0),
            (w - 1, 0),
            (0, 300),
            (w - 1, 600),
            (0, h - 1),
            (w - 1, h - 1),
        ] {
            let p = px(&rgba, w, x, y);
            let sat = p[0].max(p[1]).max(p[2]) as i32 - p[0].min(p[1]).min(p[2]) as i32;
            assert!(
                sat > 8,
                "border pixel at {x},{y} looks like a flat/black halo: {p:?}"
            );
        }
        // Edges must not show a transparent/black seam: compare the outermost
        // row with the row 6px inside; a dark halo would create a large drop.
        let edge_avg = |y: u32| -> f64 {
            let mut sum = 0.0;
            for x in 0..w {
                let p = px(&rgba, w, x, y);
                sum += p[0] as f64 + p[1] as f64 + p[2] as f64;
            }
            sum / (w as f64 * 3.0)
        };
        let e0 = edge_avg(0);
        let e6 = edge_avg(6);
        assert!(
            (e0 - e6).abs() < 22.0,
            "possible dark edge halo: edge={e0:.1} inner={e6:.1}"
        );
        // Sharp photo region untouched at (side=48, top=48).
        let expect = px(&source, sw, 0, 0);
        let actual = px(&rgba, w, 48, 48);
        for c in 0..3 {
            assert!(
                (actual[c] as i32 - expect[c] as i32).abs() <= 2,
                "photo pixel {actual:?} vs {expect:?}"
            );
        }
        // White caption exists in the bottom band (y = 848..944).
        let bright = count_bright_in_band(&rgba, w, h, 860, 940, 210);
        assert!(bright > 100, "expected bright caption pixels, got {bright}");
    }

    // ---------------- cinema-black ----------------
    {
        let req = request("cinema-black", sw, sh);
        let layout = solve_scene(&req).unwrap();
        assert_eq!((layout.canvas.width, layout.canvas.height), (1200, 675));
        let (frame, cover) = layout
            .layers
            .iter()
            .find_map(|l| match l {
                ResolvedLayer::Photo { frame, cover, .. } => Some((*frame, cover.unwrap())),
                _ => None,
            })
            .unwrap();
        assert_eq!((frame.y.round() as u32, frame.h.round() as u32), (82, 511));
        let slot_w = frame.w.round() as u32;
        let slot_h = frame.h.round() as u32;
        let cover_px = margin_media::resize_cover_crop(
            &source,
            sw,
            sh,
            cover.src_x,
            cover.src_y,
            cover.src_w,
            cover.src_h,
            slot_w,
            slot_h,
        )
        .unwrap();
        let out = renderer
            .render(RenderInput {
                layout: &layout,
                source_size: req.source.clone(),
                source: SourceBitmap {
                    pixels: &source,
                    width: sw,
                    height: sh,
                },
                target_width: layout.canvas.width,
                target_height: layout.canvas.height,
                cover_bitmap: Some(SourceBitmap {
                    pixels: &cover_px,
                    width: slot_w,
                    height: slot_h,
                }),
                preview: false,
                image_bitmaps: None,
            })
            .expect("render cinema");
        let png = margin_render::encode_export(&out.rgba, out.width, out.height, ExportFormat::Png)
            .unwrap();
        let (w, h, rgba) = decode_png(&png);
        assert_eq!((w, h), (1200, 675));
        // Top and bottom bars are pure black, no rounding/corner bleed.
        for (x, y) in [
            (0, 0),
            (w / 2, 0),
            (w - 1, 0),
            (10, 81),
            (w - 10, 81),
            (0, 593),
            (w / 2, 674),
            (w - 1, 674),
        ] {
            assert_eq!(px(&rgba, w, x, y), [0, 0, 0, 255], "black bar at {x},{y}");
        }
        // Slot begins exactly at bar height and matches the 1:1 CPU cover bitmap.
        let expected_slot = px(&cover_px, slot_w, slot_w / 2, slot_h / 2);
        let actual_slot = px(&rgba, w, w / 2, 82 + slot_h / 2);
        for c in 0..3 {
            assert!(
                (actual_slot[c] as i32 - expected_slot[c] as i32).abs() <= 2,
                "slot pixel {actual_slot:?} vs {expected_slot:?}"
            );
        }
        // White caption ink lives inside the bottom bar.
        let bright = count_bright_in_band(&rgba, w, h, 600, 668, 180);
        assert!(bright > 80, "expected bright caption pixels, got {bright}");
        let tr = out.texts[0].text_rect;
        assert!(
            tr.y > 594.0 && tr.y + tr.h < 675.0,
            "cinema hit rect not in bottom bar: {tr:?}"
        );
        assert!(
            (tr.x + tr.w / 2.0 - 600.0).abs() < 12.0,
            "cinema caption not centered: {tr:?}"
        );
        // 3:2 landscape photo is cropped vertically, not stretched: top slot row
        // should differ from bottom slot row (source has vertical gradient).
        let top_px = px(&rgba, w, w / 2, 83);
        let bot_px = px(&rgba, w, w / 2, 82 + slot_h - 2);
        assert_ne!(top_px, bot_px);

        // Preview sizing helper keeps aspect and never upscales.
        let (pw, ph) = fit_preview_size(7952, 4473, 1280, 720);
        assert_eq!((pw, ph), (1280, 720));
        let (pw2, ph2) = fit_preview_size(800, 1200, 1280, 1280);
        assert_eq!((pw2, ph2), (800, 1200));
    }
}
