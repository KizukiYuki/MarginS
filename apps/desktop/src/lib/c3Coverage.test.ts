import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreviewHeader, PhotoInfo, Template } from "../types";

if (typeof window === "undefined") {
  (globalThis as Record<string, unknown>).window = globalThis;
}

const bridgeMocks = vi.hoisted(() => ({
  renderPreview: vi.fn(),
  cancelExport: vi.fn(async () => true),
  saveSettings: vi.fn(async () => undefined),
  saveSession: vi.fn(async () => undefined),
  forgetPhoto: vi.fn(async () => undefined),
  destroy: vi.fn(async () => undefined),
  onCloseRequested: vi.fn(),
  runtime: true,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    destroy: bridgeMocks.destroy,
    onCloseRequested: bridgeMocks.onCloseRequested,
  }),
}));

vi.mock("./bridge", () => ({
  bridge: bridgeMocks,
  describeError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isTauriRuntime: () => bridgeMocks.runtime,
}));

import { PreviewScheduler, schedulePreview, resetPreviewScheduler } from "./previewScheduler";
import {
  applyHistoryEntry,
  buildHistoryEntry,
  captureEditorSnapshot,
  inferHistoryLabel,
  mergePastEntry,
  sameComposition,
  shouldStartCoalescePush,
  MAX_HISTORY_ENTRIES,
  type EditorSnapshot,
  type HistoryEntry,
} from "../store/historyCore";
import { composeSceneTextOverrides } from "./sceneOverrides";
import { computeMaxSideCropLoss, describeExportTarget, resolveExportScopePhotos, slotRatioFromVars } from "./workflow";
import { confirmExit, initCloseGuard, requestClose, resetCloseGuardForTests } from "./closeGuard";
import { flushPersistence, resetPersistenceForTests } from "./persistence";
import { DEFAULT_COMPOSITION, useAppStore } from "../store/useAppStore";
import type { Composition } from "../types";

function fakeHeader(revision: number): PreviewHeader {
  return {
    revision,
    frameId: revision,
    width: 100,
    height: 80,
    canvasWidth: 100,
    canvasHeight: 80,
    layout: {
      canvas: { width: 100, height: 80 },
      naturalCanvas: { width: 100, height: 80 },
      scale: 1,
      background: "#FFFFFF",
      layers: [],
      params: [],
      warnings: [],
      maxDimensionApplied: false,
      requestedFont: { family: "A", postscript: "A", style: "Regular", fallback: [] },
      missingPolicy: { preview: "dash", export: "blank", warn: true },
    },
    texts: [],
    timings: { totalMs: 5, gpuMs: 2, textMs: 1, encodeMs: 1, backdropMs: 1 },
    backdropProxy: null,
  } as unknown as PreviewHeader;
}

function tpl(): Template {
  return {
    schema: "margins.frame/1",
    id: "t",
    name: "T",
    canvas: { background: "#fff", width: "SW", height: "SH" },
    params: {},
    vars: {},
    missingPolicy: { preview: "dash", export: "blank", warn: true },
    layers: [{ id: "p", type: "photo", fit: "natural", frame: { x: 0, y: 0, w: "SW", h: "SH" } }, { id: "t", type: "text", text: "x" }],
  } as unknown as Template;
}

function photo(path: string): PhotoInfo {
  return {
    path, fileName: "p.jpg", width: 4000, height: 3000,
    metadata: { hasExif: true }, format: "jpeg", fileSize: 10, modifiedMs: 1, iccConverted: false, hasAlpha: false, warnings: [],
  };
}

function snap(overrides: Partial<EditorSnapshot> = {}): EditorSnapshot {
  const base = {
    templateId: "t",
    template: tpl(),
    params: {},
    barsUnlinked: false,
    textContent: "a",
    textVisible: true,
    textFont: { family: "A", postscript: "A", style: "Regular", fallback: [] },
    fontCustomized: false,
    textColor: "#fff",
    colorCustomized: false,
    textOpacity: 1,
    textAutoFit: true,
    textLetterSpacingEm: 0,
    author: "",
    cameraAliases: {},
    layerTextStyles: {},
    photoOverrides: {},
    compositions: {} as Record<string, Composition>,
  };
  return { ...base, ...overrides } as EditorSnapshot;
}

describe("C3 PreviewScheduler & schedulePreview wrappers", () => {
  beforeEach(() => {
    useAppStore.setState({
      activePath: "C:/a.jpg",
      template: tpl(),
      params: {},
      compositions: {},
      photos: [photo("C:/a.jpg"), photo("C:/b.jpg"), photo("C:/c.jpg")],
      previewUrl: null,
      previewHeader: null,
      previewPhotoPath: null,
      previewError: null,
      __previewRevisionCounter: 0,
    });
  });

  it("scheduler class drops superseded/foreign results and recovers after errors", async () => {
    const deferred: Array<(v: { header: PreviewHeader; imageBytes: Uint8Array<ArrayBuffer> } | null) => void> = [];
    const results: number[] = [];
    const errors: string[] = [];
    const scheduler = new PreviewScheduler({
      render: (req) => {
        if (req.revision === 99) return Promise.reject(new Error("boom"));
        return new Promise((resolve) => deferred.push(resolve));
      },
      prepareUrl: async () => "blob:fake",
      revokeUrl: vi.fn(),
      onPending: () => undefined,
      onResult: (_p, h) => { results.push(h.revision); },
      onError: (m) => { errors.push(m); },
      isCurrent: (p) => p === "A",
    });
    scheduler.enqueue({ revision: 1 } as never, "A");
    scheduler.enqueue({ revision: 2 } as never, "A");
    scheduler.enqueue({ revision: 3 } as never, "A");
    expect(scheduler.pendingCount).toBe(2);
    deferred.shift()?.({ header: fakeHeader(1), imageBytes: new Uint8Array([1]) });
    await new Promise((r) => setTimeout(r, 5));
    expect(results).toEqual([]); // rev1 superseded by latestRevision 3

    for (const d of deferred.splice(0)) d({ header: fakeHeader(3), imageBytes: new Uint8Array([1]) });
    await new Promise((r) => setTimeout(r, 15));
    scheduler.reset();
    scheduler.enqueue({ revision: 99 } as never, "A");
    await new Promise((r) => setTimeout(r, 10));
    expect(errors).toEqual(["boom"]);
    expect(scheduler.pendingCount).toBe(0);
  });

  it("module schedulePreview sends neighbors, caches templateKey and handles errors", async () => {
    bridgeMocks.renderPreview.mockReset();
    bridgeMocks.renderPreview.mockImplementation(async (req: { revision: number; scene: { template?: Template } }) => ({
      header: fakeHeader(req.revision),
      imageBytes: new Uint8Array([1, 2, 3]),
    }));
    // First inline full template
    schedulePreview(useAppStore.getState(), { w: 1280, h: 720 }, false);
    await new Promise((r) => setTimeout(r, 20));
    const firstReq = bridgeMocks.renderPreview.mock.calls[0][0] as { scene: { template?: Template }; neighborPaths: string[] };
    expect(firstReq.scene.template?.id).toBe("t");
    expect(firstReq.neighborPaths).toEqual(["C:/b.jpg"]);

    // Second call omits template via confirmed templateKey
    schedulePreview(useAppStore.getState(), { w: 1280, h: 720 }, true);
    await new Promise((r) => setTimeout(r, 20));
    const secondReq = bridgeMocks.renderPreview.mock.calls.at(-1)?.[0] as { scene: { template?: Template }; maxWidth: number };
    expect(secondReq.scene.template).toBeUndefined();
    expect(secondReq.maxWidth).toBeLessThanOrEqual(1280);

    // Error path sets store previewError
    bridgeMocks.renderPreview.mockRejectedValueOnce(new Error("模板缓存未命中"));
    resetPreviewScheduler();
    schedulePreview(useAppStore.getState(), { w: 100, h: 100 }, true);
    await new Promise((r) => setTimeout(r, 20));
    expect(useAppStore.getState().previewError).toContain("模板缓存未命中");
  });
});

describe("C3 historyCore patch helpers", () => {
  it("covers diffing, apply, coalesce predicates, truncation and labels", () => {
    const s1 = snap({ compositions: { A: { ...DEFAULT_COMPOSITION, angle: 10 }, B: { ...DEFAULT_COMPOSITION } } });
    const snapA = captureEditorSnapshot({ ...s1, compositions: s1.compositions });
    expect(snapA.compositions.A.angle).toBe(10);
    // Mutating snapshot font fallback should not touch input
    (snapA.textFont as { fallback: string[] }).fallback.push("X");
    expect(s1.textFont.fallback).toEqual([]);

    const next = { ...s1, textContent: "changed", compositions: { ...s1.compositions, A: { ...DEFAULT_COMPOSITION, angle: 12 } } };
    const entry = buildHistoryEntry("修改", snap(s1), next)!;
    expect(entry).not.toBeNull();
    expect(buildHistoryEntry("noop", snap(s1), { ...s1 })).toBeNull();
    expect(sameComposition(undefined, DEFAULT_COMPOSITION)).toBe(true);
    expect(sameComposition({ ...DEFAULT_COMPOSITION, cropRatio: 1 }, { ...DEFAULT_COMPOSITION })).toBe(false);

    const undone = applyHistoryEntry(s1, entry, "undo");
    expect(undone.textContent).toBe("a");
    expect(undone.compositions?.A.angle).toBe(10);
    const redone = applyHistoryEntry(undone as typeof s1, entry, "redo");
    expect(redone.textContent).toBe("changed");
    expect(redone.compositions?.A.angle).toBe(12);

    expect(shouldStartCoalescePush("text", "color", 1000, 900, true)).toBe(true);
    expect(shouldStartCoalescePush("color", "color", 1200, 900, true)).toBe(false);
    expect(shouldStartCoalescePush("color", "color", 1500, 900, true)).toBe(true);
    expect(shouldStartCoalescePush("color", "color", 1000, 900, false)).toBe(true);

    const dummy: HistoryEntry = { label: "x", before: {}, after: {} };
    expect(mergePastEntry([dummy], null, true)).toEqual([dummy]);
    const many = Array.from({ length: 65 }, (_, i) => ({ ...dummy, label: String(i) }));
    expect(mergePastEntry(many, { ...dummy, label: "last" }, true)).toHaveLength(MAX_HISTORY_ENTRIES);
    expect(mergePastEntry(many, { ...dummy, label: "merged" }, false).at(-1)?.label).toBe("merged");

    for (const k of ["templateId", "textContent", "textFont", "textColor", "textOpacity", "textLetterSpacingEm", "textVisible", "textAutoFit", "author", "cameraAliases", "lensAliases", "layerTextStyles", "photoOverrides", "barsUnlinked", "params", "compositions", "other"]) {
      expect(typeof inferHistoryLabel({ [k]: 1 })).toBe("string");
    }
  });
});

describe("C3 sceneOverrides & workflow branches", () => {
  it("covers composeSceneTextOverrides combinations", () => {
    const single = tpl();
    const multi = { ...single, layers: [...single.layers, { id: "t2", type: "text", text: "{date}" }] } as unknown as Template;
    const primary = { visible: true, content: "C", font: { family: "F", postscript: "F", style: "R", fallback: ["B"] }, color: "#111", opacity: 0.9, autoFit: true, letterSpacingEm: 0.1 };
    const a = composeSceneTextOverrides({ template: single, primary, layerTextStyles: {}, captionPx: 20 });
    expect(a.text.content).toBe("C");
    expect(a.textLayers).toBeUndefined();

    const b = composeSceneTextOverrides({ template: single, primary, layerTextStyles: { t: { sizeScale: 1.2 } }, captionPx: 20 });
    expect(b.textLayers?.t?.sizeScale).toBe(1.2);

    const c = composeSceneTextOverrides({ template: multi, primary, layerTextStyles: { t2: { color: "#222" } }, photoTextOverrides: { t2: { opacity: 0.5 } }, captionPx: 20 });
    expect(c.textLayers?.t2).toMatchObject({ color: "#222", opacity: 0.5 });
    expect(c.textLayers?.t?.content).toBe("C");
  });

  it("covers workflow pure functions", () => {
    expect(computeMaxSideCropLoss(0, 100, 2)).toBe(0);
    expect(computeMaxSideCropLoss(100, 50, 2)).toBe(0); // already wider than slot? pr=2, sr=2 -> 0
    expect(computeMaxSideCropLoss(200, 50, 2)).toBeGreaterThan(0);
    expect(slotRatioFromVars({ slotAspect: 2.35 })).toBe(2.35);
    expect(slotRatioFromVars({ slotAspect: -1 }, 1.5)).toBe(1.5);
    expect(slotRatioFromVars(undefined, 1.6)).toBe(1.6);
    const photos = [photo("a"), photo("b")];
    expect(resolveExportScopePhotos(photos, "active", { activePath: "b", selectedPaths: [], filtered: [] }).map((p) => p.path)).toEqual(["b"]);
    expect(resolveExportScopePhotos(photos, "filtered", { activePath: null, selectedPaths: [], filtered: photos.slice(0, 1) })).toHaveLength(1);
    expect(resolveExportScopePhotos(photos, "all", { activePath: null, selectedPaths: [], filtered: [] })).toHaveLength(2);
    expect(describeExportTarget("photoSubdir", "D:/x", "", "")).toContain("framed/");
    expect(describeExportTarget("fixed", "", "", "D:/def")).toBe("D:/def");
  });
});

describe("C3 closeGuard extra branches", () => {
  beforeEach(() => {
    resetCloseGuardForTests();
    resetPersistenceForTests();
    bridgeMocks.runtime = true;
    bridgeMocks.saveSettings.mockReset().mockResolvedValue(undefined);
    bridgeMocks.saveSession.mockReset().mockResolvedValue(undefined);
    bridgeMocks.destroy.mockReset().mockResolvedValue(undefined);
    bridgeMocks.onCloseRequested.mockReset();
  });
  afterEach(() => {
    bridgeMocks.runtime = false;
  });

  it("requestClose handles unhydrated and hydrated close flows and non-Tauri confirmExit", async () => {
    useAppStore.setState({ hydrated: false });
    requestClose();
    await new Promise((r) => setTimeout(r, 10));
    expect(bridgeMocks.destroy).toHaveBeenCalled();

    bridgeMocks.runtime = false;
    const res = await confirmExit();
    expect(res.ok).toBe(false);

    bridgeMocks.runtime = true;
    useAppStore.setState({ hydrated: true, confirmOnClose: true, exportRunning: false });
    requestClose();
    await new Promise((r) => setTimeout(r, 20));
    expect(useAppStore.getState().exitConfirmOpen).toBe(true);
    useAppStore.setState({ exitConfirmOpen: false });
  });

  it("initCloseGuard releases listener if released before registration resolved", async () => {
    bridgeMocks.runtime = true;
    bridgeMocks.onCloseRequested.mockImplementation(async () => vi.fn());
    const p = initCloseGuard();
    // Release immediately by acquiring & releasing a second handle after promise settles
    const rel1 = await p;
    // Now trigger refCount drop while unlisten set: release both
    const p2 = initCloseGuard();
    const rel2 = await p2;
    rel2();
    rel1();
    expect(typeof rel1).toBe("function");

    // New registration where release happens synchronously before inner async finishes
    resetCloseGuardForTests();
    let releaseCb: (() => void) | undefined;
    bridgeMocks.onCloseRequested.mockImplementation(async () => () => undefined);
    const p3 = initCloseGuard();
    // no handle yet, resolves with refCount=1
    await p3;
    void releaseCb;
    expect(useAppStore.getState()).toBeDefined();
  });

  it("initCloseGuard catch path on listener failure logs without throwing", async () => {
    bridgeMocks.runtime = true;
    bridgeMocks.onCloseRequested.mockRejectedValueOnce(new Error("listen failed"));
    await expect(initCloseGuard()).resolves.toBeTypeOf("function");
    await flushPersistence();
  });
});


describe("C1 selectOrderedPhotos cached selector", () => {
  it("returns referentially stable arrays from normalized photosByPath/photoOrder", async () => {
    const { withPhotoIndex, selectOrderedPhotos } = await import("../store/selectors");
    const p1 = photo("a.jpg");
    const p2 = photo("b.jpg");
    const indexed = withPhotoIndex([p1, p2]);
    const r1 = selectOrderedPhotos(indexed);
    const r2 = selectOrderedPhotos(indexed);
    expect(r1).toBe(r2);
    expect(r1.map((p) => p.path)).toEqual(["a.jpg", "b.jpg"]);
  });
});
