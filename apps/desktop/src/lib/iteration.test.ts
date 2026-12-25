import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PhotoInfo, PreviewHeader, Template } from "../types";

vi.mock("./bridge", () => ({
  bridge: {
    saveSettings: vi.fn(async () => undefined),
    saveSession: vi.fn(async () => undefined),
    forgetPhoto: vi.fn(async () => undefined),
    exportPhotos: vi.fn(async (req: { items: unknown[] }) => ({
      jobId: "t", total: req.items.length, succeeded: req.items.length, failed: 0, skipped: 0, cancelled: false,
      dir: "D:/Exports", format: "jpg", totalElapsedMs: 10, items: [],
    })),
  },
  describeError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  isTauriRuntime: () => false,
}));

import {
  filterPhotosForScope,
  resolveExportSizing,
  useAppStore,
} from "../store/useAppStore";
import { nextZoomView } from "./zoom";
import { bridge } from "./bridge";
import { replaceCaptionSeparator } from "./templates";
import { PreviewScheduler, type PreviewSchedulerDeps } from "./previewScheduler";
import type { ParsedPreviewPacket } from "./bridge";

function photo(path: string, w = 6000, h = 4000, exif = true): PhotoInfo {
  return {
    path,
    fileName: path.split("/").pop() ?? "photo.jpg",
    width: w,
    height: h,
    metadata: { hasExif: exif },
    format: "jpeg",
    fileSize: 1024,
    modifiedMs: 1,
    iccConverted: false,
    hasAlpha: false,
    warnings: [],
  };
}

const template: Template = {
  schema: "margins.frame/1",
  id: "blur-frame",
  name: "测试边框",
  canvas: { background: "#FFFFFF", width: "100", height: "100" },
  params: {
    sideRatio: { label: "左右留白", type: "ratio", default: 0.06, min: 0, max: 0.3, step: 0.01, advanced: false },
  },
  vars: {},
  missingPolicy: { preview: "fallback", export: "fallback", warn: true },
  layers: [],
};

describe("A2 fit-mode zoom", () => {
  it("switches from fit to numeric zoom using the measured fitScale", () => {
    const view = { fit: true, zoom: 1, panX: 0, panY: 0 };
    const zoomedIn = nextZoomView(view, 0.4, 1.25);
    expect(zoomedIn.fit).toBe(false);
    expect(zoomedIn.zoom).toBeCloseTo(0.5);
    const zoomedOut = nextZoomView(view, 0.4, 1 / 1.25);
    expect(zoomedOut.zoom).toBeCloseTo(0.32);
    expect(nextZoomView(zoomedIn, 0.4, 1.25).zoom).toBeCloseTo(0.625);
  });
});

describe("B4 patch-based history", () => {
  beforeEach(() => {
    useAppStore.setState({
      templateId: template.id,
      template,
      params: { sideRatio: 0.06 },
      textContent: "初始文字",
      author: "",
      compositions: {},
      photos: [photo("C:/a.jpg"), photo("C:/b.jpg")],
      activePath: "C:/a.jpg",
      past: [],
      future: [],
      dragBefore: null,
      dragLabel: null,
      coalesceBase: null,
      lastCoalesceKey: null,
      lastCoalesceAt: 0,
    });
  });

  it("undoing border on B does not roll back compositions of A or B", () => {
    const st = useAppStore.getState();
    st.setActivePhoto("C:/a.jpg");
    st.setCompositionLive({ zoom: 1.5, centerX: 0.3, centerY: 0.4 });
    st.commitInteraction();

    st.setActivePhoto("C:/b.jpg");
    st.setParamDirect("sideRatio", 0.12);
    st.setCompositionLive({ zoom: 1.8, centerX: 0.6, centerY: 0.5 });
    st.commitInteraction();

    st.setParamDirect("sideRatio", 0.2);
    st.undo();

    const s = useAppStore.getState();
    expect(s.params.sideRatio).toBe(0.12);
    expect(s.compositions["C:/a.jpg"]).toEqual({ zoom: 1.5, centerX: 0.3, centerY: 0.4, angle: 0, cropRatio: null });
    expect(s.compositions["C:/b.jpg"]).toEqual({ zoom: 1.8, centerX: 0.6, centerY: 0.5, angle: 0, cropRatio: null });
    expect(s.lastHistoryNotice).toContain("已撤销");
    expect(s.past.at(-1)?.label).toBeTruthy();
  });

  it("merges a slider drag into one entry and skips no-op interactions", () => {
    useAppStore.getState().setParamLive("sideRatio", 0.08);
    useAppStore.getState().setParamLive("sideRatio", 0.1);
    useAppStore.getState().setParamLive("sideRatio", 0.06);
    useAppStore.getState().commitInteraction();
    expect(useAppStore.getState().past).toHaveLength(0);

    useAppStore.getState().setParamLive("sideRatio", 0.08);
    useAppStore.getState().setParamLive("sideRatio", 0.11);
    useAppStore.getState().commitInteraction();
    expect(useAppStore.getState().past).toHaveLength(1);
    useAppStore.getState().undo();
    expect(useAppStore.getState().params.sideRatio).toBe(0.06);
  });

  it("coalesces rapid text edits and restores pre-edit content in one undo", () => {
    useAppStore.getState().updateTextContent("第一");
    useAppStore.getState().updateTextContent("第二版");
    expect(useAppStore.getState().past).toHaveLength(1);
    expect(useAppStore.getState().past[0].label).toBe("修改文字内容");
    useAppStore.getState().undo();
    expect(useAppStore.getState().textContent).toBe("初始文字");
  });

  it("caps history at 60 entries", () => {
    for (let i = 0; i < 75; i += 1) {
      useAppStore.getState().commitTextContent(`text-${i}`);
    }
    expect(useAppStore.getState().past.length).toBe(60);
  });
});

describe("D1 export sizing and D8 filtering helpers", () => {
  it("resolves platform presets, custom edge and target size safely", () => {
    const base = {
      exportSizeMode: "preset" as const,
      exportPresetId: "instagram" as const,
      customMaxDimension: 3000,
      targetSizeMb: 2,
      exportFormat: "jpeg" as const,
    };
    expect(resolveExportSizing(base)).toEqual({ maxDimension: null, maxWidth: 1080, targetBytes: null });
    expect(resolveExportSizing({ ...base, exportPresetId: "moments2048" })).toEqual({
      maxDimension: 2048,
      maxWidth: null,
      targetBytes: null,
    });
    expect(resolveExportSizing({ ...base, exportSizeMode: "custom", customMaxDimension: 10 }).maxDimension).toBe(256);
    expect(resolveExportSizing({ ...base, exportSizeMode: "targetSize" }).targetBytes).toBe(2 * 1024 * 1024);
    expect(resolveExportSizing({ ...base, exportSizeMode: "targetSize", exportFormat: "png" }).targetBytes).toBeNull();
  });

  it("filters photos by orientation, EXIF and custom composition", () => {
    const photos = [photo("C:/wide.jpg", 6000, 4000, true), photo("C:/tall.jpg", 3000, 6000, false)];
    expect(filterPhotosForScope(photos, "portrait", {})).toHaveLength(1);
    expect(filterPhotosForScope(photos, "noExif", {})).toHaveLength(1);
    const comps = { "C:/wide.jpg": { zoom: 1.4, centerX: 0.5, centerY: 0.5 } };
    expect(filterPhotosForScope(photos, "custom", comps).map((p) => p.path)).toEqual(["C:/wide.jpg"]);
  });
});

describe("C3 PreviewScheduler latest-wins and recovery", () => {
  function packet(revision: number): ParsedPreviewPacket {
    return {
      header: { revision } as PreviewHeader,
      imageBytes: new Uint8Array([1, 2, 3]),
    };
  }

  function makeScheduler(overrides: Partial<PreviewSchedulerDeps> = {}) {
    const results: string[] = [];
    const revoked: string[] = [];
    const errors: string[] = [];
    const active = { path: "A" };
    let urlSeq = 0;
    const deps: PreviewSchedulerDeps = {
      render: vi.fn(async (req) => packet(req.revision)),
      prepareUrl: vi.fn(async () => `blob:test-${++urlSeq}`),
      revokeUrl: (url) => revoked.push(url),
      onPending: vi.fn(),
      onResult: (_path, _header, url) => results.push(url),
      onError: (msg) => errors.push(msg),
      isCurrent: (path) => active.path === path,
      ...overrides,
    };
    return { scheduler: new PreviewScheduler(deps), results, revoked, errors, active };
  }

  const req = (revision: number, photoPath = "A") => ({
    revision,
    photoPath,
    scene: {} as never,
    maxWidth: 800,
    maxHeight: 600,
  });

  it("keeps only the newest pending request while one is in flight and revokes stale URLs", async () => {
    const deferred: Array<(v: ParsedPreviewPacket) => void> = [];
    const render = vi.fn(() => new Promise<ParsedPreviewPacket>((resolve) => deferred.push(resolve)));
    const ctx = makeScheduler({ render });
    ctx.scheduler.enqueue(req(1), "A");
    ctx.scheduler.enqueue(req(2), "A");
    ctx.scheduler.enqueue(req(3), "A");
    expect(render).toHaveBeenCalledTimes(1);

    deferred[0](packet(1));
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
    expect(ctx.results).toEqual([]);
    expect(ctx.revoked).toHaveLength(1);

    deferred[1](packet(3));
    await vi.waitFor(() => expect(ctx.results).toHaveLength(1));
  });

  it("discards frames for an inactive photo and recovers after render errors", async () => {
    let failNext = true;
    const render = vi.fn(async (r: { revision: number }) => {
      if (failNext) throw new Error("GPU busy");
      return packet(r.revision);
    });
    const ctx = makeScheduler({ render: render as PreviewSchedulerDeps["render"] });
    ctx.active.path = "B";
    ctx.scheduler.enqueue(req(1, "A"), "A");
    await vi.waitFor(() => expect(ctx.scheduler.pendingCount).toBe(0));

    ctx.active.path = "A";
    failNext = true;
    ctx.scheduler.enqueue(req(2, "A"), "A");
    await vi.waitFor(() => expect(ctx.errors).toEqual(["GPU busy"]));

    failNext = false;
    ctx.scheduler.enqueue(req(3, "A"), "A");
    await vi.waitFor(() => expect(ctx.results).toHaveLength(1));
  });
});

describe("B5 export IPC template dedup and WebP sizing", () => {
  it("sends one top-level template and strips per-item template fields", async () => {
    useAppStore.setState({
      photos: [photo("C:/a.jpg"), photo("C:/b.jpg")],
      activePath: "C:/a.jpg",
      template,
      templateId: template.id,
      exportDir: "D:/Exports",
      exportFormat: "webp",
      exportSizeMode: "targetSize",
      exportPresetId: "xiaohongshu",
      customMaxDimension: 2560,
      targetSizeMb: 1.5,
      exportScope: "all",
      photoFilter: "all",
      exportRunning: false,
      exportSummary: null,
    });
    await useAppStore.getState().runExport();
    const mockFn = (bridge.exportPhotos as unknown as ReturnType<typeof vi.fn>);
    const req = mockFn.mock.calls.at(-1)?.[0];
    expect(req.template.id).toBe(template.id);
    expect(req.items).toHaveLength(2);
    expect(req.items[0].scene.template).toBeUndefined();
    expect(req.format).toBe("webp");
    expect(req.targetBytes).toBe(Math.round(1.5 * 1024 * 1024));
    expect(useAppStore.getState().exportRunning).toBe(false);
  });
});

describe("D7 separator replacement", () => {
  it("replaces the first separator and falls back cleanly", () => {
    expect(replaceCaptionSeparator("{camera}    ×    {author}", "|")).toBe("{camera} | {author}");
    expect(replaceCaptionSeparator("{camera} · {author}", "—")).toBe("{camera} — {author}");
    expect(replaceCaptionSeparator("标题", "·")).toBe("标题 · ");
  });
});
