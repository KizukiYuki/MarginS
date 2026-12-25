// Types mirror the Rust IPC structs (serde camelCase). Keep in sync with
// crates/margin-domain, crates/margin-media, crates/margin-render and
// apps/desktop/src-tauri.

export type ExprValue = string | number;

export interface FontSpec {
  postscript: string;
  family: string;
  style: string;
  fallback: string[];
}

export type FontRequest = FontSpec;

export interface AutoFitSpec {
  enabled: boolean;
  minScale: number;
  maxLines: number;
}

export interface RectExpr {
  x: ExprValue;
  y: ExprValue;
  w: ExprValue;
  h: ExprValue;
}

export interface OffsetExpr {
  x: ExprValue;
  y: ExprValue;
}

export interface PhotoLayerSpec {
  id: string;
  type: "photo";
  frame: RectExpr;
  fit: "natural" | "cover";
}

export interface BackdropLayerSpec {
  id: string;
  type: "blurred-backdrop";
  source: string;
  blurRadius: ExprValue;
  overscan: number;
  dim?: ExprValue;
  dimColor: string;
}

export interface TextLayerSpec {
  id: string;
  type: "text";
  text: string;
  font: FontSpec;
  size: ExprValue;
  color: string;
  opacity: number;
  align: "left" | "center" | "right";
  valign: "top" | "middle" | "bottom";
  box: RectExpr;
  offset: OffsetExpr;
  autoFit: AutoFitSpec;
  letterSpacing?: ExprValue;
}

export type LayerSpec = PhotoLayerSpec | BackdropLayerSpec | TextLayerSpec;

export interface ParamSpec {
  label: string;
  group?: string;
  type: "ratio" | "number";
  of?: string;
  default: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  description?: string;
  advanced: boolean;
}

export interface MissingPolicy {
  preview: string;
  export: string;
  warn: boolean;
}

export interface Template {
  schema: string;
  id: string;
  name: string;
  description?: string;
  category?: string;
  version?: string;
  canvas: { background: string; width: ExprValue; height: ExprValue };
  params: Record<string, ParamSpec>;
  vars: Record<string, ExprValue>;
  missingPolicy: MissingPolicy;
  layers: LayerSpec[];
}

// ---------------------------------------------------------------------------
// Photos & metadata
// ---------------------------------------------------------------------------

export interface PhotoMetadata {
  make?: string | null;
  model?: string | null;
  lens?: string | null;
  lensOverride?: string | null;
  focalLength?: number | null;
  fNumber?: number | null;
  exposureTime?: number | null;
  iso?: number | null;
  dateTimeOriginal?: string | null;
  cameraOverride?: string | null;
  copyright?: string | null;
  hasExif: boolean;
}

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

export interface Composition {
  zoom: number;
  centerX: number;
  centerY: number;
  angle?: number;
  cropRatio?: number | null;
}

export interface TextOverrides {
  visible: boolean;
  content?: string;
  font?: FontRequest;
  color?: string;
  opacity?: number;
  autoFit?: boolean;
  letterSpacing?: number;
}

export interface SourceSize {
  width: number;
  height: number;
}

export interface SceneRequest {
  template: Template;
  params: Record<string, number>;
  text: TextOverrides;
  author: string;
  metadata: PhotoMetadata;
  source: SourceSize;
  composition: Composition;
  preview: boolean;
  maxDimension?: number;
}

export interface RectF {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CoverTransform {
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
  quadSrc?: Array<[number, number]> | null;
}

export interface ResolvedText {
  text: string;
  missing: string[];
  unknown: string[];
  usedPlaceholder: boolean;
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

export interface LayoutWarning {
  code: string;
  message: string;
}

export interface BackdropResolved {
  kind: "backdrop";
  id: string;
  radius: number;
  overscan: number;
  dim: number;
  dimColor: string;
  proxyLongEdge: number;
}

export interface PhotoResolved {
  kind: "photo";
  id: string;
  frame: RectF;
  fit: "natural" | "cover";
  cover?: CoverTransform;
}

export interface TextResolved {
  kind: "text";
  id: string;
  rawText: string;
  resolved: ResolvedText;
  size: number;
  color: string;
  opacity: number;
  font: FontRequest;
  bounds: RectF;
  offsetX: number;
  offsetY: number;
  align: string;
  valign: string;
  autoFit: AutoFitSpec;
  letterSpacing: number;
}

export type ResolvedLayer = BackdropResolved | PhotoResolved | TextResolved;

export interface SolvedLayout {
  canvas: SourceSize;
  naturalCanvas: SourceSize;
  scale: number;
  background: string;
  layers: ResolvedLayer[];
  params: ResolvedParam[];
  warnings: LayoutWarning[];
  maxDimensionApplied: boolean;
  requestedFont: FontRequest;
  missingPolicy: MissingPolicy;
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
export type ExportScope = "all" | "filtered" | "active";
export type PhotoFilter = "all" | "landscape" | "portrait" | "noExif" | "custom";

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
}
