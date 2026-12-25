import type { AppearanceSettings, ThemeMode, UiFontScale } from "../types";

export const APPEARANCE_CACHE_KEY = "margins.appearance";

export const UI_FONT_SCALES: Record<UiFontScale, number> = {
  small: 0.92,
  standard: 1,
  large: 1.08,
  xlarge: 1.16,
};

export const THEME_BACKGROUNDS: Record<"light" | "dark", string> = {
  light: "#FAFAF9",
  dark: "#1C1917",
};

export function resolveTheme(mode: ThemeMode, systemPrefersDark: boolean): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  return systemPrefersDark ? "dark" : "light";
}

/** Clamp to 80%–150% and quantize to 5% steps. */
export function clampUiScale(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  const clamped = Math.min(1.5, Math.max(0.8, value));
  return Math.round(Math.round(clamped / 0.05) * 0.05 * 100) / 100;
}

export function normalizeUiFontScale(raw: unknown): UiFontScale {
  if (raw === "small" || raw === "standard" || raw === "large" || raw === "xlarge") return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw < 0.96) return "small";
    if (raw < 1.04) return "standard";
    if (raw < 1.12) return "large";
    return "xlarge";
  }
  return "standard";
}

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return true;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function getSystemPrefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function readAppearanceCache(): AppearanceSettings | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(APPEARANCE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AppearanceSettings>;
    return {
      themeMode: parsed.themeMode === "light" || parsed.themeMode === "dark" || parsed.themeMode === "system" ? parsed.themeMode : "system",
      uiScale: clampUiScale(parsed.uiScale ?? 1),
      uiFontScale: normalizeUiFontScale(parsed.uiFontScale),
      reduceMotion: Boolean(parsed.reduceMotion),
    };
  } catch {
    return null;
  }
}

function writeAppearanceCache(settings: AppearanceSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable: settings.json still persists the values */
  }
}

let didApplySettings = false;
let transitionTimer: number | null = null;
let zoomRequestSeq = 0;

export interface ApplyAppearanceOptions {
  /** Allow the short manual theme transition; startup applies without one. */
  animate?: boolean;
  /** Keep the first-frame localStorage mirror in sync (default true). */
  updateCache?: boolean;
}

/**
 * Apply theme, UI font scale, UI zoom and reduced-motion to the document and
 * (when running under Tauri) to the native window / WebView. Pure UI concern:
 * never touches the render canvas or export pipeline.
 */
export function applyAppearance(settings: AppearanceSettings, opts: ApplyAppearanceOptions = {}): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const root = document.documentElement;
  const systemDark = getSystemPrefersDark();
  const resolved = resolveTheme(settings.themeMode, systemDark);
  const reduce = Boolean(settings.reduceMotion || getSystemPrefersReducedMotion());
  const uiScale = clampUiScale(settings.uiScale);
  const fontScale = UI_FONT_SCALES[settings.uiFontScale] ?? 1;

  const previousTheme = root.getAttribute("data-theme");
  const shouldAnimate =
    opts.animate !== false && didApplySettings && previousTheme !== null && previousTheme !== resolved && !reduce;

  if (transitionTimer !== null) {
    window.clearTimeout(transitionTimer);
    transitionTimer = null;
    root.classList.remove("theme-transition");
  }
  if (shouldAnimate) {
    root.classList.add("theme-transition");
    transitionTimer = window.setTimeout(() => {
      transitionTimer = null;
      root.classList.remove("theme-transition");
    }, 180);
  }

  root.setAttribute("data-theme", resolved);
  root.style.colorScheme = resolved;
  root.style.setProperty("--ui-font-scale", String(fontScale));
  root.setAttribute("data-reduce-motion", reduce ? "true" : "false");
  root.style.background = THEME_BACKGROUNDS[resolved];

  if (opts.updateCache !== false) writeAppearanceCache({ ...settings, uiScale });

  if (isTauri()) {
    void (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        // In "system" mode reset the native window to follow Windows itself.
        // Forcing a resolved light/dark value here would also override the
        // WebView's prefers-color-scheme and create a feedback loop.
        await win.setTheme(settings.themeMode === "system" ? null : resolved).catch(() => undefined);
        await win.setBackgroundColor(THEME_BACKGROUNDS[resolved]).catch(() => undefined);
      } catch (err) {
        console.warn("apply window theme failed", err);
      }
    })();

    const seq = ++zoomRequestSeq;
    void (async () => {
      try {
        const { getCurrentWebview } = await import("@tauri-apps/api/webview");
        if (seq !== zoomRequestSeq) return;
        await getCurrentWebview().setZoom(uiScale);
        window.dispatchEvent(new Event("resize"));
      } catch (err) {
        console.warn("apply webview zoom failed", err);
      }
    })();
  } else if (root.style instanceof CSSStyleDeclaration) {
    // Browser-only visual fallback for development / tests.
    root.style.zoom = Math.abs(uiScale - 1) < 0.001 ? "" : String(uiScale);
    window.dispatchEvent(new Event("resize"));
  }

  didApplySettings = true;
}

/** Subscribe to OS theme and reduced-motion changes. */
export function subscribeSystemAppearance(onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => undefined;
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const handler = () => onChange();
  darkQuery.addEventListener("change", handler);
  motionQuery.addEventListener("change", handler);
  return () => {
    darkQuery.removeEventListener("change", handler);
    motionQuery.removeEventListener("change", handler);
  };
}

/** Test hook: reset module-level animation state between tests. */
export function resetAppearanceStateForTests(): void {
  didApplySettings = false;
  transitionTimer = null;
  zoomRequestSeq = 0;
}
