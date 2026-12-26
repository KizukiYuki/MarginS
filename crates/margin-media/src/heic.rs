//! HEIC / HEIF decoding through Windows Imaging Component (WIC).
//!
//! Uses the OS codec (no bundled HEVC decoder). When Microsoft "HEIF Image
//! Extensions" (and where applicable HEVC extensions) are missing or the codec
//! fails, returns actionable installation guidance instead of a generic format
//! error. EXIF (Orientation/camera metadata) is extracted from the raw file by
//! kamadak-exif and ICC is read from WIC color contexts before sRGB conversion.

use crate::MediaError;
use std::path::Path;

type DecodedTuple = (Vec<u8>, u32, u32, Option<Vec<u8>>, bool, Vec<String>);

pub fn heif_extension_guidance(detail: &str) -> String {
    format!(
        "HEIC 图片无法通过系统 WIC 解码（{detail}）。\n\
         若电脑尚未安装解码组件，请打开 Microsoft Store 免费安装「HEIF 图像扩展」（部分相机/手机型号还需安装「HEVC 视频扩展」），安装后重新打开 MarginS 导入；\
         或在手机/系统「照片」中先将照片导出为 JPG 后再导入。"
    )
}

#[cfg(windows)]
pub fn decode_heic_wic(path: Option<&Path>) -> Result<DecodedTuple, MediaError> {
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::Foundation::GENERIC_READ;
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICBitmapSource,
        IWICImagingFactory, IWICPalette, WICBitmapDitherTypeNone, WICBitmapPaletteTypeCustom,
        WICColorContextProfile, WICDecodeMetadataCacheOnLoad,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };

    let path = path.ok_or_else(|| MediaError::Decode("HEIC 解码需要文件路径".into()))?;
    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    unsafe {
        let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
        let owns_com = hr.0 >= 0;
        let _guard = ComGuard(owns_com);
        if hr.0 < 0 && hr.0 as u32 != 0x80010106 {
            return Err(MediaError::Decode(heif_extension_guidance(&format!(
                "COM 初始化失败 0x{:08X}",
                hr.0 as u32
            ))));
        }

        let factory: IWICImagingFactory = CoCreateInstance(
            &CLSID_WICImagingFactory,
            None::<&windows::core::IUnknown>,
            CLSCTX_INPROC_SERVER,
        )
        .map_err(|e| {
            MediaError::Decode(heif_extension_guidance(&format!(
                "WIC 工厂创建失败 0x{:08X}",
                e.code().0 as u32
            )))
        })?;

        let wide: Vec<u16> = path
            .as_os_str()
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let decoder = factory
            .CreateDecoderFromFilename(
                PCWSTR(wide.as_ptr()),
                None,
                GENERIC_READ,
                WICDecodeMetadataCacheOnLoad,
            )
            .map_err(|e| {
                let code = e.code().0 as u32;
                let hint = match code {
                    0x88982F07 => {
                        "系统缺少对应 HEIF/HEIC 解码器（WINCODEC_ERR_UNSUPPORTED_FORMAT）"
                    }
                    0x88982F50 => "系统找不到 HEIF 解码组件（WINCODEC_ERR_COMPONENTNOTFOUND）",
                    _ => {
                        return MediaError::Decode(heif_extension_guidance(&format!(
                            "错误码 0x{code:08X}：{}",
                            e.message()
                        )))
                    }
                };
                MediaError::Decode(heif_extension_guidance(&format!(
                    "{hint}，错误码 0x{code:08X}"
                )))
            })?;

        let frame = decoder.GetFrame(0).map_err(|e| {
            MediaError::Decode(heif_extension_guidance(&format!(
                "读取图像帧失败 0x{:08X}",
                e.code().0 as u32
            )))
        })?;
        let mut w = 0u32;
        let mut h = 0u32;
        frame.GetSize(&mut w, &mut h).map_err(|e| {
            MediaError::Decode(heif_extension_guidance(&format!(
                "读取图像尺寸失败 0x{:08X}",
                e.code().0 as u32
            )))
        })?;
        if w == 0 || h == 0 || (w as u64) * (h as u64) > 400_000_000 {
            return Err(MediaError::TooLarge(w, h));
        }

        let source: IWICBitmapSource = frame.cast().map_err(|e| {
            MediaError::Decode(heif_extension_guidance(&format!(
                "帧接口转换失败 0x{:08X}",
                e.code().0 as u32
            )))
        })?;
        let converter = factory.CreateFormatConverter().map_err(|e| {
            MediaError::Decode(heif_extension_guidance(&format!(
                "格式转换器创建失败 0x{:08X}",
                e.code().0 as u32
            )))
        })?;
        converter
            .Initialize(
                &source,
                &GUID_WICPixelFormat32bppRGBA,
                WICBitmapDitherTypeNone,
                None::<&IWICPalette>,
                0.0,
                WICBitmapPaletteTypeCustom,
            )
            .map_err(|e| {
                MediaError::Decode(heif_extension_guidance(&format!(
                    "RGBA 像素格式转换失败 0x{:08X}",
                    e.code().0 as u32
                )))
            })?;

        let stride = w * 4;
        let mut pixels = vec![0u8; (stride as usize) * (h as usize)];
        converter
            .CopyPixels(std::ptr::null(), stride, &mut pixels)
            .map_err(|e| {
                MediaError::Decode(heif_extension_guidance(&format!(
                    "像素读取失败 0x{:08X}",
                    e.code().0 as u32
                )))
            })?;

        let mut icc: Option<Vec<u8>> = None;
        let mut count = 0u32;
        if frame.GetColorContexts(&mut [], &mut count).is_ok() && count > 0 {
            let mut contexts: Vec<Option<windows::Win32::Graphics::Imaging::IWICColorContext>> =
                vec![None; count as usize];
            let mut actual = 0u32;
            if frame.GetColorContexts(&mut contexts, &mut actual).is_ok() {
                for ctx in contexts.into_iter().flatten() {
                    if ctx.GetType().ok() == Some(WICColorContextProfile) {
                        let mut len = 0u32;
                        if ctx.GetProfileBytes(&mut [], &mut len).is_ok()
                            && len > 0
                            && len < 16 * 1024 * 1024
                        {
                            let mut buf = vec![0u8; len as usize];
                            if ctx.GetProfileBytes(&mut buf, &mut len).is_ok() {
                                buf.truncate(len as usize);
                                icc = Some(buf);
                                break;
                            }
                        }
                    }
                }
            }
        }
        Ok((pixels, w, h, icc, true, Vec::new()))
    }
}

#[cfg(not(windows))]
pub fn decode_heic_wic(_path: Option<&Path>) -> Result<DecodedTuple, MediaError> {
    Err(MediaError::UnsupportedFormat(
        "HEIC 解码当前仅支持 Windows（通过系统 WIC）".into(),
    ))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::Foundation::GENERIC_WRITE;
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_ContainerFormatHeif, GUID_WICPixelFormat32bppRGBA,
        IWICBitmapFrameEncode, IWICImagingFactory, WICBitmapEncoderNoCache,
    };
    use windows::Win32::System::Com::StructuredStorage::IPropertyBag2;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IStream, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };

    unsafe fn try_encode_heic(path: &Path) -> Result<(), String> {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(|e| e.to_string())?;
        let factory: IWICImagingFactory = CoCreateInstance(
            &CLSID_WICImagingFactory,
            None::<&windows::core::IUnknown>,
            CLSCTX_INPROC_SERVER,
        )
        .map_err(|e| e.to_string())?;
        let encoder = factory
            .CreateEncoder(&GUID_ContainerFormatHeif, std::ptr::null())
            .map_err(|e| e.to_string())?;
        let stream = factory.CreateStream().map_err(|e| e.to_string())?;
        let wide: Vec<u16> = path
            .as_os_str()
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        stream
            .InitializeFromFilename(PCWSTR(wide.as_ptr()), GENERIC_WRITE.0)
            .map_err(|e| e.to_string())?;
        let istream: IStream = stream.cast().map_err(|e| e.to_string())?;
        encoder
            .Initialize(&istream, WICBitmapEncoderNoCache)
            .map_err(|e| e.to_string())?;
        let mut fe: Option<IWICBitmapFrameEncode> = None;
        encoder
            .CreateNewFrame(&mut fe, std::ptr::null_mut())
            .map_err(|e| e.to_string())?;
        let fe = fe.ok_or("no frame encoder")?;
        fe.Initialize(None::<&IPropertyBag2>)
            .map_err(|e| e.to_string())?;
        fe.SetSize(64, 48).map_err(|e| e.to_string())?;
        let mut fmt = GUID_WICPixelFormat32bppRGBA;
        fe.SetPixelFormat(&mut fmt).map_err(|e| e.to_string())?;
        let mut pixels = Vec::with_capacity(64 * 48 * 4);
        for y in 0..48u32 {
            for x in 0..64u32 {
                pixels.extend_from_slice([(x * 4) as u8, (y * 5) as u8, 180u8, 255u8].as_slice());
            }
        }
        fe.WritePixels(48, 64 * 4, &pixels)
            .map_err(|e| e.to_string())?;
        fe.Commit().map_err(|e| e.to_string())?;
        encoder.Commit().map_err(|e| e.to_string())?;
        CoUninitialize();
        Ok(())
    }

    #[test]
    fn heic_wic_roundtrip_or_guidance() {
        let dir = std::env::temp_dir().join(format!("margins-heic-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("sample.heic");
        unsafe {
            if let Err(err) = try_encode_heic(&p) {
                eprintln!("WIC HEIF encoder unavailable on this system, testing corrupt-file guidance instead: {err}");
                std::fs::write(&p, b"ftypheicM").unwrap();
                let err = crate::decode_file(&p).unwrap_err().to_string();
                assert!(err.contains("HEIF"), "unexpected guidance: {err}");
            } else {
                let decoded = crate::decode_file(&p).expect("decode WIC-encoded HEIC");
                assert_eq!((decoded.info.width, decoded.info.height), (64, 48));
                assert_eq!(decoded.info.format, crate::ImageFormat::Heic);
            }
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
