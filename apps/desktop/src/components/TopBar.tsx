import {
  ClipboardCopy,
  ClipboardPaste,
  Download,
  FolderPlus,
  ImagePlus,
  Loader2,
  Moon,
  Redo2,
  Settings,
  Sun,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { resolveTheme } from "../lib/appearance";
import { pickFolder, pickPhotos } from "../lib/dialogs";
import { useShortcutLabel } from "../lib/useShortcutLabel";
import { useAppStore } from "../store/useAppStore";
import { Tooltip } from "./ui";

function useSystemPrefersDark(): boolean {
  const [dark, setDark] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  });
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setDark(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return dark;
}

export default function TopBar() {
  const photosCount = useAppStore((s) => s.photos.length);
  const past = useAppStore((s) => s.past);
  const future = useAppStore((s) => s.future);
  const undoLabel = useAppStore((s) => s.past[s.past.length - 1]?.label);
  const redoLabel = useAppStore((s) => s.future[0]?.label);
  const lastHistoryNotice = useAppStore((s) => s.lastHistoryNotice);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const importPaths = useAppStore((s) => s.importPaths);
  const importing = useAppStore((s) => s.importing);
  const openExportPanel = useAppStore((s) => s.openExportPanel);
  const exportRunning = useAppStore((s) => s.exportRunning);
  const exportProgress = useAppStore((s) => s.exportProgress);
  const closeActivePhoto = useAppStore((s) => s.closeActivePhoto);
  const openSettings = useAppStore((s) => s.openSettings);
  const themeMode = useAppStore((s) => s.themeMode);
  const setThemeMode = useAppStore((s) => s.setThemeMode);
  const copyActiveToClipboard = useAppStore((s) => s.copyActiveToClipboard);
  const pasteFromClipboard = useAppStore((s) => s.pasteFromClipboard);
  const clipboardBusy = useAppStore((s) => s.clipboardBusy);
  const activePath = useAppStore((s) => s.activePath);
  const systemDark = useSystemPrefersDark();
  const resolvedTheme = resolveTheme(themeMode, systemDark);
  const settingsShortcut = useShortcutLabel("settings.open");
  const exportShortcut = useShortcutLabel("export.open");
  const importShortcut = useShortcutLabel("file.importPhotos");
  const folderShortcut = useShortcutLabel("file.importFolder");
  const pasteShortcut = useShortcutLabel("clipboard.pasteImage");
  const closeShortcut = useShortcutLabel("file.closePhoto");
  const undoShortcut = useShortcutLabel("edit.undo");
  const redoShortcut = useShortcutLabel("edit.redo");

  const addPhotos = async () => {
    const paths = await pickPhotos();
    if (paths.length) await importPaths(paths);
  };

  const addFolder = async () => {
    const folder = await pickFolder();
    if (folder) await importPaths([folder]);
  };

  const toggleTheme = () => {
    setThemeMode(resolvedTheme === "dark" ? "light" : "dark");
  };

  const canUndo = past.length > 0;
  const canRedo = future.length > 0;

  return (
    <header className="relative z-30 flex min-h-[68px] shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line bg-surface-app px-6 py-3">
      <div className="flex min-w-0 items-center gap-6">
        <div className="flex items-baseline gap-3">
          <span className="serif-heading text-[24px] tracking-[-0.02em] text-content-strong">MarginS</span>
          <span className="hidden text-[10px] font-semibold uppercase tracking-[0.16em] text-content-faint xl:inline">
            Quiet Frames
          </span>
        </div>

        <div className="hidden h-5 w-px bg-line md:block" />

        <div className="flex items-center gap-2">
          <Tooltip content={`添加照片（${importShortcut}），支持 JPG / PNG / WebP / TIFF`}>
            <button type="button" data-tour="import-entry" className="btn-secondary min-h-[36px] px-3.5 py-1.5" onClick={() => void addPhotos()} disabled={importing}>
              {importing ? <Loader2 size={14} className="spin-slow" /> : <ImagePlus size={14} />}
              <span className="hidden sm:inline">{importing ? "正在读取…" : "导入照片"}</span>
            </button>
          </Tooltip>
          <Tooltip content={`添加文件夹（${folderShortcut}）`}>
            <button type="button" className="icon-btn" onClick={() => void addFolder()} disabled={importing} aria-label="添加文件夹">
              <FolderPlus size={16} />
            </button>
          </Tooltip>
          <Tooltip content={`从剪贴板粘贴图片（${pasteShortcut}），截图或复制的图片会临时落盘加入会话`}>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void pasteFromClipboard()}
              disabled={clipboardBusy}
              aria-label="从剪贴板粘贴图片"
            >
              {clipboardBusy ? <Loader2 size={15} className="spin-slow" /> : <ClipboardPaste size={16} />}
            </button>
          </Tooltip>
          {photosCount > 0 ? (
            <>
              <Tooltip content="复制成品到剪贴板（长边 ≤ 2560，可直接粘贴到微信）">
                <button
                  type="button"
                  className="btn-ghost min-h-[36px] px-3 py-1.5"
                  onClick={() => void copyActiveToClipboard()}
                  disabled={!activePath || clipboardBusy}
                >
                  <ClipboardCopy size={15} />
                  <span className="hidden xl:inline">复制成品</span>
                </button>
              </Tooltip>
              <Tooltip content={`关闭当前图片（${closeShortcut}，不修改原文件）`}>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => void closeActivePhoto()}
                  aria-label="关闭当前图片"
                >
                  <X size={16} />
                </button>
              </Tooltip>
            </>
          ) : null}
        </div>

        {photosCount > 0 ? (
          <span className="hidden border border-line px-2.5 py-0.5 text-ui-micro font-medium text-content-muted 2xl:inline-flex">
            {photosCount} 张在会话中
          </span>
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        {lastHistoryNotice ? (
          <span className="mr-2 hidden max-w-[220px] truncate text-ui-caption text-content-muted 2xl:inline">{lastHistoryNotice}</span>
        ) : null}
        <div className="flex items-center border border-line bg-surface-app">
          <Tooltip content={undoLabel ? `撤销：${undoLabel}（${undoShortcut}）` : "没有可撤销的操作"}>
            <button type="button" className="icon-btn border-0 border-r border-line" onClick={undo} disabled={!canUndo} aria-label="撤销">
              <Undo2 size={15} />
            </button>
          </Tooltip>
          <Tooltip content={redoLabel ? `重做：${redoLabel}（${redoShortcut}）` : "没有可重做的操作"}>
            <button type="button" className="icon-btn border-0" onClick={redo} disabled={!canRedo} aria-label="重做">
              <Redo2 size={15} />
            </button>
          </Tooltip>
        </div>

        <Tooltip content={resolvedTheme === "dark" ? "切换到暖白主题" : "切换到深色主题"}>
          <button
            type="button"
            className="icon-btn"
            onClick={toggleTheme}
            aria-label={resolvedTheme === "dark" ? "切换到暖白主题" : "切换到深色主题"}
          >
            {resolvedTheme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </Tooltip>
        <Tooltip content={`设置（${settingsShortcut}）`}>
          <button type="button" className="icon-btn" onClick={openSettings} aria-label="设置">
            <Settings size={16} />
          </button>
        </Tooltip>

        <div className="ml-2">
          <Tooltip content={photosCount === 0 ? "先添加照片，再导出" : `导出设置与批量输出（${exportShortcut}）`}>
            <button
              type="button"
              data-tour="export-button"
              className="btn-primary min-w-[124px] px-6 py-2"
              disabled={photosCount === 0}
              onClick={openExportPanel}
            >
              {exportRunning ? (
                <>
                  <Loader2 size={14} className="spin-slow" />
                  <span>
                    导出中 {exportProgress?.current ?? 0}/{exportProgress?.total || photosCount}
                  </span>
                </>
              ) : (
                <>
                  <Download size={14} />
                  <span>导出作品</span>
                </>
              )}
            </button>
          </Tooltip>
        </div>
      </div>
    </header>
  );
}
