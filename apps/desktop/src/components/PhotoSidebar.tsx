import { AlertTriangle, Brush, Crop, FolderPlus, ImagePlus, Loader2, SlidersHorizontal, Star, X } from "lucide-react";
import { useEffect, useState } from "react";
import { pickFolder, pickPhotos } from "../lib/dialogs";
import { computeMaxSideCropLoss, slotRatioFromVars } from "../lib/workflow";
import { filterPhotosForScope, useAppStore } from "../store/useAppStore";
import { isDefaultCropComposition } from "../lib/cropGeometry";
import type { PhotoFilter, PhotoInfo } from "../types";
import ConfirmDialog from "./ConfirmDialog";
import { Tooltip } from "./ui";

const FILTER_OPTIONS: { value: PhotoFilter; label: string }[] = [
  { value: "all", label: "全部照片" },
  { value: "landscape", label: "仅横图" },
  { value: "portrait", label: "仅竖图" },
  { value: "noExif", label: "缺少 EXIF" },
  { value: "custom", label: "已自定义文字或构图" },
  { value: "flagged", label: "已星标收藏" },
];

interface ContextMenuState {
  x: number;
  y: number;
  path: string;
}

export default function PhotoSidebar() {
  const photos = useAppStore((s) => s.photos);
  const activePath = useAppStore((s) => s.activePath);
  const selectedPaths = useAppStore((s) => s.selectedPaths);
  const thumbUrls = useAppStore((s) => s.thumbUrls);
  const compositions = useAppStore((s) => s.compositions);
  const photoFilter = useAppStore((s) => s.photoFilter);
  const setPhotoFilter = useAppStore((s) => s.setPhotoFilter);
  const flaggedPaths = useAppStore((s) => s.flaggedPaths);
  const photoOverrides = useAppStore((s) => s.photoOverrides);
  const fontFallbackByPath = useAppStore((s) => s.fontFallbackByPath);
  const layout = useAppStore((s) => (s.previewPhotoPath === s.activePath ? s.previewHeader?.layout ?? null : null));
  const template = useAppStore((s) => s.template);
  const exportRunning = useAppStore((s) => s.exportRunning);
  const selectPhotoClick = useAppStore((s) => s.selectPhotoClick);
  const removePhoto = useAppStore((s) => s.removePhoto);
  const closeActivePhoto = useAppStore((s) => s.closeActivePhoto);
  const closeAllPhotos = useAppStore((s) => s.closeAllPhotos);
  const importPaths = useAppStore((s) => s.importPaths);
  const importing = useAppStore((s) => s.importing);
  const togglePhotoFlag = useAppStore((s) => s.togglePhotoFlag);
  const selectAllPhotos = useAppStore((s) => s.selectAllPhotos);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const applyCompositionBatch = useAppStore((s) => s.applyCompositionBatch);
  const resetCompositionBatch = useAppStore((s) => s.resetCompositionBatch);
  const clearPhotoOverrides = useAppStore((s) => s.clearPhotoOverrides);

  const [confirmAll, setConfirmAll] = useState(false);
  const [closingAll, setClosingAll] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [ctxMenu]);

  const filtered = filterPhotosForScope(photos, photoFilter, compositions, { flaggedPaths, photoOverrides });
  const isCoverTemplate = template ? template.layers.some((l) => l.type === "photo" && l.fit === "cover") : false;
  const slotRatio = slotRatioFromVars(template?.vars as Record<string, unknown> | undefined, 2.35);

  const cropWarningFor = (photo: PhotoInfo): number => {
    if (!isCoverTemplate) return 0;
    if (layout && photo.path === activePath) {
      const pl = layout.layers.find((l) => l.kind === "photo");
      if (pl && pl.kind === "photo" && pl.cover) {
        const cov = pl.cover;
        if (!cov.quadSrc && cov.srcW > 0 && cov.srcH > 0) {
          const totalW = Math.max(0, 1 - cov.srcW / photo.width);
          const totalH = Math.max(0, 1 - cov.srcH / photo.height);
          return Math.max(totalW, totalH) / 2;
        }
      }
    }
    return computeMaxSideCropLoss(photo.width, photo.height, slotRatio);
  };

  const addPhotos = async () => {
    const paths = await pickPhotos();
    if (paths.length) await importPaths(paths);
  };
  const addFolder = async () => {
    const folder = await pickFolder();
    if (folder) await importPaths([folder]);
  };
  const requestCloseAll = () => {
    if (photos.length > 1) setConfirmAll(true);
    else if (activePath) void closeActivePhoto();
    else void closeAllPhotos();
  };
  const confirmCloseAll = async () => {
    setClosingAll(true);
    await closeAllPhotos();
    setClosingAll(false);
    setConfirmAll(false);
  };

  return (
    <aside className="flex w-[208px] shrink-0 flex-col border-r border-line bg-surface-app">
      <div className="border-b border-line px-4 pb-3 pt-5">
        <div className="flex items-center justify-between">
          <span className="section-label">照片集 · {photos.length}</span>
          <button
            type="button"
            className="text-ui-caption text-content-muted transition-colors hover:text-content-strong"
            onClick={requestCloseAll}
          >
            全部关闭
          </button>
        </div>
        <label className="mt-3 flex items-center gap-2 border border-line px-2.5 py-1.5 text-content-secondary">
          <SlidersHorizontal size={12} className="shrink-0 text-content-muted" />
          <select
            value={photoFilter}
            onChange={(e) => setPhotoFilter(e.target.value as PhotoFilter)}
            className="w-full bg-transparent text-ui-caption text-content-primary outline-none"
            aria-label="筛选照片"
          >
            {FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        {photoFilter !== "all" ? (
          <div className="mt-2 flex items-center justify-between text-ui-micro text-content-muted">
            <span>显示 {filtered.length} / {photos.length}</span>
            <button type="button" className="underline underline-offset-2" onClick={() => setPhotoFilter("all")}>
              清除筛选
            </button>
          </div>
        ) : null}
        {selectedPaths.length > 0 ? (
          <div className="mt-2.5 space-y-2 border border-line bg-surface-panel px-2.5 py-2">
            <div className="flex items-center justify-between text-ui-caption text-content-secondary">
              <span>已选 {selectedPaths.length} 张</span>
              <span className="flex gap-2 text-ui-micro">
                <button type="button" className="underline underline-offset-2" onClick={selectAllPhotos}>全选</button>
                <button type="button" className="underline underline-offset-2" onClick={clearSelection}>单选</button>
              </span>
            </div>
            {selectedPaths.length > 1 ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="btn-secondary flex-1 min-h-[26px] px-1.5 py-0.5 text-[11px]"
                  onClick={() => applyCompositionBatch("selected")}
                  title="把当前照片的取景缩放与位置应用到所有选中照片"
                >
                  取景应用到选中
                </button>
                <button
                  type="button"
                  className="btn-ghost min-h-[26px] px-1.5 py-0.5 text-[11px]"
                  onClick={() => resetCompositionBatch("selected")}
                  title="重置选中照片的构图"
                >
                  重置
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="panel-scroll px-3 py-3">
        {filtered.length === 0 ? (
          <div className="px-2 py-8 text-center text-ui-caption leading-relaxed text-content-faint">
            当前筛选条件下没有照片
          </div>
        ) : (
          filtered.map((photo) => {
            const active = photo.path === activePath;
            const selected = selectedPaths.includes(photo.path);
            const thumb = thumbUrls[photo.path];
            const missingExif = !photo.metadata.hasExif;
            const comp = compositions[photo.path];
            const customComp = !isDefaultCropComposition(comp);
            const hasOverride = Boolean(photoOverrides[photo.path]);
            const fontFallback = Boolean(fontFallbackByPath[photo.path]);
            const flagged = flaggedPaths.includes(photo.path);
            const sideLoss = cropWarningFor(photo);
            const cropWarn = isCoverTemplate && sideLoss > 0.25;
            const seq = photos.findIndex((p) => p.path === photo.path) + 1;
            const badges: React.ReactNode[] = [];
            if (missingExif) {
              badges.push(
                <span key="exif" className="flex h-5 w-5 items-center justify-center border border-warning-border bg-warning-soft text-warning" title="未检测到 EXIF 相机信息">
                  <AlertTriangle size={11} />
                </span>,
              );
            }
            if (cropWarn) {
              badges.push(
                <span key="cropwarn" className="flex h-5 w-5 items-center justify-center border border-warning-border bg-warning-soft text-warning" title={`槽位填充裁切较多（单边约裁掉 ${Math.round(sideLoss * 100)}%）`}>
                  <Crop size={11} />
                </span>,
              );
            }
            if (hasOverride || customComp) {
              badges.push(
                <span key="custom" className="flex h-5 w-5 items-center justify-center border border-line bg-surface-app/95 text-accent-text" title={hasOverride ? "有单张专属文字或相机名覆盖 / 自定义构图" : "已自定义取景构图"}>
                  {hasOverride ? <Brush size={11} /> : <Crop size={11} />}
                </span>,
              );
            }
            if (fontFallback) {
              badges.push(
                <span key="font" className="flex h-5 w-5 items-center justify-center border border-warning-border bg-warning-soft text-warning" title="预览文字使用了回退字体">
                  <span className="font-mono text-[10px]">Aa</span>
                </span>,
              );
            }

            return (
              <div
                key={photo.path}
                role="button"
                tabIndex={0}
                aria-selected={selected}
                onClick={(e) => selectPhotoClick(photo.path, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey })}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (!selected) selectPhotoClick(photo.path);
                  setCtxMenu({ x: e.clientX, y: e.clientY, path: photo.path });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") selectPhotoClick(photo.path);
                }}
                className={`group mb-2 border transition-colors ${
                  active
                    ? "border-accent bg-surface-panel"
                    : selected
                      ? "border-accent/50 bg-surface-panel/60"
                      : "border-line bg-surface-app hover:bg-surface-panel"
                }`}
                data-photo-path={photo.path}
              >
                <div className="relative aspect-[4/3] w-full overflow-hidden border-b border-line/70 bg-surface-panel">
                  {thumb ? (
                    <img src={thumb} alt={photo.fileName} loading="lazy" draggable={false} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center">
                      <Loader2 size={15} className="spin-slow text-content-faint" />
                    </div>
                  )}
                  <span className="absolute bottom-1.5 left-1.5 bg-surface-app/90 px-1.5 py-0.5 font-mono text-[10px] text-content-secondary">
                    {String(seq).padStart(2, "0")}
                  </span>
                  {badges.length > 0 ? (
                    <div className="absolute left-1.5 top-1.5 flex gap-1">{badges.slice(0, 2)}</div>
                  ) : null}
                  <div className="absolute right-1.5 top-1.5 flex gap-1">
                    <button
                      type="button"
                      aria-label={`收藏 ${photo.fileName}`}
                      title={flagged ? "取消星标收藏" : "星标收藏此照片"}
                      onClick={(e) => {
                        e.stopPropagation();
                        togglePhotoFlag(photo.path);
                      }}
                      className={`flex h-5 w-5 items-center justify-center border bg-surface-app/95 ${
                        flagged ? "border-accent text-accent-text" : "border-line text-content-secondary opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      }`}
                    >
                      <Star size={11} fill={flagged ? "currentColor" : "none"} />
                    </button>
                    <button
                      type="button"
                      aria-label={`关闭 ${photo.fileName}`}
                      title="关闭图片（不删除原文件）"
                      onClick={(e) => {
                        e.stopPropagation();
                        removePhoto(photo.path);
                      }}
                      className="flex h-5 w-5 items-center justify-center border border-line bg-surface-app/95 text-content-secondary opacity-0 transition-opacity hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      <X size={11} />
                    </button>
                  </div>
                </div>
                <div className="px-3 py-2.5">
                  <div className={`truncate text-ui-caption font-medium ${active ? "text-content-strong" : "text-content-secondary"}`} title={photo.fileName}>
                    {photo.fileName}
                  </div>
                  <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-content-faint">
                    <span>
                      {photo.width}×{photo.height}
                    </span>
                    <span className="uppercase">{photo.format}</span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {ctxMenu ? (
        <div
          className="fixed z-[120] w-56 border border-line-strong bg-surface-app py-1 text-ui-small text-content-primary"
          style={{ left: Math.min(ctxMenu.x, window.innerWidth - 232), top: Math.min(ctxMenu.y, window.innerHeight - 240) }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          role="menu"
          aria-label="照片批量操作菜单"
        >
          <button type="button" role="menuitem" className="block w-full px-3 py-2 text-left hover:bg-surface-panel" onClick={() => { applyCompositionBatch("all"); setCtxMenu(null); }}>
            将当前构图应用到全部照片
          </button>
          <button type="button" role="menuitem" className="block w-full px-3 py-2 text-left hover:bg-surface-panel" onClick={() => { applyCompositionBatch("selected"); setCtxMenu(null); }}>
            将当前构图应用到选中照片（{selectedPaths.length}）
          </button>
          <button type="button" role="menuitem" className="block w-full px-3 py-2 text-left hover:bg-surface-panel" onClick={() => { resetCompositionBatch("selected"); setCtxMenu(null); }}>
            重置选中照片构图
          </button>
          <button type="button" role="menuitem" className="block w-full px-3 py-2 text-left hover:bg-surface-panel" onClick={() => { resetCompositionBatch("all"); setCtxMenu(null); }}>
            重置全部照片构图
          </button>
          <div className="my-1 border-t border-line" />
          <button type="button" role="menuitem" className="block w-full px-3 py-2 text-left hover:bg-surface-panel" onClick={() => { togglePhotoFlag(ctxMenu.path); setCtxMenu(null); }}>
            切换星标收藏
          </button>
          <button type="button" role="menuitem" className="block w-full px-3 py-2 text-left hover:bg-surface-panel" onClick={() => { clearPhotoOverrides(ctxMenu.path); setCtxMenu(null); }}>
            清除该张文字/名称覆盖
          </button>
        </div>
      ) : null}

      <div className="flex items-center gap-2 border-t border-line p-3">
        <button type="button" className="btn-secondary min-h-[34px] flex-1 px-3 py-1.5 text-ui-caption" onClick={() => void addPhotos()} disabled={importing}>
          {importing ? <Loader2 size={12} className="spin-slow" /> : <ImagePlus size={12} />} 添加
        </button>
        <Tooltip content="添加文件夹">
          <button type="button" className="icon-btn min-h-[34px] min-w-[34px] border border-line" onClick={() => void addFolder()} disabled={importing} aria-label="添加文件夹">
            <FolderPlus size={14} />
          </button>
        </Tooltip>
      </div>

      <ConfirmDialog
        open={confirmAll}
        onOpenChange={(next) => {
          if (!closingAll) setConfirmAll(next);
        }}
        title="关闭全部照片？"
        confirmLabel="关闭全部"
        danger
        busy={closingAll}
        onConfirm={confirmCloseAll}
      >
        <p>关闭全部 {photos.length} 张照片？仅从当前列表移除，原文件不会删除、移动或修改。</p>
        {exportRunning ? (
          <p className="mt-2 border border-warning-border bg-warning-soft px-3 py-2 text-ui-caption text-warning">
            当前导出任务会继续完成，不受关闭照片影响。
          </p>
        ) : null}
      </ConfirmDialog>
    </aside>
  );
}
