import { create } from "zustand";
import { withPhotoIndex } from "./selectors";
import { createEditorSlice } from "./slices/editorSlice";
import { createHistorySlice } from "./slices/historySlice";
import { createPhotosSlice } from "./slices/photosSlice";
import { createPreviewSlice } from "./slices/previewSlice";
import { createExportSlice } from "./slices/exportSlice";
import { createTemplateSlice } from "./slices/templateSlice";
import { createSettingsSlice } from "./slices/settingsSlice";
import type { SliceDeps } from "./slices/types";

import { clampUiScale, normalizeUiFontScale } from "../lib/appearance";
import { bridge, describeError } from "../lib/bridge";
import { persistSessionNow, persistSettingsNow } from "../lib/persistence";
import { nextZoomView } from "../lib/zoom";
import { isDefaultCropComposition, normalizeCropComposition } from "../lib/cropGeometry";
import { resetPreviewScheduler, schedulePreview } from "../lib/previewScheduler";
import { sanitizeShortcutOverrides, validateShortcutChord, SHORTCUT_MAP, type ShortcutActionId } from "../lib/shortcuts";
import { CURRENT_ONBOARDING_VERSION, resolveOnboardingClose } from "../lib/coachMarks";
import { resolveExportScopePhotos } from "../lib/workflow";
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
  TextLayerOverride,
  PhotoOverrideEntry,
  CustomLogoInfo,
  LogoStyleSettings,
  ExportDirStrategy,
  RecipePreset,
} from "../types";

export type PanelTab = "border" | "text" | "photo";

export interface CanvasView {
  fit: boolean;
  /** CSS pixels per logical canvas pixel when not in fit mode. */
  zoom: number;
  panX: number;
  panY: number;
}

export type { HistoryEntry, EditorSnapshot } from "./historyCore";
import {
  applyHistoryEntry as applyHistoryEntryCore,
  buildHistoryEntry as buildHistoryEntryCore,
  captureEditorSnapshot as captureSnapshotCore,
  inferHistoryLabel,
  mergePastEntry,
  shouldStartCoalescePush,
  type EditorSnapshot,
  type HistoryEntry,
} from "./historyCore";
import { composeSceneTextOverrides } from "../lib/sceneOverrides";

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
  extra?: { flaggedPaths?: string[]; photoOverrides?: Record<string, PhotoOverrideEntry> },
): PhotoInfo[] {
  switch (filter) {
    case "flagged":
      return photos.filter((p) => (extra?.flaggedPaths ?? []).includes(p.path));
    case "landscape":
      return photos.filter((p) => p.width > p.height);
    case "portrait":
      return photos.filter((p) => p.height > p.width);
    case "noExif":
      return photos.filter((p) => !p.metadata.hasExif);
    case "custom":
      return photos.filter((p) => !isDefaultCropComposition(compositions[p.path]) || Boolean(extra?.photoOverrides && Object.keys(extra.photoOverrides[p.path] ?? {}).length > 0));
    default:
      return photos;
  }
}

export const DEFAULT_COMPOSITION: Composition = { zoom: 1, centerX: 0.5, centerY: 0.5, angle: 0, cropRatio: null };

export function clampComposition(c: Partial<Composition> | null | undefined): Composition {
  return normalizeCropComposition(c);
}

export const SETTINGS_VERSION = 5;

export function emptySettings(): PersistedSettings {
  return {
    version: SETTINGS_VERSION,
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
    onboardingVersion: 0,
    onboardingDismissed: false,
    shortcuts: {},
    brandLogoEnabled: false,
    brandLogoPosition: "topLeft",
    brandLogoSize: 0.032,
    brandLogoOpacity: 0.85,
    brandLogoTint: "auto",
    customLogoEnabled: false,
    customLogoPosition: "bottomRight",
    customLogoSize: 0.035,
    customLogoOpacity: 1,
    customLogoTint: "none",
    exportDirStrategy: "fixed",
    exportSubdirName: "framed",
  };
}

export function normalizeSettings(raw: unknown): PersistedSettings {
  const base = emptySettings();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const r = raw as Partial<PersistedSettings> & Record<string, unknown>;
  const themeMode: ThemeMode =
    r.themeMode === "light" || r.themeMode === "dark" || r.themeMode === "system" ? r.themeMode : "system";
  const exportSizeMode: ExportSizeMode =
    r.exportSizeMode === "preset" || r.exportSizeMode === "custom" || r.exportSizeMode === "targetSize" ? r.exportSizeMode : "original";
  const exportPresetId: ExportPresetId =
    typeof r.exportPresetId === "string" && r.exportPresetId in EXPORT_PRESETS ? (r.exportPresetId as ExportPresetId) : "xiaohongshu";
  const namingMode: ExportNamingMode =
    r.namingMode === "original" || r.namingMode === "custom" ? r.namingMode : "template";
  const rawVersion = typeof r.version === "number" && Number.isFinite(r.version) ? r.version : null;
  const hasOnb = typeof r.onboardingVersion === "number" && Number.isFinite(r.onboardingVersion) && r.onboardingVersion >= 0;
  const onboardingVersion =
    rawVersion !== null && rawVersion < 4
      ? hasOnb
        ? Math.floor(r.onboardingVersion as number)
        : 1
      : hasOnb
        ? Math.floor(r.onboardingVersion as number)
        : rawVersion === null
          ? 1
          : 0;
  const clamp01 = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0.05, v)) : d);
  return {
    version: SETTINGS_VERSION,
    onboardingVersion,
    onboardingDismissed: Boolean(r.onboardingDismissed),
    shortcuts: sanitizeShortcutOverrides(r.shortcuts),
    brandLogoEnabled: Boolean(r.brandLogoEnabled),
    brandLogoPosition: typeof r.brandLogoPosition === "string" ? r.brandLogoPosition : "topLeft",
    brandLogoSize: typeof r.brandLogoSize === "number" ? Math.min(0.12, Math.max(0.01, r.brandLogoSize)) : 0.032,
    brandLogoOpacity: clamp01(r.brandLogoOpacity, 0.85),
    brandLogoTint: typeof r.brandLogoTint === "string" ? r.brandLogoTint : "auto",
    customLogoEnabled: Boolean(r.customLogoEnabled),
    customLogoPosition: typeof r.customLogoPosition === "string" ? r.customLogoPosition : "bottomRight",
    customLogoSize: typeof r.customLogoSize === "number" ? Math.min(0.2, Math.max(0.01, r.customLogoSize)) : 0.035,
    customLogoOpacity: clamp01(r.customLogoOpacity, 1),
    customLogoTint: typeof r.customLogoTint === "string" ? r.customLogoTint : "none",
    exportDirStrategy: r.exportDirStrategy === "photoSubdir" ? "photoSubdir" : "fixed",
    exportSubdirName: typeof r.exportSubdirName === "string" && r.exportSubdirName.trim() ? r.exportSubdirName.slice(0, 40) : "framed",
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
    version: 3,
    photoOverrides: r.photoOverrides && typeof r.photoOverrides === "object" ? (r.photoOverrides as Record<string, PhotoOverrideEntry>) : {},
    flaggedPaths: Array.isArray(r.flaggedPaths) ? r.flaggedPaths.filter((x): x is string => typeof x === "string") : [],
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
  return captureSnapshotCore(s);
}
function buildHistoryEntry(label: string, before: EditorSnapshot, next: AppState): HistoryEntry | null {
  return buildHistoryEntryCore(label, before, next);
}
function applyHistoryEntry(s: AppState, entry: HistoryEntry, direction: "undo" | "redo"): Partial<AppState> {
  return applyHistoryEntryCore(s, entry, direction);
}

export function buildMetadata(
  photo: PhotoInfo,
  aliases: Record<string, string>,
  lensAliases: Record<string, string> = {},
  photoCameraOverride?: string,
): PhotoMetadata {
  const key = cameraKey(photo);
  const alias = aliases[key]?.trim();
  const lensKey = (photo.metadata.lens ?? "").trim().toUpperCase();
  const lensAlias = lensKey ? lensAliases[lensKey]?.trim() : "";
  return {
    ...photo.metadata,
    cameraOverride: photoCameraOverride?.trim() ? photoCameraOverride.trim() : alias ? alias : null,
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
  const photoOv = state.photoOverrides[photo.path];
  const textSynth = composeSceneTextOverrides({
    template,
    primary: {
      visible: state.textVisible,
      content: state.textContent,
      font: state.textFont,
      color: state.textColor,
      opacity: state.textOpacity,
      autoFit: state.textAutoFit,
      letterSpacingEm: state.textLetterSpacingEm,
    },
    layerTextStyles: state.layerTextStyles,
    photoTextOverrides: photoOv?.text,
    captionPx,
  });
  const metadata = buildMetadata(photo, state.cameraAliases, state.lensAliases, photoOv?.cameraAlias);
  return {
    template,
    params: { ...state.params },
    text: textSynth.text,
    ...(textSynth.textLayers ? { textLayers: textSynth.textLayers } : {}),
    ...(state.brandLogoEnabled
      ? { brandLogo: { enabled: true, position: state.brandLogoPosition, sizeRatio: state.brandLogoSize, opacity: state.brandLogoOpacity, tint: state.brandLogoTint } }
      : {}),
    ...(state.customLogoEnabled && state.customLogoInfo
      ? { customLogo: { enabled: true, position: state.customLogoPosition, sizeRatio: state.customLogoSize, opacity: state.customLogoOpacity, tint: state.customLogoTint === "none" ? null : state.customLogoTint, aspect: state.customLogoInfo.aspect } }
      : {}),
    author: state.author,
    metadata,
    source: { width: photo.width, height: photo.height },
    composition,
    preview,
  };
}

export function buildSettingsPayload(s: AppState): PersistedSettings {
  return {
    version: SETTINGS_VERSION,
    shortcuts: { ...s.shortcutOverrides },
    onboardingVersion: s.onboardingVersion,
    onboardingDismissed: s.onboardingDismissed,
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
    brandLogoEnabled: s.brandLogoEnabled,
    brandLogoPosition: s.brandLogoPosition,
    brandLogoSize: s.brandLogoSize,
    brandLogoOpacity: s.brandLogoOpacity,
    brandLogoTint: s.brandLogoTint,
    customLogoEnabled: s.customLogoEnabled,
    customLogoPosition: s.customLogoPosition,
    customLogoSize: s.customLogoSize,
    customLogoOpacity: s.customLogoOpacity,
    customLogoTint: s.customLogoTint,
    exportDirStrategy: s.exportDirStrategy,
    exportSubdirName: s.exportSubdirName,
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
  const photoOverrides: Record<string, PhotoOverrideEntry> = {};
  const flaggedPaths: string[] = [];
  if (restore) {
    for (const [path, ov] of Object.entries(s.photoOverrides)) {
      if (pathSet.has(path)) photoOverrides[path] = ov;
    }
    for (const p of s.flaggedPaths) {
      if (pathSet.has(p)) flaggedPaths.push(p);
    }
  }
  return {
    version: 3,
    photoOverrides,
    flaggedPaths,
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

export { activePhotoOf, bottomSpecClamp, normalizeHex, nextToastId } from "./storeUtils";
import { activePhotoOf, bottomSpecClamp, normalizeHex, nextToastId } from "./storeUtils";

export function textLayerOf(layout: SolvedLayout | undefined | null): TextResolved | null {
  if (!layout) return null;
  return (layout.layers.find((l) => l.kind === "text") as TextResolved | undefined) ?? null;
}

export async function fetchThumbUrls(photos: PhotoInfo[]): Promise<Record<string, string>> {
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
export async function capturePreviewPng(state: AppState): Promise<number[] | null> {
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

export async function fetchTemplatePreviewUrls(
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
  photosByPath: Record<string, PhotoInfo>;
  photoOrder: string[];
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
  activeTextLayerId: string | null;
  layerTextStyles: Record<string, TextLayerOverride>;
  photoOverrides: Record<string, PhotoOverrideEntry>;
  fontFallbackByPath: Record<string, boolean>;
  flaggedPaths: string[];
  selectedPaths: string[];
  anchorPath: string | null;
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
  customLogoInfo: CustomLogoInfo | null;
  exportDirStrategy: ExportDirStrategy;
  exportSubdirName: string;
  presets: RecipePreset[];
  activePresetId: string | null;
  restorePhotosOnLaunch: boolean;
  themeMode: ThemeMode;
  uiScale: number;
  uiFontScale: UiFontScale;
  reduceMotion: boolean;
  shortcutOverrides: Record<string, string | null>;
  onboardingVersion: number;
  onboardingDismissed: boolean;
  onboardingActive: boolean;
  onboardingPhase: "import" | "photo";
  onboardingStep: number;
  onboardingManual: boolean;
  onboardingNoRemindDraft: boolean;
  onboardingSessionClosed: boolean;
  recordingActionId: ShortcutActionId | null;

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
  setShortcutOverride: (id: ShortcutActionId, chord: string | null) => void;
  resetShortcutOverride: (id: ShortcutActionId) => void;
  resetAllShortcutOverrides: () => void;
  applyShortcutOverridesMap: (next: Record<string, string | null>) => void;
  setRecordingActionId: (id: ShortcutActionId | null) => void;
  startOnboarding: (manual: boolean) => void;
  nextOnboardingStep: () => void;
  prevOnboardingStep: () => void;
  closeOnboarding: () => void;
  finishOnboarding: () => void;
  setOnboardingNoRemind: (value: boolean) => void;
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
  setActiveTextLayer: (id: string | null) => void;
  setLayerTextStyle: (layerId: string, patch: Partial<TextLayerOverride>) => void;
  setLayerTextStyleLive: (layerId: string, patch: Partial<TextLayerOverride>) => void;
  resetLayerTextStyle: (layerId: string) => void;
  setLogoStyle: (patch: Partial<LogoStyleSettings>) => void;
  applyCustomLogoFile: (path: string) => Promise<boolean>;
  clearCustomLogo: () => Promise<void>;
  togglePhotoFlag: (path: string) => void;
  selectPhotoClick: (path: string, opts?: { toggle?: boolean; range?: boolean }) => void;
  selectAllPhotos: () => void;
  clearSelection: () => void;
  setPhotoTextOverride: (path: string, layerId: string, patch: Partial<TextLayerOverride>) => void;
  setPhotoCameraAliasOverride: (path: string, alias: string) => void;
  clearPhotoOverrides: (path: string) => void;
  applyCompositionBatch: (target: "all" | "selected", opts?: { ratio?: number | null }) => void;
  resetCompositionBatch: (target: "all" | "selected") => void;
  applyRecipePreset: (id: string) => void;
  saveCurrentAsRecipe: (name: string) => Promise<boolean>;
  deleteRecipe: (id: string) => Promise<void>;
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
  setExportDirStrategy: (strategy: ExportDirStrategy) => void;
  setExportSubdirName: (name: string) => void;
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


export function buildBuiltinRecipePresets(templates: TemplateEntry[]): RecipePreset[] {
  const findT = (id: string) => templates.find((t) => t.template.id === id)?.template ?? templates[0]?.template;
  const make = (id: string, name: string, tpl: Template | undefined, exportCfg: RecipePreset["export"]): RecipePreset | null => {
    if (!tpl) return null;
    const ts = templateTextStyle(tpl);
    const dp = defaultParams(tpl);
    if (tpl.id === "cinema-black" && dp.bottomBarRatio !== undefined) dp.bottomBarRatio = dp.barRatio;
    return {
      id,
      name,
      builtin: true,
      template: cloneTemplate(tpl),
      params: dp,
      barsUnlinked: false,
      text: {
        content: ts.content,
        visible: true,
        font: { ...ts.font, fallback: [...ts.font.fallback] },
        fontCustomized: false,
        color: ts.color,
        colorCustomized: false,
        opacity: ts.opacity,
        autoFit: ts.autoFit,
        letterSpacingEm: 0,
      },
      export: exportCfg,
    };
  };
  const baseExp: RecipePreset["export"] = {
    format: "jpeg",
    quality: 95,
    sizeMode: "original",
    presetId: "xiaohongshu",
    customMaxDimension: 2560,
    targetSizeMb: 2,
    namingMode: "template",
    namingTemplate: "MarginS_{seq}",
    preserveCamera: false,
    preserveCopyright: false,
    dirStrategy: "fixed",
    subdirName: "framed",
  };
  return [
    make("builtin-archive", "默认（原尺寸存档）", findT("white-paper"), { ...baseExp }),
    make("builtin-social-2560", "社交分享 2560（原图 framed/ 子目录）", findT("white-paper"), {
      ...baseExp,
      quality: 92,
      sizeMode: "preset",
      presetId: "xiaohongshu",
      dirStrategy: "photoSubdir",
      subdirName: "framed",
    }),
  ].filter((p): p is RecipePreset => Boolean(p));
}

export async function persistUserRecipes(list: RecipePreset[]): Promise<void> {
  const userOnly = list.filter((p) => !p.builtin).map((p) => JSON.parse(JSON.stringify(p)) as RecipePreset);
  try {
    await bridge.savePresets(userOnly);
  } catch {
    /* ignore best-effort */
  }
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
      past: mergePastEntry(s.past, entry, true),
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
    const shouldPush = shouldStartCoalescePush(s.lastCoalesceKey, key, now, s.lastCoalesceAt, Boolean(s.coalesceBase));
    const before = shouldPush ? captureEditorSnapshot(s) : (s.coalesceBase as EditorSnapshot);
    const nextState = { ...s, ...patch } as AppState;
    const entry = buildHistoryEntry(inferHistoryLabel(patch), before, nextState);
    const past = mergePastEntry(s.past, entry, shouldPush);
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
      past: mergePastEntry(s.past, entry, true),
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

  const sliceDeps: SliceDeps = {
    set: (partial) => set(partial),
    get,
    commitPatch,
    livePatch,
    coalescePatch,
    pushStandaloneHistory,
    showHistoryNotice,
    applyTemplateToStyle,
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
    photosByPath: {},
    photoOrder: [],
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
    activeTextLayerId: null,
    layerTextStyles: {},
    photoOverrides: {},
    fontFallbackByPath: {},
    flaggedPaths: [],
    selectedPaths: [],
    anchorPath: null,
    brandLogoEnabled: false,
    brandLogoPosition: "topLeft",
    brandLogoSize: 0.032,
    brandLogoOpacity: 0.85,
    brandLogoTint: "auto",
    customLogoEnabled: false,
    customLogoPosition: "bottomRight",
    customLogoSize: 0.035,
    customLogoOpacity: 1,
    customLogoTint: "none",
    customLogoInfo: null,
    exportDirStrategy: "fixed",
    exportSubdirName: "framed",
    presets: [],
    activePresetId: null,
    confirmOnClose: true,
    restorePhotosOnLaunch: false,
    themeMode: "system",
    uiScale: 1,
    uiFontScale: "standard",
    reduceMotion: false,
    shortcutOverrides: {},
    onboardingVersion: 0,
    onboardingDismissed: false,
    onboardingActive: false,
    onboardingPhase: "import",
    onboardingStep: 0,
    onboardingManual: false,
    onboardingNoRemindDraft: false,
    onboardingSessionClosed: false,
    recordingActionId: null,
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
        const customLogoInfo = await Promise.resolve(bridge.getCustomLogo?.() ?? null).catch(() => null);
        const userPresetsRaw = await Promise.resolve(bridge.loadPresets?.() ?? []).catch(() => []);
        const templates = templateEntries;
        if (templates.length === 0) throw new Error("未加载到任何边框模板");
        const previewUrls = await fetchTemplatePreviewUrls(templates, {});

        const builtInPresets = buildBuiltinRecipePresets(templates);
        const recipePresets = [...builtInPresets, ...(Array.isArray(userPresetsRaw) ? userPresetsRaw.filter((p) => p && typeof p.id === "string" && !p.builtin) : [])];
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
          ...withPhotoIndex(photos),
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
          brandLogoEnabled: settings.brandLogoEnabled,
          brandLogoPosition: settings.brandLogoPosition,
          brandLogoSize: settings.brandLogoSize,
          brandLogoOpacity: settings.brandLogoOpacity,
          brandLogoTint: settings.brandLogoTint,
          customLogoEnabled: settings.customLogoEnabled && Boolean(customLogoInfo),
          customLogoPosition: settings.customLogoPosition,
          customLogoSize: settings.customLogoSize,
          customLogoOpacity: settings.customLogoOpacity,
          customLogoTint: settings.customLogoTint,
          customLogoInfo,
          exportDirStrategy: settings.exportDirStrategy,
          exportSubdirName: settings.exportSubdirName,
          presets: recipePresets,
          photoOverrides: session?.photoOverrides ?? {},
          flaggedPaths: session?.flaggedPaths ?? [],
          selectedPaths: activePath ? [activePath] : [],
          anchorPath: activePath,
          confirmOnClose: settings.confirmOnClose,
          restorePhotosOnLaunch: settings.restorePhotosOnLaunch,
          themeMode: settings.themeMode,
          uiScale: settings.uiScale,
          uiFontScale: settings.uiFontScale,
          reduceMotion: settings.reduceMotion,
          shortcutOverrides: settings.shortcuts,
          onboardingVersion: settings.onboardingVersion,
          onboardingDismissed: settings.onboardingDismissed,
          onboardingNoRemindDraft: settings.onboardingDismissed,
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
    ...createEditorSlice(sliceDeps),
    ...createHistorySlice(sliceDeps),
    ...createPhotosSlice(sliceDeps),
    ...createPreviewSlice(sliceDeps),
    ...createExportSlice(sliceDeps),
    ...createTemplateSlice(sliceDeps),
    ...createSettingsSlice(sliceDeps),
  };
});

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
