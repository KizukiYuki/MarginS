import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PhotoInfo } from "../types";

vi.mock("./bridge", () => ({
  bridge: {
    saveSettings: vi.fn(async () => undefined),
    saveSession: vi.fn(async () => undefined),
    forgetPhoto: vi.fn(async () => undefined),
  },
  describeError: (e: unknown) => String(e),
  isTauriRuntime: () => false,
}));

import {
  CROP_PRESETS,
  applyCropPreset,
  computeCropWindow,
  getActivePresetKey,
  handleResizeCropComposition,
  invertCropRatio,
  normalizeAngle,
  normalizeCropComposition,
  snapAngle,
} from "./cropGeometry";
import {
  buildSceneRequest,
  clampComposition,
  DEFAULT_COMPOSITION,
  normalizeSession,
  useAppStore,
} from "../store/useAppStore";

function photo(path: string): PhotoInfo {
  return {
    path,
    fileName: path.split("/").pop() ?? "a.jpg",
    width: 6000,
    height: 4000,
    metadata: { hasExif: true },
    format: "jpeg",
    fileSize: 1024,
    modifiedMs: 1,
    iccConverted: false,
    hasAlpha: false,
    warnings: [],
  };
}

describe("D10 cropGeometry pure math", () => {
  it("normalizes angle into (-180, 180] and supports 0° snap without sticking", () => {
    expect(normalizeAngle(0)).toBe(0);
    expect(normalizeAngle(-180)).toBe(180);
    expect(normalizeAngle(190)).toBe(-170);
    expect(normalizeAngle(540)).toBe(180);
    expect(snapAngle(0.3)).toBe(0);
    expect(snapAngle(-0.34)).toBe(0);
    expect(snapAngle(0.5)).toBe(0.5);
    expect(snapAngle(-0.5)).toBeCloseTo(-0.5);
    expect(normalizeCropComposition({ angle: Number.NaN, cropRatio: 99 }).angle).toBe(0);
    expect(normalizeCropComposition({ angle: 4, cropRatio: 99 }).cropRatio).toBe(5);
    expect(normalizeCropComposition({ cropRatio: 0.01 }).cropRatio).toBe(0.2);
  });

  it("matches cross-language Rust golden quad coordinates", () => {
    const a = computeCropWindow(6000, 4000, 1.5, { angle: 15, cropRatio: 1, zoom: 1, centerX: 0.5, centerY: 0.5 });
    expect(a.quadSrc.map((p) => [Number(p[0].toFixed(6)), Number(p[1].toFixed(6))])).toEqual([
      [1000, 845.299462],
      [4154.700538, 0],
      [5000, 3154.700538],
      [1845.299462, 4000],
    ]);

    const b = computeCropWindow(6000, 4000, 6000 / 2555, { angle: -12.5, cropRatio: null, zoom: 1.4, centerX: 0.3, centerY: 0.6 });
    expect(b.quadSrc.map((p) => [Number(p[0].toFixed(6)), Number(p[1].toFixed(6))])).toEqual([
      [369.691995, 862.923833],
      [4285.714286, 1731.085074],
      [3916.022291, 3398.657899],
      [0, 2530.496659],
    ]);
    const c2 = computeCropWindow(6000, 4000, 1.5, { angle: 0, cropRatio: 2.35, zoom: 1, centerX: 0.5, centerY: 0.5 });
    expect(c2.ratio).toBeCloseTo(2.35, 9);
    expect(getActivePresetKey({ cropRatio: 2.35 }, 6000, 4000)).toBe("2.35:1");
    expect(getActivePresetKey({ cropRatio: 1 / 2.35 }, 6000, 4000)).toBe("1:2.35");
    expect(getActivePresetKey({ cropRatio: 1.2345 }, 6000, 4000)).toBe("free");

    const d = computeCropWindow(6000, 4000, 1.5, { angle: 12, cropRatio: 1 / 2.35, zoom: 1, centerX: 0.5, centerY: 0.5 });
    expect(d.quadSrc.map((p) => [Number(p[0].toFixed(6)), Number(p[1].toFixed(6))])).toEqual([
      [1829.678188, 331.788285],
      [3390.619343, 0],
      [4170.321812, 3668.211715],
      [2609.380657, 4000],
    ]);
  });

  it("keeps CROP_PRESETS as single source with reciprocal pairs and preset semantics", () => {
    const ratios = Object.fromEntries(CROP_PRESETS.filter((p) => p.kind === "ratio").map((p) => [p.key, p.ratio!]));
    expect(ratios["4:3"] / ratios["3:4"]).toBeCloseTo(16 / 9, 12);
    expect(ratios["4:3"]).toBeCloseTo(4 / 3);
    expect(1 / ratios["3:4"]).toBeCloseTo(ratios["4:3"], 12);
    expect(1 / ratios["9:16"]).toBeCloseTo(ratios["16:9"], 12);
    expect(1 / ratios["1:2.35"]).toBeCloseTo(2.35, 12);

    // Invert from default 3:2 photo -> 2:3 -> back to 3:2.
    const base = { zoom: 2.5, centerX: 0.4, centerY: 0.6, angle: 7, cropRatio: null };
    const inv1 = invertCropRatio(base, 6000, 4000, 1.5);
    expect(inv1.cropRatio).toBeCloseTo(2 / 3, 9);
    const inv2 = invertCropRatio({ ...base, ...inv1 }, 6000, 4000, 1.5);
    expect(inv2.cropRatio).toBeCloseTo(1.5, 9);
    expect(invertCropRatio({ ...base, cropRatio: 1 }, 6000, 4000, 1.5)).toEqual({});

    // Apply preset keeps angle/center, resets zoom; free locks current effective ratio.
    const applied = applyCropPreset(base, "2.35:1", 6000, 4000);
    expect(applied.cropRatio).toBeCloseTo(2.35);
    expect(applied.zoom).toBe(1);
    expect(applied.angle).toBeUndefined();
    const freeApplied = applyCropPreset({ ...base, cropRatio: 2.35 }, "free", 6000, 4000);
    expect(freeApplied.cropRatio).toBeCloseTo(2.35);
    const defApplied = applyCropPreset(base, "default", 6000, 4000);
    expect(defApplied.cropRatio).toBeNull();
    expect(defApplied.zoom).toBe(1);
    expect(getActivePresetKey({ cropRatio: 6000 / 4000 }, 6000, 4000)).toBe("original");
  });

  it("keeps 1000 random windows inside source bounds with exact ratio", () => {
    let seed = 1234567;
    const rnd = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 1000; i += 1) {
      const sw = 1500 + rnd() * 5000;
      const sh = 1200 + rnd() * 5000;
      const angle = rnd() * 90 - 45;
      const ratio = i % 2 === 0 ? 1 : 0.3 + rnd() * 3;
      const c = normalizeCropComposition({ angle, cropRatio: ratio, zoom: 1 + rnd() * 4, centerX: rnd(), centerY: rnd() });
      const win = computeCropWindow(sw, sh, sw / sh, c);
      for (const [x, y] of win.quadSrc) {
        expect(x).toBeGreaterThanOrEqual(-1e-7);
        expect(x).toBeLessThanOrEqual(sw + 1e-7);
        expect(y).toBeGreaterThanOrEqual(-1e-7);
        expect(y).toBeLessThanOrEqual(sh + 1e-7);
      }
      expect(Math.abs(win.cropW / win.cropH - ratio)).toBeLessThan(1e-9);
    }
  });

  it("handles free vs locked handle resize", () => {
    const start = normalizeCropComposition({ zoom: 2, angle: 5 });
    const locked = handleResizeCropComposition(start, 0, [-50, -50], [-100, -100], 400, 300, false);
    expect(locked.zoom).toBeCloseTo(1);
    const free = handleResizeCropComposition({ ...start, cropRatio: 1 }, 0, [-50, -50], [-100, -25], 400, 300, true);
    expect(free.cropRatio).toBeCloseTo(4);
  });
});

describe("D10 store crop draft workflow", () => {
  beforeEach(() => {
    useAppStore.setState({
      photos: [photo("C:/a.jpg"), photo("C:/b.jpg")],
      activePath: "C:/a.jpg",
      templateId: "white-paper",
      template: {
        schema: "margins.frame/1", id: "white-paper", name: "白纸",
        canvas: { background: "#fff", width: "SW", height: "SH" },
        params: {}, vars: {}, missingPolicy: { preview: "dash", export: "blank", warn: false },
        layers: [{ id: "p", type: "photo", fit: "natural", frame: { x: 0, y: 0, w: "SW", h: "SH" }, cornerRadius: 0 }],
      },
      compositions: { "C:/a.jpg": { ...DEFAULT_COMPOSITION, angle: 2 }, "C:/b.jpg": { ...DEFAULT_COMPOSITION, angle: 30, cropRatio: 4 / 3 } },
      cropDraft: null,
      past: [],
      future: [],
      dragBefore: null,
      coalesceBase: null,
    });
  });

  it("keeps edits in draft, commits once with label, and undoes in one Ctrl+Z", () => {
    const committedBefore = useAppStore.getState().compositions["C:/a.jpg"];
    useAppStore.getState().enterCrop("C:/a.jpg");
    useAppStore.getState().updateCropDraft({ angle: 12.4, cropRatio: 1 });
    useAppStore.getState().updateCropDraft({ zoom: 1.6, centerX: 0.42 });
    expect(useAppStore.getState().compositions["C:/a.jpg"]).toEqual(committedBefore);
    expect(useAppStore.getState().past).toHaveLength(0);

    const scene = buildSceneRequest(useAppStore.getState(), useAppStore.getState().photos[0], true);
    expect(scene.composition.angle).toBeCloseTo(12.4);
    expect(scene.composition.cropRatio).toBe(1);

    useAppStore.getState().commitCropDraft();
    const s = useAppStore.getState();
    expect(s.cropDraft).toBeNull();
    expect(s.compositions["C:/a.jpg"].angle).toBeCloseTo(12.4);
    expect(s.past).toHaveLength(1);
    expect(s.past[0].label).toBe("裁切与旋转");
    s.undo();
    expect(useAppStore.getState().compositions["C:/a.jpg"]).toEqual(clampComposition(committedBefore));
  });

  it("cancels draft without history, auto-commits on photo switch, and persists through session", () => {
    useAppStore.getState().enterCrop("C:/a.jpg");
    useAppStore.getState().updateCropDraft({ angle: 45 });
    useAppStore.getState().cancelCropDraft();
    expect(useAppStore.getState().compositions["C:/a.jpg"].angle).toBe(2);
    expect(useAppStore.getState().past).toHaveLength(0);

    useAppStore.getState().enterCrop("C:/a.jpg");
    useAppStore.getState().updateCropDraft({ angle: -5.5, cropRatio: 16 / 9 });
    useAppStore.getState().setActivePhoto("C:/b.jpg");
    expect(useAppStore.getState().cropDraft).toBeNull();
    expect(useAppStore.getState().compositions["C:/a.jpg"].angle).toBeCloseTo(-5.5);

    const session = normalizeSession({
      version: 2,
      photoPaths: ["C:/a.jpg"],
      templateId: "white-paper",
      compositions: {
        "C:/a.jpg": useAppStore.getState().compositions["C:/a.jpg"],
        "C:/legacy.jpg": { zoom: 1.2, centerX: 0.4, centerY: 0.6 },
      },
    });
    expect(session?.compositions["C:/a.jpg"].angle).toBeCloseTo(-5.5);
    expect(session?.compositions["C:/a.jpg"].cropRatio).toBeCloseTo(16 / 9);
    expect(session?.compositions["C:/legacy.jpg"].angle).toBe(0);
  });

  it("batch apply copies only zoom/position and leaves per-photo angle and cropRatio", () => {
    useAppStore.getState().setCompositionLive({ zoom: 2, centerX: 0.25, centerY: 0.7, angle: 8, cropRatio: 1 });
    useAppStore.getState().commitInteraction();
    useAppStore.getState().applyCompositionToAll();
    const b = useAppStore.getState().compositions["C:/b.jpg"];
    expect(b.zoom).toBe(2);
    expect(b.centerX).toBeCloseTo(0.25);
    expect(b.angle).toBe(30);
    expect(b.cropRatio).toBeCloseTo(4 / 3);
    useAppStore.getState().undo();
    expect(useAppStore.getState().compositions["C:/b.jpg"].zoom).toBe(1);
  });
});
