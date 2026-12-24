import type { GalleryOriginRect } from "../types";
import { EASING, MOTION, shouldReduceMotion, supportsWaapi } from "./modalMotion";

export function rectFromElement(el: Element | null | undefined): GalleryOriginRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!Number.isFinite(r.x) || !Number.isFinite(r.y) || r.width <= 0 || r.height <= 0) return null;
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

export interface FlipVars {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
}

export function computeFlip(from: GalleryOriginRect, to: GalleryOriginRect): FlipVars | null {
  if (from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0) return null;
  return {
    dx: from.x - to.x,
    dy: from.y - to.y,
    sx: Math.max(0.05, from.width / to.width),
    sy: Math.max(0.05, from.height / to.height),
  };
}

/**
 * Expand the gallery panel from the trigger rect with a WAAPI FLIP. Returns
 * the running animation (or null when motion is skipped/unavailable).
 */
export function animateGalleryOpen(panel: HTMLElement, origin: GalleryOriginRect | null): Animation | null {
  if (!origin || shouldReduceMotion() || !supportsWaapi()) return null;
  const toRect = panel.getBoundingClientRect();
  const flip = computeFlip(origin, { x: toRect.x, y: toRect.y, width: toRect.width, height: toRect.height });
  if (!flip) return null;
  panel.style.transformOrigin = "top left";
  const anim = panel.animate(
    [
      {
        transform: `translate(${flip.dx}px, ${flip.dy}px) scale(${flip.sx}, ${flip.sy})`,
        opacity: 0.7,
      },
      { transform: "translate(0px, 0px) scale(1, 1)", opacity: 1 },
    ],
    { duration: MOTION.galleryOpen, easing: EASING.enter, fill: "both" },
  );
  anim.finished
    .catch(() => undefined)
    .finally(() => {
      try {
        anim.cancel();
      } catch {
        /* ignore */
      }
      panel.style.transformOrigin = "";
    });
  return anim;
}

/** Collapse the gallery panel back toward the trigger rect; resolves when done. */
export async function animateGalleryClose(panel: HTMLElement | null, origin: GalleryOriginRect | null): Promise<void> {
  if (!origin || !panel || shouldReduceMotion() || !supportsWaapi()) {
    if (!shouldReduceMotion() && !origin) await new Promise((resolve) => window.setTimeout(resolve, MOTION.modalExit));
    return;
  }
  const fromRect = panel.getBoundingClientRect();
  const flip = computeFlip(origin, { x: fromRect.x, y: fromRect.y, width: fromRect.width, height: fromRect.height });
  if (!flip) return;
  panel.style.transformOrigin = "top left";
  const anim = panel.animate(
    [
      { transform: "translate(0px, 0px) scale(1, 1)", opacity: 1 },
      {
        transform: `translate(${flip.dx}px, ${flip.dy}px) scale(${flip.sx}, ${flip.sy})`,
        opacity: 0.35,
      },
    ],
    { duration: MOTION.galleryClose, easing: EASING.exit, fill: "both" },
  );
  try {
    await anim.finished;
  } catch {
    /* cancelled */
  } finally {
    try {
      anim.cancel();
    } catch {
      /* ignore */
    }
    panel.style.transformOrigin = "";
  }
}
