import type { Composition, FontRequest, PhotoOverrideEntry, Template, TextLayerOverride } from "../types";

export const MAX_HISTORY_ENTRIES = 60;
export const COALESCE_WINDOW_MS = 500;

export const HISTORY_FIELD_KEYS = [
  "templateId",
  "template",
  "params",
  "barsUnlinked",
  "textContent",
  "textVisible",
  "textFont",
  "fontCustomized",
  "textColor",
  "colorCustomized",
  "textOpacity",
  "textAutoFit",
  "textLetterSpacingEm",
  "author",
  "cameraAliases",
  "layerTextStyles",
  "photoOverrides",
] as const;

export type HistoryFieldKey = (typeof HISTORY_FIELD_KEYS)[number];
export interface EditorFields {
  templateId: unknown;
  template: unknown;
  params: unknown;
  barsUnlinked: unknown;
  textContent: string;
  textVisible: boolean;
  textFont: FontRequest;
  fontCustomized: boolean;
  textColor: string;
  colorCustomized: boolean;
  textOpacity: number;
  textAutoFit: boolean;
  textLetterSpacingEm: number;
  author: string;
  cameraAliases: Record<string, string>;
  layerTextStyles: Record<string, TextLayerOverride>;
  photoOverrides: Record<string, PhotoOverrideEntry>;
}
export type EditorSnapshot = EditorFields & { compositions: Record<string, Composition> };

export interface HistoryEntry {
  label: string;
  before: Partial<EditorFields>;
  after: Partial<EditorFields>;
  compositionChanges?: Record<string, { before: Composition; after: Composition }>;
}

const DEFAULT_COMP: Composition = { zoom: 1, centerX: 0.5, centerY: 0.5, angle: 0, cropRatio: null };

export function captureEditorSnapshot<T extends { compositions: Record<string, Composition> }>(s: T): EditorSnapshot {
  const rec = s as unknown as Record<string, unknown>;
  const fields = {} as EditorFields;
  for (const key of HISTORY_FIELD_KEYS) {
    (fields as unknown as Record<string, unknown>)[key] = rec[key];
  }
  const font = rec.textFont as FontRequest;
  const compositions: Record<string, Composition> = { ...s.compositions };
  return {
    ...fields,
    params: { ...(rec.params as Record<string, number>) },
    textFont: { ...font, fallback: [...font.fallback] },
    cameraAliases: { ...(rec.cameraAliases as Record<string, string>) },
    layerTextStyles: { ...(rec.layerTextStyles as Record<string, TextLayerOverride>) },
    photoOverrides: JSON.parse(JSON.stringify(rec.photoOverrides)) as Record<string, PhotoOverrideEntry>,
    compositions,
  };
}

function shallowRecordEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
}

function fieldChanged(key: HistoryFieldKey, a: unknown, b: unknown): boolean {
  if (a === b) return false;
  if ((key === "params" || key === "cameraAliases") && a && b) {
    return !shallowRecordEqual(a as Record<string, unknown>, b as Record<string, unknown>);
  }
  if ((key === "layerTextStyles" || key === "photoOverrides") && a && b) {
    return JSON.stringify(a) !== JSON.stringify(b);
  }
  if (key === "textFont" && a && b) {
    const fa = a as FontRequest;
    const fb = b as FontRequest;
    return fa.postscript !== fb.postscript || fa.family !== fb.family || fa.style !== fb.style || fa.fallback.join("|") !== fb.fallback.join("|");
  }
  return true;
}

export function sameComposition(a: Composition | undefined, b: Composition | undefined): boolean {
  const ca = a ?? DEFAULT_COMP;
  const cb = b ?? DEFAULT_COMP;
  return (
    ca.zoom === cb.zoom &&
    ca.centerX === cb.centerX &&
    ca.centerY === cb.centerY &&
    (ca.angle ?? 0) === (cb.angle ?? 0) &&
    (ca.cropRatio ?? null) === (cb.cropRatio ?? null)
  );
}

export function buildHistoryEntry<T extends { compositions: Record<string, Composition> }>(
  label: string,
  before: EditorSnapshot,
  next: T,
): HistoryEntry | null {
  const entryBefore: Partial<EditorFields> = {};
  const entryAfter: Partial<EditorFields> = {};
  for (const key of HISTORY_FIELD_KEYS) {
    const nv = (next as unknown as Record<string, unknown>)[key];
    if (fieldChanged(key, before[key], nv)) {
      (entryBefore as Record<string, unknown>)[key] = before[key];
      (entryAfter as Record<string, unknown>)[key] = nv;
    }
  }
  const compositionChanges: NonNullable<HistoryEntry["compositionChanges"]> = {};
  const paths = new Set([...Object.keys(before.compositions), ...Object.keys(next.compositions)]);
  for (const path of paths) {
    const b = before.compositions[path];
    const a = next.compositions[path];
    if (!sameComposition(a, b)) {
      compositionChanges[path] = { before: { ...(b ?? DEFAULT_COMP) }, after: { ...(a ?? DEFAULT_COMP) } };
    }
  }
  if (Object.keys(entryBefore).length === 0 && Object.keys(compositionChanges).length === 0) return null;
  return {
    label,
    before: entryBefore,
    after: entryAfter,
    ...(Object.keys(compositionChanges).length > 0 ? { compositionChanges } : {}),
  };
}

export function applyHistoryEntry<T extends { compositions: Record<string, Composition> }>(
  s: T,
  entry: HistoryEntry,
  direction: "undo" | "redo",
): Partial<T> {
  const values = direction === "undo" ? entry.before : entry.after;
  const patch: Record<string, unknown> = { ...values };
  if (entry.compositionChanges) {
    const compositions = { ...s.compositions };
    for (const [path, change] of Object.entries(entry.compositionChanges)) {
      compositions[path] = { ...(direction === "undo" ? change.before : change.after) };
    }
    patch.compositions = compositions;
  }
  return patch as Partial<T>;
}

export function shouldStartCoalescePush(
  lastCoalesceKey: string | null,
  key: string,
  now: number,
  lastCoalesceAt: number,
  hasBase: boolean,
): boolean {
  return lastCoalesceKey !== key || now - lastCoalesceAt > COALESCE_WINDOW_MS || !hasBase;
}

export function mergePastEntry(past: HistoryEntry[], entry: HistoryEntry | null, pushNew: boolean): HistoryEntry[] {
  if (!entry) return past;
  if (pushNew) return [...past.slice(-(MAX_HISTORY_ENTRIES - 1)), entry];
  return [...past.slice(0, -1), entry];
}

export function inferHistoryLabel(patch: object): string {
  const keys = Object.keys(patch);
  if (keys.includes("templateId")) return "切换边框模板";
  if (keys.includes("textContent")) return "修改文字内容";
  if (keys.includes("textFont")) return "更换文字字体";
  if (keys.includes("textColor")) return "修改文字颜色";
  if (keys.includes("textOpacity")) return "调整文字透明度";
  if (keys.includes("textLetterSpacingEm")) return "调整字间距";
  if (keys.includes("textVisible")) return "切换文字显隐";
  if (keys.includes("textAutoFit")) return "调整自动字号";
  if (keys.includes("author")) return "修改署名";
  if (keys.includes("cameraAliases")) return "修改相机别名";
  if (keys.includes("lensAliases")) return "修改镜头别名";
  if (keys.includes("layerTextStyles")) return "修改文字图层样式";
  if (keys.includes("photoOverrides")) return "修改单张照片样式";
  if (keys.includes("barsUnlinked")) return "切换上下留白联动";
  if (keys.includes("params")) return "调整边框留白";
  if (keys.includes("compositions")) return "移动取景构图";
  return "编辑样式";
}
