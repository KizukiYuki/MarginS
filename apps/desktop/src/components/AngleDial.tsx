import { useEffect, useRef, useState } from "react";
import { normalizeAngle, snapAngle } from "../lib/cropGeometry";

export interface AngleDialProps {
  angle: number;
  onChange: (angle: number) => void;
  compact?: boolean;
  onInteractionChange?: (active: boolean) => void;
  onGestureStart?: () => void;
  onGestureEnd?: () => void;
}

export function AngleDial({ angle, onChange, compact = false, onInteractionChange, onGestureStart, onGestureEnd }: AngleDialProps) {
  const normAngle = normalizeAngle(angle);
  const [span, setSpan] = useState(() => Math.max(45, Math.ceil(Math.abs(normAngle) / 90) * 45 + 45));
  const sliderRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startAngle: number } | null>(null);
  const timerRef = useRef<number | null>(null);
  const gestureActiveRef = useRef(false);
  const callbacksRef = useRef({ onChange, onInteractionChange, onGestureStart, onGestureEnd });
  callbacksRef.current = { onChange, onInteractionChange, onGestureStart, onGestureEnd };
  const angleRef = useRef(normAngle);
  angleRef.current = normAngle;

  useEffect(() => {
    const absAngle = Math.abs(angleRef.current);
    if (absAngle > span - 0.5) {
      setSpan((prev) => Math.max(prev + 90, Math.ceil(absAngle / 45) * 45));
    }
  }, [normAngle, span]);

  const clearTimer = () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const beginGesture = () => {
    if (!gestureActiveRef.current) {
      gestureActiveRef.current = true;
      callbacksRef.current.onGestureStart?.();
    }
    callbacksRef.current.onInteractionChange?.(true);
  };

  const endGestureNow = () => {
    clearTimer();
    const wasActive = gestureActiveRef.current;
    gestureActiveRef.current = false;
    callbacksRef.current.onInteractionChange?.(false);
    if (wasActive) callbacksRef.current.onGestureEnd?.();
  };

  const scheduleEnd = (ms: number) => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const wasActive = gestureActiveRef.current;
      gestureActiveRef.current = false;
      callbacksRef.current.onInteractionChange?.(false);
      if (wasActive) callbacksRef.current.onGestureEnd?.();
    }, ms);
  };

  useEffect(() => {
    const el = sliderRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const step = e.deltaY < 0 ? 0.1 : -0.1;
      beginGesture();
      callbacksRef.current.onChange(snapAngle(normalizeAngle(angleRef.current + step)));
      scheduleEnd(220);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      endGestureNow();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ticks: { pos: number; value: number; major: boolean }[] = [];
  const tickStep = compact ? (span <= 60 ? 10 : span <= 135 ? 30 : 45) : span <= 60 ? 5 : span <= 135 ? 15 : 30;
  for (let v = -span; v <= span; v += tickStep) {
    const pos = ((v + span) / (2 * span)) * 100;
    ticks.push({ pos, value: v, major: v % (tickStep * 3) === 0 || v === 0 });
  }

  return (
    <div
      ref={sliderRef}
      role="slider"
      tabIndex={0}
      aria-label="旋转角度"
      aria-valuemin={-180}
      aria-valuemax={180}
      aria-valuenow={Number(normAngle.toFixed(2))}
      className={`relative w-full cursor-ew-resize touch-none border-line-strong bg-surface-panel/80 outline-none focus-visible:border-accent ${
        compact ? "h-7 border-x" : "h-12 border-x"
      }`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        clearTimer();
        dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startAngle: normAngle };
        beginGesture();
      }}
      onPointerMove={(e) => {
        const d = dragRef.current;
        if (!d || d.pointerId !== e.pointerId) return;
        const next = snapAngle(normalizeAngle(d.startAngle + (e.clientX - d.startX) * 0.05));
        callbacksRef.current.onChange(next);
      }}
      onPointerUp={(e) => {
        if (dragRef.current?.pointerId === e.pointerId) {
          dragRef.current = null;
          e.currentTarget.releasePointerCapture(e.pointerId);
          endGestureNow();
        }
      }}
      onPointerCancel={(e) => {
        if (dragRef.current?.pointerId === e.pointerId) {
          dragRef.current = null;
          endGestureNow();
        }
      }}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        beginGesture();
        callbacksRef.current.onChange(0);
        endGestureNow();
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          const delta = (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 1 : 0.1);
          beginGesture();
          callbacksRef.current.onChange(snapAngle(normalizeAngle(angleRef.current + delta)));
          scheduleEnd(200);
        } else if (e.key === "Escape" || e.key === "Enter") {
          // Let global crop handlers own Enter/Escape.
          (e.currentTarget as HTMLDivElement).blur();
        }
      }}
    >
      {ticks.map((t) => (
        <span
          key={t.value}
          className={`pointer-events-none absolute ${compact ? "top-1" : "top-2"} w-px ${
            t.value === 0
              ? "bg-accent h-4"
              : t.major
                ? compact
                  ? "h-2.5 bg-content-muted"
                  : "h-4 bg-content-muted"
                : "bg-line-strong h-2"
          }`}
          style={{ left: `${t.pos}%`, ...(compact && t.value === 0 ? { height: "calc(100% - 8px)" } : {}) }}
        />
      ))}
      {!compact ? (
        <>
          <span className="pointer-events-none absolute bottom-1 left-2 font-mono text-[10px] text-content-faint">-{span}°</span>
          <span className={`pointer-events-none absolute bottom-1 left-1/2 -translate-x-1/2 text-[10px] font-semibold ${normAngle === 0 ? "text-success" : "text-content-muted"}`}>0°</span>
          <span className="pointer-events-none absolute bottom-1 right-2 font-mono text-[10px] text-content-faint">+{span}°</span>
        </>
      ) : null}
      <span
        className={`pointer-events-none absolute top-0 bottom-0 w-0.5 ${normAngle === 0 ? "bg-success" : "bg-accent"}`}
        style={{ left: `${Math.min(100, Math.max(0, ((normAngle + span) / (2 * span)) * 100))}%` }}
      />
    </div>
  );
}
