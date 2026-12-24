import { AlertTriangle, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { confirmExit } from "../lib/closeGuard";
import { useAppStore } from "../store/useAppStore";
import { Modal } from "./ui";

export default function ExitConfirmDialog() {
  const open = useAppStore((s) => s.exitConfirmOpen);
  const closeExitConfirm = useAppStore((s) => s.closeExitConfirm);
  const exitSaveError = useAppStore((s) => s.exitSaveError);
  const restorePhotosOnLaunch = useAppStore((s) => s.restorePhotosOnLaunch);
  const confirmOnClose = useAppStore((s) => s.confirmOnClose);
  const exportRunning = useAppStore((s) => s.exportRunning);
  const exportProgress = useAppStore((s) => s.exportProgress);
  const photosCount = useAppStore((s) => s.photos.length);
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) {
      setDontAskAgain(false);
      setBusy(false);
    }
  }, [open]);

  const onConfirm = async () => {
    if (busy) return;
    setBusy(true);
    const result = await confirmExit({
      dontAskAgain: dontAskAgain && confirmOnClose,
      force: Boolean(exitSaveError),
    });
    if (!result.ok) setBusy(false);
  };

  const total = exportProgress?.total ?? photosCount;
  const current = exportProgress?.current ?? 0;

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) closeExitConfirm();
      }}
      title="退出 MarginS？"
      widthClass="w-[460px]"
      zClass="z-[170]"
      initialFocusRef={cancelRef}
      footer={
        <>
          <button
            ref={cancelRef}
            type="button"
            className="btn-secondary min-w-[76px]"
            onClick={closeExitConfirm}
            disabled={busy}
          >
            取消
          </button>
          <button type="button" className="btn-danger min-w-[92px]" onClick={() => void onConfirm()} disabled={busy}>
            {busy ? <Loader2 size={13} className="spin-slow" /> : null}
            {busy ? "正在退出…" : exitSaveError ? "仍要退出" : "退出应用"}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-ui-body leading-relaxed text-content-secondary">
          {restorePhotosOnLaunch
            ? "下次启动会恢复当前照片列表和设置。"
            : "模板与设置已保存；下次启动不会恢复当前照片列表。"}
        </p>

        {exportRunning ? (
          <div className="flex items-start gap-2 rounded-xl border border-warning-border bg-warning-soft px-3 py-2.5 text-ui-small leading-relaxed text-warning">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              正在导出 {current}/{total}，退出将取消剩余导出；已完成的文件会保留。
            </span>
          </div>
        ) : null}

        {exitSaveError ? (
          <div className="flex items-start gap-2 rounded-xl border border-danger-border bg-danger-soft px-3 py-2.5 text-ui-small leading-relaxed text-danger">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <div>
              <div className="font-medium">设置保存失败：{exitSaveError}</div>
              <div className="mt-0.5 opacity-90">可以取消后重试，或选择“仍要退出”。</div>
            </div>
          </div>
        ) : null}

        {confirmOnClose ? (
          <label className="flex cursor-pointer items-center gap-2 text-ui-small text-content-secondary">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-line-strong"
              style={{ accentColor: "rgb(var(--accent))" }}
              checked={dontAskAgain}
              onChange={(e) => setDontAskAgain(e.target.checked)}
              disabled={busy}
            />
            以后不再询问（可在“设置 → 通用”重新打开）
          </label>
        ) : null}
      </div>
    </Modal>
  );
}
