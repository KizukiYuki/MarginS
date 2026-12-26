//! wgpu offscreen compositor shared by preview and export.
//!
//! Per frame:
//!  1. optional blurred backdrop: cover draw into a 1600px-class proxy,
//!     two-pass separable Gaussian (H then V) in proxy textures, then draw the
//!     blurred proxy onto the target with an optional dim overlay
//!  2. photo layer (natural 1:1 source or cover crop, with optional CPU slot bitmap)
//!  3. text layers from Swash RGBA bitmaps
//!  4. readback RGBA8

use crate::logos::ImageBitmapData;
use crate::text::RasterizedText;
use margin_domain::{parse_color, Composition, RectF, ResolvedLayer, SolvedLayout};
use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;
use thiserror::Error;

#[derive(Debug, Clone, PartialEq, Error)]
pub enum RenderError {
    #[error("GPU 初始化失败：{0}")]
    GpuInit(String),
    #[error("渲染目标尺寸无效：{0}×{1}")]
    InvalidTarget(u32, u32),
    #[error("渲染目标 {0}×{1} 超过设备上限 {2}")]
    TargetTooLarge(u32, u32, u32),
    #[error("源图像缓冲区无效：{0} 字节，期望 {1}")]
    InvalidSource(usize, usize),
    #[error("GPU 读回失败：{0}")]
    Readback(String),
    #[error("渲染阶段错误：{0}")]
    Stage(String),
}

#[derive(Debug, Clone)]
pub struct GpuInfo {
    pub name: String,
    pub backend: String,
    pub device_type: String,
    pub driver: String,
    pub is_software: bool,
    pub max_texture_dimension_2d: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct SourceBitmap<'a> {
    pub pixels: &'a [u8],
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct RenderTimings {
    pub backdrop_ms: f64,
    pub total_gpu_ms: f64,
}

#[derive(Debug, Clone)]
pub struct GpuRenderOutput {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub timings: RenderTimings,
    pub backdrop_proxy: Option<(u32, u32)>,
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct BlurParams {
    dir: [f32; 2],
    texel: [f32; 2],
    sigma: f32,
    radius: i32,
    _pad: [f32; 2],
}

const TEX_SHADER: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_quad(@location(0) pos: vec2<f32>, @location(1) uv: vec2<f32>) -> VsOut {
    var out: VsOut;
    out.pos = vec4<f32>(pos, 0.0, 1.0);
    out.uv = uv;
    return out;
}

@group(0) @binding(0) var t: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;

@fragment
fn fs_tex(in: VsOut) -> @location(0) vec4<f32> {
    return textureSample(t, s, in.uv);
}
"#;

const BLUR_SHADER: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

struct BlurParams {
    dir: vec2<f32>,
    texel: vec2<f32>,
    sigma: f32,
    radius: i32,
    _pad: vec2<f32>,
};

@vertex
fn vs_quad(@location(0) pos: vec2<f32>, @location(1) uv: vec2<f32>) -> VsOut {
    var out: VsOut;
    out.pos = vec4<f32>(pos, 0.0, 1.0);
    out.uv = uv;
    return out;
}

@group(0) @binding(0) var t: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
@group(0) @binding(2) var<uniform> p: BlurParams;

@fragment
fn fs_blur(in: VsOut) -> @location(0) vec4<f32> {
    if (p.sigma <= 0.01) {
        return textureSampleLevel(t, s, in.uv, 0.0);
    }
    let inv2s2 = -0.5 / (p.sigma * p.sigma);
    var acc = vec4<f32>(0.0);
    var wsum = 0.0;
    let step = p.dir * p.texel;
    for (var i: i32 = -p.radius; i <= p.radius; i = i + 1) {
        let fi = f32(i);
        let w = exp(fi * fi * inv2s2);
        acc += textureSampleLevel(t, s, in.uv + step * fi, 0.0) * w;
        wsum += w;
    }
    return acc / max(wsum, 0.00001);
}
"#;

const SOLID_SHADER: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_quad(@location(0) pos: vec2<f32>, @location(1) uv: vec2<f32>) -> VsOut {
    var out: VsOut;
    out.pos = vec4<f32>(pos, 0.0, 1.0);
    out.uv = uv;
    return out;
}

@group(0) @binding(0) var<uniform> color: vec4<f32>;

@fragment
fn fs_solid(in: VsOut) -> @location(0) vec4<f32> {
    return color;
}
"#;

const IMAGE_SHADER: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

struct ImageParams {
    tint: vec4<f32>,
    geom: vec4<f32>,
};

@vertex
fn vs_quad(@location(0) pos: vec2<f32>, @location(1) uv: vec2<f32>) -> VsOut {
    var out: VsOut;
    out.pos = vec4<f32>(pos, 0.0, 1.0);
    out.uv = uv;
    return out;
}

@group(0) @binding(0) var t: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
@group(0) @binding(2) var<uniform> p: ImageParams;

@fragment
fn fs_image(in: VsOut) -> @location(0) vec4<f32> {
    let smp = textureSample(t, s, in.uv);
    var cov = 1.0;
    let radius = min(p.geom.y, min(p.geom.z, p.geom.w) * 0.5);
    if (radius > 0.01) {
        let local = in.uv * p.geom.zw;
        let halfSize = p.geom.zw * 0.5;
        let q = abs(local - halfSize) - (halfSize - vec2<f32>(radius));
        let d = length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - radius;
        cov = clamp(0.5 - d, 0.0, 1.0);
    }
    let alpha = smp.a * p.tint.w * cov;
    if (p.geom.x > 0.5) {
        return vec4<f32>(p.tint.rgb, alpha);
    }
    return vec4<f32>(smp.rgb, alpha);
}
"#;

const SDF_SHADER: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

struct SdfParams {
    color: vec4<f32>,
    stroke_color: vec4<f32>,
    geom: vec4<f32>,
    rect: vec4<f32>,
};

@vertex
fn vs_quad(@location(0) pos: vec2<f32>, @location(1) uv: vec2<f32>) -> VsOut {
    var out: VsOut;
    out.pos = vec4<f32>(pos, 0.0, 1.0);
    out.uv = uv;
    return out;
}

@group(0) @binding(0) var t: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
@group(0) @binding(2) var<uniform> p: SdfParams;

@fragment
fn fs_photo_sdf(in: VsOut) -> @location(0) vec4<f32> {
    let tex = textureSample(t, s, in.uv);
    let size = p.geom.xy;
    let halfSize = size * 0.5;
    let r = min(p.geom.z, min(size.x, size.y) * 0.5);
    let sw = min(p.geom.w, min(size.x, size.y) * 0.5);
    let local = in.pos.xy - p.rect.xy - halfSize;

    let qo = abs(local) - (halfSize - vec2<f32>(r));
    let d_outer = length(max(qo, vec2<f32>(0.0))) + min(max(qo.x, qo.y), 0.0) - r;
    let co = clamp(0.5 - d_outer, 0.0, 1.0);

    var ci = co;
    if (sw > 0.01) {
        let ri = max(r - sw, 0.0);
        let qi = abs(local) - ((halfSize - vec2<f32>(sw)) - vec2<f32>(ri));
        let di = length(max(qi, vec2<f32>(0.0))) + min(max(qi.x, qi.y), 0.0) - ri;
        ci = clamp(0.5 - di, 0.0, 1.0);
    }
    let cr = max(co - ci, 0.0);
    let sa = p.stroke_color.a;
    let alpha_out = tex.a * ci + sa * cr;
    let pm = tex.rgb * (tex.a * ci) + p.stroke_color.rgb * (sa * cr);
    let rgb_out = pm / max(alpha_out, 0.00001);
    return vec4<f32>(rgb_out, alpha_out);
}
"#;

// Shape-only SDF pipeline needs a uniform-only bind group (no texture bindings).
const SHAPE_SDF_SHADER: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

struct SdfParams {
    color: vec4<f32>,
    stroke_color: vec4<f32>,
    geom: vec4<f32>,
    rect: vec4<f32>,
};

@vertex
fn vs_quad(@location(0) pos: vec2<f32>, @location(1) uv: vec2<f32>) -> VsOut {
    var out: VsOut;
    out.pos = vec4<f32>(pos, 0.0, 1.0);
    out.uv = uv;
    return out;
}

@group(0) @binding(0) var<uniform> p: SdfParams;

@fragment
fn fs_shape_sdf(in: VsOut) -> @location(0) vec4<f32> {
    let size = p.geom.xy;
    let halfSize = size * 0.5;
    let r = min(p.geom.z, min(size.x, size.y) * 0.5);
    let local = in.pos.xy - p.rect.xy - halfSize;
    let q = abs(local) - (halfSize - vec2<f32>(r));
    let d = length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - r;
    let cov = clamp(0.5 - d, 0.0, 1.0);
    return vec4<f32>(p.color.rgb, p.color.a * cov);
}
"#;

const VERTEX_ATTRS: [wgpu::VertexAttribute; 2] =
    wgpu::vertex_attr_array![0 => Float32x2, 1 => Float32x2];

fn vertex_layout() -> wgpu::VertexBufferLayout<'static> {
    wgpu::VertexBufferLayout {
        array_stride: 16,
        step_mode: wgpu::VertexStepMode::Vertex,
        attributes: &VERTEX_ATTRS,
    }
}

fn align_up(v: usize, align: usize) -> usize {
    align_up_inner(v, align)
}
fn align_up_inner(v: usize, align: usize) -> usize {
    ((v + align - 1) / align) * align
}

/// Build 6 vertices (4 floats each: x, y, u, v) for a pixel rectangle in a
/// target of `target_w × target_h`, with the given UV rectangle.
fn quad_vertices_pixels(
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    target_w: f32,
    target_h: f32,
    uv: [f32; 4],
) -> [f32; 24] {
    let x0 = x / target_w * 2.0 - 1.0;
    let x1 = (x + w) / target_w * 2.0 - 1.0;
    let y0 = 1.0 - y / target_h * 2.0;
    let y1 = 1.0 - (y + h) / target_h * 2.0;
    let [u0, v0, u1, v1] = uv;
    [
        x0, y0, u0, v0, // TL
        x1, y0, u1, v0, // TR
        x1, y1, u1, v1, // BR
        x0, y0, u0, v0, // TL
        x1, y1, u1, v1, // BR
        x0, y1, u0, v1, // BL
    ]
}

fn quad_vertices_uv_corners(
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    target_w: f32,
    target_h: f32,
    uv_corners: [[f32; 2]; 4],
) -> [f32; 24] {
    let x0 = x / target_w * 2.0 - 1.0;
    let x1 = (x + w) / target_w * 2.0 - 1.0;
    let y0 = 1.0 - y / target_h * 2.0;
    let y1 = 1.0 - (y + h) / target_h * 2.0;
    let uv = |i: usize| (uv_corners[i][0], uv_corners[i][1]);
    let (u0, v0) = uv(0);
    let (u1, v1) = uv(1);
    let (u2, v2) = uv(2);
    let (u3, v3) = uv(3);
    [
        x0, y0, u0, v0, // TL
        x1, y0, u1, v1, // TR
        x1, y1, u2, v2, // BR
        x0, y0, u0, v0, // TL
        x1, y1, u2, v2, // BR
        x0, y1, u3, v3, // BL
    ]
}

fn quad_fullscreen() -> [f32; 24] {
    [
        -1.0, 1.0, 0.0, 0.0, // TL
        1.0, 1.0, 1.0, 0.0, // TR
        1.0, -1.0, 1.0, 1.0, // BR
        -1.0, 1.0, 0.0, 0.0, // TL
        1.0, -1.0, 1.0, 1.0, // BR
        -1.0, -1.0, 0.0, 1.0, // BL
    ]
}

fn clear_color(rgba: [u8; 4]) -> wgpu::Color {
    wgpu::Color {
        r: rgba[0] as f64 / 255.0,
        g: rgba[1] as f64 / 255.0,
        b: rgba[2] as f64 / 255.0,
        a: rgba[3] as f64 / 255.0,
    }
}

fn create_texture(
    device: &wgpu::Device,
    width: u32,
    height: u32,
    usage: wgpu::TextureUsages,
    label: &str,
) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d {
            width: width.max(1),
            height: height.max(1),
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage,
        view_formats: &[],
    })
}

fn upload_texture(
    queue: &wgpu::Queue,
    texture: &wgpu::Texture,
    width: u32,
    height: u32,
    data: &[u8],
) {
    queue.write_texture(
        wgpu::TexelCopyTextureInfo {
            texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        data,
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(width * 4),
            rows_per_image: Some(height),
        },
        wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
    );
}

fn view_of(tex: &wgpu::Texture) -> wgpu::TextureView {
    tex.create_view(&wgpu::TextureViewDescriptor::default())
}

#[derive(Clone)]
struct ProxyCtx {
    view_a: wgpu::TextureView,
    view_b: wgpu::TextureView,
    view_c: wgpu::TextureView,
    bg_a: wgpu::BindGroup,
    bg_c: wgpu::BindGroup,
    blur: Option<(wgpu::BindGroup, wgpu::Buffer, wgpu::BindGroup, wgpu::Buffer)>,
    pw: u32,
    ph: u32,
    overscan: f64,
    dim: f64,
    dim_color: String,
    _tex_a: wgpu::Texture,
    _tex_b: wgpu::Texture,
    _tex_c: wgpu::Texture,
}

struct SourceTexCache {
    w: u32,
    h: u32,
    fp: u64,
    tex: wgpu::Texture,
    bg: wgpu::BindGroup,
}

struct ProxyPool {
    ctx: ProxyCtx,
    last_blur_fp: Option<u64>,
    sigma_bits: u32,
}

fn sample_fingerprint(bytes: &[u8]) -> u64 {
    let mut h = 0xcbf29ce484222325u64;
    let mut mix = |v: u8| {
        h ^= v as u64;
        h = h.wrapping_mul(0x100000001b3);
    };
    for &b in &bytes[..bytes.len().min(1024)] {
        mix(b);
    }
    let step = (bytes.len() / 4096).max(1);
    let mut i = 1024;
    while i < bytes.len() {
        mix(bytes[i]);
        i += step;
    }
    for &b in &bytes[bytes.len().saturating_sub(1024)..] {
        mix(b);
    }
    mix((bytes.len() & 0xff) as u8);
    h
}

pub struct GpuRenderer {
    device: wgpu::Device,
    queue: wgpu::Queue,
    info: GpuInfo,
    tex_pipeline: wgpu::RenderPipeline,
    blur_pipeline: wgpu::RenderPipeline,
    solid_pipeline: wgpu::RenderPipeline,
    image_pipeline: wgpu::RenderPipeline,
    photo_sdf_pipeline: wgpu::RenderPipeline,
    shape_sdf_pipeline: wgpu::RenderPipeline,
    tex_layout: wgpu::BindGroupLayout,
    blur_layout: wgpu::BindGroupLayout,
    solid_layout: wgpu::BindGroupLayout,
    image_layout: wgpu::BindGroupLayout,
    shape_layout: wgpu::BindGroupLayout,
    sampler: wgpu::Sampler,
    source_cache: RefCell<Option<SourceTexCache>>,
    target_cache: RefCell<Option<(u32, u32, wgpu::Texture, wgpu::TextureView)>>,
    readback_cache: RefCell<Option<(u64, wgpu::Buffer)>>,
    proxy_pool: RefCell<Option<ProxyPool>>,
    image_cache: RefCell<HashMap<String, CachedImageTex>>,
}

struct CachedImageTex {
    w: u32,
    h: u32,
    fp: u64,
    tex: wgpu::Texture,
}

impl GpuRenderer {
    pub fn new() -> Result<Self, RenderError> {
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
            backends: wgpu::Backends::DX12,
            ..Default::default()
        });
        let force_warp = std::env::var_os("MARGINS_GPU_WARP")
            .map(|v| v == "1")
            .unwrap_or(false);
        let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: if force_warp {
                wgpu::PowerPreference::LowPower
            } else {
                wgpu::PowerPreference::HighPerformance
            },
            compatible_surface: None,
            force_fallback_adapter: force_warp,
        }))
        .or_else(|| {
            pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::LowPower,
                compatible_surface: None,
                force_fallback_adapter: true,
            }))
        })
        .ok_or_else(|| RenderError::GpuInit("没有可用的 DX12 适配器（含 WARP 回退）".into()))?;

        let adapter_info = adapter.get_info();
        let limits = adapter.limits();
        let (device, queue) = pollster::block_on(adapter.request_device(
            &wgpu::DeviceDescriptor {
                label: Some("MarginS GPU"),
                required_features: wgpu::Features::empty(),
                required_limits: limits,
                memory_hints: wgpu::MemoryHints::Performance,
            },
            None,
        ))
        .map_err(|e| RenderError::GpuInit(format!("创建设备失败：{e}")))?;

        let name_lower = adapter_info.name.to_ascii_lowercase();
        let info = GpuInfo {
            name: adapter_info.name.clone(),
            backend: format!("{:?}", adapter_info.backend),
            device_type: format!("{:?}", adapter_info.device_type),
            driver: adapter_info.driver.clone(),
            is_software: matches!(adapter_info.device_type, wgpu::DeviceType::Cpu)
                || name_lower.contains("basic render")
                || name_lower.contains("warp"),
            max_texture_dimension_2d: device.limits().max_texture_dimension_2d,
        };

        let tex_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("margins-tex"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(TEX_SHADER)),
        });
        let blur_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("margins-blur"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(BLUR_SHADER)),
        });
        let solid_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("margins-solid"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(SOLID_SHADER)),
        });
        let image_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("margins-image"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(IMAGE_SHADER)),
        });
        let sdf_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("margins-photo-sdf"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(SDF_SHADER)),
        });
        let shape_module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("margins-shape-sdf"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(SHAPE_SDF_SHADER)),
        });

        let texture_entry = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: true },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };
        let sampler_entry = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
            count: None,
        };
        let uniform_entry = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        };

        let tex_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("margins-tex-bgl"),
            entries: &[texture_entry(0), sampler_entry(1)],
        });
        let blur_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("margins-blur-bgl"),
            entries: &[texture_entry(0), sampler_entry(1), uniform_entry(2)],
        });
        let solid_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("margins-solid-bgl"),
            entries: &[uniform_entry(0)],
        });
        let image_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("margins-image-bgl"),
            entries: &[texture_entry(0), sampler_entry(1), uniform_entry(2)],
        });
        let shape_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("margins-shape-bgl"),
            entries: &[uniform_entry(0)],
        });

        let blend = Some(wgpu::BlendState {
            color: wgpu::BlendComponent {
                src_factor: wgpu::BlendFactor::SrcAlpha,
                dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
                operation: wgpu::BlendOperation::Add,
            },
            alpha: wgpu::BlendComponent {
                src_factor: wgpu::BlendFactor::One,
                dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
                operation: wgpu::BlendOperation::Add,
            },
        });

        let make_pipeline = |label: &str,
                             module: &wgpu::ShaderModule,
                             entry: &str,
                             layout: &wgpu::BindGroupLayout|
         -> wgpu::RenderPipeline {
            let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some(label),
                bind_group_layouts: &[layout],
                push_constant_ranges: &[],
            });
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&pl),
                vertex: wgpu::VertexState {
                    module,
                    entry_point: Some("vs_quad"),
                    buffers: &[vertex_layout()],
                    compilation_options: Default::default(),
                },
                fragment: Some(wgpu::FragmentState {
                    module,
                    entry_point: Some(entry),
                    targets: &[Some(wgpu::ColorTargetState {
                        format: wgpu::TextureFormat::Rgba8Unorm,
                        blend,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                    compilation_options: Default::default(),
                }),
                primitive: wgpu::PrimitiveState::default(),
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                multiview: None,
                cache: None,
            })
        };

        let tex_pipeline =
            make_pipeline("margins-tex-pipeline", &tex_module, "fs_tex", &tex_layout);
        let blur_pipeline = make_pipeline(
            "margins-blur-pipeline",
            &blur_module,
            "fs_blur",
            &blur_layout,
        );
        let solid_pipeline = make_pipeline(
            "margins-solid-pipeline",
            &solid_module,
            "fs_solid",
            &solid_layout,
        );
        let image_pipeline = make_pipeline(
            "margins-image-pipeline",
            &image_module,
            "fs_image",
            &image_layout,
        );
        let photo_sdf_pipeline = make_pipeline(
            "margins-photo-sdf-pipeline",
            &sdf_module,
            "fs_photo_sdf",
            &image_layout,
        );
        let shape_sdf_pipeline = make_pipeline(
            "margins-shape-sdf-pipeline",
            &shape_module,
            "fs_shape_sdf",
            &shape_layout,
        );

        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("margins-sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Nearest,
            ..Default::default()
        });

        Ok(Self {
            device,
            queue,
            info,
            tex_pipeline,
            blur_pipeline,
            solid_pipeline,
            image_pipeline,
            photo_sdf_pipeline,
            shape_sdf_pipeline,
            tex_layout,
            blur_layout,
            solid_layout,
            image_layout,
            shape_layout,
            sampler,
            source_cache: RefCell::new(None),
            target_cache: RefCell::new(None),
            readback_cache: RefCell::new(None),
            proxy_pool: RefCell::new(None),
            image_cache: RefCell::new(HashMap::new()),
        })
    }

    pub fn info(&self) -> &GpuInfo {
        &self.info
    }

    pub fn max_texture_dimension(&self) -> u32 {
        self.info.max_texture_dimension_2d
    }

    fn bind_texture(&self, view: &wgpu::TextureView) -> wgpu::BindGroup {
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("margins-tex-bg"),
            layout: &self.tex_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
            ],
        })
    }

    fn bind_blur(&self, view: &wgpu::TextureView, params: &wgpu::Buffer) -> wgpu::BindGroup {
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("margins-blur-bg"),
            layout: &self.blur_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: params.as_entire_binding(),
                },
            ],
        })
    }

    fn bind_solid(&self, buf: &wgpu::Buffer) -> wgpu::BindGroup {
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("margins-solid-bg"),
            layout: &self.solid_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: buf.as_entire_binding(),
            }],
        })
    }

    fn bind_image(&self, view: &wgpu::TextureView, uniform: &wgpu::Buffer) -> wgpu::BindGroup {
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("margins-image-bg"),
            layout: &self.image_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: uniform.as_entire_binding(),
                },
            ],
        })
    }

    fn bind_shape(&self, uniform: &wgpu::Buffer) -> wgpu::BindGroup {
        self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("margins-shape-bg"),
            layout: &self.shape_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: uniform.as_entire_binding(),
            }],
        })
    }

    fn image_texture_cached(
        &self,
        source_key: &str,
        bmp: &ImageBitmapData,
        uniform: &wgpu::Buffer,
    ) -> (wgpu::Texture, wgpu::BindGroup) {
        let fp = sample_fingerprint(&bmp.pixels) ^ ((bmp.width as u64) << 32) ^ bmp.height as u64;
        let mut guard = self.image_cache.borrow_mut();
        let valid = guard
            .get(source_key)
            .map(|c| c.w == bmp.width && c.h == bmp.height && c.fp == fp)
            .unwrap_or(false);
        if !valid {
            let tex = create_texture(
                &self.device,
                bmp.width,
                bmp.height,
                wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                "margins-image-src",
            );
            upload_texture(&self.queue, &tex, bmp.width, bmp.height, &bmp.pixels);
            guard.insert(
                source_key.to_string(),
                CachedImageTex {
                    w: bmp.width,
                    h: bmp.height,
                    fp,
                    tex,
                },
            );
        }
        let entry = guard.get(source_key).unwrap();
        // Build a fresh bind group for the per-layer uniform buffer (texture view cached).
        let bg_uniform = self.bind_image(&view_of(&entry.tex), uniform);
        (entry.tex.clone(), bg_uniform)
    }

    fn vertex_buffer(&self, verts: &[f32; 24]) -> wgpu::Buffer {
        use wgpu::util::DeviceExt;
        self.device
            .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("margins-quad-vb"),
                contents: bytemuck::cast_slice(verts),
                usage: wgpu::BufferUsages::VERTEX,
            })
    }

    fn draw_quad<'a>(
        pass: &mut wgpu::RenderPass<'a>,
        pipeline: &'a wgpu::RenderPipeline,
        bind_group: &'a wgpu::BindGroup,
        vb: &'a wgpu::Buffer,
    ) {
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, bind_group, &[]);
        pass.set_vertex_buffer(0, vb.slice(..));
        pass.draw(0..6, 0..1);
    }

    /// Composite a solved scene to RGBA8.
    #[allow(clippy::too_many_arguments)]
    pub fn render(
        &self,
        layout: &SolvedLayout,
        source_size: (u32, u32),
        source: SourceBitmap<'_>,
        target_width: u32,
        target_height: u32,
        cover_bitmap: Option<SourceBitmap<'_>>,
        text_layers: &[RasterizedText],
        image_bitmaps: Option<&HashMap<String, Arc<ImageBitmapData>>>,
        preview: bool,
    ) -> Result<GpuRenderOutput, RenderError> {
        let total_start = std::time::Instant::now();
        let (sw, sh) = source_size;
        if sw == 0 || sh == 0 {
            return Err(RenderError::InvalidSource(0, 0));
        }
        let (tgt_w, tgt_h) = (target_width, target_height);
        if tgt_w == 0 || tgt_h == 0 {
            return Err(RenderError::InvalidTarget(tgt_w, tgt_h));
        }
        let max_dim = self.max_texture_dimension();
        if tgt_w > max_dim || tgt_h > max_dim {
            return Err(RenderError::TargetTooLarge(tgt_w, tgt_h, max_dim));
        }
        let src_expected = source.width as usize * source.height as usize * 4;
        if source.pixels.len() != src_expected || source.width == 0 || source.height == 0 {
            return Err(RenderError::InvalidSource(
                source.pixels.len(),
                src_expected,
            ));
        }
        if let Some(cb) = cover_bitmap {
            let need = cb.width as usize * cb.height as usize * 4;
            if cb.pixels.len() != need {
                return Err(RenderError::InvalidSource(cb.pixels.len(), need));
            }
        }

        let bg_rgba = parse_color(&layout.background).unwrap_or([0, 0, 0, 255]);
        let sx = tgt_w as f64 / layout.canvas.width.max(1) as f64;
        let sy = tgt_h as f64 / layout.canvas.height.max(1) as f64;
        let (tgt_wf, tgt_hf) = (tgt_w as f32, tgt_h as f32);

        // Source texture (full for export, proxy for preview): reuse when unchanged.
        let source_fp = sample_fingerprint(source.pixels);
        let (_source_tex, source_bg) = {
            let mut guard = self.source_cache.borrow_mut();
            let valid = guard
                .as_ref()
                .map(|c| c.w == source.width && c.h == source.height && c.fp == source_fp)
                .unwrap_or(false);
            if !valid {
                let tex = create_texture(
                    &self.device,
                    source.width,
                    source.height,
                    wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                    "margins-source",
                );
                upload_texture(
                    &self.queue,
                    &tex,
                    source.width,
                    source.height,
                    source.pixels,
                );
                let view = view_of(&tex);
                let bg = self.bind_texture(&view);
                *guard = Some(SourceTexCache {
                    w: source.width,
                    h: source.height,
                    fp: source_fp,
                    tex,
                    bg,
                });
            }
            let c = guard.as_ref().unwrap();
            (c.tex.clone(), c.bg.clone())
        };

        let (target_tex, target_view) = {
            let mut guard = self.target_cache.borrow_mut();
            let valid = guard
                .as_ref()
                .map(|(w, h, _, _)| *w == tgt_w && *h == tgt_h)
                .unwrap_or(false);
            if !valid {
                let tex = create_texture(
                    &self.device,
                    tgt_w,
                    tgt_h,
                    wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
                    "margins-target",
                );
                let view = view_of(&tex);
                *guard = Some((tgt_w, tgt_h, tex, view));
            }
            let (_, _, tex, view) = guard.as_ref().unwrap();
            (tex.clone(), view.clone())
        };

        let (proxy_ctx, blur_cache_hit): (Option<ProxyCtx>, bool) = {
            let backdrop = layout.layers.iter().find_map(|l| match l {
                ResolvedLayer::Backdrop {
                    radius,
                    overscan,
                    dim,
                    dim_color,
                    proxy_long_edge,
                    ..
                } => Some((
                    *radius,
                    *overscan,
                    *dim,
                    dim_color.clone(),
                    *proxy_long_edge,
                )),
                _ => None,
            });
            match backdrop {
                None => {
                    self.proxy_pool.borrow_mut().take();
                    (None, false)
                }
                Some((radius, overscan, dim, dim_color, proxy_long_edge)) => {
                    let long = if preview {
                        proxy_long_edge.min(1024)
                    } else {
                        proxy_long_edge
                    }
                    .max(16);
                    let (pw, ph) = if tgt_w >= tgt_h {
                        (
                            long,
                            ((long as f64 * tgt_h as f64 / tgt_w as f64).round() as u32).max(1),
                        )
                    } else {
                        (
                            ((long as f64 * tgt_w as f64 / tgt_h as f64).round() as u32).max(1),
                            long,
                        )
                    };
                    let sigma =
                        (radius * (pw as f64 / layout.canvas.width.max(1) as f64)).max(0.0) as f32;
                    let kradius = (sigma * 3.0).ceil().clamp(1.0, 400.0) as i32;
                    let mut fp_hasher = source_fp;
                    let mut mix64 = |v: u64| {
                        fp_hasher ^= v.wrapping_mul(0x9E3779B97F4A7C15);
                        fp_hasher = fp_hasher.rotate_left(27).wrapping_mul(0x3C6EF372FE95A5A5);
                    };
                    mix64(pw as u64);
                    mix64(ph as u64);
                    mix64(sigma.to_bits() as u64);
                    mix64(overscan.to_bits());
                    mix64(u32::from_be_bytes(bg_rgba) as u64);
                    let want_blur_fp = fp_hasher;

                    let mut pool_guard = self.proxy_pool.borrow_mut();
                    let need_new = pool_guard
                        .as_ref()
                        .map(|p| p.ctx.pw != pw || p.ctx.ph != ph)
                        .unwrap_or(true);
                    if need_new {
                        let tex_a = create_texture(
                            &self.device,
                            pw,
                            ph,
                            wgpu::TextureUsages::TEXTURE_BINDING
                                | wgpu::TextureUsages::RENDER_ATTACHMENT
                                | wgpu::TextureUsages::COPY_DST,
                            "margins-backdrop-a",
                        );
                        let tex_b = create_texture(
                            &self.device,
                            pw,
                            ph,
                            wgpu::TextureUsages::TEXTURE_BINDING
                                | wgpu::TextureUsages::RENDER_ATTACHMENT,
                            "margins-backdrop-b",
                        );
                        let tex_c = create_texture(
                            &self.device,
                            pw,
                            ph,
                            wgpu::TextureUsages::TEXTURE_BINDING
                                | wgpu::TextureUsages::RENDER_ATTACHMENT,
                            "margins-backdrop-c",
                        );
                        let view_a = view_of(&tex_a);
                        let view_b = view_of(&tex_b);
                        let view_c = view_of(&tex_c);
                        let bg_a = self.bind_texture(&view_a);
                        let bg_c = self.bind_texture(&view_c);
                        *pool_guard = Some(ProxyPool {
                            ctx: ProxyCtx {
                                view_a,
                                view_b,
                                view_c,
                                bg_a,
                                bg_c,
                                blur: None,
                                pw,
                                ph,
                                overscan,
                                dim,
                                dim_color: dim_color.clone(),
                                _tex_a: tex_a,
                                _tex_b: tex_b,
                                _tex_c: tex_c,
                            },
                            last_blur_fp: None,
                            sigma_bits: sigma.to_bits(),
                        });
                    }
                    let pool = pool_guard.as_mut().unwrap();
                    pool.ctx.overscan = overscan;
                    pool.ctx.dim = dim;
                    pool.ctx.dim_color = dim_color.clone();

                    if sigma > 0.25 {
                        use wgpu::util::DeviceExt;
                        if pool.ctx.blur.is_none() {
                            let texel = [1.0 / pw as f32, 1.0 / ph as f32];
                            let h_buf =
                                self.device
                                    .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                                        label: Some("margins-blur-h"),
                                        contents: bytemuck::bytes_of(&BlurParams {
                                            dir: [1.0, 0.0],
                                            texel,
                                            sigma,
                                            radius: kradius,
                                            _pad: [0.0, 0.0],
                                        }),
                                        usage: wgpu::BufferUsages::UNIFORM
                                            | wgpu::BufferUsages::COPY_DST,
                                    });
                            let v_buf =
                                self.device
                                    .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                                        label: Some("margins-blur-v"),
                                        contents: bytemuck::bytes_of(&BlurParams {
                                            dir: [0.0, 1.0],
                                            texel,
                                            sigma,
                                            radius: kradius,
                                            _pad: [0.0, 0.0],
                                        }),
                                        usage: wgpu::BufferUsages::UNIFORM
                                            | wgpu::BufferUsages::COPY_DST,
                                    });
                            let h_bg = self.bind_blur(&pool.ctx.view_a, &h_buf);
                            let v_bg = self.bind_blur(&pool.ctx.view_b, &v_buf);
                            pool.ctx.blur = Some((h_bg, h_buf, v_bg, v_buf));
                            pool.sigma_bits = sigma.to_bits();
                        } else if pool.sigma_bits != sigma.to_bits() {
                            let texel = [1.0 / pw as f32, 1.0 / ph as f32];
                            let h = BlurParams {
                                dir: [1.0, 0.0],
                                texel,
                                sigma,
                                radius: kradius,
                                _pad: [0.0, 0.0],
                            };
                            let v = BlurParams {
                                dir: [0.0, 1.0],
                                texel,
                                sigma,
                                radius: kradius,
                                _pad: [0.0, 0.0],
                            };
                            if let Some((_, h_buf, _, v_buf)) = &pool.ctx.blur {
                                self.queue.write_buffer(h_buf, 0, bytemuck::bytes_of(&h));
                                self.queue.write_buffer(v_buf, 0, bytemuck::bytes_of(&v));
                            }
                            pool.sigma_bits = sigma.to_bits();
                        }
                    } else {
                        pool.ctx.blur = None;
                        pool.sigma_bits = 0;
                    }

                    let hit = pool.last_blur_fp == Some(want_blur_fp);
                    if !hit {
                        pool.last_blur_fp = Some(want_blur_fp);
                    }
                    (Some(pool.ctx.clone()), hit)
                }
            }
        };

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("margins-encoder"),
            });

        // Backdrop passes: compose → blur H → blur V (skipped on exact input fingerprint hit).
        if let Some(px) = proxy_ctx.as_ref().filter(|_| !blur_cache_hit) {
            let full_verts = quad_fullscreen();
            let full_vb = self.vertex_buffer(&full_verts);
            let compose_verts = quad_vertices_pixels(
                0.0,
                0.0,
                px.pw as f32,
                px.ph as f32,
                px.pw as f32,
                px.ph as f32,
                [0.0, 0.0, 1.0, 1.0],
            );
            let cover = margin_domain::cover_transform(
                sw as f64,
                sh as f64,
                px.pw as f64,
                px.ph as f64,
                &Composition {
                    zoom: px.overscan.clamp(1.0, 2.0),
                    center_x: 0.5,
                    center_y: 0.5,
                    ..Default::default()
                },
            );
            let compose_verts = {
                let u0 = (cover.src_x / sw as f64) as f32;
                let v0 = (cover.src_y / sh as f64) as f32;
                let u1 = ((cover.src_x + cover.src_w) / sw as f64) as f32;
                let v1 = ((cover.src_y + cover.src_h) / sh as f64) as f32;
                let mut verts = compose_verts;
                for i in 0..6 {
                    verts[i * 4 + 2] = [u0, u1, u1, u0, u1, u0][i];
                    verts[i * 4 + 3] = [v0, v0, v1, v0, v1, v1][i];
                }
                // Recompute NDC rectangle cleanly (UV above uses the same vertex layout).
                quad_vertices_pixels(
                    0.0,
                    0.0,
                    px.pw as f32,
                    px.ph as f32,
                    px.pw as f32,
                    px.ph as f32,
                    [u0, v0, u1, v1],
                )
            };
            let compose_vb = self.vertex_buffer(&compose_verts);
            {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("margins-backdrop-compose"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &px.view_a,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(clear_color(bg_rgba)),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                });
                Self::draw_quad(&mut pass, &self.tex_pipeline, &source_bg, &compose_vb);
            }
            if let Some((h_bg, _h_buf, v_bg, _v_buf)) = &px.blur {
                {
                    let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                        label: Some("margins-blur-h"),
                        color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                            view: &px.view_b,
                            resolve_target: None,
                            ops: wgpu::Operations {
                                load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                                store: wgpu::StoreOp::Store,
                            },
                        })],
                        depth_stencil_attachment: None,
                        timestamp_writes: None,
                        occlusion_query_set: None,
                    });
                    Self::draw_quad(&mut pass, &self.blur_pipeline, h_bg, &full_vb);
                }
                {
                    let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                        label: Some("margins-blur-v"),
                        color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                            view: &px.view_c,
                            resolve_target: None,
                            ops: wgpu::Operations {
                                load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                                store: wgpu::StoreOp::Store,
                            },
                        })],
                        depth_stencil_attachment: None,
                        timestamp_writes: None,
                        occlusion_query_set: None,
                    });
                    Self::draw_quad(&mut pass, &self.blur_pipeline, v_bg, &full_vb);
                }
            }
        }

        // Cover slot bitmap (export quality path).
        let mut cover_upload: Option<(wgpu::Texture, wgpu::BindGroup)> = None;
        if let Some(cb) = cover_bitmap {
            let tex = create_texture(
                &self.device,
                cb.width,
                cb.height,
                wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                "margins-cover-slot",
            );
            upload_texture(&self.queue, &tex, cb.width, cb.height, cb.pixels);
            let view = view_of(&tex);
            let bg = self.bind_texture(&view);
            cover_upload = Some((tex, bg));
        }

        // Text bitmaps.
        let mut text_resources: Vec<(wgpu::Texture, wgpu::BindGroup)> = Vec::new();
        for t in text_layers {
            let tex = create_texture(
                &self.device,
                t.width,
                t.height,
                wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                "margins-text",
            );
            upload_texture(&self.queue, &tex, t.width, t.height, &t.bitmap);
            let view = view_of(&tex);
            let bg = self.bind_texture(&view);
            text_resources.push((tex, bg));
        }

        // Dim overlay uniform.
        let mut dim_binding: Option<(wgpu::Buffer, wgpu::BindGroup)> = None;
        if let Some(px) = &proxy_ctx {
            if px.dim > 0.001 {
                use wgpu::util::DeviceExt;
                let c = parse_color(&px.dim_color).unwrap_or([0, 0, 0, 255]);
                let data: [f32; 4] = [
                    c[0] as f32 / 255.0,
                    c[1] as f32 / 255.0,
                    c[2] as f32 / 255.0,
                    px.dim as f32,
                ];
                let buf = self
                    .device
                    .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                        label: Some("margins-dim"),
                        contents: bytemuck::cast_slice(&data),
                        usage: wgpu::BufferUsages::UNIFORM,
                    });
                let bg = self.bind_solid(&buf);
                dim_binding = Some((buf, bg));
            }
        }

        // Main target pass.
        let target_full_vb = self.vertex_buffer(&quad_vertices_pixels(
            0.0,
            0.0,
            tgt_wf,
            tgt_hf,
            tgt_wf,
            tgt_hf,
            [0.0, 0.0, 1.0, 1.0],
        ));
        // Pre-build per-layer draw resources aligned to layout.layers indices (z-order = array order).
        enum PipelineKind {
            Tex,
            Image,
            PhotoSdf,
            ShapeSdf,
        }
        struct LayerDraw {
            kind: PipelineKind,
            vb: wgpu::Buffer,
            bg: wgpu::BindGroup,
        }

        fn contain_frame(frame: RectF, img_ratio: f64) -> (f32, f32, f32, f32, [f32; 4]) {
            let target_ratio = (frame.w / frame.h.max(1e-9)) as f64;
            let r = if img_ratio.is_finite() && img_ratio > 0.0 {
                img_ratio
            } else {
                1.0
            };
            if target_ratio > r {
                let w = (frame.h * r) as f32;
                (
                    (frame.x + (frame.w - w as f64) * 0.5) as f32,
                    frame.y as f32,
                    w,
                    frame.h as f32,
                    [0.0, 0.0, 1.0, 1.0],
                )
            } else {
                let h = (frame.w / r) as f32;
                (
                    frame.x as f32,
                    (frame.y + (frame.h - h as f64) * 0.5) as f32,
                    frame.w as f32,
                    h,
                    [0.0, 0.0, 1.0, 1.0],
                )
            }
        }

        let mut keep_textures: Vec<wgpu::Texture> = Vec::new();
        let text_index_by_id: HashMap<&str, usize> = text_layers
            .iter()
            .enumerate()
            .map(|(i, t)| (t.id.as_str(), i))
            .collect();
        let text_vbs: Vec<wgpu::Buffer> = text_layers
            .iter()
            .map(|t| {
                self.vertex_buffer(&quad_vertices_pixels(
                    t.origin_x as f32,
                    t.origin_y as f32,
                    t.width as f32,
                    t.height as f32,
                    tgt_wf,
                    tgt_hf,
                    [0.0, 0.0, 1.0, 1.0],
                ))
            })
            .collect();
        use wgpu::util::DeviceExt;
        let mut layer_draws: Vec<Option<LayerDraw>> = Vec::with_capacity(layout.layers.len());
        for layer in &layout.layers {
            match layer {
                ResolvedLayer::Backdrop { .. } => layer_draws.push(None),
                ResolvedLayer::Photo {
                    frame,
                    cover,
                    corner_radius,
                    stroke_width,
                    stroke_color,
                    ..
                } => {
                    let x = (frame.x * sx) as f32;
                    let y = (frame.y * sy) as f32;
                    let w = (frame.w * sx) as f32;
                    let h = (frame.h * sy) as f32;
                    let verts = if cover_bitmap.is_none() {
                        if let Some(cov) = cover {
                            if let Some(quad) = cov.quad_src {
                                let uv_corners = quad.map(|p| {
                                    [
                                        ((p[0] / sw as f64).clamp(0.0, 1.0)) as f32,
                                        ((p[1] / sh as f64).clamp(0.0, 1.0)) as f32,
                                    ]
                                });
                                quad_vertices_uv_corners(x, y, w, h, tgt_wf, tgt_hf, uv_corners)
                            } else {
                                let uv = [
                                    (cov.src_x / sw as f64) as f32,
                                    (cov.src_y / sh as f64) as f32,
                                    ((cov.src_x + cov.src_w) / sw as f64) as f32,
                                    ((cov.src_y + cov.src_h) / sh as f64) as f32,
                                ];
                                quad_vertices_pixels(x, y, w, h, tgt_wf, tgt_hf, uv)
                            }
                        } else {
                            quad_vertices_pixels(x, y, w, h, tgt_wf, tgt_hf, [0.0, 0.0, 1.0, 1.0])
                        }
                    } else {
                        quad_vertices_pixels(x, y, w, h, tgt_wf, tgt_hf, [0.0, 0.0, 1.0, 1.0])
                    };
                    let vb = self.vertex_buffer(&verts);
                    let cr_px = (corner_radius * sx.min(sy)) as f32;
                    let sw_px = (stroke_width * sx.min(sy)) as f32;
                    if cr_px > 0.05 || sw_px > 0.05 {
                        let stroke_rgba = stroke_color
                            .as_deref()
                            .and_then(|c| parse_color(c).ok())
                            .unwrap_or([0, 0, 0, 0]);
                        let params = [
                            1.0f32,
                            1.0,
                            1.0,
                            1.0,
                            stroke_rgba[0] as f32 / 255.0,
                            stroke_rgba[1] as f32 / 255.0,
                            stroke_rgba[2] as f32 / 255.0,
                            stroke_rgba[3] as f32 / 255.0,
                            w,
                            h,
                            cr_px,
                            if stroke_color.is_some() { sw_px } else { 0.0 },
                            x,
                            y,
                            0.0,
                            0.0,
                        ];
                        let ub =
                            self.device
                                .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                                    label: Some("margins-photo-sdf-u"),
                                    contents: bytemuck::cast_slice(&params),
                                    usage: wgpu::BufferUsages::UNIFORM,
                                });
                        let bg = if let Some((tex, _)) = &cover_upload {
                            self.bind_image(&view_of(tex), &ub)
                        } else {
                            let view = self
                                .source_cache
                                .borrow()
                                .as_ref()
                                .unwrap()
                                .tex
                                .create_view(&wgpu::TextureViewDescriptor::default());
                            self.bind_image(&view, &ub)
                        };
                        layer_draws.push(Some(LayerDraw {
                            kind: PipelineKind::PhotoSdf,
                            vb,
                            bg,
                        }));
                    } else {
                        let bg = if let Some((_tex, bg)) = &cover_upload {
                            bg.clone()
                        } else {
                            source_bg.clone()
                        };
                        layer_draws.push(Some(LayerDraw {
                            kind: PipelineKind::Tex,
                            vb,
                            bg,
                        }));
                    }
                }
                ResolvedLayer::Image {
                    frame,
                    source,
                    fit,
                    opacity,
                    tint,
                    corner_radius,
                    ..
                } => {
                    let bmp = image_bitmaps.and_then(|m| m.get(source)).cloned();
                    if let Some(bmp) = bmp {
                        let frame_px = RectF {
                            x: frame.x * sx,
                            y: frame.y * sy,
                            w: frame.w * sx,
                            h: frame.h * sy,
                        };
                        let ratio = bmp.width as f64 / bmp.height.max(1) as f64;
                        let (dx, dy, dw, dh, uv) = if fit == "cover" {
                            let fr = frame_px.w as f64 / frame_px.h.max(1e-9) as f64;
                            let (u0, v0, u1, v1) = if ratio > fr {
                                let vis = fr / ratio;
                                (
                                    ((1.0 - vis) * 0.5) as f32,
                                    0.0,
                                    ((1.0 + vis) * 0.5) as f32,
                                    1.0,
                                )
                            } else {
                                let vis = ratio / fr;
                                (
                                    0.0,
                                    ((1.0 - vis) * 0.5) as f32,
                                    1.0,
                                    ((1.0 + vis) * 0.5) as f32,
                                )
                            };
                            (
                                frame_px.x as f32,
                                frame_px.y as f32,
                                frame_px.w as f32,
                                frame_px.h as f32,
                                [u0, v0, u1, v1],
                            )
                        } else {
                            contain_frame(frame_px, ratio)
                        };
                        let tint_rgba = tint.as_deref().and_then(|t| parse_color(t).ok());
                        let tint_flag = if tint_rgba.is_some() { 1.0 } else { 0.0 };
                        let tc = tint_rgba.unwrap_or([255, 255, 255, 255]);
                        let cr_px = (*corner_radius as f64 * sx.min(sy)) as f32;
                        let params = [
                            tc[0] as f32 / 255.0,
                            tc[1] as f32 / 255.0,
                            tc[2] as f32 / 255.0,
                            *opacity as f32,
                            tint_flag,
                            cr_px,
                            dw,
                            dh,
                        ];
                        let ub =
                            self.device
                                .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                                    label: Some("margins-image-u"),
                                    contents: bytemuck::cast_slice(&params),
                                    usage: wgpu::BufferUsages::UNIFORM,
                                });
                        let (tex, bg) = self.image_texture_cached(source, &bmp, &ub);
                        keep_textures.push(tex);
                        layer_draws.push(Some(LayerDraw {
                            kind: PipelineKind::Image,
                            vb: self.vertex_buffer(&quad_vertices_pixels(
                                dx, dy, dw, dh, tgt_wf, tgt_hf, uv,
                            )),
                            bg,
                        }));
                    } else {
                        layer_draws.push(None);
                    }
                }
                ResolvedLayer::Shape {
                    frame,
                    color,
                    opacity,
                    corner_radius,
                    ..
                } => {
                    let c = parse_color(color).unwrap_or([0, 0, 0, 255]);
                    let w = (frame.w * sx) as f32;
                    let h = (frame.h * sy) as f32;
                    let x = (frame.x * sx) as f32;
                    let y = (frame.y * sy) as f32;
                    let cr_px = (corner_radius * sx.min(sy)) as f32;
                    let params = [
                        c[0] as f32 / 255.0,
                        c[1] as f32 / 255.0,
                        c[2] as f32 / 255.0,
                        (c[3] as f32 / 255.0) * *opacity as f32,
                        0.0,
                        0.0,
                        0.0,
                        0.0,
                        w,
                        h,
                        cr_px,
                        0.0,
                        x,
                        y,
                        1.0,
                        1.0,
                    ];
                    let ub = self
                        .device
                        .create_buffer_init(&wgpu::util::BufferInitDescriptor {
                            label: Some("margins-shape-u"),
                            contents: bytemuck::cast_slice(&params),
                            usage: wgpu::BufferUsages::UNIFORM,
                        });
                    let bg = self.bind_shape(&ub);
                    layer_draws.push(Some(LayerDraw {
                        kind: PipelineKind::ShapeSdf,
                        vb: self.vertex_buffer(&quad_vertices_pixels(
                            x,
                            y,
                            w,
                            h,
                            tgt_wf,
                            tgt_hf,
                            [0.0, 0.0, 1.0, 1.0],
                        )),
                        bg,
                    }));
                }
                ResolvedLayer::Text { id, .. } => {
                    if let Some(&idx) = text_index_by_id.get(id.as_str()) {
                        layer_draws.push(Some(LayerDraw {
                            kind: PipelineKind::Tex,
                            vb: self.vertex_buffer(&quad_vertices_pixels(
                                text_layers[idx].origin_x as f32,
                                text_layers[idx].origin_y as f32,
                                text_layers[idx].width as f32,
                                text_layers[idx].height as f32,
                                tgt_wf,
                                tgt_hf,
                                [0.0, 0.0, 1.0, 1.0],
                            )),
                            bg: text_resources[idx].1.clone(),
                        }));
                    } else {
                        layer_draws.push(None);
                    }
                }
            }
        }

        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("margins-target-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &target_view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(clear_color(bg_rgba)),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });

            if let Some(px) = &proxy_ctx {
                let bg = if px.blur.is_some() {
                    &px.bg_c
                } else {
                    &px.bg_a
                };
                Self::draw_quad(&mut pass, &self.tex_pipeline, bg, &target_full_vb);
            }
            if let Some((_buf, bg)) = &dim_binding {
                Self::draw_quad(&mut pass, &self.solid_pipeline, bg, &target_full_vb);
            }
            for item in layer_draws.iter().flatten() {
                let pipeline = match item.kind {
                    PipelineKind::Tex => &self.tex_pipeline,
                    PipelineKind::Image => &self.image_pipeline,
                    PipelineKind::PhotoSdf => &self.photo_sdf_pipeline,
                    PipelineKind::ShapeSdf => &self.shape_sdf_pipeline,
                };
                Self::draw_quad(&mut pass, pipeline, &item.bg, &item.vb);
            }
        }
        drop((text_vbs, keep_textures));

        // Readback.
        let unpadded = tgt_w as usize * 4;
        let padded = align_up(unpadded, 256);
        let buffer_size = (padded as u64) * tgt_h as u64;
        let readback = {
            let mut guard = self.readback_cache.borrow_mut();
            let valid = guard
                .as_ref()
                .map(|(sz, _)| *sz == buffer_size)
                .unwrap_or(false);
            if !valid {
                let buf = self.device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("margins-readback"),
                    size: buffer_size,
                    usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                    mapped_at_creation: false,
                });
                *guard = Some((buffer_size, buf));
            }
            guard.as_ref().unwrap().1.clone()
        };
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &target_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &readback,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(padded as u32),
                    rows_per_image: Some(tgt_h),
                },
            },
            wgpu::Extent3d {
                width: tgt_w,
                height: tgt_h,
                depth_or_array_layers: 1,
            },
        );
        self.queue.submit(Some(encoder.finish()));

        let slice = readback.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.device.poll(wgpu::Maintain::Wait);
        rx.recv()
            .map_err(|e| RenderError::Readback(e.to_string()))?
            .map_err(|e| RenderError::Readback(e.to_string()))?;

        let mut rgba = Vec::with_capacity(tgt_w as usize * tgt_h as usize * 4);
        {
            let data = slice.get_mapped_range();
            for row in 0..tgt_h as usize {
                let start = row * padded;
                rgba.extend_from_slice(&data[start..start + unpadded]);
            }
        }
        readback.unmap();

        let backdrop_proxy = proxy_ctx.as_ref().map(|p| (p.pw, p.ph));
        let total_gpu_ms = total_start.elapsed().as_secs_f64() * 1000.0;
        Ok(GpuRenderOutput {
            rgba,
            width: tgt_w,
            height: tgt_h,
            timings: RenderTimings {
                backdrop_ms: 0.0,
                total_gpu_ms,
            },
            backdrop_proxy,
        })
    }
}
