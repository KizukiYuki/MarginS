import { clampParam } from "../lib/templates";
import type { PhotoInfo, Template } from "../types";

export function activePhotoOf(s: { activePath: string | null; photos: PhotoInfo[]; photosByPath?: Record<string, PhotoInfo> }): PhotoInfo | null {
  if (!s.activePath) return null;
  return s.photosByPath?.[s.activePath] ?? s.photos.find((p) => p.path === s.activePath) ?? null;
}

export function bottomSpecClamp(template: Template, value: number): number {
  const spec = template.params.bottomBarRatio;
  return spec ? clampParam(spec, value) : value;
}

export function normalizeHex(hex: string): string {
  let h = hex.trim();
  if (!h.startsWith("#")) h = `#${h}`;
  if (/^#[0-9a-fA-F]{6}$/.test(h)) return h.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(h)) {
    const r = h[1], g = h[2], b = h[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return "#FFFFFF";
}

let toastCounter = 1;
export function nextToastId(): string {
  return `toast-${Date.now()}-${toastCounter++}`;
}
