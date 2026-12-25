import { Check, Eye, EyeOff, RotateCcw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  computeCropWindow,
  handleResizeCropComposition,
  normalizeAngle,
  snapAngle,
} from "../lib/cropGeometry";
import { sourcePointToWindowUv } from "../lib/cropGeometry";
import type { Composition, RectF } from "../types";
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

function formatAngle(a: number): string {
  const norm = Math.abs(a) < 0.05 ? 0 : a;
  return `${norm > 0 ? "+" : ""}${norm.toFixed(1)}°`;
}

export default function CropOverlay(props: CropOverlayProps) {
  const { active, composition, frame, viewport, imgRect, naturalCanvas } = props;
  const [shouldRender, setShouldRender] = useState(active);
  const [interacting, setInteracting] = useState(false);
  const [showOriginal, setShowOriginal] = useState(true);
  const [span, setSpan] = useState(() => Math.max(45, Math.ceil(Math.abs(composition.angle ?? 0) / 90) * 45 + 45));
  const [handleDrag, setHandleDrag] = useState<HandleDrag | null>(null);

  const sliderRef = useRef<HTMLDivElement>(null);
  const sliderDragRef = useRef<{ pointerId: number; startX: number; startAngle: number } | null>(null);
  const wheelTimerRef = useRef<number | null>(null);
  const latestRef = useRef({
    composition,
    onChange: props.onChange,
    onCancel: props.onCancel,
    onCommit: props.onCommit,
    active,
  });
  latestRef.current = {
    composition,
    onChange: props.onChange,
    onCancel: props.onCancel,
    onCommit: props.onCommit,
    active,
  };

  useEffect(() => {
    let timer: number | undefined;
    if (active) {
      setShouldRender(true);
      const raf = window.requestAnimationFrame(() => setInteracting(false));
      return () => {
        window.cancelAnimationFrame(raf);
      };
    } else {
      setInteracting(false);
      timer = window.setTimeout(() => setShouldRender(false), 190);
    }
    return () => window.clearTimeout(timer);
  }, [active]);

  useEffect(() => {
    const absAngle = Math.abs(composition.angle ?? 0);
    if (absAngle > span - 0.5) {
      setSpan((prev) => Math.max(prev + 90, Math.ceil(absAngle / 45) * 45));
    }
  }, [composition.angle, span]);

  // Non-passive wheel handler for ±0.1° fine steps.
  useEffect(() => {
    const el = sliderRef.current;
    if (!el || !shouldRender) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const step = e.deltaY < 0 ? 0.1 : -0.1;
      const cur = latestRef.current.composition.angle ?? 0;
      latestRef.current.onChange({ angle: snapAngle(normalizeAngle(cur + step)) });
      setInteracting(true);
      if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = window.setTimeout(() => setInteracting(false), 220);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
    };
  }, [shouldRender]);

  // Escape / Enter crop-level shortcuts (capture phase so they win over canvas view shortcuts).
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        latestRef.current.onCancel();
      } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
        e.preventDefault();
        e.stopPropagation();
        latestRef.current.onCommit();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);

  const hole = useMemo(() => {
    if (!frame || naturalCanvas.width <= 0 || naturalCanvas.height <= 0) return null;
    const sx = imgRect.width / naturalCanvas.width;
    const sy = imgRect.height / naturalCanvas.height;
    return { x: imgRect.left + frame.x * sx, y: imgRect.top + frame.y * sy, w: frame.w * sx, h: frame.h * sy };
  }, [frame, imgRect, naturalCanvas]);

  if (!shouldRender || viewport.w <= 0 || !hole) return null;

  const angle = normalizeAngle(composition.angle ?? 0);
  const dimAlpha = interacting ? 0.45 : 0.2;
  const outerPath = `M 0 0 H ${viewport.w} V ${viewport.h} H 0 Z`;
  const holePath = `M ${hole.x} ${hole.y} H ${hole.x + hole.w} V ${hole.y + hole.h} H ${hole.x} Z`;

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

  const ticks: { pos: number; value: number; major: boolean }[] = [];
  const step = span <= 60 ? 5 : span <= 135 ? 15 : 30;
  for (let v = -span; v <= span; v += step) {
    const pos = ((v + span) / (2 * span)) * 100;
    ticks.push({ pos, value: v, major: v % (step * 3) === 0 || v === 0 });
  }

  const activePresetKey = (() => {
    if (composition.cropRatio == null) return "default";
    const orig = props.sourceWidth / props.sourceHeight;
    const r = composition.cropRatio;
    if (Math.abs(r - orig) < 1e-4) return "original";
    const list: [string, number][] = [["1:1", 1], ["4:3", 4 / 3], ["3:4", 3 / 4], ["16:9", 16 / 9], ["9:16", 9 / 16]];
    for (const [k, pr] of list) if (Math.abs(r - pr) < 1e-4) return k;
    return "free";
  })();

  const cornerOffsets: Array<[number, number]> = [
    [hole.x, hole.y],
    [hole.x + hole.w, hole.y],
    [hole.x + hole.w, hole.y + hole.h],
    [hole.x, hole.y + hole.h],
  ];

  return (
    <div
      className="pointer-events-none absolute inset-0 z-20 select-none"
      style={{
        opacity: active ? 1 : 0,
        transition: active ? "opacity 120ms ease-out" : "opacity 180ms ease-in",
      }}
      aria-hidden={!active}
    >
      <svg width={viewport.w} height={viewport.h} className="absolute inset-0 overflow-visible">
        <path
          d={`${outerPath} ${holePath}`}
          fill={`rgba(0, 0, 0, ${dimAlpha})`}
          fillRule="evenodd"
          style={{ transition: "fill 140ms ease" }}
        />
        {/* Horizon reference dashed line */}
        <line
          x1={hole.x}
          y1={hole.y + hole.h / 2}
          x2={hole.x + hole.w}
          y2={hole.y + hole.h / 2}
          stroke="#1C1917"
          strokeOpacity={0.45}
          strokeWidth={2.5}
          strokeDasharray="8 6"
        />
        <line
          x1={hole.x}
          y1={hole.y + hole.h / 2}
          x2={hole.x + hole.w}
          y2={hole.y + hole.h / 2}
          stroke="#FAFAF9"
          strokeOpacity={0.9}
          strokeWidth={1}
          strokeDasharray="8 6"
        />
        {/* Rule-of-thirds grid */}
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
      </svg>

      {/* Corner resize handles */}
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

      {/* Floating crop & straighten console */}
      {active ? (
        <div
          className="pointer-events-auto absolute bottom-5 left-1/2 w-[min(680px,calc(100%-32px))] -translate-x-1/2 border border-line-strong bg-surface-app/95 px-5 pb-4 pt-3.5"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: "default", label: "默认比例" },
                  { key: "original", label: "原比例" },
                  { key: "1:1", label: "1:1" },
                  { key: "4:3", label: "4:3" },
                  { key: "3:4", label: "3:4" },
                  { key: "16:9", label: "16:9" },
                  { key: "9:16", label: "9:16" },
                  { key: "free", label: "自由" },
                ] as const
              ).map((chip) => {
                const selected = activePresetKey === chip.key;
                return (
                  <button
                    key={chip.key}
                    type="button"
                    className={`border px-2.5 py-1 text-ui-caption transition-colors ${
                      selected ? "border-accent bg-accent text-on-accent" : "border-line text-content-secondary hover:bg-surface-panel"
                    }`}
                    onClick={() => {
                      if (chip.key === "default") props.onChange({ cropRatio: null });
                      else if (chip.key === "original") props.onChange({ cropRatio: props.sourceWidth / props.sourceHeight });
                      else if (chip.key === "1:1") props.onChange({ cropRatio: 1 });
                      else if (chip.key === "4:3") props.onChange({ cropRatio: 4 / 3 });
                      else if (chip.key === "3:4") props.onChange({ cropRatio: 3 / 4 });
                      else if (chip.key === "16:9") props.onChange({ cropRatio: 16 / 9 });
                      else if (chip.key === "9:16") props.onChange({ cropRatio: 9 / 16 });
                      else props.onChange({ cropRatio: winGeom.ratio });
                    }}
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
                  className={`font-mono text-ui-label font-semibold ${angle === 0 ? "text-success" : "text-content-strong"}`}
                  onDoubleClick={() => props.onChange({ angle: 0 })}
                  title="双击角度读数复位为 0°"
                >
                  {formatAngle(angle)}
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
              <div
                ref={sliderRef}
                role="slider"
                tabIndex={0}
                aria-label="旋转角度"
                aria-valuemin={-180}
                aria-valuemax={180}
                aria-valuenow={Number(angle.toFixed(2))}
                className="relative h-12 w-full cursor-ew-resize touch-none border-x border-line-strong bg-surface-panel/80 outline-none focus-visible:border-accent"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.currentTarget.focus();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  sliderDragRef.current = { pointerId: e.pointerId, startX: e.clientX, startAngle: angle };
                  setInteracting(true);
                }}
                onPointerMove={(e) => {
                  const d = sliderDragRef.current;
                  if (!d || d.pointerId !== e.pointerId) return;
                  const next = snapAngle(normalizeAngle(d.startAngle + (e.clientX - d.startX) * 0.05));
                  props.onChange({ angle: next });
                }}
                onPointerUp={(e) => {
                  if (sliderDragRef.current?.pointerId === e.pointerId) {
                    sliderDragRef.current = null;
                    e.currentTarget.releasePointerCapture(e.pointerId);
                    setInteracting(false);
                  }
                }}
                onDoubleClick={() => props.onChange({ angle: 0 })}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    e.preventDefault();
                    const delta = (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 1 : 0.1);
                    props.onChange({ angle: snapAngle(normalizeAngle(angle + delta)) });
                    setInteracting(true);
                    if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
                    wheelTimerRef.current = window.setTimeout(() => setInteracting(false), 200);
                  }
                }}
              >
                {ticks.map((t) => (
                  <span
                    key={t.value}
                    className={`pointer-events-none absolute top-2 w-px ${t.major ? "h-4 bg-content-muted" : "h-2.5 bg-line-strong"}`}
                    style={{ left: `${t.pos}%` }}
                  />
                ))}
                <span className="pointer-events-none absolute bottom-1 left-2 font-mono text-[10px] text-content-faint">-{span}°</span>
                <span className={`pointer-events-none absolute bottom-1 left-1/2 -translate-x-1/2 text-[10px] font-semibold ${angle === 0 ? "text-success" : "text-content-muted"}`}>0°</span>
                <span className="pointer-events-none absolute bottom-1 right-2 font-mono text-[10px] text-content-faint">+{span}°</span>
                {/* Cursor indicator relative to current range */}
                <span
                  className={`pointer-events-none absolute top-0 bottom-0 w-0.5 ${angle === 0 ? "bg-success" : "bg-accent"}`}
                  style={{ left: `${Math.min(100, Math.max(0, ((angle + span) / (2 * span)) * 100))}%` }}
                />
              </div>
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
            <span className="text-ui-caption text-content-muted">滚轮 ±0.1° · 方向键微调 · 拖动滑块 0.05°/px · 0° 自动磁吸</span>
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
