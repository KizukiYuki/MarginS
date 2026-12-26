import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  FileImage,
  FolderOpen,
  Loader2,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { bridge, describeError } from "../lib/bridge";
import { pickExportDir } from "../lib/dialogs";
import { formatBytes, formatMs, formatRemaining } from "../lib/templates";
import { describeExportTarget, resolveExportScopePhotos } from "../lib/workflow";
import {
  activePhotoOf,
  EXPORT_PRESETS,
  filterPhotosForScope,
  useAppStore,
} from "../store/useAppStore";
import type { ExportPresetId, ExportScope, ExportSizeMode, ExportNamingMode } from "../types";
import { Modal, Slider, Switch } from "./ui";

function namingExample(
  fileName: string | undefined,
  templateName: string,
  namingMode: ExportNamingMode,
  pattern: string,
): string {
  if (!fileName) return "照片_模板.jpg";
  const stem = fileName.replace(/\.[^.]+$/, "");
  if (namingMode === "original") return `${stem}.jpg`;
  if (namingMode === "custom") {
    const p = (pattern.trim() || "MarginS_{seq}").replace(/\{date\}/g, "2026-12-25").replace(/\{seq\}/g, "001");
    return `${p.replace(/[\\/:*?"<>|]/g, "_")}.jpg`;
  }
  return `${stem}_${templateName}.jpg`;
}

export default function ExportPanel() {
  const open = useAppStore((s) => s.exportOpen);
  const closeExportPanel = useAppStore((s) => s.closeExportPanel);
  const photos = useAppStore((s) => s.photos);
  const activePath = useAppStore((s) => s.activePath);
  const compositions = useAppStore((s) => s.compositions);
  const activePhoto = useAppStore((s) => activePhotoOf(s));
  const layout = useAppStore((s) => (s.previewPhotoPath === s.activePath ? s.previewHeader?.layout ?? null : null));
  const exportDir = useAppStore((s) => s.exportDir);
  const exportFormat = useAppStore((s) => s.exportFormat);
  const exportSizeMode = useAppStore((s) => s.exportSizeMode);
  const exportPresetId = useAppStore((s) => s.exportPresetId);
  const customMaxDimension = useAppStore((s) => s.customMaxDimension);
  const targetSizeMb = useAppStore((s) => s.targetSizeMb);
  const jpegQuality = useAppStore((s) => s.jpegQuality);
  const namingMode = useAppStore((s) => s.namingMode);
  const namingTemplate = useAppStore((s) => s.namingTemplate);
  const exportScope = useAppStore((s) => s.exportScope);
  const photoFilter = useAppStore((s) => s.photoFilter);
  const selectedPaths = useAppStore((s) => s.selectedPaths);
  const exportDirStrategy = useAppStore((s) => s.exportDirStrategy);
  const exportSubdirName = useAppStore((s) => s.exportSubdirName);
  const setExportDirStrategy = useAppStore((s) => s.setExportDirStrategy);
  const setExportSubdirName = useAppStore((s) => s.setExportSubdirName);
  const defaultExportDir = useAppStore((s) => s.appInfo?.defaultExportDir ?? "");
  const preserveCamera = useAppStore((s) => s.preserveCamera);
  const preserveCopyright = useAppStore((s) => s.preserveCopyright);
  const exportRunning = useAppStore((s) => s.exportRunning);
  const exportCancelling = useAppStore((s) => s.exportCancelling);
  const exportProgress = useAppStore((s) => s.exportProgress);
  const exportSummary = useAppStore((s) => s.exportSummary);
  const exportError = useAppStore((s) => s.exportError);
  const clipboardBusy = useAppStore((s) => s.clipboardBusy);

  const setExportDir = useAppStore((s) => s.setExportDir);
  const setExportFormat = useAppStore((s) => s.setExportFormat);
  const setExportSizeMode = useAppStore((s) => s.setExportSizeMode);
  const setExportPresetId = useAppStore((s) => s.setExportPresetId);
  const setCustomMaxDimension = useAppStore((s) => s.setCustomMaxDimension);
  const setTargetSizeMb = useAppStore((s) => s.setTargetSizeMb);
  const setJpegQuality = useAppStore((s) => s.setJpegQuality);
  const setNamingMode = useAppStore((s) => s.setNamingMode);
  const setNamingTemplate = useAppStore((s) => s.setNamingTemplate);
  const setExportScope = useAppStore((s) => s.setExportScope);
  const setPreserveCamera = useAppStore((s) => s.setPreserveCamera);
  const setPreserveCopyright = useAppStore((s) => s.setPreserveCopyright);
  const runExport = useAppStore((s) => s.runExport);
  const retryFailedExport = useAppStore((s) => s.retryFailedExport);
  const cancelExport = useAppStore((s) => s.cancelExport);
  const copyActiveToClipboard = useAppStore((s) => s.copyActiveToClipboard);

  const filteredPhotos = filterPhotosForScope(photos, photoFilter, compositions);
  const filteredCount = filteredPhotos.length;
  const scopedPhotos = resolveExportScopePhotos(photos, exportScope, { activePath, selectedPaths, filtered: filteredPhotos });
  const scopeCount = scopedPhotos.length;
  const hasExportTarget = exportDirStrategy === "photoSubdir" || Boolean(exportDir.trim() || defaultExportDir);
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
        : processed / Math.max(1, exportProgress?.total || photos.length);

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
  const sizeModes: { value: ExportSizeMode; label: string }[] = [
    { value: "original", label: "原尺寸" },
    { value: "preset", label: "平台预设" },
    { value: "custom", label: "自定义长边" },
    ...(exportFormat !== "png" ? [{ value: "targetSize" as const, label: "目标体积" }] : []),
  ];

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) closeExportPanel();
      }}
      title={showProgress ? (exportSummary ? (exportSummary.cancelled ? "导出已取消" : exportSummary.failed > 0 ? "导出完成，部分失败" : "导出完成") : "正在导出作品…") : "导出作品"}
      description={
        showProgress
          ? undefined
          : "所有文件按目标画布自然像素重新栅格化文字与图形，绝不覆盖原图或已有文件。"
      }
      widthClass="w-[640px]"
      footer={
        showProgress ? (
          exportSummary ? (
            <>
              {exportSummary.failed > 0 ? (
                <button type="button" className="btn-secondary mr-auto" onClick={() => void retryFailedExport()}>
                  <RotateCcw size={14} /> 重试失败项（{exportSummary.failed}）
                </button>
              ) : null}
              <button type="button" className="btn-secondary" onClick={() => void openFolder(exportSummary.dir)}>
                <FolderOpen size={14} /> 打开所在文件夹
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
                className="btn-secondary border-danger-border text-danger"
                onClick={() => void cancelExport()}
                disabled={exportCancelling}
              >
                {exportCancelling ? <Loader2 size={14} className="spin-slow" /> : null}
                {exportCancelling ? "正在取消…" : "取消导出"}
              </button>
            </>
          )
        ) : (
          <>
            <button type="button" className="btn-ghost" onClick={closeExportPanel}>
              返回编辑
            </button>
            <button
              type="button"
              className="btn-primary min-w-[144px]"
              disabled={exportRunning || scopeCount === 0 || !hasExportTarget}
              onClick={() => void runExport()}
            >
              导出 {scopeCount} 张
            </button>
          </>
        )
      }
    >
      {showProgress ? (
        <div className="space-y-6">
          {!exportSummary ? (
            <>
              <div className="border border-line bg-surface-panel p-6">
                <div className="flex items-center justify-between gap-4">
                  <span className="truncate text-ui-body font-medium text-content-strong">
                    {exportProgress?.currentName || "准备导出…"}
                  </span>
                  <span className="shrink-0 font-mono text-ui-small text-content-secondary">
                    {exportProgress?.current ?? 0} / {exportProgress?.total ?? photos.length}
                  </span>
                </div>
                <div className="mt-4 h-1 w-full bg-line-strong/60">
                  <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${Math.max(2, progressFraction * 100)}%` }} />
                </div>
                <div className="mt-3 flex items-center justify-between text-ui-caption text-content-muted">
                  <span>{exportProgress?.phase === "rendering" ? "正在按原图像素渲染并写入…" : "正在准备导出引擎…"}</span>
                  <span>{formatRemaining(exportProgress?.estimatedRemainingMs)}</span>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-4">
                <div className="border border-line p-4">
                  <div className="section-label">成功</div>
                  <div className="mt-2 font-mono text-ui-title text-success">{exportProgress?.successCount ?? 0}</div>
                </div>
                <div className="border border-line p-4">
                  <div className="section-label">失败</div>
                  <div className="mt-2 font-mono text-ui-title text-danger">{exportProgress?.failedCount ?? 0}</div>
                </div>
                <div className="border border-line p-4">
                  <div className="section-label">跳过</div>
                  <div className="mt-2 font-mono text-ui-title text-content-secondary">{exportProgress?.skippedCount ?? 0}</div>
                </div>
              </div>
              <p className="text-ui-small leading-relaxed text-content-muted">
                导出在后台执行，可关闭此窗口继续调整。取消后已写盘完成的文件会保留，未写盘的照片安全跳过。
              </p>
            </>
          ) : (
            <>
              <div className={`flex items-center gap-4 border px-5 py-4 ${exportSummary.cancelled || exportSummary.failed > 0 ? "border-warning-border bg-warning-soft" : "border-line bg-surface-panel"}`}>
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
                  <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-ui-caption text-content-muted">
                    <span>用时 {formatMs(exportSummary.totalElapsedMs)}</span>
                    <span>跳过 {exportSummary.skipped} 张</span>
                    <span className="font-mono">{exportSummary.dir}</span>
                  </div>
                </div>
              </div>

              {exportSummary.failed > 0 ? (
                <div className="space-y-2">
                  <div className="section-label">失败项与原因</div>
                  <div className="max-h-[150px] space-y-2 overflow-y-auto">
                    {exportSummary.items
                      .filter((it) => !it.success && !it.skipped)
                      .map((it) => (
                        <div key={`${it.index}-${it.sourcePath}`} className="border border-danger-border bg-danger-soft px-3.5 py-2.5">
                          <div className="flex items-center gap-2 text-ui-small text-danger">
                            <XCircle size={13} className="shrink-0" />
                            <span className="truncate font-medium">{it.sourceName}</span>
                          </div>
                          <div className="mt-1 break-words pl-5 text-ui-caption text-content-secondary">{it.error ?? "未知错误"}</div>
                        </div>
                      ))}
                  </div>
                </div>
              ) : null}

              <div className="max-h-[210px] space-y-1 overflow-y-auto border border-line p-2">
                {exportSummary.items.map((it) => (
                  <div key={`${it.index}-${it.sourcePath}`} className="flex items-center gap-3 px-2 py-1.5 text-ui-caption">
                    {it.success ? (
                      <Check size={12} className="shrink-0 text-success" />
                    ) : it.skipped ? (
                      <span className="h-3 w-3 shrink-0 border border-line-strong" />
                    ) : (
                      <XCircle size={12} className="shrink-0 text-danger" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-content-secondary" title={it.outputPath ?? it.sourcePath}>
                      {it.success && it.outputPath ? it.outputPath.split(/[\\/]/).pop() : it.sourceName}
                    </span>
                    {it.success && it.width && it.height ? (
                      <span className="shrink-0 font-mono text-ui-micro text-content-muted">
                        {it.width}×{it.height}
                      </span>
                    ) : null}
                    <span className="w-[58px] shrink-0 text-right font-mono text-ui-micro text-content-faint">{formatMs(it.elapsedMs)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-7">
          {exportError ? (
            <div className="flex items-start gap-2.5 border border-danger-border bg-danger-soft px-4 py-3 text-ui-small text-danger">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <div>
                <div className="font-semibold">上次导出未完成</div>
                <div className="mt-1 text-content-secondary">{exportError}</div>
              </div>
            </div>
          ) : null}

          <div>
            <div className="field-label">导出范围</div>
            <div className="grid grid-cols-2 gap-px border border-line-strong bg-line">
              {(
                [
                  { value: "all" as ExportScope, label: `全部照片（${photos.length}）` },
                  { value: "filtered" as ExportScope, label: `筛选结果（${filteredCount}）` },
                  { value: "selected" as ExportScope, label: `仅选中照片（${selectedPaths.length}）` },
                  { value: "active" as ExportScope, label: "仅当前这一张" },
                ]
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setExportScope(opt.value)}
                  className={`px-3 py-2.5 text-ui-small transition-colors ${
                    exportScope === opt.value ? "bg-accent font-semibold text-on-accent" : "bg-surface-app text-content-secondary hover:bg-surface-panel"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="field-label">输出格式与质量</div>
            <div className="grid grid-cols-3 gap-3">
              {(
                [
                  { value: "jpeg" as const, title: "JPEG", desc: "4:4:4 色度采样 · 通用分享" },
                  { value: "png" as const, title: "PNG", desc: "无损压缩 · 文字与存档" },
                  { value: "webp" as const, title: "WebP", desc: "同质量体积更小 · 现代平台" },
                ]
              ).map((opt) => {
                const selected = exportFormat === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setExportFormat(opt.value)}
                    className={`flex items-start gap-3 border p-4 text-left transition-colors ${
                      selected ? "border-accent bg-surface-panel" : "border-line hover:border-line-strong"
                    }`}
                  >
                    <FileImage size={18} className={`mt-0.5 shrink-0 ${selected ? "text-accent-text" : "text-content-faint"}`} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 text-ui-body font-semibold text-content-strong">
                        {opt.title}
                        {selected ? <Check size={12} /> : null}
                      </span>
                      <span className="mt-1 block text-ui-caption leading-relaxed text-content-muted">{opt.desc}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {exportFormat !== "png" ? (
              <div className="mt-4 border border-line bg-surface-panel px-4 py-3">
                <div className="mb-1 flex items-center justify-between text-ui-small">
                  <span className="text-content-secondary">{exportFormat === "webp" ? "WebP 质量" : "JPEG 质量"}</span>
                  <span className="font-mono text-content-strong">{jpegQuality}</span>
                </div>
                <Slider value={jpegQuality} min={75} max={100} step={1} onChange={setJpegQuality} ariaLabel="JPEG 质量" />
              </div>
            ) : null}
          </div>

          <div className="space-y-4 border border-line bg-surface-app p-5">
            <div className="flex items-center justify-between">
              <span className="text-ui-body font-semibold text-content-strong">尺寸与文件体积</span>
              {natural ? (
                <span className="font-mono text-ui-caption text-content-muted">当前原尺寸画布 {natural.width}×{natural.height}</span>
              ) : null}
            </div>
            <div className="grid grid-cols-4 border border-line-strong">
              {sizeModes.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  onClick={() => setExportSizeMode(m.value)}
                  className={`px-2 py-2.5 text-ui-small transition-colors ${
                    exportSizeMode === m.value ? "bg-accent font-semibold text-on-accent" : "text-content-secondary hover:bg-surface-panel"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {exportSizeMode === "preset" ? (
              <div>
                <select
                  className="field"
                  value={exportPresetId}
                  onChange={(e) => setExportPresetId(e.target.value as ExportPresetId)}
                  aria-label="平台尺寸预设"
                >
                  {Object.entries(EXPORT_PRESETS).map(([id, preset]) => (
                    <option key={id} value={id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-ui-caption text-content-muted">{EXPORT_PRESETS[exportPresetId].hint}。缩小尺寸时文字会在目标分辨率重新排版，不会发虚。</p>
                {exportPresetId === "xiaohongshu34" ? (
                  <p className="mt-1.5 text-ui-caption text-warning">提示：预设限制长边为 2560；如需严格 3:4 画幅，请搭配相应比例的边框模板。</p>
                ) : null}
              </div>
            ) : null}

            {exportSizeMode === "custom" ? (
              <div className="flex items-center gap-4">
                <input
                  type="number"
                  className="field max-w-[180px]"
                  min={256}
                  max={16384}
                  step={128}
                  value={customMaxDimension}
                  onChange={(e) => setCustomMaxDimension(Number(e.target.value))}
                  aria-label="自定义长边像素"
                />
                <span className="text-ui-small text-content-muted">像素（画布长边上限，不放大超过原尺寸）</span>
              </div>
            ) : null}

            {exportSizeMode === "targetSize" && exportFormat !== "png" ? (
              <div>
                <div className="flex items-center gap-4">
                  <span className="text-ui-small text-content-secondary">不超过</span>
                  <input
                    type="number"
                    className="field max-w-[140px]"
                    min={0.2}
                    max={50}
                    step={0.2}
                    value={targetSizeMb}
                    onChange={(e) => setTargetSizeMb(Number(e.target.value))}
                    aria-label="目标体积 MB"
                  />
                  <span className="text-ui-small text-content-muted">MB</span>
                </div>
                <p className="mt-2 text-ui-caption leading-relaxed text-content-muted">
                  先二分下调 {exportFormat === "webp" ? "WebP" : "JPEG"} 质量（最低尝试至 50），仍超限时按比例降低画布长边重新渲染。
                </p>
              </div>
            ) : null}

            {exportSizeMode === "targetSize" && exportFormat === "png" ? (
              <p className="text-ui-caption text-warning">PNG 为无损格式，不提供目标体积压缩；请切换 JPEG / WebP 或自定义长边。</p>
            ) : null}
          </div>

          <div>
            <div className="field-label">文件命名</div>
            <select className="field" value={namingMode} onChange={(e) => setNamingMode(e.target.value as ExportNamingMode)}>
              <option value="template">原名_模板名（默认）</option>
              <option value="original">仅原文件名</option>
              <option value="custom">自定义模板（支持 {"{date}"}、{"{seq}"}）</option>
            </select>
            {namingMode === "custom" ? (
              <div className="mt-3 space-y-2">
                <input
                  className="field font-mono"
                  value={namingTemplate}
                  onChange={(e) => setNamingTemplate(e.target.value)}
                  placeholder="例如 Kizuki_{date}_{seq}"
                />
                <div className="flex items-center gap-2">
                  {["{date}", "{seq}"].map((token) => (
                    <button key={token} type="button" className="chip-muted hover:bg-surface-panel" onClick={() => setNamingTemplate(`${namingTemplate}${token}`)}>
                      插入 {token}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <p className="mt-2.5 text-ui-caption leading-relaxed text-content-muted">
              示例：<span className="font-mono text-content-secondary">{namingExample(activePhoto?.fileName, "边框", namingMode, namingTemplate)}</span>
              <br />
              同名自动追加 (2)、(3)，采用临时文件原子写入，绝不覆盖已有文件。
            </p>
          </div>

          <div>
            <div className="field-label">导出位置与快速分享</div>
            <div className="mb-3 grid grid-cols-2 gap-px border border-line-strong bg-line">
              {([["fixed", "固定导出目录"], ["photoSubdir", "原图同级子文件夹"]] as const).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setExportDirStrategy(val)}
                  className={`px-3 py-2 text-ui-small ${exportDirStrategy === val ? "bg-accent font-semibold text-on-accent" : "bg-surface-app text-content-secondary"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {exportDirStrategy === "photoSubdir" ? (
              <div className="mb-3 flex items-center gap-3 border border-line bg-surface-panel px-3 py-2">
                <span className="text-ui-small text-content-secondary">子文件夹名</span>
                <input
                  type="text"
                  className="field w-40"
                  value={exportSubdirName}
                  onChange={(e) => setExportSubdirName(e.target.value)}
                  placeholder="framed"
                  aria-label="原图同级子文件夹名"
                />
                <span className="min-w-0 flex-1 truncate text-ui-caption text-content-muted" title={describeExportTarget(exportDirStrategy, exportDir, exportSubdirName, defaultExportDir)}>
                  {describeExportTarget(exportDirStrategy, exportDir, exportSubdirName, defaultExportDir)}
                </span>
              </div>
            ) : null}
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1 truncate border border-line bg-surface-panel px-3 py-3 font-mono text-ui-caption text-content-secondary" title={exportDir}>
                {exportDir || "尚未选择导出文件夹"}
              </div>
              <button type="button" className="btn-secondary shrink-0" onClick={() => void changeDir()}>
                <FolderOpen size={14} /> 更改…
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border border-line bg-surface-panel px-4 py-3">
              <div className="text-ui-small text-content-secondary">想直接发到微信或聊天窗口？</div>
              <button
                type="button"
                className="btn-secondary py-1.5"
                disabled={!activePhoto || clipboardBusy}
                onClick={() => void copyActiveToClipboard()}
              >
                {clipboardBusy ? <Loader2 size={14} className="spin-slow" /> : <ClipboardCopy size={14} />}
                复制当前成品
              </button>
            </div>
          </div>

          <div>
            <div className="field-label">色彩、元数据与隐私</div>
            <div className="space-y-4 border border-line bg-surface-app px-5 py-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-ui-small text-content-secondary">固定输出 sRGB 色彩空间</div>
                  <div className="mt-0.5 text-ui-caption text-content-faint">广色域输入自动转 sRGB 并嵌入 sRGB ICC（JPEG APP2 / PNG iCCP）；始终不写入 GPS。</div>
                </div>
                <span className="chip-muted">
                  <ShieldCheck size={11} /> 已保护
                </span>
              </div>
              <div className="h-px bg-line" />
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-ui-small text-content-secondary">保留相机与拍摄参数</div>
                  <div className="mt-0.5 text-ui-caption text-content-faint">相机、镜头、焦距、光圈、快门、ISO 与拍摄时间（不含 GPS）</div>
                </div>
                <Switch checked={preserveCamera} onCheckedChange={setPreserveCamera} ariaLabel="保留相机与拍摄参数" />
              </div>
              <div className="h-px bg-line" />
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-ui-small text-content-secondary">保留版权信息</div>
                  <div className="mt-0.5 text-ui-caption text-content-faint">仅写入原文件 EXIF 中已有的 Copyright 字段</div>
                </div>
                <Switch checked={preserveCopyright} onCheckedChange={setPreserveCopyright} ariaLabel="保留版权信息" />
              </div>
            </div>
          </div>

          {activePhoto ? (
            <p className="text-ui-caption text-content-faint">
              当前照片原始分辨率 {activePhoto.width}×{activePhoto.height} · 源文件 {formatBytes(activePhoto.fileSize)}
            </p>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
