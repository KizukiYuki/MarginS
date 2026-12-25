import * as Dialog from "@radix-ui/react-dialog";
import * as RadixSlider from "@radix-ui/react-slider";
import * as RadixSwitch from "@radix-ui/react-switch";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { Check, X } from "lucide-react";
import { useRef, type ReactNode, type Ref, type RefObject } from "react";

export function Tooltip({ content, children, side = "bottom" }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <TooltipPrimitive.Provider delayDuration={300}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side={side}
            sideOffset={6}
            className="z-[100] max-w-[240px] border border-[#1C1917] bg-[#1C1917] px-3.5 py-2 text-ui-caption font-medium leading-relaxed text-[#FAFAF9]"
          >
            {content}
            <TooltipPrimitive.Arrow className="fill-[#1C1917]" />
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
        </TooltipPrimitive.Root>
      </TooltipPrimitive.Provider>
  );
}

export function Slider({
  value,
  min,
  max,
  step,
  onChange,
  onCommit,
  disabled,
  ariaLabel,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  onCommit?: () => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const clamped = Math.min(max, Math.max(min, value));
  return (
    <RadixSlider.Root
      className="ui-slider"
      value={[clamped]}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      aria-label={ariaLabel}
      onValueChange={(vals) => onChange(vals[0] ?? clamped)}
      onValueCommit={() => onCommit?.()}
      onKeyDown={(e) => {
        if (e.key === "Home") {
          onChange(min);
          onCommit?.();
        } else if (e.key === "End") {
          onChange(max);
          onCommit?.();
        }
      }}
    >
      <RadixSlider.Track className="ui-slider-track">
        <RadixSlider.Range className="ui-slider-range" />
      </RadixSlider.Track>
      <RadixSlider.Thumb className="ui-slider-thumb" aria-label={ariaLabel} />
    </RadixSlider.Root>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  ariaLabel,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <RadixSwitch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className="relative h-[20px] w-[38px] shrink-0 border border-line-strong bg-surface-app outline-none transition-colors data-[state=checked]:border-accent data-[state=checked]:bg-accent disabled:opacity-40"
    >
      <RadixSwitch.Thumb className="block h-[12px] w-[12px] translate-x-[3px] border border-line-strong bg-surface-app transition-transform duration-150 data-[state=checked]:translate-x-[21px] data-[state=checked]:border-[#FAFAF9] data-[state=checked]:bg-[#FAFAF9]" />
    </RadixSwitch.Root>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className = "",
  size = "default",
}: {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
  size?: "default" | "compact";
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const currentIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  );
  const move = (delta: number) => {
    if (options.length === 0) return;
    const next = (currentIndex + delta + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`inline-flex flex-wrap items-center border border-line-strong bg-surface-app ${className}`}
    >
      {options.map((opt, index) => {
        const checked = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                e.preventDefault();
                move(1);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                e.preventDefault();
                move(-1);
              } else if (e.key === "Home") {
                e.preventDefault();
                onChange(options[0].value);
                refs.current[0]?.focus();
              } else if (e.key === "End") {
                e.preventDefault();
                const last = options.length - 1;
                onChange(options[last].value);
                refs.current[last]?.focus();
              }
            }}
            className={`inline-flex min-h-[32px] items-center justify-center gap-1.5 px-3 transition-colors ${
              size === "compact" ? "text-ui-caption" : "text-ui-small"
            } ${
              checked
                ? "bg-accent font-semibold text-on-accent"
                : "font-normal text-content-secondary hover:bg-surface-panel hover:text-content-primary"
            }`}
          >
            {checked && !opt.icon ? <Check size={12} className="text-accent-text" /> : null}
            {opt.icon}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function SettingRow({
  title,
  description,
  control,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="border-b border-line py-4 last:border-b-0">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-[220px]">
          <div className="text-ui-body font-medium text-content-primary">{title}</div>
          {description ? <div className="mt-0.5 text-ui-caption leading-relaxed text-content-muted">{description}</div> : null}
        </div>
        {control ? <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{control}</div> : null}
      </div>
      {children ? <div className="mt-3">{children}</div> : null}
    </div>
  );
}

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  widthClass = "w-[560px]",
  footer,
  bodyClassName,
  zClass = "z-50",
  panelStatic = false,
  contentRef,
  initialFocusRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  widthClass?: string;
  footer?: ReactNode;
  bodyClassName?: string;
  zClass?: string;
  panelStatic?: boolean;
  contentRef?: Ref<HTMLDivElement>;
  initialFocusRef?: RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={`modal-overlay ${zClass} bg-black/40`} />
        <div className={`modal-viewport ${zClass}`}>
          <Dialog.Content
            ref={contentRef}
            className={`modal-panel relative flex max-h-[calc(100vh-48px)] max-w-[calc(100vw-48px)] flex-col overflow-hidden border border-line-strong bg-surface-app outline-none ${widthClass} ${
              panelStatic ? "modal-panel-static" : ""
            }`}
            onOpenAutoFocus={(e) => {
              // Avoid focusing the close button by default; inputs can opt in
              // with autoFocus, dialogs can pass initialFocusRef.
              e.preventDefault();
              if (initialFocusRef?.current) {
                const target = initialFocusRef.current;
                window.setTimeout(() => target.focus(), 0);
              }
            }}
          >
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-line px-7 py-6">
              <div className="min-w-0">
                <Dialog.Title className="serif-heading text-[22px] leading-[1.3] text-content-strong">{title}</Dialog.Title>
                {description ? (
                  <Dialog.Description className="mt-1 text-ui-small leading-relaxed text-content-muted">{description}</Dialog.Description>
                ) : null}
              </div>
              <Dialog.Close asChild>
                <button className="icon-btn -mr-1 -mt-1 shrink-0" aria-label="关闭">
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>
            <div className={bodyClassName ?? "min-h-0 flex-1 overflow-y-auto px-7 py-6"}>{children}</div>
            {footer ? (
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-line px-7 py-4">{footer}</div>
            ) : null}
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function CollapsibleSection({
  title,
  open,
  onToggle,
  children,
  right,
}: {
  title: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="border border-line bg-surface-app">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-ui-small font-semibold text-content-secondary transition-colors hover:bg-surface-panel hover:text-content-strong"
      >
        <span className="flex items-center gap-2">{title}</span>
        <span className="flex items-center gap-2 text-content-muted">
          {right}
          <svg width="10" height="10" viewBox="0 0 10 10" className={`transition-transform ${open ? "rotate-180" : ""}`}>
            <path d="M1 3l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      {open ? <div className="border-t border-line px-4 pb-4 pt-4">{children}</div> : null}
    </div>
  );
}
