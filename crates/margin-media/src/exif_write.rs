//! Minimal EXIF writer for exported files.
//!
//! The generated TIFF/EXIF block intentionally contains only camera/shooting
//! fields (and optionally Copyright). It never includes GPS, thumbnails or
//! unknown source tags, so "preserve camera parameters" can never leak
//! location data.

use margin_domain::PhotoMetadata;

const TYPE_SHORT: u16 = 3;
const TYPE_LONG: u16 = 4;
const TYPE_RATIONAL: u16 = 5;

struct Entry {
    tag: u16,
    typ: u16,
    count: u32,
    data: Vec<u8>,
}

fn ascii_entry(tag: u16, text: &str) -> Entry {
    let mut data: Vec<u8> = text
        .chars()
        .map(|c| {
            if c.is_ascii() && c != '\0' {
                c as u8
            } else {
                b'?'
            }
        })
        .collect();
    data.push(0);
    Entry {
        tag,
        typ: 2,
        count: data.len() as u32,
        data,
    }
}

fn short_entry(tag: u16, value: u16) -> Entry {
    Entry {
        tag,
        typ: TYPE_SHORT,
        count: 1,
        data: value.to_le_bytes().to_vec(),
    }
}

fn long_entry(tag: u16, value: u32) -> Entry {
    Entry {
        tag,
        typ: TYPE_LONG,
        count: 1,
        data: value.to_le_bytes().to_vec(),
    }
}

fn gcd(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a.max(1)
}

fn rational_parts(value: f64, is_exposure: bool) -> (u32, u32) {
    if !value.is_finite() || value <= 0.0 {
        return (0, 1);
    }
    if is_exposure && value < 1.0 {
        let inv = 1.0 / value;
        let rounded = inv.round();
        if rounded >= 1.0 && ((inv - rounded).abs() / inv) < 0.005 {
            return (1, rounded.min(u32::MAX as f64) as u32);
        }
    }
    let den: u64 = 1_000_000;
    let num = (value * den as f64).round().max(1.0) as u64;
    let g = gcd(num, den);
    let (n, d) = (num / g, den / g);
    (n.min(u32::MAX as u64) as u32, d.min(u32::MAX as u64) as u32)
}

fn rational_entry(tag: u16, value: f64, is_exposure: bool) -> Entry {
    let (num, den) = rational_parts(value, is_exposure);
    let mut data = Vec::with_capacity(8);
    data.extend_from_slice(&num.to_le_bytes());
    data.extend_from_slice(&den.to_le_bytes());
    Entry {
        tag,
        typ: TYPE_RATIONAL,
        count: 1,
        data,
    }
}

fn normalize_datetime(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    // EXIF DateTime format: "YYYY:MM:DD HH:MM:SS"
    let replaced = if s.len() >= 19 {
        let bytes = s.as_bytes();
        let mut out = s[..19].to_string();
        if bytes[4] == b'-' && bytes[7] == b'-' {
            out.replace_range(4..5, ":");
            out.replace_range(7..8, ":");
        }
        out
    } else {
        return None;
    };
    Some(replaced)
}

/// Build a little-endian TIFF/EXIF blob containing only safe fields. Returns
/// `None` when there is nothing worth writing.
pub fn build_exif_tiff(
    meta: &PhotoMetadata,
    include_camera: bool,
    include_copyright: bool,
) -> Option<Vec<u8>> {
    let mut ifd0: Vec<Entry> = Vec::new();
    ifd0.push(short_entry(0x0112, 1)); // Orientation = 1 (already rotated)
    if include_camera {
        if let Some(make) = meta
            .make
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            ifd0.push(ascii_entry(0x010F, make));
        }
        if let Some(model) = meta
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            ifd0.push(ascii_entry(0x0110, model));
        }
    }
    if include_copyright {
        if let Some(cr) = meta
            .copyright
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            ifd0.push(ascii_entry(0x8298, cr));
        }
    }

    let mut exif_ifd: Vec<Entry> = Vec::new();
    if include_camera {
        exif_ifd.push(Entry {
            tag: 0x9000,
            typ: 7, // UNDEFINED
            count: 4,
            data: b"0231".to_vec(),
        });
        if let Some(t) = meta.exposure_time.filter(|v| *v > 0.0) {
            exif_ifd.push(rational_entry(0x829A, t, true));
        }
        if let Some(f) = meta.f_number.filter(|v| *v > 0.0) {
            exif_ifd.push(rational_entry(0x829D, f, false));
        }
        if let Some(iso) = meta.iso.filter(|v| *v > 0) {
            let iso16 = iso.min(u16::MAX as u32) as u16;
            exif_ifd.push(short_entry(0x8827, iso16));
        }
        if let Some(dt) = meta
            .date_time_original
            .as_deref()
            .and_then(normalize_datetime)
        {
            exif_ifd.push(ascii_entry(0x9003, &dt));
        }
        if let Some(fl) = meta.focal_length.filter(|v| *v > 0.0) {
            exif_ifd.push(rational_entry(0x920A, fl, false));
        }
        if let Some(lens) = meta
            .lens
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            exif_ifd.push(ascii_entry(0xA434, lens));
        }
    }

    let write_exif_ifd = !exif_ifd.is_empty();
    if write_exif_ifd {
        ifd0.push(long_entry(0x8769, 0)); // placeholder, patched below
    }
    // Sort IFD0 tags as required by the TIFF spec.
    ifd0.sort_by_key(|e| e.tag);
    exif_ifd.sort_by_key(|e| e.tag);

    let ifd0_size = 2 + ifd0.len() * 12 + 4;
    let exif_offset = 8 + ifd0_size;
    let exif_size = if write_exif_ifd {
        2 + exif_ifd.len() * 12 + 4
    } else {
        0
    };
    let data_offset = 8 + ifd0_size + exif_size;

    // Assign offsets for out-of-line values.
    let mut external: Vec<u8> = Vec::new();
    let mut resolved0: Vec<(u16, u16, u32, [u8; 4])> = Vec::new();
    let mut next_data = data_offset;
    for e in &ifd0 {
        let mut inline = [0u8; 4];
        if e.tag == 0x8769 {
            inline.copy_from_slice(&(exif_offset as u32).to_le_bytes());
        } else if e.data.len() <= 4 {
            inline[..e.data.len()].copy_from_slice(&e.data);
        } else {
            if external.len() % 2 == 1 {
                external.push(0);
                next_data += 1;
            }
            inline.copy_from_slice(&(next_data as u32).to_le_bytes());
            external.extend_from_slice(&e.data);
            next_data += e.data.len();
        }
        resolved0.push((e.tag, e.typ, e.count, inline));
    }
    let mut resolved1: Vec<(u16, u16, u32, [u8; 4])> = Vec::new();
    for e in &exif_ifd {
        let mut inline = [0u8; 4];
        if e.data.len() <= 4 {
            inline[..e.data.len()].copy_from_slice(&e.data);
        } else {
            if external.len() % 2 == 1 {
                external.push(0);
                next_data += 1;
            }
            inline.copy_from_slice(&(next_data as u32).to_le_bytes());
            external.extend_from_slice(&e.data);
            next_data += e.data.len();
        }
        resolved1.push((e.tag, e.typ, e.count, inline));
    }

    let mut out = Vec::with_capacity(next_data as usize);
    out.extend_from_slice(b"II");
    out.extend_from_slice(&42u16.to_le_bytes());
    out.extend_from_slice(&8u32.to_le_bytes());
    let write_ifd = |out: &mut Vec<u8>, entries: &[(u16, u16, u32, [u8; 4])]| {
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        for (tag, typ, count, inline) in entries {
            out.extend_from_slice(&tag.to_le_bytes());
            out.extend_from_slice(&typ.to_le_bytes());
            out.extend_from_slice(&count.to_le_bytes());
            out.extend_from_slice(inline);
        }
        out.extend_from_slice(&0u32.to_le_bytes()); // next IFD = none
    };
    write_ifd(&mut out, &resolved0);
    if write_exif_ifd {
        write_ifd(&mut out, &resolved1);
    }
    out.extend_from_slice(&external);
    Some(out)
}

/// Insert an APP1 EXIF segment right after the JPEG SOI marker.
pub fn inject_jpeg_exif(jpeg: &[u8], tiff: &[u8]) -> Vec<u8> {
    if jpeg.len() < 2 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 || tiff.is_empty() {
        return jpeg.to_vec();
    }
    let payload_len = 6 + tiff.len();
    if payload_len + 2 > u16::MAX as usize {
        return jpeg.to_vec();
    }
    let mut out = Vec::with_capacity(jpeg.len() + 4 + payload_len);
    out.extend_from_slice(&jpeg[..2]);
    out.extend_from_slice(&[0xFF, 0xE1]);
    out.extend_from_slice(&((payload_len + 2) as u16).to_be_bytes());
    out.extend_from_slice(b"Exif\0\0");
    out.extend_from_slice(tiff);
    // If the encoder happened to write its own EXIF APP1, skip it to avoid duplicates.
    let mut rest = &jpeg[2..];
    if rest.len() > 4 && rest[0] == 0xFF && rest[1] == 0xE1 {
        let seg_len = u16::from_be_bytes([rest[2], rest[3]]) as usize;
        if rest.len() >= 4 + seg_len - 2 && &rest[4..10.min(rest.len())] == b"Exif\0\0" {
            rest = &rest[2 + seg_len..];
        }
    }
    out.extend_from_slice(rest);
    out
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            if crc & 1 != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

/// Insert an `eXIf` chunk after PNG IHDR (must precede IDAT).
pub fn inject_png_exif(png: &[u8], tiff: &[u8]) -> Vec<u8> {
    const SIG_LEN: usize = 8;
    let ihdr_end = SIG_LEN + 4 + 4 + 13 + 4; // length + type + data + crc
    if png.len() < ihdr_end || &png[SIG_LEN + 4..SIG_LEN + 8] != b"IHDR" || tiff.is_empty() {
        return png.to_vec();
    }
    let mut chunk = Vec::with_capacity(4 + 4 + tiff.len() + 4);
    chunk.extend_from_slice(&(tiff.len() as u32).to_be_bytes());
    chunk.extend_from_slice(b"eXIf");
    chunk.extend_from_slice(tiff);
    let crc = crc32(&chunk[4..]);
    chunk.extend_from_slice(&crc.to_be_bytes());
    let mut out = Vec::with_capacity(png.len() + chunk.len());
    out.extend_from_slice(&png[..ihdr_end]);
    out.extend_from_slice(&chunk);
    out.extend_from_slice(&png[ihdr_end..]);
    out
}

pub fn inject_webp_exif(webp: &[u8], width: u32, height: u32, tiff: &[u8]) -> Vec<u8> {
    if webp.len() < 12 || &webp[..4] != b"RIFF" || &webp[8..12] != b"WEBP" || tiff.is_empty() {
        return webp.to_vec();
    }
    let mut chunks: Vec<([u8; 4], Vec<u8>)> = Vec::new();
    let mut pos = 12usize;
    let mut had_vp8x = false;
    while pos + 8 <= webp.len() {
        let cc: [u8; 4] = webp[pos..pos + 4].try_into().unwrap();
        let size = u32::from_le_bytes(webp[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let start = pos + 8;
        let end = start.saturating_add(size);
        if end > webp.len() {
            return webp.to_vec();
        }
        if &cc != b"EXIF" {
            if &cc == b"VP8X" {
                had_vp8x = true;
                let mut data = webp[start..end].to_vec();
                if data.len() >= 10 {
                    data[0] |= 0x08; // VP8X EXIF metadata flag
                }
                chunks.push((cc, data));
            } else {
                chunks.push((cc, webp[start..end].to_vec()));
            }
        }
        pos = end + (size & 1);
    }
    if !had_vp8x {
        let mut data = vec![0u8; 10];
        data[0] = 0x08; // EXIF present
        let w1 = width.saturating_sub(1).to_le_bytes();
        let h1 = height.saturating_sub(1).to_le_bytes();
        data[4] = w1[0];
        data[5] = w1[1];
        data[6] = w1[2];
        data[7] = h1[0];
        data[8] = h1[1];
        data[9] = h1[2];
        chunks.insert(0, (*b"VP8X", data));
    }
    chunks.push((*b"EXIF", tiff.to_vec()));
    let mut payload = Vec::with_capacity(webp.len() + tiff.len() + 32);
    payload.extend_from_slice(b"WEBP");
    for (cc, data) in chunks {
        payload.extend_from_slice(&cc);
        payload.extend_from_slice(&(data.len() as u32).to_le_bytes());
        payload.extend_from_slice(&data);
        if data.len() % 2 == 1 {
            payload.push(0);
        }
    }
    let mut out = Vec::with_capacity(payload.len() + 8);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&payload);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_meta() -> PhotoMetadata {
        PhotoMetadata {
            make: Some("SONY".into()),
            model: Some("ILCE-7RM3".into()),
            lens: Some("E 28-200mm F2.8-5.6 A071".into()),
            focal_length: Some(163.0),
            f_number: Some(5.6),
            exposure_time: Some(0.0025),
            iso: Some(400),
            date_time_original: Some("2026:12:23 16:40:12".into()),
            copyright: Some("©Kizuki".into()),
            ..Default::default()
        }
    }

    #[test]
    fn tiff_contains_camera_fields_without_gps() {
        let tiff = build_exif_tiff(&sample_meta(), true, true).unwrap();
        assert!(tiff.starts_with(b"II*\0"));
        assert!(tiff.windows(4).any(|w| w == b"SONY"));
        assert!(tiff.windows(10).any(|w| w == b"E 28-200mm"));
        // No GPS IFD tag (0x8825) in IFD0 entry sequence: check parsed IFD0 tags.
        let n = u16::from_le_bytes([tiff[8], tiff[9]]) as usize;
        let mut has_gps = false;
        for i in 0..n {
            let off = 10 + i * 12;
            let tag = u16::from_le_bytes([tiff[off], tiff[off + 1]]);
            if tag == 0x8825 {
                has_gps = true;
            }
        }
        assert!(!has_gps);
        // Orientation must be SHORT(3) = 1 and ISO SHORT(3) = 400, not rationals.
        let orient_off = (0..n)
            .map(|i| 10 + i * 12)
            .find(|&off| u16::from_le_bytes([tiff[off], tiff[off + 1]]) == 0x0112)
            .unwrap();
        assert_eq!(
            u16::from_le_bytes([tiff[orient_off + 2], tiff[orient_off + 3]]),
            3
        );
        assert_eq!(
            u16::from_le_bytes([tiff[orient_off + 8], tiff[orient_off + 9]]),
            1
        );
        let exif_ptr = (0..n)
            .map(|i| 10 + i * 12)
            .find(|&off| u16::from_le_bytes([tiff[off], tiff[off + 1]]) == 0x8769)
            .unwrap();
        let exif_off = u32::from_le_bytes([
            tiff[exif_ptr + 8],
            tiff[exif_ptr + 9],
            tiff[exif_ptr + 10],
            tiff[exif_ptr + 11],
        ]) as usize;
        let ne = u16::from_le_bytes([tiff[exif_off], tiff[exif_off + 1]]) as usize;
        let iso_entry = (0..ne)
            .map(|i| exif_off + 2 + i * 12)
            .find(|&off| u16::from_le_bytes([tiff[off], tiff[off + 1]]) == 0x8827)
            .unwrap();
        assert_eq!(
            u16::from_le_bytes([tiff[iso_entry + 2], tiff[iso_entry + 3]]),
            3
        );
        assert_eq!(
            u16::from_le_bytes([tiff[iso_entry + 8], tiff[iso_entry + 9]]),
            400
        );
    }

    #[test]
    fn copyright_is_optional() {
        let without = build_exif_tiff(&sample_meta(), true, false).unwrap();
        let with = build_exif_tiff(&sample_meta(), true, true).unwrap();
        assert!(with
            .windows(9)
            .any(|w| w == b"\xA9Kizuki\0" || w == b"Kizuki\0\0" || w.contains(&b'K')));
        assert!(without.len() < with.len());
    }

    #[test]
    fn jpeg_app1_and_png_exif_chunk_are_injected() {
        // Minimal JPEG: SOI + EOI
        let jpeg = vec![0xFF, 0xD8, 0xFF, 0xD9];
        let tiff = build_exif_tiff(&sample_meta(), true, true).unwrap();
        let out = inject_jpeg_exif(&jpeg, &tiff);
        assert_eq!(&out[..4], &[0xFF, 0xD8, 0xFF, 0xE1]);
        assert_eq!(&out[6..12], b"Exif\0\0");
        assert_eq!(&out[out.len() - 2..], &[0xFF, 0xD9]);

        let png = encode_png_for_test();
        let out = inject_png_exif(&png, &tiff);
        let chunk_len = u32::from_be_bytes([out[33], out[34], out[35], out[36]]) as usize;
        assert_eq!(&out[37..41], b"eXIf");
        assert_eq!(chunk_len, tiff.len());
        assert_eq!(&out[41..41 + chunk_len], &tiff[..]);
    }

    fn encode_png_for_test() -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, 1, 1);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut w = enc.write_header().unwrap();
            w.write_image_data(&[255, 0, 0, 255]).unwrap();
        }
        out
    }
}
