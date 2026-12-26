//! Cross-path alignment tests for D10 rotated/ cropped photo layers.

use margin_domain::{
    builtin_template, solve_scene, Composition, PhotoMetadata, ResolvedLayer, SceneRequest,
    SourceSize, TextOverrides,
};
use margin_media::render_photo_crop_pixels;
use margin_render::{enumerate_system_fonts, RenderInput, SceneRenderer, SourceBitmap};

fn marker_source(w: u32, h: u32) -> Vec<u8> {
    let mut px = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let i = ((y * w + x) * 4) as usize;
            // Quadrants with distinct colours plus bright asymmetric bars.
            let (r, g, b) = match (x < w / 2, y < h / 2) {
                (true, true) => (230, 50, 40),
                (false, true) => (40, 200, 70),
                (true, false) => (40, 90, 230),
                (false, false) => (235, 205, 40),
            };
            px[i] = r;
            px[i + 1] = g;
            px[i + 2] = b;
            px[i + 3] = 255;
        }
    }
    px
}

fn req(template_id: &str, sw: u32, sh: u32, comp: Composition) -> SceneRequest {
    SceneRequest {
        template: builtin_template(template_id).unwrap(),
        params: Default::default(),
        text: TextOverrides {
            visible: false,
            ..Default::default()
        },
        author: String::new(),
        metadata: PhotoMetadata::default(),
        source: SourceSize {
            width: sw,
            height: sh,
        },
        composition: comp,
        preview: false,
        max_dimension: None,
        text_layers: Default::default(),
        custom_logo: None,
    }
}

fn centroid_of_red(rgba: &[u8], w: u32, _h: u32, bounds: (u32, u32, u32, u32)) -> (f64, f64) {
    let (bx, by, bw, bh) = bounds;
    let mut sx = 0f64;
    let mut sy = 0f64;
    let mut n = 0f64;
    for y in by..by + bh {
        for x in bx..bx + bw {
            let i = ((y * w + x) * 4) as usize;
            if rgba[i] as i32 - rgba[i + 1] as i32 > 90 && rgba[i] as i32 - rgba[i + 2] as i32 > 90
            {
                sx += (x - bx) as f64;
                sy += (y - by) as f64;
                n += 1.0;
            }
        }
    }
    if n > 0.0 {
        (sx / n, sy / n)
    } else {
        (f64::NAN, f64::NAN)
    }
}

#[test]
fn preview_uv_and_export_bitmap_share_direction_and_no_black_corners() {
    let catalog = enumerate_system_fonts();
    let mut renderer = match SceneRenderer::new(catalog) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("skipping GPU crop alignment test: {e}");
            return;
        }
    };
    let (sw, sh) = (1200u32, 900u32);
    let source = marker_source(sw, sh);

    for (tid, angle, ratio) in [
        ("white-paper", 14.0, Some(1.0)),
        ("cinema-black", -11.0, None),
    ] {
        let request = req(
            tid,
            sw,
            sh,
            Composition {
                angle,
                crop_ratio: ratio,
                ..Default::default()
            },
        );
        let layout = solve_scene(&request).unwrap();
        let (frame, cov) = layout
            .layers
            .iter()
            .find_map(|l| match l {
                ResolvedLayer::Photo { frame, cover, .. } => Some((*frame, cover.unwrap())),
                _ => None,
            })
            .unwrap();
        let dst_w = frame.w.round() as u32;
        let dst_h = frame.h.round() as u32;
        let crop_px = render_photo_crop_pixels(&source, sw, sh, &cov, dst_w, dst_h).unwrap();

        let export_out = renderer
            .render(RenderInput {
                layout: &layout,
                source_size: request.source.clone(),
                source: SourceBitmap {
                    pixels: &source,
                    width: sw,
                    height: sh,
                },
                target_width: layout.canvas.width,
                target_height: layout.canvas.height,
                cover_bitmap: Some(SourceBitmap {
                    pixels: &crop_px,
                    width: dst_w,
                    height: dst_h,
                }),
                preview: false,
                image_bitmaps: None,
            })
            .unwrap();

        let preview_out = renderer
            .render(RenderInput {
                layout: &layout,
                source_size: request.source.clone(),
                source: SourceBitmap {
                    pixels: &source,
                    width: sw,
                    height: sh,
                },
                target_width: layout.canvas.width,
                target_height: layout.canvas.height,
                cover_bitmap: None,
                preview: true,
                image_bitmaps: None,
            })
            .unwrap();

        let scale_x = layout.canvas.width as f64 / layout.natural_canvas.width as f64;
        let scale_y = layout.canvas.height as f64 / layout.natural_canvas.height as f64;
        let bounds = (
            (frame.x * scale_x).round() as u32,
            (frame.y * scale_y).round() as u32,
            (frame.w * scale_x).round() as u32,
            (frame.h * scale_y).round() as u32,
        );
        let ce = centroid_of_red(
            &export_out.rgba,
            export_out.width,
            export_out.height,
            bounds,
        );
        let cp = centroid_of_red(
            &preview_out.rgba,
            preview_out.width,
            preview_out.height,
            bounds,
        );
        assert!(
            (ce.0 - cp.0).abs() < 6.0 && (ce.1 - cp.1).abs() < 6.0,
            "centroid mismatch {ce:?} vs {cp:?} for {tid}"
        );

        // Corners inside the drawn photo frame must contain photo colour, never black missing-angle triangles.
        for (px, py) in [
            (0, 0),
            (bounds.2 - 1, 0),
            (0, bounds.3 - 1),
            (bounds.2 - 1, bounds.3 - 1),
        ] {
            let i =
                (((bounds.1 + py as u32) * export_out.width + (bounds.0 + px as u32)) * 4) as usize;
            let sum = export_out.rgba[i] as u32
                + export_out.rgba[i + 1] as u32
                + export_out.rgba[i + 2] as u32;
            assert!(
                sum > 180,
                "corner sampled dark/background colour (sum={sum}) for {tid}"
            );
        }
    }
}
