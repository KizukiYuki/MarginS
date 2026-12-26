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

export function createEditorSlice(deps: SliceDeps): Pick<AppState, "setActiveTab" | "setGalleryOpen" | "openGallery" | "clearGalleryOrigin" | "openSettings" | "closeSettings" | "toggleSettings" | "openExitConfirm" | "closeExitConfirm" | "setExitSaveError" | "setParamLive" | "setParamDirect" | "commitInteraction" | "resetParams" | "setBarsUnlinked" | "updateTextContent" | "commitTextContent" | "setTextVisible" | "setTextAutoFit" | "setTextOpacityLive" | "setLetterSpacingLive" | "updateTextColor" | "setTextColorDirect" | "resetTextColor" | "setFont" | "useTemplateDefaultFont" | "toggleFavoriteFont" | "refreshFonts" | "updateAuthor" | "commitAuthor" | "appendCopyright" | "updateCameraAlias" | "clearCameraAlias" | "updateLensAlias" | "clearLensAlias" | "pushToast" | "dismissToast" | "setActiveTextLayer" | "setLayerTextStyle" | "setLayerTextStyleLive" | "resetLayerTextStyle"> {
  const { set, get, commitPatch, livePatch, coalescePatch, applyTemplateToStyle } = deps;

  return {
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
        past: mergePastEntry(s.past, entry, true),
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

    pushToast(toast) {
      const id = nextToastId();
      set((s) => ({ toasts: [...s.toasts.slice(-4), { ...toast, id }] }));
      return id;
    },

    dismissToast(id) {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },

    setActiveTextLayer(id) {
      set(id ? { activeTextLayerId: id, activeTab: "text" } : { activeTextLayerId: null });
    },

    setLayerTextStyle(layerId, patch) {
      commitPatch((s) => {
        const cur = s.layerTextStyles[layerId] ?? {};
        const merged: TextLayerOverride = { ...cur, ...patch };
        for (const k of Object.keys(merged) as (keyof TextLayerOverride)[]) {
          if (merged[k] === undefined) delete merged[k];
        }
        const next = { ...s.layerTextStyles };
        if (Object.keys(merged).length === 0) delete next[layerId];
        else next[layerId] = merged;
        return { layerTextStyles: next };
      }, "修改文字图层样式");
    },

    setLayerTextStyleLive(layerId, patch) {
      livePatch((s) => {
        const cur = s.layerTextStyles[layerId] ?? {};
        return { layerTextStyles: { ...s.layerTextStyles, [layerId]: { ...cur, ...patch } } };
      }, "修改文字图层样式");
    },

    resetLayerTextStyle(layerId) {
      commitPatch((s) => {
        const next = { ...s.layerTextStyles };
        delete next[layerId];
        return { layerTextStyles: next };
      }, "恢复文字图层默认样式");
    },
  };
}
