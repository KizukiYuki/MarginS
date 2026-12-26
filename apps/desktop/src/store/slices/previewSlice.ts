import {
  clampParam,
  cloneTemplate,
  defaultParams,
  estimateCaptionPx,
  makeCustomTemplate,
  normalizeParams,
  templateTextStyle,
  cameraKey,
} from "../../lib/templates";
import type {
  AppInfo, Composition, ExportItem, ExportNamingMode, ExportPresetId, ExportProgress, ExportRequest, ExportScope,
  ExportSizeMode, ExportSummary, FontRequest, FontSpec, PhotoInfo, PhotoMetadata, PreviewHeader, SceneRequest,
  SessionFile, SolvedLayout, SystemFont, Template, TemplateEntry, TextLayerSpec, TextResolved, Toast, ToastAction,
  PersistedSettings, PhotoFilter, ThemeMode, UiFontScale, GalleryOriginRect, TextLayerOverride, PhotoOverrideEntry,
  CustomLogoInfo, LogoStyleSettings, ExportDirStrategy, RecipePreset,
} from "../../types";
import {
  clampUiScale,
  normalizeUiFontScale,
} from "../../lib/appearance";
import {
  bridge,
  describeError,
} from "../../lib/bridge";
import {
  CURRENT_ONBOARDING_VERSION,
  resolveOnboardingClose,
} from "../../lib/coachMarks";
import {
  isDefaultCropComposition,
  normalizeCropComposition,
} from "../../lib/cropGeometry";
import {
  persistSessionNow,
  persistSettingsNow,
} from "../../lib/persistence";
import {
  resetPreviewScheduler,
  schedulePreview,
} from "../../lib/previewScheduler";
import {
  composeSceneTextOverrides,
} from "../../lib/sceneOverrides";
import {
  SHORTCUT_MAP,
  sanitizeShortcutOverrides,
  type ShortcutActionId,
  validateShortcutChord,
} from "../../lib/shortcuts";
import {
  resolveExportScopePhotos,
} from "../../lib/workflow";
import {
  nextZoomView,
} from "../../lib/zoom";
import type { SliceDeps } from "./types";
import type { AppState } from "../useAppStore";
import {
  DEFAULT_COMPOSITION,
  clampComposition,
  activePhotoOf,
  buildSceneRequest,
  filterPhotosForScope,
  resolveExportSizing,
  fetchThumbUrls,
  fetchTemplatePreviewUrls,
  capturePreviewPng,
  persistUserRecipes,
} from "../useAppStore";
import {
  applyHistoryEntry,
  buildHistoryEntry,
  captureEditorSnapshot,
  inferHistoryLabel,
  mergePastEntry,
} from "../historyCore";
import { bottomSpecClamp, normalizeHex, nextToastId } from "../storeUtils";

export function createPreviewSlice(deps: SliceDeps): Pick<AppState, "setPreviewPending" | "setPreviewResult" | "setPreviewError" | "setFitView" | "setActualSize" | "setCanvasFitScale" | "stepZoom" | "setZoomValue" | "setPan" | "loadThumbnails"> {
  const { set, get } = deps;

  return {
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
      const fb = header.texts.some((t) => t.diagnostics.fallbackUsed || t.diagnostics.missingGlyphs > 0 || !t.diagnostics.primaryFound);
      const prevFb = get().fontFallbackByPath[photoPath];
      set({
        ...(fb !== prevFb ? { fontFallbackByPath: { ...get().fontFallbackByPath, [photoPath]: fb } } : {}),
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

    async loadThumbnails(paths) {
      const missing = paths.filter((p) => !get().thumbUrls[p]);
      if (missing.length === 0) return;
      const photos = get().photos.filter((p) => missing.includes(p.path));
      const urls = await fetchThumbUrls(photos);
      set((s) => ({ thumbUrls: { ...s.thumbUrls, ...urls } }));
    },
  };
}
