import { AlertTriangle, FolderPlus, ImagePlus, Loader2, X } from "lucide-react";
import { useState } from "react";
import { pickFolder, pickPhotos } from "../lib/dialogs";
import { useAppStore } from "../store/useAppStore";
import ConfirmDialog from "./ConfirmDialog";
import { Tooltip } from "./ui";

export default function PhotoSidebar() {
  const photos = useAppStore((s) => s.photos);
  const activePath = useAppStore((s) => s.activePath);
  const thumbUrls = useAppStore((s) => s.thumbUrls);
  const exportRunning = useAppStore((s) => s.exportRunning);
  const setActivePhoto = useAppStore((s) => s.setActivePhoto);
  const removePhoto = useAppStore((s) => s.removePhoto);
  const closeActivePhoto = useAppStore((s) => s.closeActivePhoto);
  const closeAllPhotos = useAppStore((s) => s.closeAllPhotos);
  const importPaths = useAppStore((s) => s.importPaths);
  const importing = useAppStore((s) => s.importing);
  const [confirmAll, setConfirmAll] = useState(false);
  const [closingAll, setClosingAll] = useState(false);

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
    <aside className="flex w-[172px] shrink-0 flex-col border-r border-line/70 bg-surface-app/70">
      <div className="flex items-center justify-between gap-1 px-3 pb-2 pt-3">
        <div className="flex items-center gap-1.5">
          <span className="section-label">照片</span>
          <span className="rounded-full bg-surface-control px-1.5 py-0.5 text-ui-micro font-medium text-content-secondary">{photos.length}</span>
        </div>
        <Tooltip content="关闭全部照片（仅从列表移除，原文件不动）">
          <button
            type="button"
            className="inline-flex min-h-[24px] items-center gap-1 rounded-md px-1.5 text-ui-micro text-content-muted transition-colors hover:bg-surface-hover hover:text-content-primary"
            onClick={requestCloseAll}
            aria-label="全部关闭"
          >
            <X size={11} /> 全部关闭
          </button>
        </Tooltip>
      </div>
      <div className="panel-scroll space-y-1.5 px-2 pb-2">
        {photos.map((photo, index) => {
          const active = photo.path === activePath;
          const thumb = thumbUrls[photo.path];
          const missingExif = !photo.metadata.hasExif;
          return (
            <div
              key={photo.path}
              role="button"
              tabIndex={0}
              onClick={() => setActivePhoto(photo.path)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") setActivePhoto(photo.path);
              }}
              className={`group relative overflow-hidden rounded-xl border transition-all duration-150 ${
                active
                  ? "border-accent/80 bg-surface-raised ring-1 ring-accent/30"
                  : "border-transparent bg-surface-panel/60 hover:border-line hover:bg-surface-raised/80"
              }`}
            >
              <div className="relative aspect-[4/3] w-full overflow-hidden bg-surface-inset">
                {thumb ? (
                  <img src={thumb} alt={photo.fileName} draggable={false} className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full w-full items-center justify-center">
                    <Loader2 size={16} className="spin-slow text-content-faint" />
                  </div>
                )}
                <div className="absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-black/70 to-transparent" />
                <span className="absolute bottom-1 left-1.5 font-mono text-ui-micro text-white/80">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="absolute bottom-1 right-1.5 text-ui-micro font-medium uppercase tracking-wide text-white/70">
                  {photo.format}
                </span>
                {missingExif ? (
                  <span
                    className="absolute left-1.5 top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-warning-solid text-on-warning"
                    title="未检测到 EXIF 相机信息"
                  >
                    <AlertTriangle size={10} />
                  </span>
                ) : null}
                <button
                  type="button"
                  aria-label={`关闭 ${photo.fileName}`}
                  title="关闭图片（从列表移除，原文件不动）"
                  onClick={(e) => {
                    e.stopPropagation();
                    removePhoto(photo.path);
                  }}
                  className="absolute right-1 top-1.5 flex h-5 w-5 items-center justify-center rounded-md bg-black/55 text-white/80 opacity-0 backdrop-blur transition-opacity hover:bg-danger hover:text-white group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <X size={11} />
                </button>
              </div>
              <div className="px-2 py-1.5">
                <div className={`truncate text-ui-caption ${active ? "text-content-primary" : "text-content-secondary"}`} title={photo.fileName}>
                  {photo.fileName}
                </div>
                <div className="mt-0.5 truncate font-mono text-ui-micro text-content-faint">
                  {photo.width}×{photo.height}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex items-center gap-1.5 border-t border-line/60 p-2">
        <button type="button" className="btn-secondary min-h-[28px] flex-1 px-2 text-ui-caption" onClick={addPhotos} disabled={importing}>
          {importing ? <Loader2 size={12} className="spin-slow" /> : <ImagePlus size={12} />} 添加
        </button>
        <Tooltip content="添加文件夹">
          <button type="button" className="icon-btn min-h-7 min-w-7" onClick={addFolder} disabled={importing} aria-label="添加文件夹">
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
        <p>
          关闭全部 {photos.length} 张照片？仅从当前列表移除，原文件不会删除、移动或修改。
        </p>
        {exportRunning ? (
          <p className="mt-2 rounded-lg border border-warning-border bg-warning-soft px-2.5 py-2 text-ui-caption text-warning">
            当前导出任务会继续完成，不受关闭照片影响。
          </p>
        ) : null}
      </ConfirmDialog>
    </aside>
  );
}
