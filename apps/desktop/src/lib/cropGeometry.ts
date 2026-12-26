import type { Composition } from "../types";

export const CROP_RATIO_MIN = 0.2;
export const CROP_RATIO_MAX = 5.0;
export const CROP_ZOOM_MIN = 1;
export const CROP_ZOOM_MAX = 8;
export const ANGLE_SNAP_THRESHOLD = 0.35;

export interface CropWindowGeometry {
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
  cropW: number;
  cropH: number;
  ratio: number;
  quadSrc: [[number, number], [number, number], [number, number], [number, number]];
  rotated: boolean;
}

export interface CropPreset {
  key: string;
  label: string;
  kind: "default" | "original" | "ratio" | "free";
  ratio?: number;
  row?: 1 | 2;
  quick?: boolean;
}

export const CROP_PRESETS: CropPreset[] = [
  { key: "default", label: "跟随默认", kind: "default", row: 1 },
  { key: "original", label: "原比例", kind: "original", row: 1 },
  { key: "1:1", label: "1:1", kind: "ratio", ratio: 1, row: 1, quick: true },
  { key: "4:3", label: "4:3", kind: "ratio", ratio: 4 / 3, row: 1, quick: true },
  { key: "3:4", label: "3:4", kind: "ratio", ratio: 3 / 4, row: 1, quick: true },
  { key: "16:9", label: "16:9", kind: "ratio", ratio: 16 / 9, row: 2, quick: true },
  { key: "9:16", label: "9:16", kind: "ratio", ratio: 9 / 16, row: 2, quick: true },
  { key: "2.35:1", label: "2.35:1", kind: "ratio", ratio: 2.35, row: 2, quick: true },
  { key: "1:2.35", label: "1:2.35", kind: "ratio", ratio: 1 / 2.35, row: 2, quick: true },
  { key: "free", label: "自由", kind: "free", row: 1 },
];

export function resolvePresetRatio(
  preset: CropPreset,
  sourceW: number,
  sourceH: number,
  currentEffectiveRatio?: number,
): number | null {
  switch (preset.kind) {
    case "default":
      return null;
    case "original":
      return sourceW > 0 && sourceH > 0 ? sourceW / sourceH : null;
    case "ratio":
      return preset.ratio ?? null;
    case "free":
      return currentEffectiveRatio ?? (sourceW > 0 && sourceH > 0 ? sourceW / sourceH : 1);
  }
}

export function getActivePresetKey(composition: Partial<Composition> | null | undefined, sourceW: number, sourceH: number): string {
  const r = clampCropRatio(composition?.cropRatio);
  if (r === null) return "default";
  for (const p of CROP_PRESETS) {
    if (p.kind !== "original" && p.kind !== "ratio") continue;
    const target = p.kind === "original" ? sourceW / Math.max(1, sourceH) : p.ratio!;
    if (Math.abs(r - target) < 1e-4) return p.key;
  }
  return "free";
}

export function applyCropPreset(
  composition: Partial<Composition>,
  presetKey: string,
  sourceW: number,
  sourceH: number,
): Partial<Composition> {
  const preset = CROP_PRESETS.find((p) => p.key === presetKey);
  if (!preset) return {};
  if (preset.kind === "free") {
    const win = computeCropWindow(sourceW, sourceH, sourceW / Math.max(1, sourceH), composition);
    return { cropRatio: clampCropRatio(win.ratio) };
  }
  const ratio = resolvePresetRatio(preset, sourceW, sourceH);
  return { cropRatio: ratio === null ? null : clampCropRatio(ratio), zoom: 1 };
}

export function invertCropRatio(
  composition: Partial<Composition>,
  sourceW: number,
  sourceH: number,
  defaultRatio: number,
): Partial<Composition> {
  const win = computeCropWindow(sourceW, sourceH, defaultRatio, composition);
  const effR = win.ratio;
  if (!Number.isFinite(effR) || effR <= 0 || Math.abs(effR - 1) < 1e-6) return {};
  return { cropRatio: clampCropRatio(1 / effR), zoom: 1 };
}

export function normalizeAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  let a = angle % 360;
  if (a <= -180) a += 360;
  else if (a > 180) a -= 360;
  return Math.abs(a) < 1e-12 ? 0 : a;
}

export function snapAngle(angle: number, threshold = ANGLE_SNAP_THRESHOLD): number {
  const a = normalizeAngle(angle);
  return Math.abs(a) <= threshold ? 0 : a;
}

export function clampCropRatio(r: unknown): number | null {
  if (typeof r !== "number" || !Number.isFinite(r) || r <= 0) return null;
  return Math.min(CROP_RATIO_MAX, Math.max(CROP_RATIO_MIN, r));
}

export type NormalizedCropComposition = Composition & { angle: number; cropRatio: number | null };

export function normalizeCropComposition(c: Partial<Composition> | null | undefined): NormalizedCropComposition {
  const zoom = typeof c?.zoom === "number" && Number.isFinite(c.zoom) ? Math.min(CROP_ZOOM_MAX, Math.max(CROP_ZOOM_MIN, c.zoom)) : 1;
  const centerX = typeof c?.centerX === "number" && Number.isFinite(c.centerX) ? Math.min(1, Math.max(0, c.centerX)) : 0.5;
  const centerY = typeof c?.centerY === "number" && Number.isFinite(c.centerY) ? Math.min(1, Math.max(0, c.centerY)) : 0.5;
  const angle = normalizeAngle(typeof c?.angle === "number" ? c.angle : 0);
  return { zoom, centerX, centerY, angle, cropRatio: clampCropRatio(c?.cropRatio) };
}

export function isDefaultCropComposition(c: Composition | undefined | null): boolean {
  if (!c) return true;
  return Math.abs(c.zoom - 1) < 1e-9 && Math.abs(c.centerX - 0.5) < 1e-9 && Math.abs(c.centerY - 0.5) < 1e-9 &&
    Math.abs(normalizeAngle(c.angle ?? 0)) < 1e-9 && clampCropRatio(c.cropRatio) === null;
}

export function computeCropWindow(
  sourceW: number,
  sourceH: number,
  defaultRatio: number,
  composition: Partial<Composition>,
): CropWindowGeometry {
  const sw = Math.max(1, sourceW);
  const sh = Math.max(1, sourceH);
  const c = normalizeCropComposition(composition);
  const ratio = clampCropRatio(c.cropRatio) ?? (Number.isFinite(defaultRatio) && defaultRatio > 0 ? defaultRatio : sw / sh);
  const r = Math.min(CROP_RATIO_MAX, Math.max(CROP_RATIO_MIN, ratio));
  const theta = (normalizeAngle(c.angle) * Math.PI) / 180;
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const ac = Math.abs(cosT);
  const as = Math.abs(sinT);

  const baseW = Math.min(sw / (ac + as / r), sh / (as + ac / r));
  const cropW = Math.max(1, baseW / c.zoom);
  const cropH = Math.max(1, cropW / r);
  const hw = cropW * 0.5;
  const hh = cropH * 0.5;
  const extX = ac * hw + as * hh;
  const extY = as * hw + ac * hh;

  const ox = (c.centerX - 0.5) * sw;
  const oy = (c.centerY - 0.5) * sh;
  const wantX = sw * 0.5 + (cosT * ox + sinT * oy);
  const wantY = sh * 0.5 + (-sinT * ox + cosT * oy);
  const minCx = Math.min(extX, sw * 0.5);
  const maxCx = Math.max(sw - extX, minCx);
  const minCy = Math.min(extY, sh * 0.5);
  const maxCy = Math.max(sh - extY, minCy);
  const centerX = Math.min(maxCx, Math.max(minCx, wantX));
  const centerY = Math.min(maxCy, Math.max(minCy, wantY));

  const toSource = (dx: number, dy: number): [number, number] => [
    Math.min(sw, Math.max(0, centerX + cosT * dx + sinT * dy)),
    Math.min(sh, Math.max(0, centerY - sinT * dx + cosT * dy)),
  ];
  const quadSrc: CropWindowGeometry["quadSrc"] = [
    toSource(-hw, -hh),
    toSource(hw, -hh),
    toSource(hw, hh),
    toSource(-hw, hh),
  ];
  const xs = quadSrc.map((p) => p[0]);
  const ys = quadSrc.map((p) => p[1]);
  const srcX = Math.min(...xs);
  const srcY = Math.min(...ys);
  return {
    srcX,
    srcY,
    srcW: Math.max(...xs) - srcX,
    srcH: Math.max(...ys) - srcY,
    cropW,
    cropH,
    ratio: cropW / cropH,
    quadSrc,
    rotated: Math.abs(normalizeAngle(c.angle)) > 1e-9,
  };
}

/** Convert a source point through the crop window affine map into crop-rect UV space. */
export function sourcePointToWindowUv(quad: Array<[number, number]>, sx: number, sy: number): [number, number] {
  const ax = quad[1][0] - quad[0][0];
  const ay = quad[1][1] - quad[0][1];
  const bx = quad[3][0] - quad[0][0];
  const by = quad[3][1] - quad[0][1];
  const det = ax * by - bx * ay;
  if (Math.abs(det) < 1e-12) return [0.5, 0.5];
  const px = sx - quad[0][0];
  const py = sy - quad[0][1];
  return [(px * by - bx * py) / det, (ax * py - px * ay) / det];
}

/** Pan crop draft by a screen/canvas drag delta, mapping back into rotated source offsets. */
export function panCropComposition(
  start: Composition,
  dxCanvas: number,
  dyCanvas: number,
  frameW: number,
  frameH: number,
  winW: number,
  winH: number,
  sourceW: number,
  sourceH: number,
): NormalizedCropComposition {
  const wx = dxCanvas * (winW / Math.max(1, frameW));
  const wy = dyCanvas * (winH / Math.max(1, frameH));
  const theta = (normalizeAngle(start.angle ?? 0) * Math.PI) / 180;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return normalizeCropComposition({
    ...start,
    centerX: start.centerX + (-c * wx + s * wy) / Math.max(1, sourceW),
    centerY: start.centerY + (-s * wx - c * wy) / Math.max(1, sourceH),
  });
}

/** Resize a crop draft from a corner-handle drag; locked ratio adjusts zoom, free also adjusts ratio. */
export function handleResizeCropComposition(
  start: Composition,
  handleIndex: number,
  startOffset: [number, number],
  currentOffset: [number, number],
  frameW: number,
  frameH: number,
  freeRatio: boolean,
): NormalizedCropComposition {
  const sx = startOffset[0];
  const sy = startOffset[1];
  const cx = currentOffset[0];
  const cy = currentOffset[1];
  if (Math.hypot(sx, sy) < 2) return normalizeCropComposition(start);
  const ratioScaleX = Math.max(0.15, Math.abs(cx / sx));
  const ratioScaleY = Math.max(0.15, Math.abs(cy / sy));
  if (freeRatio && Math.abs(sx) > 4 && Math.abs(sy) > 4) {
    const nextRatio = clampCropRatio(((start.cropRatio ?? frameW / frameH) * ratioScaleX) / ratioScaleY);
    return normalizeCropComposition({ ...start, cropRatio: nextRatio });
  }
  const scaleFactor = (Math.hypot(cx, cy) / Math.hypot(sx, sy));
  const zoom = Math.min(CROP_ZOOM_MAX, Math.max(CROP_ZOOM_MIN, start.zoom / Math.max(0.1, scaleFactor)));
  void handleIndex;
  return normalizeCropComposition({ ...start, zoom });
}
