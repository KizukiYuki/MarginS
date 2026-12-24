import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  FileImage,
  FolderOpen,
  Loader2,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { bridge, describeError } from "../lib/bridge";
import { pickExportDir } from "../lib/dialogs";
import { formatBytes, formatMs, formatRemaining } from "../lib/templates";
import { activePhotoOf, useAppStore } from "../store/useAppStore";
import { Modal, Switch } from "./ui";

export default function ExportPanel() {
  const open = useAppStore((s) => s.exportOpen);
  const closeExportPanel = useAppStore((s) => s.closeExportPanel);
  const photos = useAppStore((s) => s.photos);
  const activePath = useAppStore((s) => s.activePath);
  const activePhoto = useAppStore((s) => activePhotoOf(s));
  const layout = useAppStore((s) => (s.previewPhotoPath === s.activePath ? s.previewHeader?.layout ?? null : null));
  const exportDir = useAppStore((s) => s.exportDir);
  const exportFormat = useAppStore((s) => s.exportFormat);
  const preserveCamera = useAppStore((s) => s.preserveCamera);
  const preserveCopyright = useAppStore((s) => s.preserveCopyright);
  const exportRunning = useAppStore((s) => s.exportRunning);
  const exportCancelling = useAppStore((s) => s.exportCancelling);
  const exportProgress = useAppStore((s) => s.exportProgress);
  const exportSummary = useAppStore((s) => s.exportSummary);
  const exportError = useAppStore((s) => s.exportError);
  const setExportDir = useAppStore((s) => s.setExportDir);
  const setExportFormat = useAppStore((s) => s.setExportFormat);
  const setPreserveCamera = useAppStore((s) => s.setPreserveCamera);
  const setPreserveCopyright = useAppStore((s) => s.setPreserveCopyright);
  const runExport = useAppStore((s) => s.runExport);
  const cancelExport = useAppStore((s) => s.cancelExport);

  const count = photos.length;
  const showProgress = exportRunning || exportSummary !== null;
  const processed = exportProgress
    ? Math.min(exportProgress.total, exportProgress.successCount + exportProgress.failedCount + exportProgress.skippedCount)
    : 0;
  const progressFraction = exportSummary
    ? 1
    : exportProgress && exportProgress.phase === "rendering"
      ? Math.min(1, (processed + 0.35) / Math.max(1, exportProgress.total))
      : exportProgress && exportProgress.phase === "complete"
        ? 1
        : processed / Math.max(1, count);

  const changeDir = async () => {
    const picked = await pickExportDir(exportDir || undefined);
    if (picked) setExportDir(picked);
  };

  const openFolder = async (path: string) => {
    try {
      await bridge.openFolder(path);
    } catch (err) {
      useAppStore.getState().pushToast({ tone: "error", title: "无法打开文件夹", message: describeError(err) });
    }
  };

  const natural = layout?.naturalCanvas;
  const estimatedLabel = activePhoto && natural ? `${activePhoto.width}×${activePhoto.height} → ${natural.width}×${natural.height}` : "正在计算…";

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) closeExportPanel();
      }}
      title={showProgress ? (exportSummary ? (exportSummary.cancelled ? "导出已取消" : exportSummary.failed > 0 ? "导出完成，部分失败" : "导出完成") : "正在导出…") : "导出照片"}
      description={
        showProgress
          ? undefined
          : count > 1
            ? `共 ${count} 张照片；边框、文字与导出设置全局生效，构图逐张保留。`
            : "确认格式、位置与隐私选项即可导出，不会覆盖原图或已有文件。"
      }
      widthClass="w-[560px]"
      footer={
        showProgress ? (
          exportSummary ? (
            <>
              <button type="button" className="btn-secondary" onClick={() => void openFolder(exportSummary.dir)}>
                <FolderOpen size={13} /> 打开所在文件夹
              </button>
              <button type="button" className="btn-primary" onClick={closeExportPanel}>
                完成
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn-ghost" onClick={closeExportPanel}>
                后台运行
              </button>
              <button
                type="button"
                className="btn-danger"
                onClick={() => void cancelExport()}
                disabled={exportCancelling}
              >
                {exportCancelling ? <Loader2 size={13} className="spin-slow" /> : null}
                {exportCancelling ? "正在取消…" : "取消导出"}
              </button>
            </>
          )
        ) : (
          <>
            <button type="button" className="btn-ghost" onClick={closeExportPanel}>
              取消
            </button>
            <button
              type="button"
              className="btn-primary min-w-[132px]"
              disabled={exportRunning || count === 0 || !exportDir.trim()}
              onClick={() => void runExport()}
            >
              导出 {count} 张
            </button>
          </>
        )
      }
    >
      {showProgress ? (
        <div className="space-y-4">
          {!exportSummary ? (
            <>
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-raised">
                  <Loader2 size={18} className="spin-slow text-accent-text" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-ui-body font-medium text-content-primary">
                      {exportProgress?.currentName || "准备导出…"}
                    </span>
                    <span className="shrink-0 font-mono text-ui-caption text-content-secondary">
                      {exportProgress?.current ?? 0} / {exportProgress?.total ?? count}
                    </span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface-control">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-accent-muted to-accent transition-[width] duration-300"
                      style={{ width: `${Math.max(3, progressFraction * 100)}%` }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-ui-caption text-content-faint">
                    <span>
                      {exportProgress?.phase === "rendering"
                        ? "正在渲染并写入…"
                        : exportProgress?.phase === "start"
                          ? "正在准备导出引擎…"
                          : "处理中…"}
                    </span>
                    <span>{formatRemaining(exportProgress?.estimatedRemainingMs)}</span>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl border border-line/70 bg-surface-app/50 px-3 py-2">
                  <div className="section-label text-ui-micro">成功</div>
                  <div className="mt-1 font-mono text-ui-title text-success">{exportProgress?.successCount ?? 0}</div>
                </div>
                <div className="rounded-xl border border-line/70 bg-surface-app/50 px-3 py-2">
                  <div className="section-label text-ui-micro">失败</div>
                  <div className="mt-1 font-mono text-ui-title text-danger">{exportProgress?.failedCount ?? 0}</div>
                </div>
                <div className="rounded-xl border border-line/70 bg-surface-app/50 px-3 py-2">
                  <div className="section-label text-ui-micro">跳过</div>
                  <div className="mt-1 font-mono text-ui-title text-content-secondary">{exportProgress?.skippedCount ?? 0}</div>
                </div>
              </div>
              <div className="rounded-xl border border-line/70 bg-surface-app/50 px-3 py-2.5 text-ui-caption leading-relaxed text-content-muted">
                可以点击“后台运行”继续处理其他照片，右上角会显示导出进度；取消后已完成导出的文件会保留。
              </div>
            </>
          ) : (
            <>
              <div
                className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 ${
                  exportSummary.cancelled
                    ? "border-warning-border bg-warning-soft"
                    : exportSummary.failed > 0
                      ? "border-warning-border bg-warning-soft"
                      : "border-success-border bg-success-soft"
                }`}
              >
                {exportSummary.cancelled || exportSummary.failed > 0 ? (
                  <AlertTriangle size={20} className="shrink-0 text-warning" />
                ) : (
                  <CheckCircle2 size={20} className="shrink-0 text-success" />
                )}
                <div className="min-w-0">
                  <div className="text-ui-body font-semibold text-content-strong">
                    {exportSummary.cancelled
                      ? `已取消 · 成功 ${exportSummary.succeeded} 张`
                      : exportSummary.failed > 0
                        ? `成功 ${exportSummary.succeeded} 张，失败 ${exportSummary.failed} 张`
                        : `已成功导出 ${exportSummary.succeeded} 张 ${exportSummary.format.toUpperCase()}`}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ui-caption text-content-muted">
                    <span>用时 {formatMs(exportSummary.totalElapsedMs)}</span>
                    <span>跳过 {exportSummary.skipped} 张</span>
                    <span className="font-mono">{exportSummary.dir}</span>
                  </div>
                </div>
              </div>

              {exportSummary.failed > 0 ? (
                <div className="space-y-1.5">
                  <div className="section-label">失败项与原因</div>
                  <div className="max-h-[170px] space-y-1.5 overflow-y-auto pr-1">
                    {exportSummary.items
                      .filter((it) => !it.success && !it.skipped)
                      .map((it) => (
                        <div key={`${it.index}-${it.sourcePath}`} className="rounded-lg border border-danger-border bg-danger-soft px-2.5 py-2">
                          <div className="flex items-center gap-1.5 text-ui-small text-danger">
                            <XCircle size={12} className="shrink-0" />
                            <span className="truncate font-medium">{it.sourceName}</span>
                            <span className="ml-auto shrink-0 font-mono text-ui-micro text-content-faint">#{it.index}</span>
                          </div>
                          <div className="mt-1 break-words pl-[18px] text-ui-caption leading-relaxed text-content-muted">{it.error ?? "未知错误"}</div>
                        </div>
                      ))}
                  </div>
                </div>
              ) : null}

              {exportSummary.items.some((it) => it.success && it.scaled) ? (
                <div className="flex items-start gap-1.5 rounded-lg border border-warning-border bg-warning-soft px-2.5 py-2 text-ui-caption leading-relaxed text-warning">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                  有照片的画布超过显卡位图上限，已按比例整体缩小后导出（见下方实际输出尺寸）。
                </div>
              ) : null}

              <div className="max-h-[200px] space-y-1 overflow-y-auto pr-1">
                {exportSummary.items.map((it) => (
                  <div
                    key={`${it.index}-${it.sourcePath}`}
                    className="flex items-center gap-2 rounded-lg border border-line/60 bg-surface-app/40 px-2.5 py-1.5 text-ui-caption"
                  >
                    {it.success ? (
                      <Check size={12} className="shrink-0 text-success" />
                    ) : it.skipped ? (
                      <span className="h-3 w-3 shrink-0 rounded-full border border-line-strong" />
                    ) : (
                      <XCircle size={12} className="shrink-0 text-danger" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-content-secondary" title={it.outputPath ?? it.sourcePath}>
                      {it.success && it.outputPath ? it.outputPath.split(/[\\/]/).pop() : it.sourceName}
                    </span>
                    {it.success && it.width && it.height ? (
                      <span className="shrink-0 font-mono text-ui-micro text-content-faint">
                        {it.width}×{it.height}
                      </span>
                    ) : null}
                    <span className="w-[52px] shrink-0 text-right font-mono text-ui-micro text-content-faint">{formatMs(it.elapsedMs)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {exportError ? (
            <div className="flex items-start gap-2 rounded-xl border border-danger-border bg-danger-soft px-3 py-2.5 text-ui-small leading-relaxed text-danger">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-medium">上次导出失败</div>
                <div className="mt-0.5 text-danger/80">{exportError}</div>
              </div>
            </div>
          ) : null}

          <div className="rounded-xl border border-line/70 bg-surface-app/50 px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="section-label">尺寸</span>
              <span className="chip-muted">按每张原图自动计算 · 不放大照片</span>
            </div>
            {activePhoto && natural ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-ui-small">
                <span className="font-mono text-content-secondary">
                  {activePhoto.width}×{activePhoto.height}
                </span>
                <ArrowRight size={13} className="text-content-faint" />
                <span className="font-mono text-accent-text">
                  {natural.width}×{natural.height}
                </span>
                <span className="text-ui-caption text-content-faint">{activePhoto.fileName}</span>
              </div>
            ) : (
              <div className="mt-2 text-ui-small text-content-muted">{estimatedLabel}</div>
            )}
            {count > 1 ? (
              <div className="mt-2 text-ui-caption leading-relaxed text-content-muted">
                批量导出时每张尺寸可能不同，例如当前照片为 <span className="font-mono text-content-secondary">{natural ? `${natural.width}×${natural.height}` : "—"}</span>，竖图/不同分辨率会按同一套比例重新计算。
              </div>
            ) : null}
          </div>

          <div>
            <div className="field-label">格式</div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { value: "jpeg" as const, title: "JPEG", desc: "质量 95 · 4:4:4 · 体积更小", icon: <FileImage size={16} /> },
                  { value: "png" as const, title: "PNG", desc: "无损压缩 · 适合文字边缘与存档", icon: <FileImage size={16} /> },
                ]
              ).map((opt) => {
                const selected = exportFormat === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setExportFormat(opt.value)}
                    className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-all ${
                      selected
                        ? "border-accent/70 bg-accent/[0.08] ring-1 ring-accent/25"
                        : "border-line bg-surface-panel/60 hover:border-line-strong hover:bg-surface-raised"
                    }`}
                  >
                    <span className={`mt-0.5 ${selected ? "text-accent-text" : "text-content-faint"}`}>{opt.icon}</span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 text-ui-body font-semibold text-content-primary">
                        {opt.title}
                        {selected ? <Check size={12} className="text-accent-text" /> : null}
                      </span>
                      <span className="mt-0.5 block text-ui-caption leading-relaxed text-content-faint">{opt.desc}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="field-label">位置</div>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-app/70 px-2.5 py-2 font-mono text-ui-caption text-content-secondary" title={exportDir}>
                {exportDir || "尚未选择导出文件夹"}
              </div>
              <button type="button" className="btn-secondary shrink-0" onClick={() => void changeDir()}>
                <FolderOpen size={13} /> 更改…
              </button>
            </div>
            <div className="mt-1.5 text-ui-caption leading-relaxed text-content-faint">
              命名：<span className="font-mono text-content-muted">原文件名_模板名.扩展名</span>，同名自动追加 (2)，绝不覆盖原图或已有文件。
            </div>
          </div>

          <div>
            <div className="field-label">颜色与隐私</div>
            <div className="space-y-2 rounded-xl border border-line/70 bg-surface-app/40 px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-ui-small text-content-secondary">sRGB 色彩空间</div>
                  <div className="mt-0.5 text-ui-caption text-content-faint">首版固定输出 sRGB；广色域输入已自动转换。始终不写入 GPS 位置。</div>
                </div>
                <span className="chip bg-success-soft text-success">
                  <ShieldCheck size={11} /> 固定
                </span>
              </div>
              <div className="h-px bg-line/60" />
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-ui-small text-content-secondary">保留相机与拍摄参数</div>
                  <div className="mt-0.5 text-ui-caption text-content-faint">写入相机、镜头、焦距、光圈、快门、ISO 与拍摄时间（不含 GPS）</div>
                </div>
                <Switch checked={preserveCamera} onCheckedChange={setPreserveCamera} ariaLabel="保留相机与拍摄参数" />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-ui-small text-content-secondary">保留版权信息</div>
                  <div className="mt-0.5 text-ui-caption text-content-faint">仅写入原文件 EXIF 中已有的 Copyright 字段</div>
                </div>
                <Switch checked={preserveCopyright} onCheckedChange={setPreserveCopyright} ariaLabel="保留版权信息" />
              </div>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
