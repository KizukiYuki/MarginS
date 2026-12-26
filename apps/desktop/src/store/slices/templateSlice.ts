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

export function createTemplateSlice(deps: SliceDeps): Pick<AppState, "refreshTemplates" | "switchTemplate" | "saveAsTemplate" | "saveCurrentTemplate" | "renameUserTemplate" | "deleteUserTemplate" | "importTemplates" | "exportTemplate"> {
  const { set, get, commitPatch, pushStandaloneHistory, applyTemplateToStyle } = deps;

  return {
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
        layerTextStyles: {},
        activeTextLayerId: null,
        textFont: s.fontCustomized
          ? s.textFont
          : { ...ts.font, fallback: [...ts.font.fallback] },
        textColor: s.colorCustomized ? s.textColor : ts.color,
        // Keep text content/visibility/opacity/autofit across border switches.
      }));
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
}
