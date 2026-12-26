import type {
  FontSpec,
  LayerSpec,
  ParamSpec,
  PhotoInfo,
  PhotoLayerSpec,
  Template,
  TextLayerSpec,
} from "../types";

export const BUILTIN_TEMPLATE_IDS = ["blur-frame", "white-paper", "cinema-black", "mat-card", "film-line"] as const;

export function cloneTemplate(template: Template): Template {
  return JSON.parse(JSON.stringify(template)) as Template;
}

export function defaultParams(template: Template): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, spec] of Object.entries(template.params)) {
    out[key] = spec.default;
  }
  return out;
}

export function normalizeParams(template: Template, incoming?: Record<string, number> | null): Record<string, number> {
  const out = defaultParams(template);
  if (!incoming) return out;
  for (const [key, spec] of Object.entries(template.params)) {
    const raw = incoming[key];
    if (typeof raw === "number" && Number.isFinite(raw)) {
      out[key] = Math.min(spec.max, Math.max(spec.min, raw));
    }
  }
  return out;
}

export function textLayerSpec(template: Template): TextLayerSpec | undefined {
  return template.layers.find((l): l is TextLayerSpec => l.type === "text");
}

export function textLayerSpecs(template: Template): TextLayerSpec[] {
  return template.layers.filter((l): l is TextLayerSpec => l.type === "text");
}

export function photoLayerSpec(template: Template): PhotoLayerSpec | undefined {
  return template.layers.find((l): l is PhotoLayerSpec => l.type === "photo");
}

export function backdropLayerSpec(template: Template): LayerSpec | undefined {
  return template.layers.find((l) => l.type === "blurred-backdrop");
}

export function hasCoverFrame(template: Template): boolean {
  return photoLayerSpec(template)?.fit === "cover";
}

export function templateTextStyle(template: Template): {
  content: string;
  font: FontSpec;
  color: string;
  opacity: number;
  autoFit: boolean;
} {
  const layer = textLayerSpec(template);
  return {
    content: layer?.text ?? "{camera}    ×    {author}",
    font: layer?.font ?? {
      postscript: "InkFree",
      family: "Ink Free",
      style: "Regular",
      fallback: ["Segoe Print", "Comic Sans MS", "Microsoft YaHei"],
    },
    color: layer?.color ?? "#FFFFFF",
    opacity: layer?.opacity ?? 1,
    autoFit: layer?.autoFit?.enabled ?? true,
  };
}

export function textFallbacks(template: Template): string[] {
  const layer = textLayerSpec(template);
  return layer?.font.fallback ?? ["Segoe Print", "Microsoft YaHei"];
}

export function paramsModified(template: Template, params: Record<string, number>): boolean {
  for (const [key, spec] of Object.entries(template.params)) {
    const v = params[key];
    if (typeof v !== "number") continue;
    if (Math.abs(v - spec.default) > Math.max(spec.step * 0.25, 1e-9)) return true;
  }
  return false;
}

export function formatRatioPercent(value: number, step = 0.001): string {
  const pct = value * 100;
  if (step >= 0.01) return `${pct.toFixed(0)}%`;
  if (step >= 0.005) return `${pct.toFixed(1)}%`;
  if (step >= 0.001) return `${pct.toFixed(1)}%`;
  return `${pct.toFixed(2)}%`;
}

/** Display string for a parameter (percentage for ratio/dim, raw otherwise). */
export function formatParamValue(spec: ParamSpec, value: number): string {
  if (spec.type === "ratio") return formatRatioPercent(value, spec.step);
  if (spec.unit === "percent" || spec.max <= 1.0) return `${Math.round(value * 100)}%`;
  return `${value}`;
}

export function clampParam(spec: ParamSpec, value: number): number {
  const clamped = Math.min(spec.max, Math.max(spec.min, value));
  // Snap to the step grid relative to min to avoid floating dust.
  const steps = Math.round((clamped - spec.min) / spec.step);
  const snapped = spec.min + steps * spec.step;
  return Math.min(spec.max, Math.max(spec.min, Number(snapped.toFixed(6))));
}

export function shortEdge(photo: Pick<PhotoInfo, "width" | "height">): number {
  return Math.min(photo.width, photo.height);
}

/** Approximate natural caption font size in output pixels (for letter spacing). */
export function estimateCaptionPx(
  template: Template,
  params: Record<string, number>,
  photo: Pick<PhotoInfo, "width" | "height">,
): number {
  const scale = params.captionScale ?? template.params.captionScale?.default ?? 0.028;
  const sw = photo.width;
  const sh = photo.height;
  if (template.id === "cinema-black") {
    const slotW = Math.min(sw, sh * 2.3491876);
    const w = Math.round(slotW);
    const h = Math.round((w * 9) / 16);
    return scale * h;
  }
  return scale * shortEdge(photo);
}

export function sanitizeSlug(input: string): string {
  const out = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return out.slice(0, 24);
}

export function makeTemplateId(name: string): string {
  const slug = sanitizeSlug(name);
  const rand = Math.random().toString(36).slice(2, 7);
  return `my-${slug || "style"}-${rand}`;
}

/** Create a user template whose defaults are the current parameter values. */
export function makeCustomTemplate(
  base: Template,
  name: string,
  params: Record<string, number>,
  id = makeTemplateId(name),
): Template {
  const next = cloneTemplate(base);
  next.id = id;
  next.name = name.trim();
  next.category = "我的模板";
  next.version = "1.0.0";
  for (const [key, spec] of Object.entries(next.params)) {
    const v = params[key];
    // Preserve the exact current value (e.g. template default 0.1216186…) instead of
    // snapping to the slider step grid; snapping would shift the saved template.
    spec.default = typeof v === "number" && Number.isFinite(v) ? Math.min(spec.max, Math.max(spec.min, v)) : spec.default;
  }
  return next;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatRemaining(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "";
  const s = Math.max(0, ms / 1000);
  if (s < 1) return "不到 1 秒";
  if (s < 60) return `约 ${Math.ceil(s)} 秒`;
  return `约 ${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`;
}

export function cameraKey(photo: PhotoInfo): string {
  return `${(photo.metadata.make ?? "").trim().toUpperCase()}|${(photo.metadata.model ?? "").trim().toUpperCase()}`;
}

/** Replace the first common caption separator (`×`, `|`, `·`, `—`) with `sep`. */
export function replaceCaptionSeparator(text: string, sep: string): string {
  const pattern = /\s*[×|·—]\s*/;
  if (pattern.test(text)) return text.replace(pattern, ` ${sep} `);
  if (text.includes("{camera}") && text.includes("{author}")) {
    return text.replace("{camera}", "{camera} ").replace("{author}", `${sep} {author}`);
  }
  return text.trim() ? `${text.trim()} ${sep} ` : ` ${sep} `;
}
