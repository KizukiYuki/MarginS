//! ICC profile extraction and conversion to sRGB via Little CMS.

use std::io::Cursor;

/// Extract an embedded ICC profile from JPEG APP2 `ICC_PROFILE` segments.
pub fn extract_jpeg_icc(data: &[u8]) -> Option<Vec<u8>> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return None;
    }
    let mut chunks: Vec<(u8, Vec<u8>)> = Vec::new();
    let mut i = 2usize;
    while i + 4 <= data.len() {
        if data[i] != 0xFF {
            break;
        }
        // Skip fill bytes.
        while i < data.len() && data[i] == 0xFF {
            i += 1;
        }
        if i >= data.len() {
            break;
        }
        let marker = data[i];
        i += 1;
        if marker == 0xD9 || marker == 0xDA {
            break; // EOI or start of scan; metadata segments precede SOS.
        }
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if i + 2 > data.len() {
            break;
        }
        let len = u16::from_be_bytes([data[i], data[i + 1]]) as usize;
        if len < 2 || i + len > data.len() {
            break;
        }
        let payload = &data[i + 2..i + len];
        if marker == 0xE2 && payload.len() > 14 && payload.starts_with(b"ICC_PROFILE\0") {
            let seq = payload[12];
            let body = payload[14..].to_vec();
            if !chunks.iter().any(|(s, _)| *s == seq) {
                chunks.push((seq, body));
            }
        }
        i += len;
        if marker == 0xDA {
            break;
        }
    }
    if chunks.is_empty() {
        return None;
    }
    chunks.sort_by_key(|(seq, _)| *seq);
    let mut out = Vec::new();
    for (_, body) in chunks {
        out.extend_from_slice(&body);
    }
    Some(out)
}

/// Extract the iCCP profile from PNG bytes using the png crate.
pub fn extract_png_icc(data: &[u8]) -> Option<Vec<u8>> {
    let decoder = png::Decoder::new(Cursor::new(data));
    let reader = decoder.read_info().ok()?;
    reader.info().icc_profile.as_ref().map(|p| p.to_vec())
}

/// Heuristic check for profiles that are already sRGB. Known sRGB profiles
/// carry an `sRGB` or `IEC61966-2.1` description; Display P3 / Adobe RGB do not.
pub fn is_srgb_profile(icc: &[u8]) -> bool {
    let needle = b"srgb";
    let needle2 = b"iec61966-2.1";
    let needle3 = b"iec 61966-2.1";
    // Compare case-insensitively over ASCII bytes without allocating a lowercased copy.
    let contains = |needle: &[u8]| -> bool {
        icc.windows(needle.len()).any(|w| {
            w.iter()
                .zip(needle.iter())
                .all(|(a, b)| a.to_ascii_lowercase() == *b)
        })
    };
    contains(needle) || contains(needle2) || contains(needle3)
}

/// Convert RGBA8 pixels in place from an embedded ICC profile to sRGB.
/// Returns `true` when a conversion actually ran; invalid profiles are ignored
/// so that a corrupt metadata block never makes an otherwise valid photo fail.
pub fn convert_rgba_to_srgb(pixels: &mut [u8], icc: &[u8]) -> bool {
    if icc.is_empty() || is_srgb_profile(icc) {
        return false;
    }
    use lcms2::{Intent, PixelFormat, Profile, Transform};
    let Ok(input) = Profile::new_icc(icc) else {
        return false;
    };
    let output = Profile::new_srgb();
    let transform: Transform<[u8; 4], [u8; 4]> = match Transform::new(
        &input,
        PixelFormat::RGBA_8,
        &output,
        PixelFormat::RGBA_8,
        Intent::Perceptual,
    ) {
        Ok(t) => t,
        Err(_) => return false,
    };
    let view: &mut [[u8; 4]] = bytemuck::cast_slice_mut(pixels);
    transform.transform_in_place(view);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn srgb_detection() {
        assert!(is_srgb_profile(b"....sRGB IEC61966-2.1....."));
        assert!(!is_srgb_profile(b"....Display P3....."));
    }

    #[test]
    fn jpeg_icc_segments_are_reassembled_in_order() {
        // SOI + APP2(seq 2) + APP2(seq 1) + SOS
        let mut jpeg = vec![0xFF, 0xD8];
        for (seq, body) in [(2u8, b"world".as_slice()), (1u8, b"hello".as_slice())] {
            let mut payload = b"ICC_PROFILE\0".to_vec();
            payload.push(seq);
            payload.push(2);
            payload.extend_from_slice(body);
            let len = (payload.len() + 2) as u16;
            jpeg.extend_from_slice(&[0xFF, 0xE2]);
            jpeg.extend_from_slice(&len.to_be_bytes());
            jpeg.extend_from_slice(&payload);
        }
        let icc = extract_jpeg_icc(&jpeg).unwrap();
        assert_eq!(icc, b"helloworld");
    }
}
