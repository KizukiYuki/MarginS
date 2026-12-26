import type { ExportScope, PhotoInfo } from "../types";

/** Maximum fraction trimmed from a SINGLE side when filling a cover slot of `slotRatio`. */
export function computeMaxSideCropLoss(photoW: number, photoH: number, slotRatio: number): number {
  if (!(photoW > 0 && photoH > 0) || !(slotRatio > 0)) return 0;
  const pr = photoW / photoH;
  const totalLoss = 1 - Math.min(pr, slotRatio) / Math.max(pr, slotRatio);
  return totalLoss / 2;
}

/** Resolve a template's effective cover slot ratio from vars/template JSON (pure). */
export function slotRatioFromVars(vars: Record<string, unknown> | undefined, fallback = 16 / 9): number {
  const raw = vars?.slotAspect;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  return fallback;
}

export function resolveExportScopePhotos(
  photos: PhotoInfo[],
  scope: ExportScope,
  opts: { activePath: string | null; selectedPaths: string[]; filtered: PhotoInfo[] },
): PhotoInfo[] {
  switch (scope) {
    case "active":
      return photos.filter((p) => p.path === opts.activePath);
    case "filtered":
      return opts.filtered;
    case "selected": {
      const set = new Set(opts.selectedPaths);
      return photos.filter((p) => set.has(p.path));
    }
    default:
      return photos;
  }
}

export function describeExportTarget(
  dirStrategy: "fixed" | "photoSubdir",
  exportDir: string,
  subdirName: string,
  defaultDir: string,
): string {
  if (dirStrategy === "photoSubdir") {
    const sub = subdirName.trim() || "framed";
    return `每张原图所在文件夹下的 ${sub}/ 子目录（自动创建）`;
  }
  return exportDir || defaultDir || "默认导出目录";
}
