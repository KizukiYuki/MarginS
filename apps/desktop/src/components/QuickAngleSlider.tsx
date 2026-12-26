import { Crop, RotateCcw, RotateCw } from "lucide-react";
import { normalizeAngle } from "../lib/cropGeometry";
import { useShortcutLabel } from "../lib/useShortcutLabel";
import { AngleDial } from "./AngleDial";
import { Tooltip } from "./ui";

export default function QuickAngleSlider({
  angle,
  onAngleLive,
  onCommit,
  onOpenCrop,
  onInteractingChange,
}: {
  angle: number;
  onAngleLive: (angle: number) => void;
  onCommit: () => void;
  onOpenCrop: () => void;
  onInteractingChange: (active: boolean) => void;
}) {
  const cropLabel = useShortcutLabel("crop.toggle");
  const norm = normalizeAngle(angle);
  return (
    <div
      className="absolute bottom-3 left-1/2 z-10 flex h-[34px] w-[min(360px,58%)] -translate-x-1/2 items-center gap-2 border border-line bg-surface-app/90 px-2.5 select-none"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      data-tour="quick-rotate"
    >
      <RotateCw size={13} className="shrink-0 text-content-muted" />
      <span
        className={`w-[50px] shrink-0 cursor-default text-center font-mono text-ui-caption font-semibold tabular-nums ${norm === 0 ? "text-content-secondary" : "text-content-strong"}`}
        title="双击角度读数复位为 0°"
        onDoubleClick={() => {
          onAngleLive(0);
          onCommit();
        }}
      >
        {`${Math.abs(norm) < 0.05 ? "0.0" : norm.toFixed(1)}°`}
      </span>
      <div className="min-w-0 flex-1">
        <AngleDial
          angle={angle}
          compact
          onChange={(a) => onAngleLive(a)}
          onInteractionChange={onInteractingChange}
          onGestureEnd={onCommit}
        />
      </div>
      {norm !== 0 ? (
        <Tooltip content="复位角度到 0°">
          <button
            type="button"
            className="flex h-6 w-6 shrink-0 items-center justify-center text-content-muted hover:text-content-strong"
            onClick={() => {
              onAngleLive(0);
              onCommit();
            }}
            aria-label="简易滑块角度复位"
          >
            <RotateCcw size={12} />
          </button>
        </Tooltip>
      ) : null}
      <Tooltip content={`按比例裁切（${cropLabel}）`}>
        <button
          type="button"
          className="flex h-6 w-6 shrink-0 items-center justify-center border border-line text-content-secondary transition-colors hover:border-accent hover:text-content-strong"
          onClick={onOpenCrop}
          aria-label="按比例裁切"
          data-tour="crop-entry"
        >
          <Crop size={12} />
        </button>
      </Tooltip>
    </div>
  );
}
