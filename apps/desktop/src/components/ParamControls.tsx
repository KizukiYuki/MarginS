import { Info } from "lucide-react";
import { formatParamValue } from "../lib/templates";
import type { ParamSpec } from "../types";
import { Slider, Tooltip } from "./ui";

export default function ParamSliderRow({
  spec,
  value,
  pixelLabel,
  labelOverride,
  onChange,
  onCommit,
  disabled,
}: {
  spec: ParamSpec;
  value: number;
  pixelLabel?: string | null;
  labelOverride?: string;
  onChange: (v: number) => void;
  onCommit: () => void;
  disabled?: boolean;
}) {
  const label = labelOverride ?? spec.label;
  return (
    <div className={disabled ? "opacity-50" : ""}>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-ui-small font-medium text-content-secondary">{label}</span>
          {spec.description ? (
            <Tooltip content={spec.description}>
              <span className="inline-flex cursor-help text-content-faint hover:text-content-secondary" aria-label={spec.description}>
                <Info size={11} />
              </span>
            </Tooltip>
          ) : null}
        </div>
        <div className="flex shrink-0 items-baseline gap-1.5">
          {pixelLabel ? <span className="font-mono text-ui-caption text-content-muted">{pixelLabel}</span> : null}
          <span className="min-w-[46px] text-right font-mono text-ui-small text-accent-text">{formatParamValue(spec, value)}</span>
        </div>
      </div>
      <Slider
        value={value}
        min={spec.min}
        max={spec.max}
        step={spec.step}
        onChange={onChange}
        onCommit={onCommit}
        disabled={disabled}
        ariaLabel={label}
      />
    </div>
  );
}
