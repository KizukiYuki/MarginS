import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { useEffect } from "react";
import { bridge, describeError } from "../lib/bridge";
import { rectFromElement } from "../lib/galleryMotion";
import { useAppStore } from "../store/useAppStore";
import type { Toast } from "../types";

function ToastIcon({ tone }: { tone: Toast["tone"] }) {
  if (tone === "success") return <CheckCircle2 size={17} className="text-success" />;
  if (tone === "warning") return <AlertTriangle size={17} className="text-warning" />;
  if (tone === "error") return <XCircle size={17} className="text-danger" />;
  return <Info size={17} className="text-info" />;
}

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useAppStore((s) => s.dismissToast);
  const pushToast = useAppStore((s) => s.pushToast);
  const openExportPanel = useAppStore((s) => s.openExportPanel);
  const openGallery = useAppStore((s) => s.openGallery);
  const setActiveTab = useAppStore((s) => s.setActiveTab);

  useEffect(() => {
    const ms = toast.duration ?? (toast.tone === "error" ? 7500 : 4800);
    if (ms <= 0) return;
    const t = window.setTimeout(() => dismiss(toast.id), ms);
    return () => window.clearTimeout(t);
  }, [toast.id, toast.duration, toast.tone, dismiss]);

  const runAction = async (trigger: HTMLElement | null) => {
    const action = toast.action;
    if (!action) return;
    try {
      if (action.kind === "openFolder" && action.target) await bridge.openFolder(action.target);
      else if (action.kind === "revealFile" && action.target) await bridge.revealFile(action.target);
      else if (action.kind === "openExport") {
        dismiss(toast.id);
        openExportPanel();
        return;
      } else if (action.kind === "openGallery") {
        openGallery(rectFromElement(trigger));
        dismiss(toast.id);
        return;
      } else if (action.kind === "openTextTab") {
        setActiveTab("text");
        dismiss(toast.id);
        return;
      }
      dismiss(toast.id);
    } catch (err) {
      pushToast({ tone: "error", title: "操作失败", message: describeError(err) });
    }
  };

  return (
    <div className="toast-item pointer-events-auto flex w-[352px] items-start gap-2.5 rounded-2xl border border-line bg-surface-panel/95 p-3.5 shadow-panel backdrop-blur">
      <div className="mt-0.5 shrink-0">
        <ToastIcon tone={toast.tone} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-ui-body font-semibold leading-snug text-content-strong">{toast.title}</div>
        {toast.message ? (
          <div className="mt-1 break-words text-ui-caption leading-relaxed text-content-muted line-clamp-4">{toast.message}</div>
        ) : null}
        {toast.action ? (
          <button
            type="button"
            onClick={(e) => void runAction(e.currentTarget)}
            className="mt-2 rounded-md bg-accent/15 px-2 py-1 text-ui-caption font-medium text-accent-text transition-colors hover:bg-accent/25"
          >
            {toast.action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="icon-btn -mr-1 -mt-1 min-h-6 min-w-6 shrink-0"
        aria-label="关闭提示"
        onClick={() => dismiss(toast.id)}
      >
        <X size={13} />
      </button>
    </div>
  );
}

export default function ToastStack() {
  const toasts = useAppStore((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-12 right-4 z-[130] flex flex-col items-end gap-2">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>
  );
}
