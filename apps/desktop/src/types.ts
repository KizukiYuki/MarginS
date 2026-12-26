// Types mirror the Rust IPC structs (serde camelCase). Keep in sync with
// crates/margin-domain, crates/margin-media, crates/margin-render and
// apps/desktop/src-tauri.

// ---------------------------------------------------------------------------
// Photos & metadata
// ---------------------------------------------------------------------------

export interface PhotoInfo {
  path: string;
  fileName: string;
  width: number;
  height: number;
  metadata: PhotoMetadata;
  format: "jpeg" | "png" | "webp" | "tiff" | "heic";
  fileSize: number;
  modifiedMs: number;
  iccConverted: boolean;
  hasAlpha: boolean;
  warnings: string[];
  thumbnailPath?: string | null;
  sourceBitDepth?: number | null;
}

export interface ImportSkipped {
  path: string;
  reason: string;
}

export interface ImportOutcome {
  imported: PhotoInfo[];
  skipped: ImportSkipped[];
}

// ---------------------------------------------------------------------------
// Scene / layout
// ---------------------------------------------------------------------------

export interface CustomLogoInfo {
  width: number;
  height: number;
  aspect: number;
}

export interface ResolvedParam {
  key: string;
  label: string;
  group?: string;
  type: "ratio" | "number";
  of?: string;
  value: number;
  default: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  description?: string;
  advanced: boolean;
  pixelValue?: number;
  pixelLabel?: string;
}

export interface TextDiagnostics {
  requestedFamily: string;
  requestedPostscript: string;
  primaryFound: boolean;
  usedFamilies: string[];
  fallbackUsed: boolean;
  missingGlyphs: number;
  overflow: boolean;
  renderedFontSize: number;
  lines: number;
}

export interface TextRenderInfo {
  id: string;
  textRect: RectF;
  diagnostics: TextDiagnostics;
}

export interface PreviewTimings {
  totalMs: number;
  gpuMs: number;
  textMs: number;
  encodeMs: number;
  backdropMs: number;
}

export interface PreviewHeader {
  revision: number;
  frameId: number;
  width: number;
  height: number;
  canvasWidth: number;
  canvasHeight: number;
  layout: SolvedLayout;
  texts: TextRenderInfo[];
  timings: PreviewTimings;
  backdropProxy?: [number, number];
}

export interface PreviewRequest {
  revision: number;
  photoPath: string;
  templateKey?: string;
  scene: Omit<SceneRequest, "template"> & { template?: Template };
  maxWidth: number;
  maxHeight: number;
  neighborPaths?: string[];
}

// ---------------------------------------------------------------------------
// Fonts & app info
// ---------------------------------------------------------------------------

export interface SystemFont {
  id: string;
  family: string;
  postscript: string;
  style: string;
  weight: number;
  italic: boolean;
  localizedFamily?: string;
  path: string;
  index: number;
}

export interface FontListResponse {
  fonts: SystemFont[];
  inkFree: boolean;
  count: number;
  generation: number;
}

export interface GpuInfo {
  name: string;
  backend: string;
  deviceType: string;
  driver: string;
  isSoftware: boolean;
  maxTextureDimension2d: number;
}

export interface AppInfo {
  version: string;
  gpu: GpuInfo;
  inkFree: boolean;
  fontsCount: number;
  defaultExportDir: string;
  dataDir: string;
  templatesDir: string;
  defaultAuthor: string;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export interface TemplateEntry {
  template: Template;
  builtin: boolean;
  hasPreview: boolean;
}

export interface TemplateImportResult {
  path: string;
  ok: boolean;
  template?: Template;
  error?: string;
}

export interface SaveTemplateRequest {
  template: Template;
  previewPng?: number[] | null;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface ExportItem {
  path: string;
  scene: Omit<SceneRequest, "template"> & { template?: Template };
}

export type ExportNamingMode = "template" | "original" | "custom";
export type ExportSizeMode = "original" | "preset" | "custom" | "targetSize";
export type ExportPresetId = "xiaohongshu" | "xiaohongshu34" | "moments2048" | "moments3000" | "instagram";
export type ExportScope = "all" | "filtered" | "active" | "selected";
export type PhotoFilter = "all" | "landscape" | "portrait" | "noExif" | "custom" | "flagged";
export type ExportDirStrategy = "fixed" | "photoSubdir";

export interface PhotoOverrideEntry {
  text?: Record<string, TextLayerOverride>;
  cameraAlias?: string;
}

export interface PresetExportConfig {
  format: "jpeg" | "png" | "webp";
  quality: number;
  sizeMode: ExportSizeMode;
  presetId: ExportPresetId;
  customMaxDimension: number;
  targetSizeMb: number;
  namingMode: ExportNamingMode;
  namingTemplate: string;
  preserveCamera: boolean;
  preserveCopyright: boolean;
  dirStrategy: ExportDirStrategy;
  subdirName: string;
  fixedDir?: string;
}

export interface RecipePreset {
  id: string;
  name: string;
  builtin?: boolean;
  template: Template;
  params: Record<string, number>;
  barsUnlinked?: boolean;
  text: SavedTextStyle;
  author?: string;
  export: PresetExportConfig;
  logoStyle?: Partial<LogoStyleSettings>;
}

export interface ExportRequest {
  items: ExportItem[];
  template?: Template;
  dir: string;
  format: "jpeg" | "png" | "webp";
  templateName: string;
  preserveCamera?: boolean;
  preserveCopyright?: boolean;
  maxDimension?: number | null;
  maxWidth?: number | null;
  targetBytes?: number | null;
  jpegQuality?: number;
  namingMode?: ExportNamingMode;
  namingTemplate?: string;
  dirStrategy?: ExportDirStrategy;
  subdirName?: string;
}

export interface ExportItemResult {
  index: number;
  sourceName: string;
  sourcePath: string;
  success: boolean;
  skipped: boolean;
  outputPath?: string | null;
  width?: number | null;
  height?: number | null;
  naturalWidth?: number | null;
  naturalHeight?: number | null;
  scaled: boolean;
  error?: string | null;
  elapsedMs: number;
}

export interface ExportSummary {
  jobId: string;
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  cancelled: boolean;
  dir: string;
  format: string;
  totalElapsedMs: number;
  items: ExportItemResult[];
}

export interface ExportProgress {
  jobId: string;
  current: number;
  total: number;
  currentName: string;
  phase: "start" | "rendering" | "done" | "failed" | "skipped" | "complete";
  successCount: number;
  failedCount: number;
  skippedCount: number;
  outputPath?: string | null;
  message?: string | null;
  estimatedRemainingMs?: number | null;
}

// ---------------------------------------------------------------------------
// UI toasts / dialogs
// ---------------------------------------------------------------------------

export type ToastTone = "info" | "success" | "warning" | "error";

export interface ToastAction {
  label: string;
  kind: "openFolder" | "revealFile" | "openExport" | "openGallery" | "openTextTab" | "retryImport";
  target?: string;
}

export interface AppearanceSettings {
  themeMode: ThemeMode;
  uiScale: number;
  uiFontScale: UiFontScale;
  reduceMotion: boolean;
}

export interface Toast {
  id: string;
  tone: ToastTone;
  title: string;
  message?: string;
  action?: ToastAction;
  duration?: number;
}

// ---------------------------------------------------------------------------
// Frontend-only persisted settings / session
// ---------------------------------------------------------------------------

export type ThemeMode = "system" | "light" | "dark";
export type UiFontScale = "small" | "standard" | "large" | "xlarge";

export interface PersistedSettings {
  version: number;
  author: string;
  lastTemplateId: string;
  recentFontIds: string[];
  favoriteFontIds: string[];
  exportDir: string;
  exportFormat: "jpeg" | "png" | "webp";
  exportSizeMode: ExportSizeMode;
  exportPresetId: ExportPresetId;
  customMaxDimension: number;
  targetSizeMb: number;
  jpegQuality: number;
  namingMode: ExportNamingMode;
  namingTemplate: string;
  preserveCamera: boolean;
  preserveCopyright: boolean;
  cameraAliases: Record<string, string>;
  lensAliases: Record<string, string>;
  confirmOnClose: boolean;
  restorePhotosOnLaunch: boolean;
  themeMode: ThemeMode;
  uiScale: number;
  uiFontScale: UiFontScale;
  reduceMotion: boolean;
  onboardingVersion: number;
  onboardingDismissed: boolean;
  shortcuts: Record<string, string | null>;
  brandLogoEnabled: boolean;
  brandLogoPosition: string;
  brandLogoSize: number;
  brandLogoOpacity: number;
  brandLogoTint: string;
  customLogoEnabled: boolean;
  customLogoPosition: string;
  customLogoSize: number;
  customLogoOpacity: number;
  customLogoTint: string;
  exportDirStrategy: ExportDirStrategy;
  exportSubdirName: string;
}

export interface GalleryOriginRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SavedTextStyle {
  content: string;
  visible: boolean;
  font: FontRequest;
  fontCustomized: boolean;
  color: string;
  colorCustomized: boolean;
  opacity: number;
  autoFit: boolean;
  letterSpacingEm: number;
}

export interface SessionFile {
  version: number;
  photoPaths: string[];
  activePath: string | null;
  templateId: string;
  params: Record<string, number>;
  barsUnlinked: boolean;
  text: SavedTextStyle;
  author: string;
  compositions: Record<string, Composition>;
  photoOverrides?: Record<string, PhotoOverrideEntry>;
  flaggedPaths?: string[];
}

export interface LogoStyleSettings {
  brandLogoEnabled: boolean;
  brandLogoPosition: string;
  brandLogoSize: number;
  brandLogoOpacity: number;
  brandLogoTint: string;
  customLogoEnabled: boolean;
  customLogoPosition: string;
  customLogoSize: number;
  customLogoOpacity: number;
  customLogoTint: string;
}

// ---------------------------------------------------------------------------
// Rust-generated contract types (C2: generated by `ts-rs` via `cargo test -p margin-domain --test export_bindings`)
// ---------------------------------------------------------------------------
import type {
  Composition as GeneratedComposition,
  SceneRequest as GeneratedSceneRequest,
  LayerSpec as GeneratedLayerSpec,
  ResolvedLayer as GeneratedResolvedLayer,
  SolvedLayout,
  LayerSpec,
  ResolvedLayer,
  Template,
  PhotoMetadata,
  FontSpec,
  FontRequest,
  ExprValue,
  TextOverrides,
  MissingPolicy,
  ParamSpec,
  AutoFitSpec,
  RectExpr,
  RectF,
  TextLayerOverride,
} from "./types/generated";

export type {
  ExprValue,
  CanvasSpec,
  ParamSpec,
  MissingPolicy,
  RectExpr,
  OffsetExpr,
  FontSpec,
  AutoFitSpec,
  FontRequest,
  TextOverrides,
  TextLayerOverride,
  BrandLogoRequest,
  CustomLogoRequest,
  CoverTransform,
  SourceSize,
  RectF,
  LayoutWarning,
  PhotoMetadata,
  ResolvedText,
  SolvedLayout,
  Template,
  LayerSpec,
  ResolvedLayer,
} from "./types/generated";

export type Composition = Omit<GeneratedComposition, "angle"> & { angle?: number };
export type SceneRequest = Omit<GeneratedSceneRequest, "textLayers" | "composition"> & { textLayers?: Record<string, TextLayerOverride>; composition: Composition };
export type PhotoLayerSpec = Extract<GeneratedLayerSpec, { type: "photo" }>;
export type BackdropLayerSpec = Extract<GeneratedLayerSpec, { type: "blurred-backdrop" }>;
export type TextLayerSpec = Extract<GeneratedLayerSpec, { type: "text" }>;
export type ImageLayerSpec = Extract<GeneratedLayerSpec, { type: "image" }>;
export type ShapeLayerSpec = Extract<GeneratedLayerSpec, { type: "shape" }>;
export type BackdropResolved = Extract<GeneratedResolvedLayer, { kind: "backdrop" }>;
export type PhotoResolved = Extract<GeneratedResolvedLayer, { kind: "photo" }>;
export type TextResolved = Extract<GeneratedResolvedLayer, { kind: "text" }>;
export type ImageResolved = Extract<GeneratedResolvedLayer, { kind: "image" }>;
export type ShapeResolved = Extract<GeneratedResolvedLayer, { kind: "shape" }>;
