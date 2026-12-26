import { ArrowLeftRight, Check, Eye, EyeOff, RotateCcw, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  CROP_PRESETS,
  applyCropPreset,
  computeCropWindow,
  getActivePresetKey,
  handleResizeCropComposition,
  invertCropRatio,
  normalizeAngle,
} from "../lib/cropGeometry";
import { sourcePointToWindowUv } from "../lib/cropGeometry";
import { useShortcutLabel } from "../lib/useShortcutLabel";
import type { Composition, RectF } from "../types";
import { AngleDial } from "./AngleDial";
import CropDimmingMask, { computeHoleRect } from "./CropDimmingMask";
import { Tooltip } from "./ui";

export interface CropOverlayProps {
  active: boolean;
  composition: Composition;
  sourceWidth: number;
  sourceHeight: number;
  defaultRatio: number;
  frame: RectF | null;
  viewport: { w: number; h: number };
  imgRect: { left: number; top: number; width: number; height: number };
  naturalCanvas: { width: number; height: number };
  onChange: (patch: Partial<Composition>) => void;
  onCommit: () => void;
  onCancel: () => void;
}

interface HandleDrag {
  index: number;
  pointerId: number;
  startComp: Composition;
  startOffset: [number, number];
}

export default function CropOverlay(props: CropOverlayProps) {
  const { active, composition, frame, viewport, imgRect, naturalCanvas } = props;
  const [shouldRender, setShouldRender] = useState(active);
  const [interacting, setInteracting] = useState(false);
  const [showOriginal, setShowOriginal] = useState(true);
  const [handleDrag, setHandleDrag] = useState<HandleDrag | null>(null);
  const cropLabel = useShortcutLabel("crop.toggle");
  const swapLabel = useShortcutLabel("crop.swapRatio");

  useEffect(() => {
    let timer: number | undefined;
    if (active) {
      setShouldRender(true);
      const raf = window.requestAnimationFrame(() => setInteracting(false));
      return () => window.cancelAnimationFrame(raf);
    }
    setInteracting(false);
    timer = window.setTimeout(() => setShouldRender(false), 190);
    return () => window.clearTimeout(timer);
  }, [active]);

  const hole = useMemo(
    () => computeHoleRect(frame, imgRect, naturalCanvas),
    [frame, imgRect, naturalCanvas],
  );

  if (!shouldRender || viewport.w <= 0 || !hole) return null;

  const angle = normalizeAngle(composition.angle ?? 0);
  const dimAlpha = interacting ? 0.45 : 0.2;
  const winGeom = computeCropWindow(props.sourceWidth, props.sourceHeight, props.defaultRatio, composition);
  const originalCorners: [number, number][] = [
    [0, 0],
    [props.sourceWidth, 0],
    [props.sourceWidth, props.sourceHeight],
    [0, props.sourceHeight],
  ].map(([sx, sy]) => {
    const [u, v] = sourcePointToWindowUv(winGeom.quadSrc, sx, sy);
    return [hole.x + u * hole.w, hole.y + v * hole.h] as [number, number];
  });

  const activePresetKey = getActivePresetKey(composition, props.sourceWidth, props.sourceHeight);
  const effRatio = winGeom.ratio;
  const swapDisabled = Math.abs(effRatio - 1) < 1e-6;
  const cornerOffsets: Array<[number, number]> = [
    [hole.x, hole.y],
    [hole.x + hole.w, hole.y],
    [hole.x + hole.w, hole.y + hole.h],
    [hole.x, hole.y + hole.h],
  ];

  const applyPresetToDraft = (key: string) => {
    props.onChange(applyCropPreset(composition, key, props.sourceWidth, props.sourceHeight));
  };

  return (
    <div
      className="pointer-events-none absolute inset-0 z-20 select-none"
      style={{
        opacity: active ? 1 : 0,
        transition: active ? "opacity 120ms ease-out" : "opacity 180ms ease-in",
      }}
      aria-hidden={!active}
    >
      <CropDimmingMask viewport={viewport} hole={hole} alpha={dimAlpha}>
        <g>
          {[1 / 3, 2 / 3].map((t) => (
            <g key={t}>
              <line x1={hole.x + hole.w * t} y1={hole.y} x2={hole.x + hole.w * t} y2={hole.y + hole.h} stroke="#FAFAF9" strokeOpacity={0.45} strokeWidth={1} />
              <line x1={hole.x} y1={hole.y + hole.h * t} x2={hole.x + hole.w} y2={hole.y + hole.h * t} stroke="#FAFAF9" strokeOpacity={0.45} strokeWidth={1} />
            </g>
          ))}
          {showOriginal ? (
            <polygon
              points={originalCorners.map((p) => `${p[0]},${p[1]}`).join(" ")}
              fill="none"
              stroke="#A8A29E"
              strokeWidth={1}
              strokeDasharray="4 4"
              strokeOpacity={0.85}
            />
          ) : null}
          <rect x={hole.x} y={hole.y} width={hole.w} height={hole.h} fill="none" stroke="#FAFAF9" strokeWidth={1.5} />
        </g>
      </CropDimmingMask>

      {active ? cornerOffsets.map(([x, y], i) => (
        <div
          key={i}
          role="presentation"
          className="pointer-events-auto absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 border-2 border-accent bg-[#FAFAF9]"
          style={{
            left: x,
            top: y,
            cursor: i === 0 || i === 2 ? "nwse-resize" : "nesw-resize",
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
            (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
            const center = [hole.x + hole.w / 2, hole.y + hole.h / 2];
            setHandleDrag({
              index: i,
              pointerId: e.pointerId,
              startComp: composition,
              startOffset: [e.clientX - center[0], e.clientY - center[1]],
            });
            setInteracting(true);
          }}
          onPointerMove={(e) => {
            if (!handleDrag || handleDrag.pointerId !== e.pointerId || handleDrag.index !== i) return;
            const center = [hole.x + hole.w / 2, hole.y + hole.h / 2];
            const next = handleResizeCropComposition(
              handleDrag.startComp,
              i,
              handleDrag.startOffset,
              [e.clientX - center[0], e.clientY - center[1]],
              frame?.w ?? 1,
              frame?.h ?? 1,
              activePresetKey === "free",
            );
            props.onChange({ zoom: next.zoom, cropRatio: next.cropRatio });
          }}
          onPointerUp={(e) => {
            if (handleDrag?.pointerId === e.pointerId) {
              (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
              setHandleDrag(null);
              setInteracting(false);
            }
          }}
        />
      )) : null}

      {active ? (
        <div
          className="pointer-events-auto absolute bottom-5 left-1/2 w-[min(680px,calc(100%-32px))] -translate-x-1/2 border border-line-strong bg-surface-app/95 px-5 pb-4 pt-3.5"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          data-tour="crop-overlay"
        >
          <div className="space-y-1.5 border-b border-line pb-2.5" data-tour="crop-presets">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {CROP_PRESETS.filter((p) => p.row === 1).map((chip) => {
                  const selected = activePresetKey === chip.key;
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      className={`border px-2.5 py-1 text-ui-caption transition-colors ${
                        selected ? "border-accent bg-accent text-on-accent" : "border-line text-content-secondary hover:bg-surface-panel"
                      }`}
                      onClick={() => applyPresetToDraft(chip.key)}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1">
                <Tooltip content={showOriginal ? "隐藏原图边界虚线" : "显示原图边界虚线"}>
                  <button
                    type="button"
                    className="icon-btn min-h-7 min-w-7"
                    onClick={() => setShowOriginal((v) => !v)}
                    aria-label={showOriginal ? "隐藏原图边界虚线" : "显示原图边界虚线"}
                  >
                    {showOriginal ? <Eye size={14} /> : <EyeOff size={14} />}
                  </button>
                </Tooltip>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {CROP_PRESETS.filter((p) => p.row === 2).map((chip) => {
                  const selected = activePresetKey === chip.key;
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      className={`border px-2.5 py-1 text-ui-caption transition-colors ${
                        selected ? "border-accent bg-accent text-on-accent" : "border-line text-content-secondary hover:bg-surface-panel"
                      }`}
                      onClick={() => applyPresetToDraft(chip.key)}
                    >
                      {chip.label}
                    </button>
                  );
                })}
                <Tooltip content={`横竖互换比例（${swapLabel}）`}>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 border border-line px-2 py-1 text-ui-caption text-content-secondary transition-colors hover:bg-surface-panel disabled:opacity-40"
                    onClick={() =>
                      props.onChange(invertCropRatio(composition, props.sourceWidth, props.sourceHeight, props.defaultRatio))
                    }
                    disabled={swapDisabled}
                    aria-label="横竖互换裁切比例"
                  >
                    <ArrowLeftRight size={12} /> 横竖互换
                  </button>
                </Tooltip>
              </div>
            </div>
          </div>

          <div className="mt-3 flex items-center gap-2">
            <Tooltip content="逆时针 90°（angle − 90°）">
              <button
                type="button"
                className="btn-secondary min-w-11 px-2 py-1 font-mono text-ui-caption"
                onClick={() => props.onChange({ angle: normalizeAngle(angle - 90) })}
                aria-label="逆时针旋转90度"
              >
                ↺90°
              </button>
            </Tooltip>

            <div className="min-w-0 flex-1 px-2">
              <div className="mb-1 flex items-center justify-center gap-2">
                <span
                  className={`font-mono text-ui-label font-semibold tabular-nums ${angle === 0 ? "text-success" : "text-content-strong"}`}
                  onDoubleClick={() => props.onChange({ angle: 0 })}
                  title="双击角度读数复位为 0°"
                >
                  {`${angle !== 0 && angle > 0 ? "+" : ""}${(Math.abs(angle) < 0.05 ? 0 : angle).toFixed(1)}°`}
                </span>
                {angle !== 0 ? (
                  <button
                    type="button"
                    className="text-content-muted hover:text-content-strong"
                    onClick={() => props.onChange({ angle: 0 })}
                    aria-label="角度复位到0度"
                    title="复位角度到 0°"
                  >
                    <RotateCcw size={12} />
                  </button>
                ) : null}
              </div>
              <AngleDial angle={angle} onChange={(a) => props.onChange({ angle: a })} onInteractionChange={setInteracting} />
            </div>

            <Tooltip content="顺时针 90°（angle + 90°）">
              <button
                type="button"
                className="btn-secondary min-w-11 px-2 py-1 font-mono text-ui-caption"
                onClick={() => props.onChange({ angle: normalizeAngle(angle + 90) })}
                aria-label="顺时针旋转90度"
              >
                ↻90°
              </button>
            </Tooltip>
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-line pt-2.5">
            <span className="text-ui-caption text-content-muted">滚轮 ±0.1° · 方向键微调 · 拖动滑块 0.05°/px · 0° 自动磁吸 · {cropLabel} 完成</span>
            <div className="flex items-center gap-2">
              <button type="button" className="btn-ghost px-3 py-1" onClick={props.onCancel}>
                <X size={14} /> 取消
              </button>
              <button type="button" className="btn-primary px-4 py-1" onClick={props.onCommit}>
                <Check size={14} /> 完成
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
