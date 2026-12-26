//! Native rendering core: system fonts, Parley layout, Swash glyphs, wgpu
//! compositing and export encoders.

pub mod encode;
pub mod fonts;
pub mod gpu;
pub mod logos;
pub mod renderer;
pub mod text;

pub use encode::{encode_export, encode_preview_jpeg, ExportFormat};
pub use fonts::{enumerate_system_fonts, FontCatalog, SystemFont};
pub use gpu::{GpuInfo, GpuRenderer, RenderError, RenderTimings, SourceBitmap};
pub use renderer::{
    fit_preview_size, render_scene_export, render_scene_preview_jpeg, RenderInput,
    SceneRenderOutput, SceneRenderer, TextRenderInfo,
};
pub use text::{RasterizedText, TextDiagnostics, TextEngine};
