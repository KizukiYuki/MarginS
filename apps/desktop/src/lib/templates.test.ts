import { describe, expect, it } from "vitest";
import {
  clampParam,
  defaultParams,
  estimateCaptionPx,
  formatBytes,
  formatParamValue,
  formatRatioPercent,
  hasCoverFrame,
  makeCustomTemplate,
  makeTemplateId,
  normalizeParams,
  paramsModified,
  sanitizeSlug,
  templateTextStyle,
} from "./templates";
import type { PhotoInfo, Template } from "../types";

function minimalTemplate(overrides: Partial<Template> = {}): Template {
  return {
    schema: "margins.frame/1",
    id: "demo",
    name: "演示",
    canvas: { background: "#000000", width: "W", height: "H" },
    params: {
      side: { label: "留白", group: "留白", type: "ratio", of: "shortEdge", default: 0.05, min: 0, max: 0.2, step: 0.001, advanced: false },
      dim: { label: "明暗", group: "背景", type: "number", default: 0.14, min: 0, max: 0.4, step: 0.01, advanced: false },
    },
    vars: {},
    missingPolicy: { preview: "dash", export: "blank", warn: true },
    layers: [
      {
        id: "caption",
        type: "text",
        text: "{camera} × {author}",
        font: { postscript: "InkFree", family: "Ink Free", style: "Regular", fallback: ["Segoe Print"] },
        size: "10",
        color: "#FFFFFF",
        opacity: 1,
        align: "center",
        valign: "middle",
        box: { x: 0, y: 0, w: 100, h: 20 },
        offset: { x: 0, y: 0 },
        autoFit: { enabled: true, minScale: 0.55, maxLines: 1 },
      },
    ],
    ...overrides,
  };
}

const photo: PhotoInfo = {
  path: "C:/a.jpg",
  fileName: "a.jpg",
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

describe("template helpers", () => {
  it("clamps and snaps parameter values", () => {
    const spec = { label: "x", type: "ratio" as const, of: "shortEdge", default: 0.06, min: 0, max: 0.2, step: 0.001, advanced: false };
    expect(clampParam(spec, -1)).toBe(0);
    expect(clampParam(spec, 5)).toBe(0.2);
    expect(clampParam(spec, 0.06049)).toBeCloseTo(0.06, 6);
  });

  it("normalizes missing/invalid incoming params", () => {
    const t = minimalTemplate();
    expect(normalizeParams(t)).toEqual({ side: 0.05, dim: 0.14 });
    expect(normalizeParams(t, { side: 0.1, dim: 99 })).toEqual({ side: 0.1, dim: 0.4 });
    expect(normalizeParams(t, { unknown: 3 } as Record<string, number>)).toEqual({ side: 0.05, dim: 0.14 });
  });

  it("formats parameter values", () => {
    const t = minimalTemplate();
    expect(formatRatioPercent(0.1216186, 0.001)).toBe("12.2%");
    expect(formatParamValue(t.params.side, 0.06)).toBe("6.0%");
    expect(formatParamValue(t.params.dim, 0.14)).toBe("14%");
    expect(formatBytes(1536)).toBe("1.5 KB");
  });

  it("detects modified params and creates custom templates with current defaults", () => {
    const t = minimalTemplate();
    const p = defaultParams(t);
    expect(paramsModified(t, p)).toBe(false);
    const modified = { ...p, side: 0.08 };
    expect(paramsModified(t, modified)).toBe(true);
    const custom = makeCustomTemplate(t, "  我的边框  ", modified, "my-test");
    expect(custom.id).toBe("my-test");
    expect(custom.name).toBe("我的边框");
    expect(custom.params.side.default).toBeCloseTo(0.08, 6);
    expect(custom.params.dim.default).toBe(0.14);
    expect(custom.category).toBe("我的模板");
    // Original template is not mutated.
    expect(t.params.side.default).toBe(0.05);
  });

  it("builds safe template ids", () => {
    expect(sanitizeSlug("My Cool Frame! 2026")).toBe("my-cool-frame-2026");
    const id = makeTemplateId("我的边框");
    expect(id).toMatch(/^my-[a-z0-9-]+$/);
    expect(id.length).toBeLessThanOrEqual(48);
  });

  it("reads template text style and cover flag", () => {
    const t = minimalTemplate();
    expect(hasCoverFrame(t)).toBe(false);
    expect(templateTextStyle(t).content).toBe("{camera} × {author}");
    expect(templateTextStyle(t).font.family).toBe("Ink Free");
  });

  it("estimates caption pixel size for blur and cinema ratios", () => {
    const blur = minimalTemplate({ id: "blur-frame" });
    expect(estimateCaptionPx(blur, { captionScale: 0.028 }, photo)).toBeCloseTo(112, 5);
    const cinema = minimalTemplate({ id: "cinema-black" });
    // 6000x4000 -> 6000x3375; captionScale 150/4473
    expect(estimateCaptionPx(cinema, { captionScale: 150 / 4473 }, photo)).toBeCloseTo(113.179, 2);
  });
});
