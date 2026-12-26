import type { PhotoInfo } from "../types";

export interface PhotoIndexFields {
  photos: PhotoInfo[];
  photosByPath: Record<string, PhotoInfo>;
  photoOrder: string[];
}

export function withPhotoIndex(photos: PhotoInfo[]): PhotoIndexFields {
  const photosByPath: Record<string, PhotoInfo> = {};
  const photoOrder: string[] = [];
  for (const p of photos) {
    if (!(p.path in photosByPath)) photoOrder.push(p.path);
    photosByPath[p.path] = p;
  }
  return { photos, photosByPath, photoOrder };
}

// Cache derived ordered array per `photoOrder` reference so selectors don't allocate new arrays per render.
const orderCache = new WeakMap<string[], { byPath: Record<string, PhotoInfo>; result: PhotoInfo[] }>();

export function selectOrderedPhotos(s: {
  photos: PhotoInfo[];
  photoOrder?: string[];
  photosByPath?: Record<string, PhotoInfo>;
}): PhotoInfo[] {
  if (!s.photoOrder || !s.photosByPath || s.photoOrder.length !== s.photos.length) return s.photos;
  const order = s.photoOrder;
  const cached = orderCache.get(order);
  if (cached && cached.byPath === s.photosByPath) return cached.result;
  const out: PhotoInfo[] = [];
  for (const path of order) {
    const p = s.photosByPath[path];
    if (p) out.push(p);
  }
  const result = out.length === s.photos.length ? out : s.photos;
  orderCache.set(order, { byPath: s.photosByPath, result });
  return result;
}

export function selectPhotoByPath(
  s: { activePath: string | null; photos: PhotoInfo[]; photosByPath?: Record<string, PhotoInfo> },
): PhotoInfo | null {
  if (!s.activePath) return null;
  return s.photosByPath?.[s.activePath] ?? s.photos.find((p) => p.path === s.activePath) ?? null;
}
