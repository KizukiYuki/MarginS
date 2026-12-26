import { describe, expect, it } from "vitest";
import {
  CURRENT_ONBOARDING_VERSION,
  computeCoachPlacement,
  resolveOnboardingClose,
  shouldAutoStartOnboarding,
} from "./coachMarks";

describe("D11 coach marks placement & semantics", () => {
  it("keeps card inside viewport and arrow aimed near anchor center", () => {
    const vw = { width: 1440, height: 900 };
    // Anchor near top-left: bottom placement works.
    const p1 = computeCoachPlacement({ x: 40, y: 10, width: 100, height: 36 }, { width: 320, height: 190 }, vw);
    expect(p1.side).toBe("bottom");
    expect(p1.cardX).toBeGreaterThanOrEqual(12);
    expect(p1.cardX + 320).toBeLessThanOrEqual(vw.width - 12 + 0.01);
    expect(p1.cardY).toBeGreaterThanOrEqual(12);

    // Anchor at bottom center: bottom lacks space -> flips to top.
    const bottomAnchor = { x: 600, y: 840, width: 360, height: 34 };
    const p2 = computeCoachPlacement(bottomAnchor, { width: 320, height: 190 }, vw);
    expect(p2.side).toBe("top");
    const anchorCenterX = bottomAnchor.x + bottomAnchor.width / 2;
    expect(Math.abs(p2.cardX + p2.arrowOffset - anchorCenterX)).toBeLessThan(1);
    expect(p2.cardY + 190).toBeLessThanOrEqual(bottomAnchor.y - 12 + 0.5);

    // Tiny viewport: card clamped inside margins, never (0,0) invalid negative.
    const tiny = computeCoachPlacement({ x: 2, y: 2, width: 10, height: 10 }, { width: 320, height: 190 }, { width: 360, height: 240 });
    expect(tiny.cardX).toBeGreaterThanOrEqual(12);
    expect(tiny.cardY).toBeGreaterThanOrEqual(12);
  });

  it("applies auto-start, close vs no-remind vs finish persistence rules", () => {
    expect(shouldAutoStartOnboarding({ settingsRaw: null, onboardingVersion: 0, onboardingDismissed: false })).toBe(true);
    expect(shouldAutoStartOnboarding({ settingsRaw: {}, onboardingVersion: 0, onboardingDismissed: false })).toBe(true);
    expect(shouldAutoStartOnboarding({ settingsRaw: { version: 3 }, onboardingVersion: 1, onboardingDismissed: false })).toBe(false);
    expect(shouldAutoStartOnboarding({ settingsRaw: null, onboardingVersion: 0, onboardingDismissed: true })).toBe(false);

    // Close without no-remind: session only, does not touch persisted version/dismissed.
    const r1 = resolveOnboardingClose({ manual: false, noRemind: false }, "close");
    expect(r1.patch.onboardingActive).toBe(false);
    expect(r1.patch.onboardingVersion).toBeUndefined();
    expect(r1.patch.onboardingDismissed).toBeUndefined();
    expect(r1.persist).toBe(false);

    // Manual close: does not clobber existing dismiss preference.
    const r2 = resolveOnboardingClose({ manual: true, noRemind: false }, "close");
    expect(r2.patch.onboardingDismissed).toBeUndefined();

    // Finish writes onboardingVersion = 1; keeps dismiss when checked.
    const r3 = resolveOnboardingClose({ manual: false, noRemind: true }, "finish");
    expect(r3.patch).toMatchObject({ onboardingActive: false, onboardingVersion: CURRENT_ONBOARDING_VERSION, onboardingDismissed: true });
    expect(r3.persist).toBe(true);
  });
});
