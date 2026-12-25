import { create } from "zustand";
import { clampUiScale, normalizeUiFontScale } from "../lib/appearance";
import { bridge, describeError } from "../lib/bridge";
import { persistSessionNow, persistSettingsNow } from "../lib/persistence";
import { nextZoomView } from "../lib/zoom";
import { isDefaultCropComposition, normalizeCropComposition } from "../lib/cropGeometry";
import { resetPreviewScheduler, schedulePreview } from "../lib/previewScheduler";
import {
  cameraKey,
  clampParam,
  cloneTemplate,
  defaultParams,
  estimateCaptionPx,
  makeCustomTemplate,
  normalizeParams,
  templateTextStyle,
} from "../lib/templates";
import type {
  AppInfo,
  Composition,
  ExportItem,
  ExportNamingMode,
  ExportPresetId,
  ExportProgress,
  ExportRequest,
  ExportScope,
  ExportSizeMode,
  ExportSummary,
  FontRequest,
  FontSpec,
  PhotoInfo,
  PhotoMetadata,
  PreviewHeader,
  SceneRequest,
  SessionFile,
  SolvedLayout,
  SystemFont,
  Template,
  TemplateEntry,
  TextLayerSpec,
  TextResolved,
  Toast,
  ToastAction,
  PersistedSettings,
  PhotoFilter,
  ThemeMode,
  UiFontScale,
  GalleryOriginRect,
} from "../types";

export type PanelTab = "border" | "text" | "photo";

export interface CanvasView {
  fit: boolean;
  /** CSS pixels per logical canvas pixel when not in fit mode. */
  zoom: number;
  panX: number;
  panY: number;
}

const HISTORY_FIELD_KEYS = [
  "templateId",
  "template",
  "params",
  "barsUnlinked",
  "textContent",
  "textVisible",
  "textFont",
  "fontCustomized",
  "textColor",
  "colorCustomized",
  "textOpacity",
  "textAutoFit",
  "textLetterSpacingEm",
  "author",
  "cameraAliases",
] as const;

type HistoryFieldKey = (typeof HISTORY_FIELD_KEYS)[number];
type EditorFields = Pick<AppState, HistoryFieldKey>;
type EditorSnapshot = EditorFields & { compositions: Record<string, Composition> };

export interface HistoryEntry {
  label: string;
  before: Partial<EditorFields>;
  after: Partial<EditorFields>;
  compositionChanges?: Record<string, { before: Composition; after: Composition }>;
}

export const EXPORT_PRESETS: Record<
  ExportPresetId,
  { label: string; hint: string; maxDimension?: number; maxWidth?: number }
> = {
  xiaohongshu: { label: "小红书 · 长边 2560", hint: "适合高清长图分享", maxDimension: 2560 },
  xiaohongshu34: { label: "小红书 · 3:4（长边 2560）", hint: "建议搭配白纸边框并留意 3:4 构图", maxDimension: 2560 },
  moments2048: { label: "微信朋友圈 · 长边 2048", hint: "加载更快、体积适中", maxDimension: 2048 },
  moments3000: { label: "微信朋友圈 · 长边 3000", hint: "保留更多细节", maxDimension: 3000 },
  instagram: { label: "Instagram · 宽 1080", hint: "画布宽度精确缩至 1080 px", maxWidth: 1080 },
};

export function resolveExportSizing(s: Pick<AppState, "exportSizeMode" | "exportPresetId" | "customMaxDimension" | "targetSizeMb" | "exportFormat">): {
  maxDimension: number | null;
  maxWidth: number | null;
  targetBytes: number | null;
} {
  const maxDimension = s.exportSizeMode === "preset"
    ? EXPORT_PRESETS[s.exportPresetId]?.maxDimension ?? null
    : s.exportSizeMode === "custom"
      ? Math.round(Math.min(16384, Math.max(256, s.customMaxDimension)))
      : null;
  const maxWidth = s.exportSizeMode === "preset" ? EXPORT_PRESETS[s.exportPresetId]?.maxWidth ?? null : null;
  const targetBytes = s.exportFormat !== "png" && s.exportSizeMode === "targetSize"
    ? Math.round(Math.min(50, Math.max(0.2, s.targetSizeMb)) * 1024 * 1024)
    : null;
  return { maxDimension, maxWidth, targetBytes };
}

export function filterPhotosForScope(
  photos: PhotoInfo[],
  filter: PhotoFilter,
  compositions: Record<string, Composition>,
): PhotoInfo[] {
  switch (filter) {
    case "landscape":
      return photos.filter((p) => p.width > p.height);
    case "portrait":
      return photos.filter((p) => p.height > p.width);
    case "noExif":
      return photos.filter((p) => !p.metadata.hasExif);
    case "custom":
      return photos.filter((p) => !isDefaultCropComposition(compositions[p.path]));
    default:
      return photos;
  }
}

export const DEFAULT_COMPOSITION: Composition = { zoom: 1, centerX: 0.5, centerY: 0.5, angle: 0, cropRatio: null };

export function clampComposition(c: Partial<Composition> | null | undefined): Composition {
  return normalizeCropComposition(c);
}

export function emptySettings(): PersistedSettings {
  return {
    version: 3,
    author: "",
    lastTemplateId: "",
    recentFontIds: [],
    favoriteFontIds: [],
    exportDir: "",
    exportFormat: "jpeg",
    exportSizeMode: "original",
    exportPresetId: "xiaohongshu",
    customMaxDimension: 2560,
    targetSizeMb: 2,
    jpegQuality: 95,
    namingMode: "template",
    namingTemplate: "MarginS_{seq}",
    preserveCamera: false,
    preserveCopyright: false,
    cameraAliases: {},
    lensAliases: {},
    confirmOnClose: true,
    restorePhotosOnLaunch: false,
    themeMode: "system",
    uiScale: 1,
    uiFontScale: "standard",
    reduceMotion: false,
  };
}

export function normalizeSettings(raw: unknown): PersistedSettings {
  const base = emptySettings();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<PersistedSettings> & Record<string, unknown>;
  const themeMode: ThemeMode =
    r.themeMode === "light" || r.themeMode === "dark" || r.themeMode === "system" ? r.themeMode : "system";
  const exportSizeMode: ExportSizeMode =
    r.exportSizeMode === "preset" || r.exportSizeMode === "custom" || r.exportSizeMode === "targetSize" ? r.exportSizeMode : "original";
  const exportPresetId: ExportPresetId =
    typeof r.exportPresetId === "string" && r.exportPresetId in EXPORT_PRESETS ? (r.exportPresetId as ExportPresetId) : "xiaohongshu";
  const namingMode: ExportNamingMode =
    r.namingMode === "original" || r.namingMode === "custom" ? r.namingMode : "template";
  return {
    version: 3,
    author: typeof r.author === "string" ? r.author : "",
    lastTemplateId: typeof r.lastTemplateId === "string" ? r.lastTemplateId : "",
    recentFontIds: Array.isArray(r.recentFontIds) ? r.recentFontIds.filter((x) => typeof x === "string").slice(0, 12) : [],
    favoriteFontIds: Array.isArray(r.favoriteFontIds) ? r.favoriteFontIds.filter((x) => typeof x === "string") : [],
    exportDir: typeof r.exportDir === "string" ? r.exportDir : "",
    exportFormat: r.exportFormat === "png" ? "png" : r.exportFormat === "webp" ? "webp" : "jpeg",
    exportSizeMode,
    exportPresetId,
    customMaxDimension: typeof r.customMaxDimension === "number" ? Math.round(Math.min(16384, Math.max(256, r.customMaxDimension))) : 2560,
    targetSizeMb: typeof r.targetSizeMb === "number" && Number.isFinite(r.targetSizeMb) ? Math.min(50, Math.max(0.2, r.targetSizeMb)) : 2,
    jpegQuality: typeof r.jpegQuality === "number" ? Math.round(Math.min(100, Math.max(75, r.jpegQuality))) : 95,
    namingMode,
    namingTemplate: typeof r.namingTemplate === "string" ? r.namingTemplate.slice(0, 80) : "MarginS_{seq}",
    preserveCamera: Boolean(r.preserveCamera),
    preserveCopyright: Boolean(r.preserveCopyright),
    cameraAliases:
      r.cameraAliases && typeof r.cameraAliases === "object"
        ? Object.fromEntries(
            Object.entries(r.cameraAliases as Record<string, unknown>).filter(([, v]) => typeof v === "string"),
          ) as Record<string, string>
        : {},
    lensAliases:
      r.lensAliases && typeof r.lensAliases === "object"
        ? Object.fromEntries(
            Object.entries(r.lensAliases as Record<string, unknown>).filter(([, v]) => typeof v === "string"),
          ) as Record<string, string>
        : {},
    confirmOnClose: r.confirmOnClose === undefined ? true : Boolean(r.confirmOnClose),
    restorePhotosOnLaunch: Boolean(r.restorePhotosOnLaunch),
    themeMode,
    uiScale: r.uiScale === undefined ? 1 : clampUiScale(r.uiScale),
    uiFontScale: normalizeUiFontScale(r.uiFontScale),
    reduceMotion: Boolean(r.reduceMotion),
  };
}

export function normalizeSession(raw: unknown): SessionFile | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<SessionFile>;
  if (typeof r.templateId !== "string") return null;
  return {
    version: 2,
    photoPaths: Array.isArray(r.photoPaths) ? r.photoPaths.filter((x) => typeof x === "string") : [],
    activePath: typeof r.activePath === "string" ? r.activePath : null,
    templateId: r.templateId,
    params: r.params && typeof r.params === "object" ? (r.params as Record<string, number>) : {},
    barsUnlinked: Boolean(r.barsUnlinked),
    text: {
      content: r.text?.content ?? "{camera}    ×    {author}",
      visible: r.text?.visible ?? true,
      font: r.text?.font ?? {
        postscript: "InkFree",
        family: "Ink Free",
        style: "Regular",
        fallback: ["Segoe Print", "Comic Sans MS", "Microsoft YaHei"],
      },
      fontCustomized: Boolean(r.text?.fontCustomized),
      color: r.text?.color ?? "#FFFFFF",
      colorCustomized: Boolean(r.text?.colorCustomized),
      opacity: typeof r.text?.opacity === "number" ? r.text.opacity : 1,
      autoFit: r.text?.autoFit ?? true,
      letterSpacingEm: typeof r.text?.letterSpacingEm === "number" ? r.text.letterSpacingEm : 0,
    },
    author: typeof r.author === "string" ? r.author : "",
    compositions:
      r.compositions && typeof r.compositions === "object"
        ? Object.fromEntries(
            Object.entries(r.compositions).map(([path, value]) => [
              path,
              clampComposition(value as Partial<Composition>),
            ]),
          )
        : {},
  };
}

function captureEditorSnapshot(s: AppState): EditorSnapshot {
  const fields = {} as EditorFields;
  for (const key of HISTORY_FIELD_KEYS) {
    (fields as Record<string, unknown>)[key] = s[key];
  }
  return {
    ...fields,
    params: { ...s.params },
    textFont: { ...s.textFont, fallback: [...s.textFont.fallback] },
    cameraAliases: { ...s.cameraAliases },
    compositions: { ...s.compositions },
  };
}

function shallowRecordEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
}

function fieldChanged(key: HistoryFieldKey, a: unknown, b: unknown): boolean {
  if (a === b) return false;
  if ((key === "params" || key === "cameraAliases") && a && b) {
    return !shallowRecordEqual(a as Record<string, unknown>, b as Record<string, unknown>);
  }
  if (key === "textFont" && a && b) {
    const fa = a as FontRequest;
    const fb = b as FontRequest;
    return fa.postscript !== fb.postscript || fa.family !== fb.family || fa.style !== fb.style || fa.fallback.join("|") !== fb.fallback.join("|");
  }
  return true;
}

function sameComposition(a: Composition | undefined, b: Composition | undefined): boolean {
  const ca = a ?? DEFAULT_COMPOSITION;
  const cb = b ?? DEFAULT_COMPOSITION;
  return (
    ca.zoom === cb.zoom &&
    ca.centerX === cb.centerX &&
    ca.centerY === cb.centerY &&
    (ca.angle ?? 0) === (cb.angle ?? 0) &&
    (ca.cropRatio ?? null) === (cb.cropRatio ?? null)
  );
}

function buildHistoryEntry(label: string, before: EditorSnapshot, next: AppState): HistoryEntry | null {
  const entryBefore: Partial<EditorFields> = {};
  const entryAfter: Partial<EditorFields> = {};
  for (const key of HISTORY_FIELD_KEYS) {
    if (fieldChanged(key, before[key], next[key])) {
      (entryBefore as Record<string, unknown>)[key] = before[key];
      (entryAfter as Record<string, unknown>)[key] = next[key];
    }
  }
  const compositionChanges: NonNullable<HistoryEntry["compositionChanges"]> = {};
  const paths = new Set([...Object.keys(before.compositions), ...Object.keys(next.compositions)]);
  for (const path of paths) {
    const b = before.compositions[path];
    const a = next.compositions[path];
    if (!sameComposition(a, b)) {
      compositionChanges[path] = { before: { ...(b ?? DEFAULT_COMPOSITION) }, after: { ...(a ?? DEFAULT_COMPOSITION) } };
    }
  }
  if (Object.keys(entryBefore).length === 0 && Object.keys(compositionChanges).length === 0) return null;
  return {
    label,
    before: entryBefore,
    after: entryAfter,
    ...(Object.keys(compositionChanges).length > 0 ? { compositionChanges } : {}),
  };
}

function applyHistoryEntry(s: AppState, entry: HistoryEntry, direction: "undo" | "redo"): Partial<AppState> {
  const values = direction === "undo" ? entry.before : entry.after;
  const patch: Partial<AppState> = { ...values } as Partial<AppState>;
  if (entry.compositionChanges) {
    const compositions = { ...s.compositions };
    for (const [path, change] of Object.entries(entry.compositionChanges)) {
      compositions[path] = { ...(direction === "undo" ? change.before : change.after) };
    }
    patch.compositions = compositions;
  }
  return patch;
}

function inferHistoryLabel(patch: Partial<AppState>): string {
  const keys = Object.keys(patch);
  if (keys.includes("templateId")) return "切换边框模板";
  if (keys.includes("textContent")) return "修改文字内容";
  if (keys.includes("textFont")) return "更换文字字体";
  if (keys.includes("textColor")) return "修改文字颜色";
  if (keys.includes("textOpacity")) return "调整文字透明度";
  if (keys.includes("textLetterSpacingEm")) return "调整字间距";
  if (keys.includes("textVisible")) return "切换文字显隐";
  if (keys.includes("textAutoFit")) return "调整自动字号";
  if (keys.includes("author")) return "修改署名";
  if (keys.includes("cameraAliases")) return "修改相机别名";
  if (keys.includes("lensAliases")) return "修改镜头别名";
  if (keys.includes("barsUnlinked")) return "切换上下留白联动";
  if (keys.includes("params")) return "调整边框留白";
  if (keys.includes("compositions")) return "移动取景构图";
  return "编辑样式";
}

export function buildMetadata(
  photo: PhotoInfo,
  aliases: Record<string, string>,
  lensAliases: Record<string, string> = {},
): PhotoMetadata {
  const key = cameraKey(photo);
  const alias = aliases[key]?.trim();
  const lensKey = (photo.metadata.lens ?? "").trim().toUpperCase();
  const lensAlias = lensKey ? lensAliases[lensKey]?.trim() : "";
  return {
    ...photo.metadata,
    cameraOverride: alias ? alias : null,
    lensOverride: lensAlias ? lensAlias : null,
  };
}

/** Build a complete scene snapshot from current global style + one photo. */
export function buildSceneRequest(state: AppState, photo: PhotoInfo, preview: boolean): SceneRequest {
  const template = state.template as Template;
  const captionPx = estimateCaptionPx(template, state.params, photo);
  const composition = clampComposition(
    state.cropDraft && state.cropDraft.path === photo.path
      ? state.cropDraft.draft
      : state.compositions[photo.path] ?? DEFAULT_COMPOSITION,
  );
  return {
    template,
    params: { ...state.params },
    text: {
      visible: state.textVisible,
      content: state.textContent,
      font: { ...state.textFont, fallback: [...state.textFont.fallback] },
      color: state.textColor,
      opacity: state.textOpacity,
      autoFit: state.textAutoFit,
      letterSpacing: state.textLetterSpacingEm !== 0 ? state.textLetterSpacingEm * captionPx : undefined,
    },
    author: state.author,
    metadata: buildMetadata(photo, state.cameraAliases, state.lensAliases),
    source: { width: photo.width, height: photo.height },
    composition,
    preview,
  };
}

export function buildSettingsPayload(s: AppState): PersistedSettings {
  return {
    version: 3,
    author: s.author,
    lastTemplateId: s.templateId,
    recentFontIds: s.recentFontIds,
    favoriteFontIds: s.favoriteFontIds,
    exportDir: s.exportDir,
    exportFormat: s.exportFormat,
    exportSizeMode: s.exportSizeMode,
    exportPresetId: s.exportPresetId,
    customMaxDimension: s.customMaxDimension,
    targetSizeMb: s.targetSizeMb,
    jpegQuality: s.jpegQuality,
    namingMode: s.namingMode,
    namingTemplate: s.namingTemplate,
    preserveCamera: s.preserveCamera,
    preserveCopyright: s.preserveCopyright,
    cameraAliases: s.cameraAliases,
    lensAliases: s.lensAliases,
    confirmOnClose: s.confirmOnClose,
    restorePhotosOnLaunch: s.restorePhotosOnLaunch,
    themeMode: s.themeMode,
    uiScale: clampUiScale(s.uiScale),
    uiFontScale: s.uiFontScale,
    reduceMotion: s.reduceMotion,
  };
}

export function buildSessionPayload(s: AppState): SessionFile {
  const restore = s.restorePhotosOnLaunch;
  const pathSet = new Set(s.photos.map((p) => p.path));
  const compositions: Record<string, Composition> = {};
  if (restore) {
    for (const [path, comp] of Object.entries(s.compositions)) {
      if (pathSet.has(path)) compositions[path] = { ...comp };
    }
  }
  return {
    version: 2,
    photoPaths: restore ? s.photos.map((p) => p.path) : [],
    activePath: restore && s.activePath && pathSet.has(s.activePath) ? s.activePath : null,
    templateId: s.templateId,
    params: { ...s.params },
    barsUnlinked: s.barsUnlinked,
    text: {
      content: s.textContent,
      visible: s.textVisible,
      font: { ...s.textFont, fallback: [...s.textFont.fallback] },
      fontCustomized: s.fontCustomized,
      color: s.textColor,
      colorCustomized: s.colorCustomized,
      opacity: s.textOpacity,
      autoFit: s.textAutoFit,
      letterSpacingEm: s.textLetterSpacingEm,
    },
    author: s.author,
    compositions,
  };
}

export function activePhotoOf(s: AppState): PhotoInfo | null {
  if (!s.activePath) return null;
  return s.photos.find((p) => p.path === s.activePath) ?? null;
}

export function textLayerOf(layout: SolvedLayout | undefined | null): TextResolved | null {
  if (!layout) return null;
  return (layout.layers.find((l) => l.kind === "text") as TextResolved | undefined) ?? null;
}

let toastCounter = 1;
function nextToastId(): string {
  return `toast-${Date.now()}-${toastCounter++}`;
}

async function fetchThumbUrls(photos: PhotoInfo[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const toFetch: string[] = [];
  for (const photo of photos) {
    if (photo.thumbnailPath) {
      // Local WebView2 asset URL: no IPC byte transfer and native lazy decoding.
      const fileName = photo.thumbnailPath.split(/[\\/]/).pop() ?? "";
      out[photo.path] = `http://margins-thumb.localhost/${encodeURIComponent(fileName)}`;
    } else {
      toFetch.push(photo.path);
    }
  }
  await Promise.all(
    toFetch.map(async (path) => {
      try {
        const blob = await bridge.getThumbnail(path);
        out[path] = URL.createObjectURL(blob);
      } catch (err) {
        console.warn("thumbnail failed", path, err);
      }
    }),
  );
  return out;
}

/**
 * Convert the current preview frame into a small PNG byte array so user
 * templates saved in-app get a real gallery thumbnail. Returns null if the
 * frame is unavailable or too large for the IPC payload.
 */
async function capturePreviewPng(state: AppState): Promise<number[] | null> {
  const url = state.previewUrl;
  if (!url || state.previewPhotoPath !== state.activePath) return null;
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) return null;
    const maxEdge = 720;
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return null;
    if (blob.size > 1_200_000) {
      // Re-encode smaller if the PNG is unexpectedly heavy.
      const small = document.createElement("canvas");
      const s2 = 0.65;
      small.width = Math.max(1, Math.round(width * s2));
      small.height = Math.max(1, Math.round(height * s2));
      const c2 = small.getContext("2d");
      if (!c2) return null;
      c2.drawImage(img, 0, 0, small.width, small.height);
      const blob2 = await new Promise<Blob | null>((resolve) => small.toBlob(resolve, "image/png"));
      if (!blob2 || blob2.size > 1_500_000) return null;
      return Array.from(new Uint8Array(await blob2.arrayBuffer()));
    }
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  } catch (err) {
    console.warn("capture preview for template failed", err);
    return null;
  }
}

async function fetchTemplatePreviewUrls(
  entries: TemplateEntry[],
  existing: Record<string, string>,
): Promise<Record<string, string>> {
  const out: Record<string, string> = { ...existing };
  await Promise.all(
    entries.map(async (entry) => {
      if (!entry.hasPreview || out[entry.template.id]) return;
      try {
        const blob = await bridge.getTemplatePreview(entry.template.id);
        out[entry.template.id] = URL.createObjectURL(blob);
      } catch (err) {
        console.warn("template preview failed", entry.template.id, err);
      }
    }),
  );
  return out;
}

export interface AppState {
  // Boot / global data
  booting: boolean;
  bootError: string | null;
  hydrated: boolean;
  appInfo: AppInfo | null;
  fonts: SystemFont[];
  templates: TemplateEntry[];
  templatePreviewUrls: Record<string, string>;
  thumbUrls: Record<string, string>;
  importing: boolean;

  // Photos
  photos: PhotoInfo[];
  activePath: string | null;
  cropDraft: { path: string; before: Composition; draft: Composition } | null;

  // Style (undoable)
  templateId: string;
  template: Template | null;
  params: Record<string, number>;
  barsUnlinked: boolean;
  textContent: string;
  textVisible: boolean;
  textFont: FontRequest;
  fontCustomized: boolean;
  textColor: string;
  colorCustomized: boolean;
  textOpacity: number;
  textAutoFit: boolean;
  textLetterSpacingEm: number;
  author: string;
  compositions: Record<string, Composition>;

  // Settings (persisted)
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
  exportScope: ExportScope;
  photoFilter: PhotoFilter;
  clipboardBusy: boolean;
  lastExportRequest: ExportRequest | null;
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

  // History
  past: HistoryEntry[];
  future: HistoryEntry[];
  dragBefore: EditorSnapshot | null;
  dragLabel: string | null;
  coalesceBase: EditorSnapshot | null;
  lastCoalesceKey: string | null;
  lastCoalesceAt: number;
  lastHistoryNotice: string | null;

  // Preview
  previewUrl: string | null;
  previewHeader: PreviewHeader | null;
  previewPhotoPath: string | null;
  previewLatencyMs: number | null;
  previewLoading: boolean;
  previewError: string | null;

  // UI
  activeTab: PanelTab;
  dragActive: boolean;
  galleryOpen: boolean;
  galleryOrigin: GalleryOriginRect | null;
  exportOpen: boolean;
  settingsOpen: boolean;
  fontScanning: boolean;
  exitConfirmOpen: boolean;
  exitSaveError: string | null;
  toasts: Toast[];
  canvasView: CanvasView;
  canvasFitScale: number;
  __previewRevisionCounter: number;

  // Export
  exportRunning: boolean;
  exportCancelling: boolean;
  exportProgress: ExportProgress | null;
  exportSummary: ExportSummary | null;
  exportError: string | null;

  // ----- Actions -----
  boot: () => Promise<void>;
  pushToast: (toast: Omit<Toast, "id">) => string;
  dismissToast: (id: string) => void;
  setActiveTab: (tab: PanelTab) => void;
  setGalleryOpen: (open: boolean) => void;
  openGallery: (originRect?: GalleryOriginRect | null) => void;
  clearGalleryOrigin: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  toggleSettings: () => void;
  openExitConfirm: () => void;
  closeExitConfirm: () => void;
  setExitSaveError: (message: string | null) => void;
  setConfirmOnClose: (value: boolean) => void;
  setRestorePhotosOnLaunch: (value: boolean) => Promise<void>;
  setThemeMode: (mode: ThemeMode) => void;
  setUiScale: (scale: number) => void;
  setUiFontScale: (scale: UiFontScale) => void;
  setReduceMotion: (value: boolean) => void;
  resetAppearanceSettings: () => void;
  refreshTemplates: () => Promise<void>;
  loadThumbnails: (paths: string[]) => Promise<void>;

  switchTemplate: (id: string) => void;
  setParamLive: (key: string, value: number) => void;
  setParamDirect: (key: string, value: number) => void;
  commitInteraction: () => void;
  resetParams: () => void;
  setBarsUnlinked: (unlinked: boolean) => void;
  updateTextContent: (value: string) => void;
  commitTextContent: (value: string) => void;
  setTextVisible: (visible: boolean) => void;
  setTextAutoFit: (enabled: boolean) => void;
  setTextOpacityLive: (value: number) => void;
  setLetterSpacingLive: (value: number) => void;
  updateTextColor: (hex: string) => void;
  setTextColorDirect: (hex: string) => void;
  resetTextColor: () => void;
  setFont: (font: SystemFont) => void;
  useTemplateDefaultFont: () => void;
  toggleFavoriteFont: (id: string) => void;
  refreshFonts: () => Promise<void>;
  updateAuthor: (value: string) => void;
  commitAuthor: (value: string) => void;
  appendCopyright: () => void;
  updateCameraAlias: (key: string, value: string) => void;
  clearCameraAlias: (key: string) => void;
  updateLensAlias: (key: string, value: string) => void;
  clearLensAlias: (key: string) => void;
  undo: () => void;
  redo: () => void;

  importPaths: (paths: string[]) => Promise<void>;
  removePhoto: (path: string) => void;
  closeActivePhoto: () => Promise<void>;
  closeAllPhotos: () => Promise<void>;
  setActivePhoto: (path: string) => void;
  setCompositionLive: (composition: Composition) => void;
  resetComposition: () => void;
  applyCompositionToAll: () => void;
  enterCrop: (path?: string) => void;
  updateCropDraft: (next: Composition | Partial<Composition>) => void;
  commitCropDraft: () => void;
  cancelCropDraft: () => void;

  setFitView: () => void;
  setActualSize: () => void;
  setCanvasFitScale: (fitScale: number) => void;
  stepZoom: (factor: number) => void;
  setZoomValue: (zoom: number) => void;
  setPan: (x: number, y: number) => void;

  setPreviewPending: (photoPath: string | null) => void;
  setPreviewResult: (photoPath: string, header: PreviewHeader, url: string, latencyMs: number) => void;
  setPreviewError: (message: string) => void;

  openExportPanel: () => void;
  closeExportPanel: () => void;
  setExportDir: (dir: string) => void;
  setExportFormat: (format: "jpeg" | "png" | "webp") => void;
  setExportSizeMode: (mode: ExportSizeMode) => void;
  setExportPresetId: (id: ExportPresetId) => void;
  setCustomMaxDimension: (value: number) => void;
  setTargetSizeMb: (value: number) => void;
  setJpegQuality: (value: number) => void;
  setNamingMode: (mode: ExportNamingMode) => void;
  setNamingTemplate: (value: string) => void;
  setExportScope: (scope: ExportScope) => void;
  setPhotoFilter: (filter: PhotoFilter) => void;
  setPreserveCamera: (value: boolean) => void;
  setPreserveCopyright: (value: boolean) => void;
  runExport: (itemsOverride?: ExportItem[]) => Promise<void>;
  retryFailedExport: () => Promise<void>;
  copyActiveToClipboard: () => Promise<void>;
  pasteFromClipboard: () => Promise<void>;
  cancelExport: () => Promise<void>;
  setExportProgress: (progress: ExportProgress) => void;

  saveAsTemplate: (name: string) => Promise<boolean>;
  saveCurrentTemplate: () => Promise<boolean>;
  renameUserTemplate: (id: string, newName: string) => Promise<boolean>;
  deleteUserTemplate: (id: string) => Promise<boolean>;
  importTemplates: (paths: string[]) => Promise<void>;
  exportTemplate: (id: string, dest: string) => Promise<void>;
}

export const useAppStore = create<AppState>((set, get) => {
  let historyNoticeSeq = 0;
  const showHistoryNotice = (text: string) => {
    const seq = ++historyNoticeSeq;
    set({ lastHistoryNotice: text });
    setTimeout(() => {
      if (seq === historyNoticeSeq) set({ lastHistoryNotice: null });
    }, 2400);
  };

  const commitPatch = (mutator: (s: AppState) => Partial<AppState> | null, label?: string) => {
    const s = get();
    const patch = mutator(s);
    if (!patch) return;
    const before = captureEditorSnapshot(s);
    const nextState = { ...s, ...patch } as AppState;
    const entry = buildHistoryEntry(label ?? inferHistoryLabel(patch), before, nextState);
    set({
      ...patch,
      ...(entry ? { past: [...s.past.slice(-59), entry] } : {}),
      future: [],
      dragBefore: null,
      dragLabel: null,
      coalesceBase: null,
      lastCoalesceKey: null,
    } as Partial<AppState>);
  };

  const livePatch = (mutator: (s: AppState) => Partial<AppState> | null, label?: string) => {
    const s = get();
    const patch = mutator(s);
    if (!patch) return;
    set({
      ...patch,
      dragBefore: s.dragBefore ?? captureEditorSnapshot(s),
      dragLabel: s.dragLabel ?? label ?? inferHistoryLabel(patch),
    } as Partial<AppState>);
  };

  const coalescePatch = (key: string, mutator: (s: AppState) => Partial<AppState> | null) => {
    const s = get();
    const patch = mutator(s);
    if (!patch) return;
    const now = Date.now();
    const shouldPush = s.lastCoalesceKey !== key || now - s.lastCoalesceAt > 500 || !s.coalesceBase;
    const before = shouldPush ? captureEditorSnapshot(s) : (s.coalesceBase as EditorSnapshot);
    const nextState = { ...s, ...patch } as AppState;
    const entry = buildHistoryEntry(inferHistoryLabel(patch), before, nextState);
    const past = !entry
      ? s.past
      : shouldPush
        ? [...s.past.slice(-59), entry]
        : [...s.past.slice(0, -1), entry];
    set({
      ...patch,
      past,
      future: [],
      coalesceBase: before,
      lastCoalesceKey: key,
      lastCoalesceAt: now,
      dragBefore: null,
      dragLabel: null,
    } as Partial<AppState>);
  };

  const pushStandaloneHistory = (patch: Partial<AppState>, label: string) => {
    const s = get();
    const entry = buildHistoryEntry(label, captureEditorSnapshot(s), { ...s, ...patch } as AppState);
    set({
      ...patch,
      ...(entry ? { past: [...s.past.slice(-59), entry] } : {}),
      future: [],
      dragBefore: null,
      dragLabel: null,
      coalesceBase: null,
      lastCoalesceKey: null,
    } as Partial<AppState>);
  };

  const applyTemplateToStyle = (template: Template) => {
    const defaults = defaultParams(template);
    if (template.id === "cinema-black" && defaults.bottomBarRatio !== undefined) {
      defaults.bottomBarRatio = defaults.barRatio;
    }
    return { params: defaults, barsUnlinked: false };
  };

  return {
    booting: true,
    bootError: null,
    hydrated: false,
    appInfo: null,
    fonts: [],
    templates: [],
    templatePreviewUrls: {},
    thumbUrls: {},
    importing: false,

    photos: [],
    activePath: null,
    cropDraft: null,

    templateId: "",
    template: null,
    params: {},
    barsUnlinked: false,
    textContent: "{camera}    ×    {author}",
    textVisible: true,
    textFont: {
      postscript: "InkFree",
      family: "Ink Free",
      style: "Regular",
      fallback: ["Segoe Print", "Comic Sans MS", "Microsoft YaHei"],
    },
    fontCustomized: false,
    textColor: "#FFFFFF",
    colorCustomized: false,
    textOpacity: 1,
    textAutoFit: true,
    textLetterSpacingEm: 0,
    author: "",
    compositions: {},

    recentFontIds: [],
    favoriteFontIds: [],
    exportDir: "",
    exportFormat: "jpeg",
    exportSizeMode: "original",
    exportPresetId: "xiaohongshu",
    customMaxDimension: 2560,
    targetSizeMb: 2,
    jpegQuality: 95,
    namingMode: "template",
    namingTemplate: "MarginS_{seq}",
    exportScope: "all",
    photoFilter: "all",
    clipboardBusy: false,
    lastExportRequest: null,
    preserveCamera: false,
    preserveCopyright: false,
    cameraAliases: {},
    lensAliases: {},
    confirmOnClose: true,
    restorePhotosOnLaunch: false,
    themeMode: "system",
    uiScale: 1,
    uiFontScale: "standard",
    reduceMotion: false,

    past: [],
    future: [],
    dragBefore: null,
    dragLabel: null,
    coalesceBase: null,
    lastCoalesceKey: null,
    lastCoalesceAt: 0,
    lastHistoryNotice: null,

    previewUrl: null,
    previewHeader: null,
    previewPhotoPath: null,
    previewLatencyMs: null,
    previewLoading: false,
    previewError: null,

    activeTab: "border",
    dragActive: false,
    galleryOpen: false,
    galleryOrigin: null,
    exportOpen: false,
    settingsOpen: false,
    fontScanning: false,
    exitConfirmOpen: false,
    exitSaveError: null,
    toasts: [],
    canvasView: { fit: true, zoom: 1, panX: 0, panY: 0 },
    canvasFitScale: 1,
    __previewRevisionCounter: 0,

    exportRunning: false,
    exportCancelling: false,
    exportProgress: null,
    exportSummary: null,
    exportError: null,

    async boot() {
      if (get().hydrated) return;
      set({ booting: true, bootError: null });
      try {
        const [info, fontResp, templateEntries, settingsRaw, sessionRaw] = await Promise.all([
          bridge.getAppInfo(),
          bridge.getFonts(),
          bridge.listTemplates(),
          bridge.loadSettings(),
          bridge.loadSession(),
        ]);
        const settings = normalizeSettings(settingsRaw);
        const session = normalizeSession(sessionRaw);
        const templates = templateEntries;
        if (templates.length === 0) throw new Error("未加载到任何边框模板");
        const previewUrls = await fetchTemplatePreviewUrls(templates, {});

        const preferredId = session?.templateId || settings.lastTemplateId || "blur-frame";
        const chosen = templates.find((t) => t.template.id === preferredId) ?? templates[0];
        const template = cloneTemplate(chosen.template);
        const ts = templateTextStyle(template);
        let params: Record<string, number>;
        let barsUnlinked = false;
        let textContent = ts.content;
        let textVisible = true;
        let textFont: FontRequest = { ...ts.font, fallback: [...ts.font.fallback] };
        let fontCustomized = false;
        let textColor = ts.color;
        let colorCustomized = false;
        let textOpacity = ts.opacity;
        let textAutoFit = ts.autoFit;
        let textLetterSpacingEm = 0;
        let author = settings.author;
        let compositions: Record<string, Composition> = {};
        if (session && session.templateId === template.id) {
          params = normalizeParams(template, session.params);
          barsUnlinked = session.barsUnlinked && template.id === "cinema-black";
          textContent = session.text.content;
          textVisible = session.text.visible;
          textFont = { ...session.text.font, fallback: [...session.text.font.fallback] };
          fontCustomized = session.text.fontCustomized;
          textColor = session.text.color;
          colorCustomized = session.text.colorCustomized;
          textOpacity = Math.min(1, Math.max(0, session.text.opacity));
          textAutoFit = session.text.autoFit;
          textLetterSpacingEm = session.text.letterSpacingEm;
          author = session.author;
          compositions = { ...session.compositions };
        } else {
          params = applyTemplateToStyle(template).params;
        }
        if (template.id === "cinema-black" && !barsUnlinked && params.bottomBarRatio !== undefined) {
          params.bottomBarRatio = params.barRatio;
        }

        // Restore photos from the previous session only when the user opted in.
        // Style fields (template, params, text, author) are always restored.
        let photos: PhotoInfo[] = [];
        let activePath: string | null = null;
        let missingCount = 0;
        let previewUrlsToUse = previewUrls;
        let thumbUrls: Record<string, string> = {};
        const skippedAll: { path: string; reason: string }[] = [];
        const shouldRestorePhotos = settings.restorePhotosOnLaunch;
        if (session && session.photoPaths.length > 0 && shouldRestorePhotos) {
          const outcome = await bridge.importPaths(session.photoPaths);
          // Photos already held by the running backend (WebView reload during
          // development) are reported as skipped; recover their info here.
          const alreadyPresent = outcome.skipped.filter((s) => s.reason === "已在照片列表中");
          const recovered: PhotoInfo[] = [];
          for (const s of alreadyPresent) {
            try {
              const info = await bridge.getPhotoInfo(s.path);
              if (info) recovered.push(info);
            } catch {
              /* ignore */
            }
          }
          const all = [...recovered, ...outcome.imported];
          const byPath = new Map(all.map((p) => [p.path, p]));
          photos = session.photoPaths.map((p) => byPath.get(p)).filter((p): p is PhotoInfo => Boolean(p));
          // Fall back to decode-path ordering if string forms differ.
          if (photos.length !== all.length) {
            const have = new Set(photos.map((p) => p.path));
            for (const p of all) if (!have.has(p.path)) photos.push(p);
          }
          const genuinelySkipped = outcome.skipped.filter((s) => s.reason !== "已在照片列表中");
          skippedAll.push(...genuinelySkipped);
          missingCount = genuinelySkipped.length;
          activePath = photos.find((p) => p.path === session.activePath)?.path ?? photos[0]?.path ?? null;
          thumbUrls = await fetchThumbUrls(photos);
        }
        void previewUrlsToUse;
        set({
          appInfo: info,
          fonts: fontResp.fonts,
          templates,
          templatePreviewUrls: previewUrls,
          thumbUrls,
          photos,
          activePath,
          compositions: shouldRestorePhotos ? compositions : {},
          templateId: template.id,
          template,
          params,
          barsUnlinked,
          textContent,
          textVisible,
          textFont,
          fontCustomized,
          textColor,
          colorCustomized,
          textOpacity,
          textAutoFit,
          textLetterSpacingEm,
          author,
          recentFontIds: settings.recentFontIds,
          favoriteFontIds: settings.favoriteFontIds,
          exportDir: settings.exportDir,
          exportFormat: settings.exportFormat,
          exportSizeMode: settings.exportSizeMode,
          exportPresetId: settings.exportPresetId,
          customMaxDimension: settings.customMaxDimension,
          targetSizeMb: settings.targetSizeMb,
          jpegQuality: settings.jpegQuality,
          namingMode: settings.namingMode,
          namingTemplate: settings.namingTemplate,
          preserveCamera: settings.preserveCamera,
          preserveCopyright: settings.preserveCopyright,
          cameraAliases: settings.cameraAliases,
          lensAliases: settings.lensAliases,
          confirmOnClose: settings.confirmOnClose,
          restorePhotosOnLaunch: settings.restorePhotosOnLaunch,
          themeMode: settings.themeMode,
          uiScale: settings.uiScale,
          uiFontScale: settings.uiFontScale,
          reduceMotion: settings.reduceMotion,
          past: [],
          future: [],
          dragBefore: null,
          dragLabel: null,
          coalesceBase: null,
          lastCoalesceKey: null,
          lastCoalesceAt: 0,
          previewUrl: null,
          previewHeader: null,
          previewPhotoPath: null,
          previewLoading: false,
          previewError: null,
          booting: false,
          hydrated: true,
        });
        // First upgrade boot with photo restore off: immediately rewrite the
        // session so old photo paths do not linger on disk.
        if (!shouldRestorePhotos && session && (session.photoPaths.length > 0 || session.activePath !== null || Object.keys(session.compositions ?? {}).length > 0)) {
          void persistSessionNow();
        }
        if (missingCount > 0) {
          const first = skippedAll[0];
          get().pushToast({
            tone: "warning",
            title: `有 ${missingCount} 张上次的照片未能恢复`,
            message: first ? `${first.reason}${skippedAll.length > 1 ? " 等" : ""}` : undefined,
            duration: 7000,
          });
        }
      } catch (err) {
        console.error("boot failed", err);
        set({ booting: false, bootError: describeError(err) });
      }
    },

    pushToast(toast) {
      const id = nextToastId();
      set((s) => ({ toasts: [...s.toasts.slice(-4), { ...toast, id }] }));
      return id;
    },

    dismissToast(id) {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },

    setActiveTab(tab) {
      set({ activeTab: tab });
    },

    setGalleryOpen(open) {
      set({ galleryOpen: open });
    },

    openGallery(originRect) {
      set({ galleryOpen: true, galleryOrigin: originRect ?? null });
    },

    clearGalleryOrigin() {
      set({ galleryOrigin: null });
    },

    openSettings() {
      set({ settingsOpen: true });
    },

    closeSettings() {
      set({ settingsOpen: false });
    },

    toggleSettings() {
      set((s) => ({ settingsOpen: !s.settingsOpen }));
    },

    openExitConfirm() {
      set({ exitConfirmOpen: true });
    },

    closeExitConfirm() {
      set({ exitConfirmOpen: false, exitSaveError: null });
    },

    setExitSaveError(message) {
      set({ exitSaveError: message });
    },

    setConfirmOnClose(value) {
      set({ confirmOnClose: Boolean(value) });
    },

    async setRestorePhotosOnLaunch(value) {
      set({ restorePhotosOnLaunch: Boolean(value) });
      // Persist both files immediately: turning it off must strip photo paths
      // from session.json right away; turning it on snapshots the current list.
      await persistSettingsNow();
      await persistSessionNow();
    },

    setThemeMode(mode) {
      set({ themeMode: mode });
    },

    setUiScale(scale) {
      set({ uiScale: clampUiScale(scale) });
    },

    setUiFontScale(scale) {
      set({ uiFontScale: normalizeUiFontScale(scale) });
    },

    setReduceMotion(value) {
      set({ reduceMotion: Boolean(value) });
    },

    resetAppearanceSettings() {
      set({ themeMode: "system", uiScale: 1, uiFontScale: "standard", reduceMotion: false });
    },

    async refreshTemplates() {
      try {
        const entries = await bridge.listTemplates();
        const existing = get().templatePreviewUrls;
        const previews = await fetchTemplatePreviewUrls(entries, existing);
        set({ templates: entries, templatePreviewUrls: previews });
      } catch (err) {
        get().pushToast({ tone: "error", title: "刷新模板列表失败", message: describeError(err) });
      }
    },

    async loadThumbnails(paths) {
      const missing = paths.filter((p) => !get().thumbUrls[p]);
      if (missing.length === 0) return;
      const photos = get().photos.filter((p) => missing.includes(p.path));
      const urls = await fetchThumbUrls(photos);
      set((s) => ({ thumbUrls: { ...s.thumbUrls, ...urls } }));
    },

    switchTemplate(id) {
      const s = get();
      if (s.templateId === id) return;
      const entry = s.templates.find((t) => t.template.id === id);
      if (!entry) return;
      const template = cloneTemplate(entry.template);
      const ts = templateTextStyle(template);
      const applied = applyTemplateToStyle(template);
      commitPatch(() => ({
        templateId: template.id,
        template,
        params: applied.params,
        barsUnlinked: false,
        textFont: s.fontCustomized
          ? s.textFont
          : { ...ts.font, fallback: [...ts.font.fallback] },
        textColor: s.colorCustomized ? s.textColor : ts.color,
        // Keep text content/visibility/opacity/autofit across border switches.
      }));
    },

    setParamLive(key, value) {
      livePatch((s) => {
        const template = s.template;
        if (!template) return null;
        const spec = template.params[key];
        if (!spec) return null;
        const nextVal = clampParam(spec, value);
        const params = { ...s.params, [key]: nextVal };
        if (template.id === "cinema-black" && key === "barRatio" && !s.barsUnlinked) {
          const bottomSpec = template.params.bottomBarRatio;
          if (bottomSpec) params.bottomBarRatio = clampParam(bottomSpec, nextVal);
        }
        if (template.id === "cinema-black" && key === "bottomBarRatio" && s.barsUnlinked) {
          const topSpec = template.params.barRatio;
          const clamped = bottomSpecClamp(template, nextVal);
          params.bottomBarRatio = clamped;
          void topSpec;
        }
        return { params };
      });
    },

    setParamDirect(key, value) {
      commitPatch((s) => {
        const template = s.template;
        if (!template) return null;
        const spec = template.params[key];
        if (!spec) return null;
        const nextVal = clampParam(spec, value);
        const params = { ...s.params, [key]: nextVal };
        if (template.id === "cinema-black" && key === "barRatio" && !s.barsUnlinked) {
          const bottomSpec = template.params.bottomBarRatio;
          if (bottomSpec) params.bottomBarRatio = clampParam(bottomSpec, nextVal);
        }
        return { params };
      });
    },

    commitInteraction() {
      const s = get();
      if (!s.dragBefore) return;
      const entry = buildHistoryEntry(s.dragLabel ?? inferHistoryLabel({ params: s.params }), s.dragBefore, s);
      set({
        ...(entry ? { past: [...s.past.slice(-59), entry] } : {}),
        future: [],
        dragBefore: null,
        dragLabel: null,
        coalesceBase: null,
        lastCoalesceKey: null,
      });
    },

    resetParams() {
      commitPatch((s) => {
        const template = s.template;
        if (!template) return null;
        const applied = applyTemplateToStyle(template);
        return { params: applied.params, barsUnlinked: false };
      });
    },

    setBarsUnlinked(unlinked) {
      commitPatch((s) => {
        if (!s.template || s.template.id !== "cinema-black") return null;
        if (s.barsUnlinked === unlinked) return null;
        const params = { ...s.params };
        if (!unlinked) params.bottomBarRatio = params.barRatio;
        return { barsUnlinked: unlinked, params };
      });
    },

    updateTextContent(value) {
      coalescePatch("text", () => ({ textContent: value }));
    },

    commitTextContent(value) {
      commitPatch(() => ({ textContent: value }));
    },

    setTextVisible(visible) {
      commitPatch(() => ({ textVisible: visible }));
    },

    setTextAutoFit(enabled) {
      commitPatch(() => ({ textAutoFit: enabled }));
    },

    setTextOpacityLive(value) {
      const opacity = Math.min(1, Math.max(0.05, value));
      livePatch(() => ({ textOpacity: opacity }));
    },

    setLetterSpacingLive(value) {
      const em = Math.min(0.3, Math.max(-0.05, Number.isFinite(value) ? value : 0));
      livePatch(() => ({ textLetterSpacingEm: Number(em.toFixed(3)) }));
    },

    updateTextColor(hex) {
      coalescePatch("color", () => ({ textColor: normalizeHex(hex), colorCustomized: true }));
    },

    setTextColorDirect(hex) {
      commitPatch(() => ({ textColor: normalizeHex(hex), colorCustomized: true }));
    },

    resetTextColor() {
      commitPatch((s) => {
        if (!s.template) return null;
        return {
          textColor: templateTextStyle(s.template).color,
          colorCustomized: false,
        };
      });
    },

    setFont(font) {
      commitPatch((s) => {
        const nextFont: FontRequest = {
          postscript: font.postscript,
          family: font.family,
          style: font.style,
          fallback: s.textFont.fallback.length
            ? s.textFont.fallback
            : ["Segoe Print", "Comic Sans MS", "Microsoft YaHei"],
        };
        const recent = [font.id, ...s.recentFontIds.filter((id) => id !== font.id)].slice(0, 12);
        return { textFont: nextFont, fontCustomized: true, recentFontIds: recent };
      });
    },

    useTemplateDefaultFont() {
      commitPatch((s) => {
        if (!s.template) return null;
        const ts = templateTextStyle(s.template);
        return {
          textFont: { ...ts.font, fallback: [...ts.font.fallback] },
          fontCustomized: false,
        };
      });
    },

    toggleFavoriteFont(id) {
      set((s) => ({
        favoriteFontIds: s.favoriteFontIds.includes(id)
          ? s.favoriteFontIds.filter((x) => x !== id)
          : [...s.favoriteFontIds, id],
      }));
    },

    async refreshFonts() {
      if (get().fontScanning) return;
      set({ fontScanning: true });
      try {
        const resp = await bridge.rescanFonts();
        set({ fonts: resp.fonts });
        const photo = activePhotoOf(get());
        if (photo) schedulePreview(get(), { w: 1280, h: 720 }, false);
        get().pushToast({
          tone: "success",
          title: `字体扫描完成（${resp.count} 个字体）`,
          message: "预览与后续导出已热加载新字体目录，无需重启应用。",
          duration: 4200,
        });
      } catch (err) {
        get().pushToast({ tone: "error", title: "重新扫描字体失败", message: describeError(err) });
      } finally {
        set({ fontScanning: false });
      }
    },

    updateAuthor(value) {
      coalescePatch("author", () => ({ author: value }));
    },

    commitAuthor(value) {
      commitPatch(() => ({ author: value }));
    },

    appendCopyright() {
      commitPatch((s) => {
        const trimmed = s.author.trim();
        if (trimmed.startsWith("©")) return null;
        return { author: `©${trimmed}` };
      });
    },

    updateCameraAlias(key, value) {
      coalescePatch(`alias:${key}`, (s) => ({
        cameraAliases: { ...s.cameraAliases, [key]: value },
      }));
    },

    clearCameraAlias(key) {
      commitPatch((s) => {
        const next = { ...s.cameraAliases };
        delete next[key];
        return { cameraAliases: next };
      });
    },

    updateLensAlias(key, value) {
      coalescePatch(`lens:${key}`, (s) => ({
        lensAliases: { ...s.lensAliases, [key]: value },
      }));
    },

    clearLensAlias(key) {
      commitPatch((s) => {
        const next = { ...s.lensAliases };
        delete next[key];
        return { lensAliases: next };
      });
    },

    undo() {
      const s = get();
      if (s.past.length === 0) return;
      const entry = s.past[s.past.length - 1];
      set({
        ...applyHistoryEntry(s, entry, "undo"),
        past: s.past.slice(0, -1),
        future: [entry, ...s.future].slice(0, 60),
        dragBefore: null,
        dragLabel: null,
        coalesceBase: null,
        lastCoalesceKey: null,
      });
      showHistoryNotice(`已撤销：${entry.label}`);
    },

    redo() {
      const s = get();
      if (s.future.length === 0) return;
      const entry = s.future[0];
      set({
        ...applyHistoryEntry(s, entry, "redo"),
        past: [...s.past.slice(-59), entry],
        future: s.future.slice(1),
        dragBefore: null,
        dragLabel: null,
        coalesceBase: null,
        lastCoalesceKey: null,
      });
      showHistoryNotice(`已重做：${entry.label}`);
    },

    async importPaths(paths) {
      if (!paths || paths.length === 0 || get().importing) return;
      set({ importing: true });
      try {
        const outcome = await bridge.importPaths(paths);
        if (outcome.imported.length > 0) {
          const s = get();
          set({
            photos: [...s.photos, ...outcome.imported],
            activePath: s.activePath ?? outcome.imported[0]?.path ?? null,
          });
          void get().loadThumbnails(outcome.imported.map((p) => p.path));
        }
        if (outcome.skipped.length > 0) {
          const first = outcome.skipped.slice(0, 3).map((s) => `${s.path.split(/[\\/]/).pop() ?? s.path}：${s.reason}`);
          get().pushToast({
            tone: "warning",
            title: `${outcome.skipped.length} 个文件未添加`,
            message: first.join("；"),
            duration: 7000,
          });
        }
      } catch (err) {
        get().pushToast({ tone: "error", title: "导入照片失败", message: describeError(err), duration: 7000 });
      } finally {
        set({ importing: false });
      }
    },

    removePhoto(path) {
      const s = get();
      const idx = s.photos.findIndex((p) => p.path === path);
      if (idx < 0) return;
      const nextPhotos = s.photos.filter((p) => p.path !== path);
      let nextActive = s.activePath;
      const closingActive = s.activePath === path;
      if (closingActive) {
        nextActive = nextPhotos[Math.min(idx, nextPhotos.length - 1)]?.path ?? null;
      }
      const nextThumbs = { ...s.thumbUrls };
      if (nextThumbs[path]) {
        URL.revokeObjectURL(nextThumbs[path]);
        delete nextThumbs[path];
      }
      const nextCompositions = { ...s.compositions };
      delete nextCompositions[path];
      const clearingPreview = s.previewPhotoPath === path || closingActive;
      const oldUrl = clearingPreview ? s.previewUrl : null;
      if (closingActive) resetPreviewScheduler();
      void bridge.forgetPhoto(path).catch(() => undefined);
      set({
        photos: nextPhotos,
        activePath: nextActive,
        thumbUrls: nextThumbs,
        compositions: nextCompositions,
        cropDraft: null,
        ...(closingActive ? { canvasView: { fit: true, zoom: 1, panX: 0, panY: 0 } } : {}),
        ...(clearingPreview
          ? { previewUrl: null, previewHeader: null, previewPhotoPath: null, previewLoading: false, previewError: null }
          : {}),
      });
      if (oldUrl) setTimeout(() => URL.revokeObjectURL(oldUrl), 0);
      void persistSessionNow();
    },

    async closeActivePhoto() {
      const s = get();
      const path = s.activePath;
      if (!path || !s.photos.some((p) => p.path === path)) return;
      get().removePhoto(path);
      await persistSessionNow();
      get().pushToast({
        tone: "info",
        title: "已关闭当前图片，原文件未改动",
        duration: 2600,
      });
    },

    async closeAllPhotos() {
      const s = get();
      const paths = s.photos.map((p) => p.path);
      if (paths.length === 0) return;
      resetPreviewScheduler();
      for (const url of Object.values(s.thumbUrls)) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore */
        }
      }
      if (s.previewUrl) {
        const oldUrl = s.previewUrl;
        setTimeout(() => URL.revokeObjectURL(oldUrl), 0);
      }
      const nextCompositions = { ...s.compositions };
      for (const path of paths) delete nextCompositions[path];
      for (const path of paths) void bridge.forgetPhoto(path).catch(() => undefined);
      set({
        photos: [],
        activePath: null,
        thumbUrls: {},
        compositions: nextCompositions,
        cropDraft: null,
        previewUrl: null,
        previewHeader: null,
        previewPhotoPath: null,
        previewLatencyMs: null,
        previewLoading: false,
        previewError: null,
        canvasView: { fit: true, zoom: 1, panX: 0, panY: 0 },
        past: [],
        future: [],
        dragBefore: null,
        lastCoalesceKey: null,
      });
      await persistSessionNow();
      get().pushToast({
        tone: "info",
        title: "已关闭全部照片，原文件未改动",
        duration: 2600,
      });
    },

    setActivePhoto(path) {
      if (get().activePath === path) return;
      if (get().cropDraft) get().commitCropDraft();
      set({
        activePath: path,
        canvasView: { fit: true, zoom: 1, panX: 0, panY: 0 },
      });
    },

    setCompositionLive(composition) {
      const s = get();
      if (!s.activePath) return;
      const clamped = clampComposition(composition);
      livePatch((st) => ({
        compositions: { ...st.compositions, [s.activePath as string]: clamped },
      }));
    },

    resetComposition() {
      const s = get();
      if (!s.activePath) return;
      commitPatch((st) => ({
        compositions: { ...st.compositions, [s.activePath as string]: { ...DEFAULT_COMPOSITION } },
      }));
    },

    applyCompositionToAll() {
      const s = get();
      if (!s.activePath) return;
      const current = clampComposition(s.compositions[s.activePath] ?? DEFAULT_COMPOSITION);
      commitPatch((st) => {
        const next: Record<string, Composition> = { ...st.compositions };
        for (const p of st.photos) {
          const existing = clampComposition(st.compositions[p.path] ?? DEFAULT_COMPOSITION);
          next[p.path] = {
            ...existing,
            zoom: current.zoom,
            centerX: current.centerX,
            centerY: current.centerY,
          };
        }
        return { compositions: next };
      });
      get().pushToast({
        tone: "success",
        title: `已将取景位置与缩放应用到全部 ${s.photos.length} 张照片（不含角度与裁切比例）`,
        duration: 3600,
      });
    },

    enterCrop(path) {
      const target = path ?? get().activePath;
      if (!target || !get().photos.some((p) => p.path === target)) return;
      if (get().cropDraft) {
        if (get().cropDraft?.path === target) return;
        get().commitCropDraft();
      }
      const s = get();
      const current = clampComposition(s.compositions[target] ?? DEFAULT_COMPOSITION);
      set({ cropDraft: { path: target, before: { ...current }, draft: { ...current } }, activeTab: "photo" });
    },

    updateCropDraft(next) {
      const cur = get().cropDraft;
      if (!cur) return;
      const merged = normalizeCropComposition({ ...cur.draft, ...next });
      set({ cropDraft: { ...cur, draft: merged } });
    },

    commitCropDraft() {
      const cur = get().cropDraft;
      if (!cur) return;
      const draft = clampComposition(cur.draft);
      set({ cropDraft: null });
      commitPatch((st) => ({
        compositions: { ...st.compositions, [cur.path]: draft },
      }), "裁切与旋转");
    },

    cancelCropDraft() {
      if (!get().cropDraft) return;
      set({ cropDraft: null });
    },

    setFitView() {
      set({ canvasView: { fit: true, zoom: 1, panX: 0, panY: 0 } });
    },

    setActualSize() {
      set({ canvasView: { fit: false, zoom: 1, panX: 0, panY: 0 } });
    },

    setCanvasFitScale(fitScale) {
      if (!Number.isFinite(fitScale) || fitScale <= 0) return;
      set((s) => (Math.abs(s.canvasFitScale - fitScale) < 1e-5 ? {} : { canvasFitScale: fitScale }));
    },

    stepZoom(factor) {
      set((s) => ({ canvasView: nextZoomView(s.canvasView, s.canvasFitScale, factor) }));
    },

    setZoomValue(zoom) {
      set((s) => ({
        canvasView: {
          ...s.canvasView,
          fit: false,
          zoom: Math.min(8, Math.max(0.05, zoom)),
        },
      }));
    },

    setPan(x, y) {
      set((s) => ({ canvasView: { ...s.canvasView, panX: x, panY: y } }));
    },

    setPreviewPending(photoPath) {
      const s = get();
      const mismatch = photoPath !== s.previewPhotoPath;
      set({ previewLoading: true, previewError: null, ...(mismatch ? { previewLoading: true } : {}) });
      if (photoPath && mismatch) {
        // Keep the old frame hidden via previewPhotoPath mismatch; nothing else to do.
      }
    },

    setPreviewResult(photoPath, header, url, latencyMs) {
      const old = get().previewUrl;
      set({
        previewUrl: url,
        previewHeader: header,
        previewPhotoPath: photoPath,
        previewLatencyMs: latencyMs,
        previewLoading: false,
        previewError: null,
      });
      if (old && old !== url) setTimeout(() => URL.revokeObjectURL(old), 0);
    },

    setPreviewError(message) {
      set({ previewError: message, previewLoading: false });
    },

    openExportPanel() {
      if (get().photos.length === 0) return;
      if (get().cropDraft) get().commitCropDraft();
      const s = get();
      const dir = s.exportDir || s.appInfo?.defaultExportDir || "";
      set({
        exportOpen: true,
        exportDir: dir,
        ...(s.exportRunning ? {} : { exportSummary: null, exportError: null, exportProgress: null }),
      });
    },

    closeExportPanel() {
      set({ exportOpen: false });
    },

    setExportDir(dir) {
      set({ exportDir: dir });
    },

    setExportFormat(format) {
      set({ exportFormat: format });
    },

    setExportSizeMode(mode) {
      set({ exportSizeMode: mode });
    },
    setExportPresetId(id) {
      set({ exportPresetId: id, exportSizeMode: "preset" });
    },
    setCustomMaxDimension(value) {
      set({ customMaxDimension: Math.round(Math.min(16384, Math.max(256, value || 2560))) });
    },
    setTargetSizeMb(value) {
      set({ targetSizeMb: Math.min(50, Math.max(0.2, Number.isFinite(value) ? value : 2)) });
    },
    setJpegQuality(value) {
      set({ jpegQuality: Math.round(Math.min(100, Math.max(75, value))) });
    },
    setNamingMode(mode) {
      set({ namingMode: mode });
    },
    setNamingTemplate(value) {
      set({ namingTemplate: value });
    },
    setExportScope(scope) {
      set({ exportScope: scope });
    },
    setPhotoFilter(filter) {
      set({ photoFilter: filter });
    },

    setPreserveCamera(value) {
      set({ preserveCamera: value });
    },

    setPreserveCopyright(value) {
      set({ preserveCopyright: value });
    },

    async runExport(itemsOverride) {
      const s = get();
      if (s.exportRunning || !s.template || s.photos.length === 0) return;
      const dir = s.exportDir || s.appInfo?.defaultExportDir || "";
      if (!dir) {
        get().pushToast({ tone: "error", title: "请选择导出位置" });
        return;
      }
      if (!s.exportDir) set({ exportDir: dir });
      const scopedPhotos = itemsOverride
        ? null
        : s.exportScope === "active" && s.activePath
          ? s.photos.filter((p) => p.path === s.activePath)
          : s.exportScope === "filtered"
            ? filterPhotosForScope(s.photos, s.photoFilter, s.compositions)
            : s.photos;
      const items = itemsOverride ?? (scopedPhotos ?? []).map((photo) => {
        const { template: _omit, ...sceneRest } = buildSceneRequest(s, photo, false);
        void _omit;
        return { path: photo.path, scene: sceneRest };
      });
      if (items.length === 0) {
        get().pushToast({ tone: "warning", title: "当前范围内没有可导出的照片" });
        return;
      }
      const sizing = resolveExportSizing(s);
      const request: ExportRequest = {
        items,
        template: itemsOverride ? (s.lastExportRequest?.template ?? s.template) : s.template,
        dir,
        format: s.exportFormat,
        templateName: s.template.name || "MarginS",
        preserveCamera: s.preserveCamera,
        preserveCopyright: s.preserveCopyright,
        maxDimension: sizing.maxDimension,
        maxWidth: sizing.maxWidth,
        targetBytes: sizing.targetBytes,
        jpegQuality: s.jpegQuality,
        namingMode: s.namingMode,
        namingTemplate: s.namingTemplate,
      };
      set({
        exportRunning: true,
        exportCancelling: false,
        exportSummary: null,
        exportError: null,
        exportProgress: null,
        lastExportRequest: request,
      });
      try {
        const summary = await bridge.exportPhotos(request);
        set({ exportSummary: summary, exportRunning: false, exportCancelling: false });
        if (summary.failed === 0 && !summary.cancelled) {
          get().pushToast({
            tone: "success",
            title: `已导出 ${summary.succeeded} 张`,
            message: summary.dir,
            action: { label: "打开所在文件夹", kind: "openFolder", target: summary.dir },
            duration: 8000,
          });
        } else {
          get().pushToast({
            tone: summary.cancelled ? "warning" : "warning",
            title: summary.cancelled
              ? `导出已取消 · 成功 ${summary.succeeded} 张`
              : `成功 ${summary.succeeded} 张，失败 ${summary.failed} 张`,
            message: summary.dir,
            action: { label: "打开所在文件夹", kind: "openFolder", target: summary.dir },
            duration: 9000,
          });
        }
      } catch (err) {
        const message = describeError(err);
        set({ exportError: message, exportRunning: false, exportCancelling: false });
        get().pushToast({ tone: "error", title: "导出失败", message, duration: 8000 });
      }
    },

    async retryFailedExport() {
      const s = get();
      const last = s.lastExportRequest;
      const summary = s.exportSummary;
      if (!last || !summary || s.exportRunning) return;
      const failedPaths = new Set(summary.items.filter((it) => !it.success && !it.skipped).map((it) => it.sourcePath));
      const retryItems = last.items.filter((it) => failedPaths.has(it.path));
      if (retryItems.length === 0) return;
      await get().runExport(retryItems);
    },

    async copyActiveToClipboard() {
      const s = get();
      const photo = activePhotoOf(s);
      if (!photo || !s.template || s.clipboardBusy) return;
      set({ clipboardBusy: true });
      try {
        await bridge.copyPhotoToClipboard(photo.path, buildSceneRequest(s, photo, false), 2560);
        get().pushToast({
          tone: "success",
          title: "成品已复制到剪贴板",
          message: "长边不超过 2560 px，可直接粘贴到微信、聊天窗口或图像软件。",
          duration: 3600,
        });
      } catch (err) {
        get().pushToast({ tone: "error", title: "复制到剪贴板失败", message: describeError(err), duration: 6000 });
      } finally {
        set({ clipboardBusy: false });
      }
    },

    async pasteFromClipboard() {
      const s = get();
      if (s.importing || s.clipboardBusy) return;
      set({ clipboardBusy: true });
      try {
        const info = await bridge.readClipboardImage();
        const current = get();
        if (!current.photos.some((p) => p.path === info.path)) {
          set({ photos: [...current.photos, info], activePath: info.path });
        } else {
          set({ activePath: info.path });
        }
        void get().loadThumbnails([info.path]);
        get().pushToast({
          tone: "success",
          title: "已粘贴剪贴板图片",
          message: info.fileName,
          duration: 3200,
        });
      } catch (err) {
        get().pushToast({ tone: "warning", title: "未粘贴图片", message: describeError(err), duration: 5200 });
      } finally {
        set({ clipboardBusy: false });
      }
    },

    async cancelExport() {
      if (!get().exportRunning) return;
      set({ exportCancelling: true });
      try {
        await bridge.cancelExport();
      } catch (err) {
        set({ exportCancelling: false });
        get().pushToast({ tone: "error", title: "取消导出失败", message: describeError(err) });
      }
    },

    setExportProgress(progress) {
      set({ exportProgress: progress });
    },

    async saveAsTemplate(name) {
      const s = get();
      if (!s.template) return false;
      const trimmed = name.trim();
      if (!trimmed) {
        get().pushToast({ tone: "warning", title: "请输入模板名称" });
        return false;
      }
      try {
        const base = s.template;
        const template = makeCustomTemplate(base, trimmed, s.params);
        const previewPng = await capturePreviewPng(s);
        const saved = await bridge.saveUserTemplate({ template, previewPng });
        await get().refreshTemplates();
        const params = defaultParams(saved);
        if (saved.id === "cinema-black" && !s.barsUnlinked) params.bottomBarRatio = params.barRatio;
        pushStandaloneHistory({
          templateId: saved.id,
          template: saved,
          params,
          barsUnlinked: false,
        }, `保存模板：${saved.name}`);
        get().pushToast({
          tone: "success",
          title: `已保存为我的模板「${saved.name}」`,
          duration: 3600,
        });
        return true;
      } catch (err) {
        get().pushToast({ tone: "error", title: "保存模板失败", message: describeError(err), duration: 7000 });
        return false;
      }
    },

    async saveCurrentTemplate() {
      const s = get();
      if (!s.template) return false;
      if (s.templates.find((t) => t.template.id === s.templateId)?.builtin) return get().saveAsTemplate(s.template.name);
      try {
        const updated = makeCustomTemplate(s.template, s.template.name, s.params, s.template.id);
        let previewPng: number[] | null = null;
        try {
          previewPng = await capturePreviewPng(s);
        } catch {
          previewPng = null;
        }
        const saved = await bridge.saveUserTemplate({ template: updated, previewPng });
        await get().refreshTemplates();
        const params = defaultParams(saved);
        if (saved.id === "cinema-black" && !s.barsUnlinked) params.bottomBarRatio = params.barRatio;
        pushStandaloneHistory({ template: saved, params }, "保存模板修改");
        get().pushToast({ tone: "success", title: `已保存模板「${saved.name}」`, duration: 3200 });
        return true;
      } catch (err) {
        get().pushToast({ tone: "error", title: "保存模板失败", message: describeError(err), duration: 7000 });
        return false;
      }
    },

    async renameUserTemplate(id, newName) {
      const trimmed = newName.trim();
      if (!trimmed) {
        get().pushToast({ tone: "warning", title: "模板名称不能为空" });
        return false;
      }
      try {
        const updated = await bridge.renameUserTemplate(id, trimmed);
        await get().refreshTemplates();
        set((s) => (s.templateId === id ? { template: { ...s.template as Template, name: updated.name } } : {}));
        get().pushToast({ tone: "success", title: `已重命名为「${updated.name}」`, duration: 3000 });
        return true;
      } catch (err) {
        get().pushToast({ tone: "error", title: "重命名失败", message: describeError(err) });
        return false;
      }
    },

    async deleteUserTemplate(id) {
      const s = get();
      const entry = s.templates.find((t) => t.template.id === id);
      if (entry?.builtin) {
        get().pushToast({ tone: "warning", title: "内置模板不可删除" });
        return false;
      }
      try {
        await bridge.deleteUserTemplate(id);
        await get().refreshTemplates();
        if (get().templateId === id) {
          const fallback = get().templates.find((t) => t.template.id === "blur-frame") ?? get().templates[0];
          if (fallback) {
            const template = cloneTemplate(fallback.template);
            const ts = templateTextStyle(template);
            const applied = applyTemplateToStyle(template);
            set((st) => ({
              templateId: template.id,
              template,
              params: applied.params,
              barsUnlinked: false,
              textFont: st.fontCustomized ? st.textFont : { ...ts.font, fallback: [...ts.font.fallback] },
              textColor: st.colorCustomized ? st.textColor : ts.color,
              past: [],
              future: [],
              dragBefore: null,
            }));
          }
        }
        get().pushToast({ tone: "success", title: "已删除模板", duration: 3000 });
        return true;
      } catch (err) {
        get().pushToast({ tone: "error", title: "删除模板失败", message: describeError(err) });
        return false;
      }
    },

    async importTemplates(paths) {
      if (paths.length === 0) return;
      try {
        const results = await bridge.importTemplateFiles(paths);
        await get().refreshTemplates();
        const ok = results.filter((r) => r.ok);
        const bad = results.filter((r) => !r.ok);
        if (ok.length > 0) {
          get().pushToast({
            tone: "success",
            title: `已导入 ${ok.length} 个模板`,
            message: ok.map((r) => r.template?.name).filter(Boolean).join("、"),
            duration: 4200,
          });
        }
        if (bad.length > 0) {
          get().pushToast({
            tone: "error",
            title: `${bad.length} 个模板未能导入`,
            message: bad.map((r) => `${r.path.split(/[\\/]/).pop()}：${r.error ?? "未知错误"}`).join("；"),
            duration: 8000,
          });
        }
      } catch (err) {
        get().pushToast({ tone: "error", title: "导入模板失败", message: describeError(err) });
      }
    },

    async exportTemplate(id, dest) {
      try {
        const finalPath = await bridge.exportTemplateFile(id, dest);
        get().pushToast({
          tone: "success",
          title: "模板已导出",
          message: finalPath,
          action: { label: "在文件夹中显示", kind: "revealFile", target: finalPath },
          duration: 6000,
        });
      } catch (err) {
        get().pushToast({ tone: "error", title: "导出模板失败", message: describeError(err) });
      }
    },
  };
});

function bottomSpecClamp(template: Template, value: number): number {
  const spec = template.params.bottomBarRatio;
  return spec ? clampParam(spec, value) : value;
}

function normalizeHex(hex: string): string {
  let h = hex.trim();
  if (!h.startsWith("#")) h = `#${h}`;
  if (/^#[0-9a-fA-F]{6}$/.test(h)) return h.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(h)) {
    const r = h[1];
    const g = h[2];
    const b = h[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return "#FFFFFF";
}

export function buildExportRequestFromState(s: AppState): ExportRequest | null {
  if (!s.template || s.photos.length === 0) return null;
  const dir = s.exportDir || s.appInfo?.defaultExportDir || "";
  return {
    items: s.photos.map((photo) => ({ path: photo.path, scene: buildSceneRequest(s, photo, false) })),
    dir,
    format: s.exportFormat,
    templateName: s.template.name || "MarginS",
    preserveCamera: s.preserveCamera,
    preserveCopyright: s.preserveCopyright,
  };
}

export type { FontSpec, Template, SystemFont, Toast, ToastAction };
export { cameraKey, estimateCaptionPx };
