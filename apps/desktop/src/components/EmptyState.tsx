import { ClipboardPaste, FolderOpen, ImagePlus, ShieldCheck, UploadCloud } from "lucide-react";
import { pickFolder, pickPhotos } from "../lib/dialogs";
import { useShortcutLabel } from "../lib/useShortcutLabel";
import { useAppStore } from "../store/useAppStore";
import type { TemplateEntry } from "../types";

function TemplateCard({ entry, index }: { entry: TemplateEntry; index: number }) {
  const currentId = useAppStore((s) => s.templateId);
  const previewUrl = useAppStore((s) => s.templatePreviewUrls[entry.template.id]);
  const switchTemplate = useAppStore((s) => s.switchTemplate);
  const selected = currentId === entry.template.id;
  return (
    <button
      type="button"
      onClick={() => switchTemplate(entry.template.id)}
      className={`group flex w-full flex-col border bg-surface-app text-left transition-colors ${
        selected ? "border-accent" : "border-line hover:border-line-strong"
      }`}
      aria-pressed={selected}
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden border-b border-line bg-surface-panel">
        {previewUrl ? (
          <img src={previewUrl} alt={entry.template.name} draggable={false} className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-content-faint">
            <ImagePlus size={24} />
          </div>
        )}
        <span className="absolute left-0 top-0 bg-surface-app px-2.5 py-1 font-mono text-[10px] text-content-muted">
          0{index + 1}
        </span>
        {selected ? (
          <span className="absolute right-0 top-0 bg-accent px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-on-accent">
            当前边框
          </span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="serif-heading text-[16px] leading-snug text-content-strong">{entry.template.name}</span>
          {!entry.builtin ? <span className="shrink-0 text-ui-micro text-content-muted">自定义</span> : null}
        </div>
        <p className="line-clamp-2 text-ui-caption leading-relaxed text-content-muted">
          {entry.template.description ?? "自定义边框模板"}
        </p>
      </div>
    </button>
  );
}

export default function EmptyState() {
  const templates = useAppStore((s) => s.templates);
  const importPaths = useAppStore((s) => s.importPaths);
  const importing = useAppStore((s) => s.importing);
  const pasteFromClipboard = useAppStore((s) => s.pasteFromClipboard);
  const pasteShortcut = useShortcutLabel("clipboard.pasteImage");

  const choosePhotos = async () => {
    const paths = await pickPhotos();
    if (paths.length) await importPaths(paths);
  };
  const chooseFolder = async () => {
    const folder = await pickFolder();
    if (folder) await importPaths([folder]);
  };

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-surface-app">
      <div className="mx-auto flex w-full max-w-[1080px] flex-1 flex-col justify-center gap-12 px-12 py-16">
        <div className="grid grid-cols-1 items-end gap-10 lg:grid-cols-12">
          <div className="lg:col-span-8">
            <div className="mb-4 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-content-muted">
              <span>本地离线加框工具</span>
              <span className="h-px w-10 bg-line-strong" />
              <span>Privacy by default</span>
            </div>
            <h1 className="serif-heading text-[40px] leading-[1.2] tracking-[-0.02em] text-content-strong">
              让照片安静地说话，
              <br />
              只留下恰到好处的留白。
            </h1>
          </div>
          <p className="text-ui-body leading-[1.8] text-content-secondary lg:col-span-4">
            画布随原图分辨率构建，自动读取相机、镜头与拍摄参数。不改动原图，不上传任何数据。
          </p>
        </div>

        <div
          onClick={() => void choosePhotos()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") void choosePhotos();
          }}
          className="group flex w-full cursor-pointer flex-col items-center justify-center border border-dashed border-line-strong bg-surface-app px-10 py-12 text-center transition-colors hover:border-accent hover:bg-surface-panel focus-visible:border-accent"
        >
          <UploadCloud size={30} strokeWidth={1.3} className="text-accent" />
          <div className="mt-5 text-ui-label font-semibold text-content-strong">
            {importing ? "正在读取照片与 EXIF 信息…" : "将照片或文件夹拖放到这里"}
          </div>
          <p className="mt-2 text-ui-small text-content-muted">支持 JPG、PNG、WebP、TIFF、HEIC · 多选批量处理 · 原图始终只读</p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              data-tour="empty-import"
              className="btn-primary px-6"
              disabled={importing}
              onClick={(e) => {
                e.stopPropagation();
                void choosePhotos();
              }}
            >
              <ImagePlus size={15} /> 选择照片
            </button>
            <button
              type="button"
              className="btn-secondary px-6"
              disabled={importing}
              onClick={(e) => {
                e.stopPropagation();
                void chooseFolder();
              }}
            >
              <FolderOpen size={15} /> 添加文件夹
            </button>
            <button
              type="button"
              className="btn-secondary px-5"
              disabled={importing}
              onClick={(e) => {
                e.stopPropagation();
                void pasteFromClipboard();
              }}
            >
              <ClipboardPaste size={15} /> 粘贴截图（{pasteShortcut}）
            </button>
          </div>
          <div className="mt-6 flex items-center gap-2 text-ui-caption text-content-muted">
            <ShieldCheck size={13} /> 所有处理均在本机完成，默认不导出 GPS 位置
          </div>
        </div>

        <div>
          <div className="mb-5 flex items-end justify-between border-b border-line pb-3">
            <h2 className="serif-heading text-[22px] leading-snug text-content-strong">从一款边框开始</h2>
            <span className="section-label">Built-in collection</span>
          </div>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            {templates.slice(0, 6).map((entry, index) => (
              <TemplateCard key={entry.template.id} entry={entry} index={index} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
