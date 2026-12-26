import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PhotoInfo, RecipePreset, Template } from "../types";

const bridgeMocks = vi.hoisted(() => ({
  saveSettings: vi.fn(async (_value: unknown) => undefined),
  saveSession: vi.fn(async (_value: unknown) => undefined),
  savePresets: vi.fn(async (_value: unknown) => undefined),
  loadPresets: vi.fn(async () => []),
  getCustomLogo: vi.fn(async () => null),
  forgetPhoto: vi.fn(async (_path: string) => undefined),
  importPaths: vi.fn(async (_paths: string[]) => ({ imported: [], skipped: [] })),
  renderPreview: vi.fn(async () => null),
}));

vi.mock("./bridge", () => ({
  bridge: bridgeMocks,
  describeError: (e: unknown) => String(e),
  isTauriRuntime: () => false,
}));

import { buildSceneRequest, filterPhotosForScope, normalizeSession, normalizeSettings, useAppStore } from "../store/useAppStore";
import { computeMaxSideCropLoss, resolveExportScopePhotos } from "./workflow";

function photo(path: string, w = 6000, h = 4000, hasExif = true): PhotoInfo {
  return {
    path,
    fileName: path.split("/").pop() ?? "a.jpg",
    width: w,
    height: h,
    metadata: { hasExif, make: "SONY" },
    format: "jpeg",
    fileSize: 1024,
    modifiedMs: 1,
    iccConverted: false,
    hasAlpha: false,
    warnings: [],
  };
}

function twoTextTemplate(): Template {
  return {
    schema: "margins.frame/2",
    id: "film-line",
    name: "双行胶片",
    canvas: { background: "#111111", width: "SW", height: "SH" },
    params: {},
    vars: {},
    missingPolicy: { preview: "dash", export: "blank", warn: true },
    layers: [
      { id: "p", type: "photo", fit: "natural", frame: { x: 0, y: 0, w: "SW", h: "SH" } },
      { id: "cap", type: "text", text: "{camera}", font: { family: "Ink Free", postscript: "InkFree", style: "Regular", fallback: [] }, size: 40, color: "#FFFFFF", opacity: 1, align: "center", valign: "middle", box: { x: 0, y: 4000, w: "SW", h: 50 }, offset: { x: 0, y: 0 }, autoFit: { enabled: true, minScale: 0.5, maxLines: 1 } },
      { id: "sub", type: "text", text: "{date}", font: { family: "Segoe UI", postscript: "SegoeUI", style: "Regular", fallback: [] }, size: 20, color: "#AAAAAA", opacity: 1, align: "center", valign: "top", box: { x: 0, y: 4080, w: "SW", h: 30 }, offset: { x: 0, y: 0 }, autoFit: { enabled: true, minScale: 0.5, maxLines: 1 } },
    ],
  } as unknown as Template;
}

describe("D5 multi-text & D8 per-photo overrides synthesis", () => {
  beforeEach(() => {
    const p1 = photo("C:/p1.jpg");
    const p2 = photo("C:/p2.jpg");
    useAppStore.setState({
      photos: [p1, p2],
      activePath: p1.path,
      template: twoTextTemplate(),
      templateId: "film-line",
      params: {},
      textContent: "{camera} × {author}",
      textFont: { family: "Ink Free", postscript: "InkFree", style: "Regular", fallback: [] },
      textColor: "#FFFFFF",
      layerTextStyles: { sub: { content: "{lens}", color: "#00FF00" } },
      photoOverrides: {},
      past: [],
      future: [],
      dragBefore: null,
      coalesceBase: null,
      brandLogoEnabled: false,
      customLogoEnabled: false,
      customLogoInfo: null,
      compositions: {},
    });
  });

  it("separates text layers by id and merges per-photo overrides last", () => {
    const s = useAppStore.getState();
    const r1 = buildSceneRequest(s, s.photos[0], true);
    // Primary comes from global textContent, secondary from layerTextStyles; global text is neutralized so secondary doesn't inherit caption text.
    expect(r1.text.content).toBeUndefined();
    expect(r1.textLayers?.cap?.content).toBe("{camera} × {author}");
    expect(r1.textLayers?.sub?.content).toBe("{lens}");
    expect(r1.textLayers?.sub?.color).toBe("#00FF00");

    useAppStore.getState().setPhotoTextOverride("C:/p1.jpg", "cap", { content: "仅此一张" });
    const after = buildSceneRequest(useAppStore.getState(), useAppStore.getState().photos[0], true);
    expect(after.textLayers?.cap?.content).toBe("仅此一张");
    // Other photo unaffected
    const other = buildSceneRequest(useAppStore.getState(), useAppStore.getState().photos[1], true);
    expect(other.textLayers?.cap?.content).toBe("{camera} × {author}");
  });

  it("keeps single-text scene shape identical when no layer overrides exist", () => {
    const t = twoTextTemplate();
    t.layers = t.layers.filter((l) => l.id !== "sub") as Template["layers"];
    useAppStore.setState({ template: t, layerTextStyles: {} });
    const r = buildSceneRequest(useAppStore.getState(), useAppStore.getState().photos[0], true);
    expect(r.textLayers).toBeUndefined();
    expect(r.text.content).toBe("{camera} × {author}");
  });

  it("brand logo and custom logo only included when enabled and asset present", () => {
    useAppStore.setState({ brandLogoEnabled: true, brandLogoPosition: "topRight" });
    const r = buildSceneRequest(useAppStore.getState(), useAppStore.getState().photos[0], true);
    expect(r.brandLogo?.position).toBe("topRight");
    expect(r.customLogo).toBeUndefined();

    useAppStore.setState({ customLogoEnabled: true, customLogoInfo: { width: 400, height: 100, aspect: 4 } });
    const r2 = buildSceneRequest(useAppStore.getState(), useAppStore.getState().photos[0], true);
    expect(r2.customLogo?.aspect).toBe(4);
  });

  it("handles camera alias per-photo override and restores cleanly", () => {
    useAppStore.getState().setPhotoCameraAliasOverride("C:/p1.jpg", "我的机身");
    const r = buildSceneRequest(useAppStore.getState(), useAppStore.getState().photos[0], true);
    expect(r.metadata.cameraOverride).toBe("我的机身");
    expect(useAppStore.getState().photoOverrides["C:/p1.jpg"]).toBeDefined();
    useAppStore.getState().clearPhotoOverrides("C:/p1.jpg");
    expect(useAppStore.getState().photoOverrides["C:/p1.jpg"]).toBeUndefined();
  });
});

describe("D8 multi-select, filters, badges and batch composition", () => {
  beforeEach(() => {
    useAppStore.setState({
      photos: [photo("C:/1.jpg", 6000, 4000), photo("C:/2.jpg", 4000, 6000, false), photo("C:/3.jpg", 5000, 5000), photo("C:/4.jpg", 3000, 2000)],
      activePath: "C:/1.jpg",
      selectedPaths: ["C:/1.jpg"],
      anchorPath: "C:/1.jpg",
      flaggedPaths: [],
      photoOverrides: {},
      compositions: {},
      past: [],
      future: [],
      dragBefore: null,
      coalesceBase: null,
    });
  });

  it("supports Ctrl toggle and Shift range without touching undo stack", () => {
    const s = useAppStore.getState();
    s.selectPhotoClick("C:/3.jpg", { toggle: true });
    expect(useAppStore.getState().selectedPaths).toEqual(["C:/1.jpg", "C:/3.jpg"]);
    s.selectPhotoClick("C:/4.jpg", { range: true });
    expect(useAppStore.getState().selectedPaths).toEqual(["C:/3.jpg", "C:/4.jpg"]);
    expect(useAppStore.getState().past).toHaveLength(0);
  });

  it("filters flagged, custom text/composition and resolves export scopes", () => {
    const s = useAppStore.getState();
    s.togglePhotoFlag("C:/2.jpg");
    const flagged = filterPhotosForScope(useAppStore.getState().photos, "flagged", {}, { flaggedPaths: useAppStore.getState().flaggedPaths });
    expect(flagged.map((p) => p.path)).toEqual(["C:/2.jpg"]);
    const noneExif = filterPhotosForScope(useAppStore.getState().photos, "noExif", {});
    expect(noneExif.map((p) => p.path)).toEqual(["C:/2.jpg"]);

    const sel = resolveExportScopePhotos(useAppStore.getState().photos, "selected", { activePath: "C:/1.jpg", selectedPaths: ["C:/3.jpg"], filtered: [] });
    expect(sel.map((p) => p.path)).toEqual(["C:/3.jpg"]);
  });

  it("computes single-side cover crop loss and batch undo restores all at once", () => {
    expect(computeMaxSideCropLoss(3000, 3000, 2.35)).toBeCloseTo((1 - 1 / 2.35) / 2, 6);
    expect(computeMaxSideCropLoss(6000, 6000, 1)).toBe(0);

    useAppStore.setState({ selectedPaths: ["C:/1.jpg", "C:/2.jpg"] });
    useAppStore.getState().setCompositionLive({ zoom: 2.2, centerX: 0.3, centerY: 0.7, angle: 12, cropRatio: 1 });
    useAppStore.getState().commitInteraction();
    const pastBeforeBatch = useAppStore.getState().past.length;
    useAppStore.getState().applyCompositionBatch("selected");
    const s = useAppStore.getState();
    expect(s.compositions["C:/2.jpg"].zoom).toBeCloseTo(2.2);
    // Default batch does not copy angle or cropRatio (plan §10.7).
    expect(s.compositions["C:/2.jpg"].angle).toBe(0);
    expect(s.compositions["C:/2.jpg"].cropRatio).toBeNull();
    expect(s.past.length).toBe(pastBeforeBatch + 1);
    s.undo();
    expect(useAppStore.getState().compositions["C:/2.jpg"].zoom).toBe(1);

    useAppStore.getState().applyCompositionBatch("all", { ratio: 16 / 9 });
    expect(useAppStore.getState().compositions["C:/3.jpg"].cropRatio).toBeCloseTo(16 / 9);
  });
});

describe("D9 recipe presets with embedded template snapshot", () => {
  it("switches presets atomically in one undo entry and survives template deletion", async () => {
    const p1 = photo("C:/1.jpg");
    const tpl = twoTextTemplate();
    useAppStore.setState({
      photos: [p1],
      activePath: p1.path,
      template: tpl,
      templateId: tpl.id,
      params: {},
      presets: [],
      past: [],
      future: [],
      dragBefore: null,
      exportFormat: "png",
      jpegQuality: 90,
      exportSizeMode: "original",
      exportDirStrategy: "fixed",
      exportSubdirName: "framed",
      exportDir: "D:/Out",
    });

    const ok = await useAppStore.getState().saveCurrentAsRecipe("胶片工作流");
    expect(ok).toBe(true);
    expect(bridgeMocks.savePresets).toHaveBeenCalled();

    // Modify current settings drastically.
    useAppStore.setState({ template: { ...tpl, id: "other-template", name: "别的模板" }, templateId: "other-template", exportFormat: "jpeg", jpegQuality: 75, exportDirStrategy: "fixed" });
    const savedPreset = useAppStore.getState().presets.find((p) => p.name === "胶片工作流")!;
    const pastBefore = useAppStore.getState().past.length;
    useAppStore.getState().applyRecipePreset(savedPreset.id);
    const s = useAppStore.getState();
    expect(s.templateId).toBe("film-line");
    expect(s.template?.id).toBe("film-line"); // embedded copy survives other-template deletion
    expect(s.exportFormat).toBe("png");
    expect(s.jpegQuality).toBe(90);
    expect(s.past.length).toBe(pastBefore + 1);
    s.undo();
    expect(useAppStore.getState().templateId).toBe("other-template");

    // Built-in presets from builder carry embedded template and framed/ subfolder option.
    const { buildBuiltinRecipePresets } = await import("../store/useAppStore");
    const wp = { ...tpl, id: "white-paper", name: "纯白相纸" };
    const builtins = buildBuiltinRecipePresets([{ template: wp, builtin: true, hasPreview: false }]);
    expect(builtins).toHaveLength(2);
    expect(builtins[1].export.dirStrategy).toBe("photoSubdir");
  });
});

describe("v5 settings and v3 session migration compatibility", () => {
  it("migrates v4 settings to v5 preserving shortcuts/onboarding and fills logo defaults", () => {
    const m = normalizeSettings({ version: 4, onboardingVersion: 1, onboardingDismissed: true, shortcuts: { "crop.toggle": "Q" } });
    expect(m.version).toBe(5);
    expect(m.onboardingVersion).toBe(1);
    expect(m.onboardingDismissed).toBe(true);
    expect(m.shortcuts["crop.toggle"]).toBe("Q");
    expect(m.brandLogoEnabled).toBe(false);
    expect(m.exportDirStrategy).toBe("fixed");
  });

  it("migrates v2 session to v3 with overrides and flags", () => {
    const s = normalizeSession({
      version: 2,
      templateId: "blur-frame",
      photoPaths: ["C:/1.jpg"],
      compositions: { "C:/1.jpg": { zoom: 1, centerX: 0.5, centerY: 0.5, angle: 5 } },
    });
    expect(s?.version).toBe(3);
    expect(s?.photoOverrides).toEqual({});
    expect(s?.flaggedPaths).toEqual([]);
    expect(s?.compositions["C:/1.jpg"].angle).toBe(5);
  });
});
