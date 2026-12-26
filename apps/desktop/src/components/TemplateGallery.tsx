import { Check, Download, FolderOpen, ImagePlus, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { bridge, describeError } from "../lib/bridge";
import { pickSaveTemplatePath, pickTemplateFiles } from "../lib/dialogs";
import { animateGalleryClose, animateGalleryOpen } from "../lib/galleryMotion";
import { shouldReduceMotion, supportsWaapi } from "../lib/modalMotion";
import { useAppStore } from "../store/useAppStore";
import type { TemplateEntry } from "../types";
import { Modal } from "./ui";

export default function TemplateGallery() {
  const open = useAppStore((s) => s.galleryOpen);
  const origin = useAppStore((s) => s.galleryOrigin);
  const setGalleryOpen = useAppStore((s) => s.setGalleryOpen);
  const clearGalleryOrigin = useAppStore((s) => s.clearGalleryOrigin);
  const templates = useAppStore((s) => s.templates);
  const previews = useAppStore((s) => s.templatePreviewUrls);
  const currentId = useAppStore((s) => s.templateId);
  const switchTemplate = useAppStore((s) => s.switchTemplate);
  const importTemplates = useAppStore((s) => s.importTemplates);
  const renameUserTemplate = useAppStore((s) => s.renameUserTemplate);
  const deleteUserTemplate = useAppStore((s) => s.deleteUserTemplate);
  const exportTemplate = useAppStore((s) => s.exportTemplate);
  const templatesDir = useAppStore((s) => s.appInfo?.templatesDir ?? "");
  const pushToast = useAppStore((s) => s.pushToast);

  const [mounted, setMounted] = useState(false);
  const closingRef = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const openAnimRef = useRef<Animation | null>(null);
  const [renameTarget, setRenameTarget] = useState<TemplateEntry | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TemplateEntry | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
    }
  }, [open]);

  const flipActive = Boolean(origin) && !shouldReduceMotion() && supportsWaapi();

  // FLIP open: grow the panel out from the trigger button/card rect.
  useEffect(() => {
    if (!mounted || !open) return;
    const panel = panelRef.current;
    if (!panel || !origin || !flipActive) return;
    const anim = animateGalleryOpen(panel, origin);
    openAnimRef.current = anim;
    if (anim) {
      void anim.finished
        .catch(() => undefined)
        .finally(() => {
          if (openAnimRef.current === anim) openAnimRef.current = null;
        });
    }
    // Only react to a fresh open / origin change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, open]);

  const requestClose = async (chooseId?: string) => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (chooseId) switchTemplate(chooseId);
    // Cancel a still-running open FLIP so the close measurement is stable.
    const running = openAnimRef.current;
    openAnimRef.current = null;
    if (running) {
      try {
        running.cancel();
      } catch {
        /* ignore */
      }
    }
    const originRect = useAppStore.getState().galleryOrigin;
    const panel = panelRef.current;
    window.setTimeout(() => {
      closingRef.current = false;
    }, 240);

    if (originRect && panel && !shouldReduceMotion() && supportsWaapi()) {
      // Play the collapse first, keeping the panel static until unmount so the
      // default modal exit transform does not run a second animation.
      await animateGalleryClose(panel, originRect);
      setMounted(false);
      setGalleryOpen(false);
      window.setTimeout(() => {
        if (useAppStore.getState().galleryOrigin === originRect) clearGalleryOrigin();
      }, 0);
      return;
    }
    setMounted(false);
    setGalleryOpen(false);
    clearGalleryOrigin();
  };

  const builtins = templates.filter((t) => t.builtin);
  const users = templates.filter((t) => !t.builtin);

  const choose = (entry: TemplateEntry) => {
    void requestClose(entry.template.id);
  };

  const handleImport = async () => {
    const paths = await pickTemplateFiles();
    if (paths.length === 0) return;
    setImporting(true);
    await importTemplates(paths);
    setImporting(false);
  };

  const handleExport = async (entry: TemplateEntry) => {
    const dest = await pickSaveTemplatePath(entry.template.name || "template");
    if (!dest) return;
    void requestClose();
    await exportTemplate(entry.template.id, dest);
  };

  const openRename = (entry: TemplateEntry) => {
    setRenameValue(entry.template.name);
    setRenameTarget(entry);
  };

  const confirmRename = async () => {
    if (!renameTarget) return;
    setRenaming(true);
    const ok = await renameUserTemplate(renameTarget.template.id, renameValue);
    setRenaming(false);
    if (ok) setRenameTarget(null);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    const ok = await deleteUserTemplate(deleteTarget.template.id);
    setDeleting(false);
    if (ok) setDeleteTarget(null);
  };

  const openFolder = async () => {
    if (!templatesDir) return;
    try {
      await bridge.openFolder(templatesDir);
    } catch (err) {
      pushToast({ tone: "error", title: "无法打开模板文件夹", message: describeError(err) });
    }
  };

  const renderCard = (entry: TemplateEntry) => {
    const selected = entry.template.id === currentId;
    const preview = previews[entry.template.id];
    return (
      <div
        key={entry.template.id}
        role="button"
        tabIndex={0}
        onClick={() => choose(entry)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            choose(entry);
          }
        }}
        className={`group relative flex flex-col overflow-hidden rounded-2xl border text-left outline-none transition-all duration-150 active:scale-[0.985] ${
          selected
            ? "border-accent/80 bg-surface-raised ring-1 ring-accent/30"
            : "border-line/80 bg-surface-panel/80 hover:-translate-y-0.5 hover:border-line-strong hover:bg-surface-raised"
        }`}
      >
        <div className="relative aspect-[16/10] w-full overflow-hidden bg-surface-inset">
          {preview ? (
            <img src={preview} alt={entry.template.name} draggable={false} className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]" />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-surface-control to-surface-app text-content-faint">
              <ImagePlus size={24} />
            </div>
          )}
          <div className="absolute left-2 top-2 flex gap-1">
            {entry.builtin ? <span className="chip bg-black/55 text-white/85 backdrop-blur">内置 · 只读</span> : <span className="chip bg-accent/90 text-on-accent">我的模板</span>}
          </div>
          {selected ? (
            <span className="absolute right-2 top-2 chip items-center gap-1 bg-accent text-on-accent">
              <Check size={10} strokeWidth={3} /> 当前使用
            </span>
          ) : null}
        </div>
        <div className="flex flex-1 flex-col px-3 pb-3 pt-2.5">
          <div className="truncate text-ui-body font-semibold text-content-strong">{entry.template.name}</div>
          <div className="mt-0.5 line-clamp-2 min-h-[2.6em] text-ui-caption leading-relaxed text-content-muted">
            {entry.template.description ?? "自定义边框模板"}
          </div>
          <div className="mt-2.5 flex items-center gap-1 border-t border-line/50 pt-2">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-ui-micro text-content-muted transition-colors hover:bg-surface-hover hover:text-content-primary"
              onClick={(e) => {
                e.stopPropagation();
                void handleExport(entry);
              }}
              title="导出为 .msframe 分享给别人"
            >
              <Download size={11} /> 导出
            </button>
            {!entry.builtin ? (
              <>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-ui-micro text-content-muted transition-colors hover:bg-surface-hover hover:text-content-primary"
                  onClick={(e) => {
                    e.stopPropagation();
                    openRename(entry);
                  }}
                >
                  <Pencil size={11} /> 重命名
                </button>
                <button
                  type="button"
                  className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-ui-micro text-content-faint transition-colors hover:bg-danger-soft hover:text-danger"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDeleteTarget(entry);
                  }}
                >
                  <Trash2 size={11} /> 删除
                </button>
              </>
            ) : (
              <span className="ml-auto pr-1 text-ui-micro text-content-faint">参数可调，另存为我的模板</span>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      <Modal
        open={mounted}
        onOpenChange={(next) => {
          if (!next) void requestClose();
        }}
        title="边框模板图库"
        description="内置模板只读；调参后可另存为我的模板，也可以把 .msframe 模板分享给别人。"
        widthClass="w-[860px]"
        contentRef={panelRef}
        panelStatic={flipActive}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button type="button" className="btn-secondary" onClick={() => void handleImport()} disabled={importing}>
                <Upload size={13} /> {importing ? "正在导入…" : "导入 .msframe"}
              </button>
              <button type="button" className="btn-ghost" onClick={() => void openFolder()} disabled={!templatesDir}>
                <FolderOpen size={13} /> 我的模板文件夹
              </button>
            </div>
            <span className="pr-1 text-ui-caption text-content-faint">
              共 {templates.length} 个模板 · 导入的模板自动校验安全性
            </span>
          </div>
        }
      >
        <div className="space-y-6">
          <div>
            <div className="mb-2.5 flex items-center gap-2">
              <span className="section-label">内置边框</span>
              <div className="h-px flex-1 bg-line/60" />
              <span className="text-ui-micro text-content-faint">模糊包围 · 相纸留白 · 卡纸装裱 · 胶片细线 · 宽银幕</span>
            </div>
            <div className="grid grid-cols-3 gap-3">{builtins.map(renderCard)}</div>
          </div>
          <div>
            <div className="mb-2.5 flex items-center gap-2">
              <span className="section-label">我的模板</span>
              <div className="h-px flex-1 bg-line/60" />
              <span className="text-ui-micro text-content-faint">{users.length > 0 ? `${users.length} 个自定义模板` : "还没有自定义模板"}</span>
            </div>
            {users.length > 0 ? (
              <div className="grid grid-cols-3 gap-3">{users.map(renderCard)}</div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line bg-surface-app/40 px-5 py-7 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-surface-raised text-content-muted">
                  <Plus size={18} />
                </div>
                <div className="text-ui-body font-medium text-content-secondary">把调好的边框保存成自己的模板</div>
                <div className="max-w-[420px] text-ui-caption leading-relaxed text-content-faint">
                  在“边框”页签调好留白、模糊强度或文字大小后，点击“另存为我的模板”。也可以导入别人分享的 .msframe 文件。
                </div>
              </div>
            )}
          </div>
        </div>
      </Modal>

      <Modal
        open={renameTarget !== null}
        onOpenChange={(o) => {
          if (!o) setRenameTarget(null);
        }}
        title="重命名模板"
        widthClass="w-[400px]"
        footer={
          <>
            <button type="button" className="btn-ghost" onClick={() => setRenameTarget(null)} disabled={renaming}>
              取消
            </button>
            <button type="button" className="btn-primary" onClick={() => void confirmRename()} disabled={renaming || !renameValue.trim()}>
              {renaming ? "正在保存…" : "保存名称"}
            </button>
          </>
        }
      >
        <label className="field-label" htmlFor="rename-template-input">
          模板名称
        </label>
        <input
          id="rename-template-input"
          className="field"
          value={renameValue}
          maxLength={60}
          autoFocus
          onChange={(e) => setRenameValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void confirmRename();
          }}
        />
        <p className="mt-2 text-ui-caption leading-relaxed text-content-faint">只改显示名称，不影响模板 id 与已保存的参数默认值。</p>
      </Modal>

      <Modal
        open={deleteTarget !== null}
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(null);
        }}
        title="删除我的模板"
        widthClass="w-[400px]"
        footer={
          <>
            <button type="button" className="btn-ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              取消
            </button>
            <button type="button" className="btn-danger" onClick={() => void confirmDelete()} disabled={deleting}>
              {deleting ? "正在删除…" : "删除模板"}
            </button>
          </>
        }
      >
        <p className="text-ui-body leading-relaxed text-content-secondary">
          确定要删除模板 <span className="font-medium text-content-strong">“{deleteTarget?.template.name}”</span> 吗？
        </p>
        <p className="mt-2 text-ui-caption leading-relaxed text-content-faint">
          删除后无法恢复；如果当前正在使用它，会自动切回“高斯模糊包围边框”。已经导出的照片与从该模板另存的其他模板不受影响。
        </p>
      </Modal>
    </>
  );
}
