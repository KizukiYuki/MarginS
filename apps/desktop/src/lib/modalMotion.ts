export const MOTION = {
  feedback: 120,
  overlay: 160,
  modalEnter: 200,
  modalExit: 140,
  galleryOpen: 260,
  galleryClose: 180,
  fade: 120,
} as const;

export const EASING = {
  enter: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  exit: "cubic-bezier(0.4, 0, 1, 1)",
} as const;

/** True when the in-app "reduce motion" setting or the OS preference is on. */
export function shouldReduceMotion(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (document.documentElement.getAttribute("data-reduce-motion") === "true") return true;
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

export function supportsWaapi(): boolean {
  return typeof Element !== "undefined" && typeof Element.prototype.animate === "function";
}

export function motionDelay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
