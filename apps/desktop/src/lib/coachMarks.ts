export const CURRENT_ONBOARDING_VERSION = 1;

export interface RectLike {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type CoachSide = "top" | "bottom" | "left" | "right";

export interface CoachPlacement {
  cardX: number;
  cardY: number;
  side: CoachSide;
  /** Distance in px from the card's left (top/bottom side) or top (left/right side) edge to the arrow tip. */
  arrowOffset: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (hi < lo) return lo;
  return Math.min(hi, Math.max(lo, v));
}

export function computeCoachPlacement(
  anchorRect: RectLike,
  cardSize: { width: number; height: number },
  viewportSize: { width: number; height: number },
  preferredSide: CoachSide = "bottom",
): CoachPlacement {
  const gap = 12;
  const margin = 12;
  const { width: cw, height: ch } = cardSize;
  const { width: vw, height: vh } = viewportSize;

  const anchorCenterX = anchorRect.x + anchorRect.width / 2;
  const anchorCenterY = anchorRect.y + anchorRect.height / 2;

  const positions: Record<CoachSide, { cardX: number; cardY: number }> = {
    bottom: { cardX: anchorCenterX - cw / 2, cardY: anchorRect.y + anchorRect.height + gap },
    top: { cardX: anchorCenterX - cw / 2, cardY: anchorRect.y - ch - gap },
    right: { cardX: anchorRect.x + anchorRect.width + gap, cardY: anchorCenterY - ch / 2 },
    left: { cardX: anchorRect.x - cw - gap, cardY: anchorCenterY - ch / 2 },
  };

  const fits = (side: CoachSide): boolean => {
    const p = positions[side];
    if (side === "bottom" || side === "top") return p.cardY >= margin - 0.5 && p.cardY + ch <= vh - margin + 0.5;
    return p.cardX >= margin - 0.5 && p.cardX + cw <= vw - margin + 0.5;
  };

  const order: CoachSide[] = [preferredSide, "bottom", "top", "right", "left"].filter(
    (s, i, arr): s is CoachSide => i === arr.indexOf(s) && ["top", "bottom", "left", "right"].includes(s),
  ) as CoachSide[];

  let chosen: CoachSide = preferredSide;
  if (!fits(chosen)) {
    chosen = order.find((s) => fits(s)) ?? preferredSide;
  }
  if (!fits(chosen)) {
    // Pick the side with most free space along its placement axis.
    const free: Record<CoachSide, number> = {
      bottom: vh - (anchorRect.y + anchorRect.height),
      top: anchorRect.y,
      right: vw - (anchorRect.x + anchorRect.width),
      left: anchorRect.x,
    };
    chosen = (Object.keys(free) as CoachSide[]).sort((a, b) => free[b] - free[a])[0] ?? preferredSide;
  }

  const pos = positions[chosen];
  const cardX = clamp(pos.cardX, margin, Math.max(margin, vw - cw - margin));
  const cardY = clamp(pos.cardY, margin, Math.max(margin, vh - ch - margin));

  const arrowOffset =
    chosen === "top" || chosen === "bottom"
      ? clamp(anchorCenterX - cardX, 16, Math.max(16, cw - 16))
      : clamp(anchorCenterY - cardY, 16, Math.max(16, ch - 16));

  return { cardX, cardY, side: chosen, arrowOffset };
}

export function shouldAutoStartOnboarding(args: {
  settingsRaw: unknown;
  onboardingVersion: number;
  onboardingDismissed: boolean;
}): boolean {
  if (args.onboardingDismissed) return false;
  if (args.onboardingVersion >= CURRENT_ONBOARDING_VERSION) return false;
  // Fresh install: settings.json was absent/null or an empty object.
  const raw = args.settingsRaw;
  const fresh = raw == null || (typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw as Record<string, unknown>).length === 0);
  return fresh && args.onboardingVersion === 0;
}

export interface OnboardingCloseResult {
  patch: { onboardingActive: false; onboardingDismissed?: boolean; onboardingVersion?: number; onboardingNoRemindDraft?: boolean };
  persist: boolean;
}

/** Pure reducer for closing/finishing coach marks, keeping manual-mode preferences intact. */
export function resolveOnboardingClose(
  state: { manual: boolean; noRemind: boolean },
  kind: "close" | "finish",
): OnboardingCloseResult {
  if (kind === "finish") {
    const patch: OnboardingCloseResult["patch"] = {
      onboardingActive: false,
      onboardingVersion: CURRENT_ONBOARDING_VERSION,
    };
    if (!state.manual && state.noRemind) patch.onboardingDismissed = true;
    return { patch, persist: true };
  }
  // kind === "close": checkbox itself already persisted its value immediately; never clobber manual prefs.
  return { patch: { onboardingActive: false }, persist: false };
}
