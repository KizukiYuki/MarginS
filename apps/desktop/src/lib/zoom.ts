import type { CanvasView } from "../store/useAppStore";

export const MIN_VIEW_ZOOM = 0.05;
export const MAX_VIEW_ZOOM = 8;

export function nextZoomView(view: CanvasView, fitScale: number, factor: number): CanvasView {
  const base = view.fit ? (fitScale > 0 && Number.isFinite(fitScale) ? fitScale : 0.5) : view.zoom;
  return {
    ...view,
    fit: false,
    zoom: Math.min(MAX_VIEW_ZOOM, Math.max(MIN_VIEW_ZOOM, base * factor)),
  };
}
