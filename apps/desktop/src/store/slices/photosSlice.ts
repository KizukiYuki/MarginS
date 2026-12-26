import { withPhotoIndex } from "../selectors";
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

export function createPhotosSlice(deps: SliceDeps): Pick<AppState, "importPaths" | "removePhoto" | "closeActivePhoto" | "closeAllPhotos" | "setActivePhoto" | "setCompositionLive" | "resetComposition" | "applyCompositionToAll" | "enterCrop" | "updateCropDraft" | "commitCropDraft" | "cancelCropDraft" | "togglePhotoFlag" | "selectPhotoClick" | "selectAllPhotos" | "clearSelection" | "setPhotoTextOverride" | "setPhotoCameraAliasOverride" | "clearPhotoOverrides" | "applyCompositionBatch" | "resetCompositionBatch"> {
  const { set, get, commitPatch, livePatch } = deps;

  return {
    async importPaths(paths) {
      if (!paths || paths.length === 0 || get().importing) return;
      set({ importing: true });
      try {
        const outcome = await bridge.importPaths(paths);
        if (outcome.imported.length > 0) {
          const s = get();
          set({
            ...withPhotoIndex([...s.photos, ...outcome.imported]),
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
      const nextPhotoOverrides = { ...s.photoOverrides };
      delete nextPhotoOverrides[path];
      const nextSelected = s.selectedPaths.filter((p) => p !== path);
      const clearingPreview = s.previewPhotoPath === path || closingActive;
      const oldUrl = clearingPreview ? s.previewUrl : null;
      if (closingActive) resetPreviewScheduler();
      void bridge.forgetPhoto(path).catch(() => undefined);
      set({
        ...withPhotoIndex(nextPhotos),
        activePath: nextActive,
        thumbUrls: nextThumbs,
        compositions: nextCompositions,
        photoOverrides: nextPhotoOverrides,
        flaggedPaths: s.flaggedPaths.filter((p) => p !== path),
        selectedPaths: nextSelected,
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
        ...withPhotoIndex([]),
        selectedPaths: [],
        anchorPath: null,
        photoOverrides: {},
        flaggedPaths: [],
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

    togglePhotoFlag(path) {
      set((s) => ({
        flaggedPaths: s.flaggedPaths.includes(path) ? s.flaggedPaths.filter((p) => p !== path) : [...s.flaggedPaths, path],
      }));
      void persistSessionNow();
    },

    selectPhotoClick(path, opts) {
      const s = get();
      if (opts?.range) {
        const anchor = s.anchorPath ?? s.activePath ?? path;
        const a = s.photos.findIndex((p) => p.path === anchor);
        const b = s.photos.findIndex((p) => p.path === path);
        if (a >= 0 && b >= 0) {
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          const rangePaths = s.photos.slice(lo, hi + 1).map((p) => p.path);
          set({ selectedPaths: rangePaths, activePath: path, ...(s.cropDraft && s.cropDraft.path !== path ? { cropDraft: null } : {}) });
          return;
        }
      }
      if (opts?.toggle) {
        const exists = s.selectedPaths.includes(path);
        const next = exists ? s.selectedPaths.filter((p) => p !== path) : [...s.selectedPaths, path];
        set({ selectedPaths: next.length ? next : [path], activePath: path, anchorPath: path });
        return;
      }
      set({ activePath: path, selectedPaths: [path], anchorPath: path });
    },

    selectAllPhotos() {
      set({ selectedPaths: get().photos.map((p) => p.path) });
    },

    clearSelection() {
      const s = get();
      set({ selectedPaths: s.activePath ? [s.activePath] : [] });
    },

    setPhotoTextOverride(path, layerId, patch) {
      commitPatch((s) => {
        const entry = s.photoOverrides[path] ?? {};
        const textMap = { ...(entry.text ?? {}) };
        const merged: TextLayerOverride = { ...(textMap[layerId] ?? {}), ...patch };
        for (const k of Object.keys(merged) as (keyof TextLayerOverride)[]) {
          if (merged[k] === undefined) delete merged[k];
        }
        if (Object.keys(merged).length === 0) delete textMap[layerId];
        else textMap[layerId] = merged;
        const nextEntry: PhotoOverrideEntry = { ...entry };
        if (Object.keys(textMap).length > 0) nextEntry.text = textMap;
        else delete nextEntry.text;
        const next = { ...s.photoOverrides };
        if (Object.keys(nextEntry).length === 0) delete next[path];
        else next[path] = nextEntry;
        return { photoOverrides: next };
      }, "修改当前照片文字");
    },

    setPhotoCameraAliasOverride(path, alias) {
      commitPatch((s) => {
        const entry = s.photoOverrides[path] ?? {};
        const trimmed = alias.trim();
        const nextEntry = { ...entry };
        if (trimmed) nextEntry.cameraAlias = trimmed;
        else delete nextEntry.cameraAlias;
        const next = { ...s.photoOverrides };
        if (Object.keys(nextEntry).length === 0) delete next[path];
        else next[path] = nextEntry;
        return { photoOverrides: next };
      }, "修改单张相机显示名");
    },

    clearPhotoOverrides(path) {
      commitPatch((s) => {
        const next = { ...s.photoOverrides };
        delete next[path];
        return { photoOverrides: next };
      }, "恢复跟随全局样式");
    },

    applyCompositionBatch(target, opts) {
      const s = get();
      if (!s.activePath) return;
      const current = clampComposition(s.compositions[s.activePath] ?? DEFAULT_COMPOSITION);
      const targets = target === "selected" ? s.photos.filter((p) => s.selectedPaths.includes(p.path)).map((p) => p.path) : s.photos.map((p) => p.path);
      if (!targets.length) return;
      commitPatch((st) => {
        const next: Record<string, Composition> = { ...st.compositions };
        for (const p of targets) {
          const existing = clampComposition(next[p] ?? DEFAULT_COMPOSITION);
          next[p] = {
            ...existing,
            zoom: current.zoom,
            centerX: current.centerX,
            centerY: current.centerY,
            ...(opts && Object.prototype.hasOwnProperty.call(opts, "ratio") ? { cropRatio: opts.ratio ?? null } : {}),
          };
        }
        return { compositions: next };
      }, target === "selected" ? "将构图应用到选中照片" : "将构图应用到全部照片");
      get().pushToast({ tone: "success", title: `已应用到 ${targets.length} 张照片（可一次撤销）`, duration: 2800 });
    },

    resetCompositionBatch(target) {
      const s = get();
      const targets = target === "selected" ? s.photos.filter((p) => s.selectedPaths.includes(p.path)).map((p) => p.path) : s.photos.map((p) => p.path);
      if (!targets.length) return;
      commitPatch((st) => {
        const next = { ...st.compositions };
        for (const p of targets) next[p] = { ...DEFAULT_COMPOSITION };
        return { compositions: next };
      }, target === "selected" ? "重置选中照片构图" : "重置全部照片构图");
    },
  };
}
