use crate::import;
use crate::state::{next_job_id, AppState};
use arboard::{Clipboard, ImageData};
use margin_domain::{solve_scene, ResolvedLayer, SceneRequest, SourceSize};
use margin_media::{decode_file, encode_png_rgba, render_photo_crop_pixels};
use margin_render::{RenderInput, SceneRenderer, SourceBitmap};
use std::borrow::Cow;
use std::io::Write;

fn hex_to_rgb(hex: &str) -> [u8; 3] {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 {
        return [255, 255, 255];
    }
    let r = u8::from_str_radix(&h[0..2], 16).unwrap_or(255);
    let g = u8::from_str_radix(&h[2..4], 16).unwrap_or(255);
    let b = u8::from_str_radix(&h[4..6], 16).unwrap_or(255);
    [r, g, b]
}

pub fn copy_photo_to_clipboard_sync(
    state: &AppState,
    path: String,
    mut scene: SceneRequest,
    max_dimension: Option<u32>,
) -> Result<(), String> {
    let decoded = decode_file(&path).map_err(|e| format!("读取照片失败：{e}"))?;
    let camera_override = scene.metadata.camera_override.clone();
    scene.metadata = decoded.info.metadata.clone();
    scene.metadata.camera_override = camera_override;
    scene.source = SourceSize {
        width: decoded.info.width,
        height: decoded.info.height,
    };
    scene.preview = false;
    scene.max_dimension = Some(max_dimension.unwrap_or(2560).clamp(64, 2560));

    let layout = solve_scene(&scene).map_err(|e| format!("场景求解失败：{e}"))?;
    let mut cover_data: Option<(Vec<u8>, u32, u32)> = None;
    for layer in &layout.layers {
        if let ResolvedLayer::Photo {
            frame, fit, cover, ..
        } = layer
        {
            if let Some(cov) = cover {
                let dst_w = frame.w.round().max(1.0) as u32;
                let dst_h = frame.h.round().max(1.0) as u32;
                let pixels = render_photo_crop_pixels(
                    &decoded.pixels,
                    decoded.info.width,
                    decoded.info.height,
                    cov,
                    dst_w,
                    dst_h,
                )
                .map_err(|e| format!("裁切缩放失败：{e}"))?;
                cover_data = Some((pixels, dst_w, dst_h));
            } else if fit == "cover" {
                return Err("缺少 cover 裁切参数".into());
            }
        }
    }
    let cover_bitmap = cover_data.as_ref().map(|(p, w, h)| SourceBitmap {
        pixels: p,
        width: *w,
        height: *h,
    });

    let catalog = state.catalog();
    let mut renderer = SceneRenderer::new((*catalog).clone())
        .map_err(|e| format!("剪贴板渲染器初始化失败：{e}"))?;
    let pkg_map = state.image_assets.load_package_bitmaps(&scene.template);
    let image_map = state.image_assets.compose_map(&pkg_map);
    let out = renderer
        .render(RenderInput {
            layout: &layout,
            source_size: SourceSize {
                width: decoded.info.width,
                height: decoded.info.height,
            },
            source: SourceBitmap {
                pixels: &decoded.pixels,
                width: decoded.info.width,
                height: decoded.info.height,
            },
            target_width: layout.canvas.width,
            target_height: layout.canvas.height,
            cover_bitmap,
            preview: false,
            image_bitmaps: Some(&image_map),
        })
        .map_err(|e| format!("剪贴板渲染失败：{e}"))?;

    let bg = hex_to_rgb(&layout.background);
    let mut rgba = Vec::with_capacity(out.width as usize * out.height as usize * 4);
    for px in out.rgba.chunks_exact(4) {
        let a = px[3] as u32;
        let inv = 255 - a;
        rgba.push(((px[0] as u32 * a + bg[0] as u32 * inv + 127) / 255) as u8);
        rgba.push(((px[1] as u32 * a + bg[1] as u32 * inv + 127) / 255) as u8);
        rgba.push(((px[2] as u32 * a + bg[2] as u32 * inv + 127) / 255) as u8);
        rgba.push(255);
    }

    let mut clipboard = Clipboard::new().map_err(|e| format!("无法访问系统剪贴板：{e}"))?;
    clipboard
        .set_image(ImageData {
            width: out.width as usize,
            height: out.height as usize,
            bytes: Cow::Owned(rgba),
        })
        .map_err(|e| format!("写入剪贴板失败：{e}"))?;
    Ok(())
}

pub fn read_clipboard_image_sync(state: &AppState) -> Result<margin_media::PhotoInfo, String> {
    let mut clipboard = Clipboard::new().map_err(|e| format!("无法访问系统剪贴板：{e}"))?;
    let image = clipboard
        .get_image()
        .map_err(|_| "剪贴板中没有图片。请先截图或复制一张图片。".to_string())?;
    let w = u32::try_from(image.width).map_err(|_| "剪贴板图片尺寸无效".to_string())?;
    let h = u32::try_from(image.height).map_err(|_| "剪贴板图片尺寸无效".to_string())?;
    if w == 0 || h == 0 || (w as u64) * (h as u64) > 400_000_000 {
        return Err(format!("剪贴板图片尺寸过大：{w}×{h}"));
    }
    if image.bytes.len() != w as usize * h as usize * 4 {
        return Err("剪贴板图像数据不完整".into());
    }
    let png =
        encode_png_rgba(&image.bytes, w, h).map_err(|e| format!("剪贴板图像编码失败：{e}"))?;
    let filename = format!("paste-{}.png", next_job_id("img"));
    let file_path = state.paths.temp_dir.join(&filename);
    {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file_path)
            .map_err(|e| format!("创建粘贴临时文件失败：{e}"))?;
        f.write_all(&png)
            .map_err(|e| format!("写入粘贴临时文件失败：{e}"))?;
    }
    let path_str = file_path.to_string_lossy().to_string();
    let outcome = import::import_blocking(
        vec![path_str.clone()],
        state.photos.clone(),
        &state.paths.thumb_cache_dir,
    );
    if let Some(info) = outcome.imported.into_iter().next() {
        Ok(info)
    } else {
        let _ = std::fs::remove_file(&file_path);
        let reason = outcome
            .skipped
            .into_iter()
            .next()
            .map(|s| s.reason)
            .unwrap_or_else(|| "未知原因".into());
        Err(format!("无法导入剪贴板图片：{reason}"))
    }
}

#[cfg(test)]
mod real_clipboard_tests {
    use super::*;

    #[test]
    #[ignore]
    fn os_clipboard_write_and_read_image_roundtrip() {
        let mut cb = Clipboard::new().expect("open OS clipboard");
        let pixels = vec![
            255, 10, 20, 255, 0, 200, 30, 255, 40, 50, 220, 255, 250, 250, 60, 255,
        ];
        cb.set_image(ImageData {
            width: 2,
            height: 2,
            bytes: Cow::Borrowed(&pixels),
        })
        .expect("set image");
        // Give clipboard owner a moment on Windows message loop.
        std::thread::sleep(std::time::Duration::from_millis(120));
        let mut cb2 = Clipboard::new().expect("open second clipboard handle");
        let read = cb2.get_image().expect("read back image");
        assert_eq!((read.width, read.height), (2, 2));
        assert_eq!(read.bytes.len(), 16);
        assert!(
            (read.bytes[0] as i32 - 255).abs() < 4 && (read.bytes[5] as i32 - 200).abs() < 4,
            "unexpected readback RGBA {:?}",
            &read.bytes[..8]
        );
    }
}
