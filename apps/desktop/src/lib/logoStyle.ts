import type { LogoStyleSettings } from "../types";

export function pickCustomLogoStyle(raw: unknown): Partial<LogoStyleSettings> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<LogoStyleSettings> = {};
  if (r.customLogoEnabled !== undefined) out.customLogoEnabled = Boolean(r.customLogoEnabled);
  if (r.customLogoPosition !== undefined) {
    out.customLogoPosition = typeof r.customLogoPosition === "string" ? r.customLogoPosition : "bottomRight";
  }
  if (r.customLogoSize !== undefined) {
    out.customLogoSize =
      typeof r.customLogoSize === "number" && Number.isFinite(r.customLogoSize)
        ? Math.min(0.2, Math.max(0.01, r.customLogoSize))
        : 0.035;
  }
  if (r.customLogoOpacity !== undefined) {
    out.customLogoOpacity =
      typeof r.customLogoOpacity === "number" && Number.isFinite(r.customLogoOpacity)
        ? Math.min(1, Math.max(0.05, r.customLogoOpacity))
        : 1;
  }
  if (r.customLogoTint !== undefined) {
    out.customLogoTint = typeof r.customLogoTint === "string" ? r.customLogoTint : "none";
  }
  return out;
}
