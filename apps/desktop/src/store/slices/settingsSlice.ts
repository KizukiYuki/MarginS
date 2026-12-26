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
import { pickCustomLogoStyle } from "../../lib/logoStyle";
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

export function createSettingsSlice(deps: SliceDeps): Pick<AppState, "setConfirmOnClose" | "setRestorePhotosOnLaunch" | "setThemeMode" | "setUiScale" | "setUiFontScale" | "setReduceMotion" | "resetAppearanceSettings" | "setShortcutOverride" | "resetShortcutOverride" | "resetAllShortcutOverrides" | "applyShortcutOverridesMap" | "setRecordingActionId" | "startOnboarding" | "nextOnboardingStep" | "prevOnboardingStep" | "closeOnboarding" | "finishOnboarding" | "setOnboardingNoRemind" | "setLogoStyle" | "applyCustomLogoFile" | "clearCustomLogo" | "setExportDirStrategy" | "setExportSubdirName"> {
  const { set, get } = deps;

  return {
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

    setShortcutOverride(id, chord) {
      const s = get();
      const check = validateShortcutChord(id, chord, s.shortcutOverrides);
      if (!check.ok) return;
      const next = { ...s.shortcutOverrides };
      if (check.chord !== null && check.chord === SHORTCUT_MAP[id].defaultChord) delete next[id];
      else next[id] = check.chord;
      set({ shortcutOverrides: next });
      void persistSettingsNow();
    },

    resetShortcutOverride(id) {
      const next = { ...get().shortcutOverrides };
      delete next[id];
      set({ shortcutOverrides: next });
      void persistSettingsNow();
    },

    resetAllShortcutOverrides() {
      set({ shortcutOverrides: {} });
      void persistSettingsNow();
    },

    applyShortcutOverridesMap(next) {
      const cleaned: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(next)) {
        if (v === SHORTCUT_MAP[k as ShortcutActionId]?.defaultChord) continue;
        cleaned[k] = v;
      }
      set({ shortcutOverrides: sanitizeShortcutOverrides(cleaned) });
      void persistSettingsNow();
    },

    setRecordingActionId(id) {
      set({ recordingActionId: id });
    },

    startOnboarding(manual) {
      const s = get();
      set({
        onboardingActive: true,
        onboardingPhase: s.photos.length === 0 ? "import" : "photo",
        onboardingStep: 0,
        onboardingManual: manual,
        onboardingNoRemindDraft: s.onboardingDismissed,
      });
    },

    nextOnboardingStep() {
      const s = get();
      if (!s.onboardingActive) return;
      if (s.onboardingPhase === "import") {
        if (s.photos.length > 0) set({ onboardingPhase: "photo", onboardingStep: 0 });
        return;
      }
      if (s.onboardingStep < 3) set({ onboardingStep: s.onboardingStep + 1 });
      else get().finishOnboarding();
    },

    prevOnboardingStep() {
      const s = get();
      if (!s.onboardingActive || s.onboardingPhase !== "photo") return;
      if (s.onboardingStep > 0) set({ onboardingStep: s.onboardingStep - 1 });
    },

    closeOnboarding() {
      const s = get();
      const res = resolveOnboardingClose({ manual: s.onboardingManual, noRemind: s.onboardingNoRemindDraft }, "close");
      set({ ...res.patch, onboardingSessionClosed: !s.onboardingManual ? true : s.onboardingSessionClosed });
      if (res.persist) void persistSettingsNow();
    },

    finishOnboarding() {
      const s = get();
      const res = resolveOnboardingClose({ manual: s.onboardingManual, noRemind: s.onboardingNoRemindDraft }, "finish");
      set({
        ...res.patch,
        onboardingDismissed: s.onboardingDismissed || Boolean(res.patch.onboardingDismissed),
      });
      void persistSettingsNow();
    },

    setOnboardingNoRemind(value) {
      const v = Boolean(value);
      set({ onboardingDismissed: v, onboardingNoRemindDraft: v });
      void persistSettingsNow();
    },

    setLogoStyle(patch) {
      set(pickCustomLogoStyle(patch));
    },

    async applyCustomLogoFile(path) {
      try {
        const info = await bridge.setCustomLogo(path);
        set({ customLogoInfo: info, customLogoEnabled: true });
        void persistSettingsNow();
        get().pushToast({ tone: "success", title: "自定义水印已加载（已去除原图 EXIF）", duration: 3000 });
        return true;
      } catch (err) {
        get().pushToast({ tone: "error", title: "自定义水印加载失败", message: describeError(err), duration: 6000 });
        return false;
      }
    },

    async clearCustomLogo() {
      try {
        await bridge.clearCustomLogo();
      } catch {
        /* ignore */
      }
      set({ customLogoInfo: null, customLogoEnabled: false });
      void persistSettingsNow();
    },

    setExportDirStrategy(strategy) {
      set({ exportDirStrategy: strategy });
    },

    setExportSubdirName(name) {
      set({ exportSubdirName: name.slice(0, 40) });
    },
  };
}
