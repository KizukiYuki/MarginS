import { Download, FolderPlus, ImagePlus, Loader2, Moon, Redo2, Settings, Sun, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import iconUrl from "../assets/icon.png";
import { resolveTheme } from "../lib/appearance";
import { pickFolder, pickPhotos } from "../lib/dialogs";
import { useAppStore } from "../store/useAppStore";
import { Tooltip } from "./ui";

function useSystemPrefersDark(): boolean {
  const [dark, setDark] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) return true;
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
  const canUndo = useAppStore((s) => s.past.length > 0);
  const canRedo = useAppStore((s) => s.future.length > 0);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const importPaths = useAppStore((s) => s.importPaths);
  const importing = useAppStore((s) => s.importing);
  const openExportPanel = useAppStore((s) => s.openExportPanel);
  const exportRunning = useAppStore((s) => s.exportRunning);
  const exportProgress = useAppStore((s) => s.exportProgress);
  const exportOpen = useAppStore((s) => s.exportOpen);
  const closeActivePhoto = useAppStore((s) => s.closeActivePhoto);
  const openSettings = useAppStore((s) => s.openSettings);
  const themeMode = useAppStore((s) => s.themeMode);
  const setThemeMode = useAppStore((s) => s.setThemeMode);
  const systemDark = useSystemPrefersDark();
  const resolvedTheme = resolveTheme(themeMode, systemDark);

  const addPhotos = async () => {
    const paths = await pickPhotos();
    if (paths.length) await importPaths(paths);
  };

  const addFolder = async () => {
    const folder = await pickFolder();
    if (folder) await importPaths([folder]);
  };

  const toggleTheme = () => {
    // In "system" mode this explicitly switches to the opposite fixed mode.
    setThemeMode(resolvedTheme === "dark" ? "light" : "dark");
  };

  return (
    <header className="relative z-30 flex min-h-[56px] shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line/80 bg-surface-app/95 px-4 py-1.5">
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex items-center gap-2.5">
          <img src={iconUrl} alt="MarginS" className="h-8 w-8 rounded-[9px] shadow-float" draggable={false} />
          <div className="leading-tight">
            <div className="text-ui-title font-semibold tracking-[-0.01em] text-content-strong">MarginS</div>
            <div className="text-ui-micro font-medium uppercase tracking-[0.2em] text-content-faint">Photo Frames</div>
          </div>
        </div>
        <div className="mx-1 hidden h-5 w-px bg-line sm:block" />
        <div className="flex items-center gap-1">
          <Tooltip content="添加照片（Ctrl+O）">
            <button type="button" className="btn-secondary min-h-[32px] px-2.5 text-ui-small" onClick={addPhotos} disabled={importing}>
              {importing ? <Loader2 size={14} className="spin-slow" /> : <ImagePlus size={14} />}
              <span className="hidden sm:inline">{importing ? "正在读取…" : "添加照片"}</span>
            </button>
          </Tooltip>
          <Tooltip content="添加文件夹（Ctrl+Shift+O）">
            <button type="button" className="icon-btn" onClick={addFolder} disabled={importing} aria-label="添加文件夹">
              <FolderPlus size={16} />
            </button>
          </Tooltip>
          {photosCount > 0 ? (
            <Tooltip content="关闭当前图片（Ctrl+W，不删除原文件）">
              <button
                type="button"
                className="btn-ghost min-h-[32px] px-2.5 text-ui-small"
                onClick={() => void closeActivePhoto()}
                aria-label="关闭图片"
              >
                <X size={14} />
                <span className="hidden lg:inline">关闭图片</span>
              </button>
            </Tooltip>
          ) : null}
        </div>
        {photosCount > 0 ? <span className="chip-muted ml-1 hidden md:inline-flex">照片 {photosCount} 张</span> : null}
      </div>

      <div className="flex items-center gap-1.5">
        <div className="mr-1 flex items-center gap-0.5 rounded-lg border border-line/70 bg-surface-panel/70 p-0.5">
          <Tooltip content="撤销（Ctrl+Z）">
            <button type="button" className="icon-btn min-h-7 min-w-7" onClick={undo} disabled={!canUndo} aria-label="撤销">
              <Undo2 size={15} />
            </button>
          </Tooltip>
          <Tooltip content="重做（Ctrl+Y）">
            <button type="button" className="icon-btn min-h-7 min-w-7" onClick={redo} disabled={!canRedo} aria-label="重做">
              <Redo2 size={15} />
            </button>
          </Tooltip>
        </div>

        <Tooltip content={resolvedTheme === "dark" ? "切换到浅色主题" : "切换到深色主题"}>
          <button
            type="button"
            className="icon-btn"
            onClick={toggleTheme}
            aria-label={resolvedTheme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
          >
            {resolvedTheme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </Tooltip>
        <Tooltip content="设置（Ctrl+,）">
          <button type="button" className="icon-btn" onClick={openSettings} aria-label="设置">
            <Settings size={16} />
          </button>
        </Tooltip>

        <Tooltip content={photosCount === 0 ? "先添加照片，再导出" : "导出当前边框与照片（Ctrl+E）"}>
          <button
            type="button"
            className="btn-primary min-h-[36px] min-w-[112px] px-4 text-ui-body"
            disabled={photosCount === 0}
            onClick={openExportPanel}
            aria-expanded={exportOpen}
          >
            {exportRunning ? (
              <>
                <Loader2 size={15} className="spin-slow" />
                <span>
                  导出中 {exportProgress?.current ?? 0}/{photosCount}
                </span>
              </>
            ) : (
              <>
                <Download size={15} />
                <span>{photosCount > 1 ? `导出 ${photosCount} 张` : "导出"}</span>
              </>
            )}
          </button>
        </Tooltip>
      </div>
    </header>
  );
}
