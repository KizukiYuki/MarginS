import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Modal } from "./ui";

export default function ConfirmDialog({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  cancelLabel = "取消",
  danger = false,
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      widthClass="w-[420px]"
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={danger ? "btn-danger" : "btn-primary"}
            onClick={() => void onConfirm()}
            disabled={busy}
          >
            {busy ? <Loader2 size={13} className="spin-slow" /> : null}
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="text-ui-body leading-relaxed text-content-secondary">{children}</div>
    </Modal>
  );
}
