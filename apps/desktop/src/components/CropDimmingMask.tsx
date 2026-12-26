import type { ReactNode } from "react";

export interface HoleRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function computeHoleRect(
  frame: { x: number; y: number; w: number; h: number } | null | undefined,
  imgRect: { left: number; top: number; width: number; height: number },
  naturalCanvas: { width: number; height: number },
): HoleRect | null {
  if (!frame || naturalCanvas.width <= 0 || naturalCanvas.height <= 0) return null;
  const sx = imgRect.width / naturalCanvas.width;
  const sy = imgRect.height / naturalCanvas.height;
  return { x: imgRect.left + frame.x * sx, y: imgRect.top + frame.y * sy, w: frame.w * sx, h: frame.h * sy };
}

export default function CropDimmingMask({
  viewport,
  hole,
  alpha,
  children,
}: {
  viewport: { w: number; h: number };
  hole: HoleRect;
  alpha: number;
  children?: ReactNode;
}) {
  const outerPath = `M 0 0 H ${viewport.w} V ${viewport.h} H 0 Z`;
  const holePath = `M ${hole.x} ${hole.y} H ${hole.x + hole.w} V ${hole.y + hole.h} H ${hole.x} Z`;
  return (
    <svg width={viewport.w} height={viewport.h} className="absolute inset-0 overflow-visible" data-testid="crop-dimming-mask">
      <path
        d={`${outerPath} ${holePath}`}
        fill={`rgba(0, 0, 0, ${alpha})`}
        fillRule="evenodd"
        style={{ transition: "fill 140ms ease" }}
        data-dim-alpha={alpha}
      />
      <line x1={hole.x} y1={hole.y + hole.h / 2} x2={hole.x + hole.w} y2={hole.y + hole.h / 2} stroke="#1C1917" strokeOpacity={0.45} strokeWidth={2.5} strokeDasharray="8 6" />
      <line x1={hole.x} y1={hole.y + hole.h / 2} x2={hole.x + hole.w} y2={hole.y + hole.h / 2} stroke="#FAFAF9" strokeOpacity={0.9} strokeWidth={1} strokeDasharray="8 6" />
      {children}
    </svg>
  );
}
