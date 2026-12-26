import { useEffect, useRef, useState } from "react";
import { computeCoachPlacement, CURRENT_ONBOARDING_VERSION, type CoachPlacement, type RectLike } from "../lib/coachMarks";
import { useAppStore } from "../store/useAppStore";
import { useShortcutLabel } from "../lib/useShortcutLabel";
import type { TextResolved } from "../types";

const CARD_W = 320;
const CARD_H_ESTIMATE = 196;

export default function CoachMarks() {
  const active = useAppStore((s) => s.onboardingActive);
  const phase = useAppStore((s) => s.onboardingPhase);
  const step = useAppStore((s) => s.onboardingStep);
  const manual = useAppStore((s) => s.onboardingManual);
  const noRemind = useAppStore((s) => s.onboardingNoRemindDraft);
  const hydrated = useAppStore((s) => s.hydrated);
  const photosCount = useAppStore((s) => s.photos.length);
  const previewHeader = useAppStore((s) => s.previewHeader);
  const modalOpen = useAppStore((s) => s.galleryOpen || s.exportOpen || s.settingsOpen || s.exitConfirmOpen);

  const nextStep = useAppStore((s) => s.nextOnboardingStep);
  const prevStep = useAppStore((s) => s.prevOnboardingStep);
  const closeOnboarding = useAppStore((s) => s.closeOnboarding);
  const finishOnboarding = useAppStore((s) => s.finishOnboarding);
  const setNoRemind = useAppStore((s) => s.setOnboardingNoRemind);

  const importShortcut = useShortcutLabel("file.importPhotos");
  const cropShortcut = useShortcutLabel("crop.toggle");

  const autoBootedRef = useRef(false);
  const photoStageAutoRef = useRef(false);
  const highlightedElRef = useRef<{ el: HTMLElement; prevOutline: string; prevOutlineOffset: string } | null>(null);
  const [placement, setPlacement] = useState<CoachPlacement | null>(null);

  useEffect(() => {
    if (!hydrated || autoBootedRef.current) return;
    autoBootedRef.current = true;
    const s = useAppStore.getState();
    if (s.onboardingVersion < CURRENT_ONBOARDING_VERSION && !s.onboardingDismissed) {
      s.startOnboarding(false);
    }
  }, [hydrated]);

  // Stage A -> Stage B transition on import, and first preview ready auto trigger.
  useEffect(() => {
    if (!hydrated) return;
    const s = useAppStore.getState();
    if (s.onboardingActive && s.onboardingPhase === "import" && photosCount > 0) {
      useAppStore.setState({ onboardingPhase: "photo", onboardingStep: 0 });
      return;
    }
    if (
      !s.onboardingActive &&
      !photoStageAutoRef.current &&
      photosCount > 0 &&
      previewHeader &&
      !s.onboardingSessionClosed &&
      !s.onboardingDismissed &&
      s.onboardingVersion < CURRENT_ONBOARDING_VERSION
    ) {
      photoStageAutoRef.current = true;
      s.startOnboarding(false);
    }
  }, [hydrated, photosCount, previewHeader]);

  // Esc in capture phase closes ONLY the tour card (never cancels crop drafts or modals).
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const st = useAppStore.getState();
      if (st.galleryOpen || st.exportOpen || st.settingsOpen || st.exitConfirmOpen || st.recordingActionId) return;
      e.preventDefault();
      e.stopPropagation();
      st.closeOnboarding();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);

  const hiddenByModal = modalOpen || useAppStore.getState().recordingActionId != null;

  useEffect(() => {
    const restoreHighlight = () => {
      const cur = highlightedElRef.current;
      if (cur) {
        cur.el.style.outline = cur.prevOutline;
        cur.el.style.outlineOffset = cur.prevOutlineOffset;
        highlightedElRef.current = null;
      }
    };

    if (!active || hiddenByModal) {
      restoreHighlight();
      setPlacement(null);
      return;
    }

    let rafId = 0;
    let cancelled = false;
    const startedAt = performance.now();
    let lastResolvedKey = "";
    let lastHighlightEl: HTMLElement | null = null;

    const resolveAnchorRect = (): { rect: RectLike; preferred: "top" | "bottom" | "left" | "right"; el: HTMLElement | null } | null => {
      if (phase === "import") {
        const el = (document.querySelector('[data-tour="import-entry"]') as HTMLElement | null) ?? (document.querySelector('[data-tour="empty-import"]') as HTMLElement | null);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 ? { rect: { x: r.left, y: r.top, width: r.width, height: r.height }, preferred: "bottom", el } : null;
      }
      if (step === 0) {
        const el = document.querySelector('[data-tour="quick-rotate"]') as HTMLElement | null;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 ? { rect: { x: r.left, y: r.top, width: r.width, height: r.height }, preferred: "top", el } : null;
      }
      if (step === 1) {
        const el = (document.querySelector('[data-tour="crop-entry"]') as HTMLElement | null) ?? (document.querySelector('[data-tour="crop-presets"]') as HTMLElement | null);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 ? { rect: { x: r.left, y: r.top, width: r.width, height: r.height }, preferred: "top", el } : null;
      }
      if (step === 2) {
        const st = useAppStore.getState();
        const header = st.previewHeader;
        const textLayer = header?.layout?.layers.find((l) => l.kind === "text") as TextResolved | undefined;
        const img = document.querySelector('img[alt="边框预览"]') as HTMLImageElement | null;
        if (textLayer && textLayer.bounds.w > 0 && header && img && textLayer.resolved.text.trim()) {
          const ir = img.getBoundingClientRect();
          const nc = header.layout.naturalCanvas;
          if (ir.width > 0 && nc.width > 0) {
            const scaleX = ir.width / nc.width;
            const scaleY = ir.height / nc.height;
            return {
              rect: {
                x: ir.left + textLayer.bounds.x * scaleX,
                y: ir.top + textLayer.bounds.y * scaleY,
                width: textLayer.bounds.w * scaleX,
                height: textLayer.bounds.h * scaleY,
              },
              preferred: "bottom",
              el: null,
            };
          }
        }
        const fallback = document.querySelector('[data-tour="text-panel"]') as HTMLElement | null;
        if (fallback) {
          const r = fallback.getBoundingClientRect();
          if (r.width > 0) return { rect: { x: r.left, y: r.top, width: r.width, height: r.height }, preferred: "bottom", el: fallback };
        }
        return null;
      }
      const el = document.querySelector('[data-tour="export-button"]') as HTMLElement | null;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width > 0 ? { rect: { x: r.left, y: r.top, width: r.width, height: r.height }, preferred: "bottom", el } : null;
    };

    const measureCard = (): { width: number; height: number } => {
      const el = document.getElementById("coach-marks-card");
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.height > 0) return { width: CARD_W, height: r.height };
      }
      return { width: CARD_W, height: CARD_H_ESTIMATE };
    };

    const update = () => {
      if (cancelled) return;
      const found = resolveAnchorRect();
      if (!found) {
        if (performance.now() - startedAt > 850) {
          if (phase === "photo" && step < 3) nextStep();
          else closeOnboarding();
          return;
        }
        setPlacement(null);
        rafId = window.requestAnimationFrame(update);
        return;
      }

      const p = computeCoachPlacement(found.rect, measureCard(), { width: window.innerWidth, height: window.innerHeight }, found.preferred);
      const key = `${p.cardX.toFixed(1)}|${p.cardY.toFixed(1)}|${p.side}|${p.arrowOffset.toFixed(1)}`;
      if (key !== lastResolvedKey) {
        lastResolvedKey = key;
        setPlacement(p);
      }

      if (found.el !== lastHighlightEl) {
        restoreHighlight();
        lastHighlightEl = found.el;
        if (found.el) {
          const el = found.el;
          highlightedElRef.current = { el, prevOutline: el.style.outline, prevOutlineOffset: el.style.outlineOffset };
          el.style.outline = "2px solid rgb(var(--accent))";
          el.style.outlineOffset = "3px";
        }
      }

      const virtualRect = !found.el ? found.rect : null;
      const virtualEl = document.getElementById("coach-virtual-highlight");
      if (virtualEl && virtualRect) {
        const sig = `${virtualRect.x.toFixed(1)}|${virtualRect.y.toFixed(1)}|${virtualRect.width.toFixed(1)}|${virtualRect.height.toFixed(1)}`;
        if (virtualEl.dataset.sig !== sig) {
          virtualEl.dataset.sig = sig;
          virtualEl.style.left = `${virtualRect.x - 4}px`;
          virtualEl.style.top = `${virtualRect.y - 4}px`;
          virtualEl.style.width = `${virtualRect.width + 8}px`;
          virtualEl.style.height = `${virtualRect.height + 8}px`;
          virtualEl.style.display = "block";
        }
      } else if (virtualEl && virtualEl.style.display !== "none") {
        virtualEl.style.display = "none";
        delete virtualEl.dataset.sig;
      }
      rafId = window.requestAnimationFrame(update);
    };

    rafId = window.requestAnimationFrame(update);
    const onResize = () => {
      lastResolvedKey = "";
    };
    window.addEventListener("resize", onResize);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    if (ro && document.body) ro.observe(document.body);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
      ro?.disconnect();
      restoreHighlight();
      const virtualEl = document.getElementById("coach-virtual-highlight");
      if (virtualEl) virtualEl.style.display = "none";
    };
  }, [active, phase, step, hiddenByModal, nextStep, closeOnboarding]);

  if (!active || hiddenByModal) return <div id="coach-virtual-highlight" className="pointer-events-none fixed z-40 hidden border-2 border-accent" />;

  const isLast = phase === "import" ? true : step === 3;
  const counter = phase === "import" ? "1 / 1" : `${step + 1} / 4`;
  const body =
    phase === "import" ? (
      <>拖入照片文件夹/图片，或点这里导入开始加框（快捷键 <kbd className="border border-line bg-surface-panel px-1 font-mono text-ui-caption">{importShortcut}</kbd>）。</>
    ) : step === 0 ? (
      "直接拖动滑块即可无级旋转拉直，调整时边框和背景会自动压暗；靠近 0° 自动吸附，双击复位。"
    ) : step === 1 ? (
      <>
        按比例裁切与精细取景（4:3/3:4、16:9/9:16、2.35:1/1:2.35 等正反比例）。按{" "}
        <kbd className="border border-line bg-surface-panel px-1 font-mono text-ui-caption">{cropShortcut}</kbd> 进入裁切模式，Enter 确认、Esc 取消。
      </>
    ) : step === 2 ? (
      "双击画布上的文字可直接编辑署名，还能插入相机、镜头、日期变量。"
    ) : (
      "调好后从这里批量导出成品，也可复制到剪贴板直接分享。"
    );

  const arrowPos: React.CSSProperties = {};
  if (placement) {
    if (placement.side === "bottom") {
      arrowPos.top = "-6px";
      arrowPos.left = `${placement.arrowOffset - 5}px`;
    } else if (placement.side === "top") {
      arrowPos.bottom = "-6px";
      arrowPos.left = `${placement.arrowOffset - 5}px`;
    } else if (placement.side === "right") {
      arrowPos.left = "-6px";
      arrowPos.top = `${placement.arrowOffset - 5}px`;
    } else {
      arrowPos.right = "-6px";
      arrowPos.top = `${placement.arrowOffset - 5}px`;
    }
  }

  return (
    <>
      <div id="coach-virtual-highlight" className="pointer-events-none fixed z-40 border-2 border-accent" style={{ display: "none" }} />
      <div
        id="coach-marks-card"
        role="region"
        aria-label="使用提示"
        className="fixed z-40 w-[320px] border border-line-strong bg-surface-app p-4 text-content-primary"
        style={placement ? { left: placement.cardX, top: placement.cardY } : { visibility: "hidden", left: 0, top: 0 }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {placement ? (
          <div className={`pointer-events-none absolute h-2.5 w-2.5 border-line-strong bg-surface-app ${placement.side === "bottom" ? "border-l border-t rotate-45" : placement.side === "top" ? "border-r border-b rotate-45" : placement.side === "right" ? "border-b border-l rotate-45" : "border-t border-r rotate-45"}`} style={arrowPos} />
        ) : null}
        <div className="flex items-center justify-between border-b border-line pb-2">
          <span className="serif-heading text-[16px] font-semibold text-content-strong">使用提示</span>
          <span className="border border-line px-2 py-0.5 font-mono text-[11px] text-content-muted">{counter}</span>
        </div>
        <p className="mt-2.5 text-ui-small leading-relaxed text-content-secondary">{body}</p>
        <div className="mt-4 flex items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-1.5 text-ui-caption text-content-secondary select-none">
            <input
              type="checkbox"
              checked={noRemind}
              onChange={(e) => setNoRemind(e.target.checked)}
              className="h-3.5 w-3.5 accent-[#78716C]"
            />
            不再提醒
          </label>
          <div className="flex items-center gap-1.5">
            <button type="button" className="btn-ghost px-2 py-1 text-ui-caption" onClick={closeOnboarding}>
              关闭
            </button>
            {phase === "photo" && step > 0 ? (
              <button type="button" className="btn-secondary px-2.5 py-1 text-ui-caption" onClick={prevStep}>
                上一步
              </button>
            ) : null}
            <button
              type="button"
              className={isLast ? "btn-primary px-3 py-1 text-ui-caption" : "btn-secondary px-2.5 py-1 text-ui-caption"}
              onClick={() => (isLast ? finishOnboarding() : nextStep())}
            >
              {isLast ? "完成" : "下一步"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
