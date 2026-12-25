import { AlertTriangle, Crop, FolderPlus, ImagePlus, Loader2, SlidersHorizontal, X } from "lucide-react";
import { useState } from "react";
import { pickFolder, pickPhotos } from "../lib/dialogs";
import { filterPhotosForScope, useAppStore } from "../store/useAppStore";
import { isDefaultCropComposition } from "../lib/cropGeometry";
import type { PhotoFilter } from "../types";
import ConfirmDialog from "./ConfirmDialog";
import { Tooltip } from "./ui";

const FILTER_OPTIONS: { value: PhotoFilter; label: string }[] = [
  { value: "all", label: "全部照片" },
  { value: "landscape", label: "仅横图" },
  { value: "portrait", label: "仅竖图" },
  { value: "noExif", label: "缺少 EXIF" },
  { value: "custom", label: "已调整构图" },
];

export default function PhotoSidebar() {
  const photos = useAppStore((s) => s.photos);
  const activePath = useAppStore((s) => s.activePath);
  const thumbUrls = useAppStore((s) => s.thumbUrls);
  const compositions = useAppStore((s) => s.compositions);
  const photoFilter = useAppStore((s) => s.photoFilter);
  const setPhotoFilter = useAppStore((s) => s.setPhotoFilter);
  const exportRunning = useAppStore((s) => s.exportRunning);
  const setActivePhoto = useAppStore((s) => s.setActivePhoto);
  const removePhoto = useAppStore((s) => s.removePhoto);
  const closeActivePhoto = useAppStore((s) => s.closeActivePhoto);
  const closeAllPhotos = useAppStore((s) => s.closeAllPhotos);
  const importPaths = useAppStore((s) => s.importPaths);
  const importing = useAppStore((s) => s.importing);
  const [confirmAll, setConfirmAll] = useState(false);
  const [closingAll, setClosingAll] = useState(false);

  const filtered = filterPhotosForScope(photos, photoFilter, compositions);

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
      <div className="border-b border-line px-4 pb-4 pt-5">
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
      </div>

      <div className="panel-scroll px-3 py-3">
        {filtered.length === 0 ? (
          <div className="px-2 py-8 text-center text-ui-caption leading-relaxed text-content-faint">
            当前筛选条件下没有照片
          </div>
        ) : (
          filtered.map((photo) => {
            const active = photo.path === activePath;
            const thumb = thumbUrls[photo.path];
            const missingExif = !photo.metadata.hasExif;
            const comp = compositions[photo.path];
            const customComp = !isDefaultCropComposition(comp);
            const seq = photos.findIndex((p) => p.path === photo.path) + 1;
            return (
              <div
                key={photo.path}
                role="button"
                tabIndex={0}
                onClick={() => setActivePhoto(photo.path)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") setActivePhoto(photo.path);
                }}
                className={`group mb-2 border transition-colors ${
                  active ? "border-accent bg-surface-panel" : "border-line bg-surface-app hover:bg-surface-panel"
                }`}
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
                  <div className="absolute left-1.5 top-1.5 flex gap-1">
                    {missingExif ? (
                      <span
                        className="flex h-5 w-5 items-center justify-center border border-warning-border bg-warning-soft text-warning"
                        title="未检测到 EXIF 相机信息"
                      >
                        <AlertTriangle size={11} />
                      </span>
                    ) : null}
                    {customComp ? (
                      <span
                        className="flex h-5 w-5 items-center justify-center border border-line bg-surface-app/95 text-accent-text"
                        title="已自定义取景构图"
                      >
                        <Crop size={11} />
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    aria-label={`关闭 ${photo.fileName}`}
                    title="关闭图片（不删除原文件）"
                    onClick={(e) => {
                      e.stopPropagation();
                      removePhoto(photo.path);
                    }}
                    className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center border border-line bg-surface-app/95 text-content-secondary opacity-0 transition-opacity hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <X size={11} />
                  </button>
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
