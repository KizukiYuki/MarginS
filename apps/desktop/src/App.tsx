import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { AlertTriangle, Loader2, RefreshCw, UploadCloud } from "lucide-react";
import { useEffect, useRef } from "react";
import iconUrl from "./assets/icon.png";
import CanvasStage from "./components/CanvasStage";
import CoachMarks from "./components/CoachMarks";
import EmptyState from "./components/EmptyState";
import ExitConfirmDialog from "./components/ExitConfirmDialog";
import ExportPanel from "./components/ExportPanel";
import PersistenceBridge from "./components/PersistenceBridge";
import PhotoSidebar from "./components/PhotoSidebar";
import RightPanel from "./components/RightPanel";
import SettingsDialog from "./components/SettingsDialog";
import TemplateGallery from "./components/TemplateGallery";
import ToastStack from "./components/Toast";
import TopBar from "./components/TopBar";
import { applyAppearance, subscribeSystemAppearance } from "./lib/appearance";
import { isTauriRuntime } from "./lib/bridge";
import { initCloseGuard, requestClose } from "./lib/closeGuard";
import { pickFolder, pickPhotos } from "./lib/dialogs";
import { invertCropRatio } from "./lib/cropGeometry";
import { getEffectiveBindings, resolveShortcut, type ShortcutScope } from "./lib/shortcuts";
import { useAppStore } from "./store/useAppStore";
import type { ExportProgress } from "./types";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

function Splash() {
  return (
    <div className="checker-bg relative flex h-full w-full flex-col items-center justify-center overflow-hidden">
      <div className="relative flex flex-col items-center gap-6">
        <img src={iconUrl} alt="MarginS" className="h-16 w-16 border border-line" draggable={false} />
        <div className="text-center">
          <div className="serif-heading text-[40px] leading-[1.2] text-content-strong">MarginS</div>
          <div className="mt-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-content-muted">Quiet Photo Frames</div>
        </div>
        <div className="mt-2 flex items-center gap-2.5 border border-line bg-surface-app px-5 py-2.5 text-ui-small text-content-secondary">
          <Loader2 size={13} className="spin-slow text-accent-text" />
          正在准备系统字体与渲染引擎…
        </div>
        <div className="text-ui-caption text-content-faint">首次启动会扫描系统字体，通常只需要 1–2 秒</div>
      </div>
    </div>
  );
}

function FatalError({ message }: { message: string }) {
  return (
    <div className="checker-bg flex h-full w-full items-center justify-center p-8">
      <div className="w-full max-w-[520px] rounded-3xl border border-line bg-surface-panel/95 p-7 shadow-panel">
        <div className="flex items-center gap-2.5 text-ui-title font-semibold text-content-strong">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-danger-border bg-danger-soft text-danger">
            <AlertTriangle size={18} />
          </span>
          MarginS 启动失败
        </div>
        <p className="mt-3 text-ui-body leading-relaxed text-content-secondary">
          无法初始化渲染引擎或加载应用数据。请确认显卡驱动支持 DirectX 12（或系统已安装 WARP），然后重试。
        </p>
        <pre className="mt-3 max-h-[180px] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line/70 bg-surface-inset/70 px-3 py-2.5 font-mono text-ui-caption leading-relaxed text-danger">
          {message}
        </pre>
        <button
          type="button"
          className="btn-primary mt-5"
          onClick={() => {
            useAppStore.setState({ booting: true, bootError: null });
            void useAppStore.getState().boot();
          }}
        >
          <RefreshCw size={13} /> 重试
        </button>
      </div>
    </div>
  );
}

export default function App() {
  const booting = useAppStore((s) => s.booting);
  const bootError = useAppStore((s) => s.bootError);
  const hydrated = useAppStore((s) => s.hydrated);
  const photosCount = useAppStore((s) => s.photos.length);
  const dragActive = useAppStore((s) => s.dragActive);
  const themeMode = useAppStore((s) => s.themeMode);
  const uiScale = useAppStore((s) => s.uiScale);
  const uiFontScale = useAppStore((s) => s.uiFontScale);
  const reduceMotion = useAppStore((s) => s.reduceMotion);
  const bootedRef = useRef(false);

  // Boot once (StrictMode double-invokes effects in dev).
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    void useAppStore.getState().boot();
  }, []);

  // Apply appearance whenever persisted settings change (after hydration).
  useEffect(() => {
    if (!hydrated) return;
    applyAppearance({ themeMode, uiScale, uiFontScale, reduceMotion });
  }, [hydrated, themeMode, uiScale, uiFontScale, reduceMotion]);

  // Follow OS theme / reduced-motion changes live.
  useEffect(() => {
    return subscribeSystemAppearance(() => {
      const s = useAppStore.getState();
      if (!s.hydrated) return;
      applyAppearance({
        themeMode: s.themeMode,
        uiScale: s.uiScale,
        uiFontScale: s.uiFontScale,
        reduceMotion: s.reduceMotion,
      });
    });
  }, []);

  // Native close interception + confirmation.
  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void initCloseGuard().then((fn) => {
      if (disposed) fn();
      else cleanup = fn;
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  // Native export progress events.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listen<ExportProgress>("export-progress", (event) => {
      useAppStore.getState().setExportProgress(event.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Native drag & drop of files/folders from Explorer.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        const store = useAppStore.getState();
        if (payload.type === "enter" || payload.type === "over") {
          if (!store.dragActive) useAppStore.setState({ dragActive: true });
        } else if (payload.type === "leave") {
          if (store.dragActive) useAppStore.setState({ dragActive: false });
        } else if (payload.type === "drop") {
          useAppStore.setState({ dragActive: false });
          if (payload.paths.length > 0) void store.importPaths(payload.paths);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((err) => console.warn("drag-drop listener failed", err));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Global shortcuts via the shortcut registry. Text inputs keep native editing shortcuts.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const store = useAppStore.getState();
      if (!store.hydrated || store.exitConfirmOpen) return;
      if (store.recordingActionId != null) return;

      const editing = isEditableTarget(e.target);
      const anyModal = store.galleryOpen || store.exportOpen || store.settingsOpen || store.exitConfirmOpen;

      // Fixed Enter/Esc for crop drafts, unified here (CropOverlay does not duplicate them).
      if (store.cropDraft && !anyModal && !editing && !store.onboardingActive) {
        if (e.key === "Escape") {
          e.preventDefault();
          store.cancelCropDraft();
          return;
        }
        if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          store.commitCropDraft();
          return;
        }
      }

      const scopes: ShortcutScope[] = store.cropDraft && !anyModal ? ["global", "canvas", "crop"] : ["global"];
      if (!anyModal) scopes.push("canvas");
      const effective = getEffectiveBindings(store.shortcutOverrides);
      const def = resolveShortcut(e, effective, scopes, store.shortcutOverrides);
      if (!def) return;

      // Editing guard: only global actions (settings, import, close, export) may fire in text inputs.
      if (editing && def.scope !== "global") return;

      const modalAllowed = !anyModal || def.id === "settings.open" || def.id === "file.closePhoto";
      if (!modalAllowed) return;

      switch (def.id) {
        case "settings.open":
          e.preventDefault();
          store.toggleSettings();
          return;
        case "file.closePhoto":
          e.preventDefault();
          if (store.activePath && store.photos.length > 0) void store.closeActivePhoto();
          else requestClose();
          return;
        case "file.importPhotos":
          e.preventDefault();
          void pickPhotos().then((paths) => {
            if (paths.length) void useAppStore.getState().importPaths(paths);
          });
          return;
        case "file.importFolder":
          e.preventDefault();
          void pickFolder().then((folder) => {
            if (folder) void useAppStore.getState().importPaths([folder]);
          });
          return;
        case "export.open":
          e.preventDefault();
          if (store.photos.length > 0) store.openExportPanel();
          return;
        case "clipboard.pasteImage":
          e.preventDefault();
          void store.pasteFromClipboard();
          return;
        case "edit.undo":
          e.preventDefault();
          store.undo();
          return;
        case "edit.redo":
          e.preventDefault();
          store.redo();
          return;
        case "view.zoomIn":
          e.preventDefault();
          store.stepZoom(1.25);
          return;
        case "view.zoomOut":
          e.preventDefault();
          store.stepZoom(1 / 1.25);
          return;
        case "view.fit":
          e.preventDefault();
          store.setFitView();
          return;
        case "view.actualSize":
          e.preventDefault();
          store.setActualSize();
          return;
        case "photo.remove":
          e.preventDefault();
          if (store.activePath) store.removePhoto(store.activePath);
          return;
        case "crop.toggle":
          e.preventDefault();
          if (store.cropDraft) store.commitCropDraft();
          else if (store.activePath && !anyModal) store.enterCrop();
          return;
        case "crop.swapRatio": {
          if (!store.cropDraft || anyModal) return;
          e.preventDefault();
          const photo = store.photos.find((p) => p.path === store.cropDraft!.path);
          const sw = photo?.width ?? 1;
          const sh = photo?.height ?? 1;
          const patch = invertCropRatio(store.cropDraft.draft, sw, sh, sw / sh);
          store.updateCropDraft({ ...store.cropDraft.draft, ...patch });
          return;
        }
        default:
          return;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (booting && !hydrated) {
    return <Splash />;
  }
  if (bootError) {
    return <FatalError message={bootError} />;
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-surface-app text-content-primary">
      <TopBar />
      {hydrated && photosCount === 0 ? (
        <EmptyState />
      ) : (
        <main className="flex min-h-0 flex-1">
          {photosCount > 0 ? <PhotoSidebar /> : null}
          <CanvasStage />
          <RightPanel />
        </main>
      )}

      <TemplateGallery />
      <ExportPanel />
      <SettingsDialog />
      <ExitConfirmDialog />
      <ToastStack />
      <CoachMarks />
      <PersistenceBridge />

      {dragActive ? (
        <div className="pointer-events-none fixed inset-0 z-[140] flex items-center justify-center bg-black/35">
          <div className="flex flex-col items-center gap-4 border-2 border-dashed border-accent bg-surface-app px-16 py-12">
            <div className="flex h-12 w-12 items-center justify-center border border-line text-accent-text">
              <UploadCloud size={28} />
            </div>
            <div className="text-ui-title font-semibold text-content-strong">松开鼠标添加照片</div>
            <div className="text-ui-small text-content-muted">支持 JPG / PNG / WebP / TIFF / HEIC 文件或文件夹，会自动跳过不支持的文件</div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
