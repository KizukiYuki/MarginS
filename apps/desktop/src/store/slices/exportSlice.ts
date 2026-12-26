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

export function createExportSlice(deps: SliceDeps): Pick<AppState, "openExportPanel" | "closeExportPanel" | "setExportDir" | "setExportFormat" | "setExportSizeMode" | "setExportPresetId" | "setCustomMaxDimension" | "setTargetSizeMb" | "setJpegQuality" | "setNamingMode" | "setNamingTemplate" | "setExportScope" | "setPhotoFilter" | "setPreserveCamera" | "setPreserveCopyright" | "runExport" | "retryFailedExport" | "copyActiveToClipboard" | "pasteFromClipboard" | "cancelExport" | "setExportProgress" | "applyRecipePreset" | "saveCurrentAsRecipe" | "deleteRecipe"> {
  const { set, get, commitPatch } = deps;

  return {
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
        : resolveExportScopePhotos(s.photos, s.exportScope, {
            activePath: s.activePath,
            selectedPaths: s.selectedPaths,
            filtered: filterPhotosForScope(s.photos, s.photoFilter, s.compositions, { flaggedPaths: s.flaggedPaths, photoOverrides: s.photoOverrides }),
          });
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
        dirStrategy: s.exportDirStrategy,
        subdirName: s.exportSubdirName,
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

    applyRecipePreset(id) {
      const s = get();
      const preset = s.presets.find((p) => p.id === id);
      if (!preset) return;
      const template = cloneTemplate(preset.template);
      const params = normalizeParams(template, preset.params);
      if (template.id === "cinema-black" && preset.barsUnlinked !== true && params.bottomBarRatio !== undefined) {
        params.bottomBarRatio = params.barRatio;
      }
      const ex = preset.export;
      commitPatch(() => ({
        template,
        templateId: template.id,
        params,
        barsUnlinked: Boolean(preset.barsUnlinked && template.id === "cinema-black"),
        textContent: preset.text.content,
        textVisible: preset.text.visible,
        textFont: { ...preset.text.font, fallback: [...preset.text.font.fallback] },
        fontCustomized: preset.text.fontCustomized,
        textColor: preset.text.color,
        colorCustomized: preset.text.colorCustomized,
        textOpacity: preset.text.opacity,
        textAutoFit: preset.text.autoFit,
        textLetterSpacingEm: preset.text.letterSpacingEm,
        ...(preset.author !== undefined ? { author: preset.author } : {}),
        exportFormat: ex.format,
        jpegQuality: ex.quality,
        exportSizeMode: ex.sizeMode,
        exportPresetId: ex.presetId,
        customMaxDimension: ex.customMaxDimension,
        targetSizeMb: ex.targetSizeMb,
        namingMode: ex.namingMode,
        namingTemplate: ex.namingTemplate,
        preserveCamera: ex.preserveCamera,
        preserveCopyright: ex.preserveCopyright,
        exportDirStrategy: ex.dirStrategy,
        exportSubdirName: ex.subdirName,
        exportDir: ex.dirStrategy === "fixed" && ex.fixedDir ? ex.fixedDir : s.exportDir,
        ...(preset.logoStyle ? preset.logoStyle : {}),
        layerTextStyles: {},
        activeTextLayerId: null,
        activePresetId: id,
      }), `切换配方：${preset.name}`);
      void persistSettingsNow();
      get().pushToast({ tone: "success", title: `已切换配方「${preset.name}」`, duration: 2600 });
    },

    async saveCurrentAsRecipe(name) {
      const s = get();
      if (!s.template) return false;
      const trimmed = name.trim();
      if (!trimmed) return false;
      const id = `user-${Date.now().toString(36)}`;
      const ex = s;
      const sizingCfg = {
        format: ex.exportFormat,
        quality: ex.jpegQuality,
        sizeMode: ex.exportSizeMode,
        presetId: ex.exportPresetId,
        customMaxDimension: ex.customMaxDimension,
        targetSizeMb: ex.targetSizeMb,
        namingMode: ex.namingMode,
        namingTemplate: ex.namingTemplate,
        preserveCamera: ex.preserveCamera,
        preserveCopyright: ex.preserveCopyright,
        dirStrategy: ex.exportDirStrategy,
        subdirName: ex.exportSubdirName,
        fixedDir: ex.exportDir || undefined,
      };
      const preset: RecipePreset = {
        id,
        name: trimmed,
        template: cloneTemplate(s.template),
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
        export: sizingCfg,
        logoStyle: {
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
        },
      };
      const next = [...s.presets, preset];
      set({ presets: next, activePresetId: id });
      await persistUserRecipes(next);
      get().pushToast({ tone: "success", title: `已保存配方「${trimmed}」（内嵌当前模板快照）`, duration: 3000 });
      return true;
    },

    async deleteRecipe(id) {
      const s = get();
      const target = s.presets.find((p) => p.id === id);
      if (!target || target.builtin) return;
      const next = s.presets.filter((p) => p.id !== id);
      set({ presets: next, activePresetId: s.activePresetId === id ? null : s.activePresetId });
      await persistUserRecipes(next);
    },
  };
}
