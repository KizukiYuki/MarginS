import { Check, FolderOpen, ImagePlus, ShieldCheck, Sparkles, UploadCloud } from "lucide-react";
import { pickFolder, pickPhotos } from "../lib/dialogs";
import { useAppStore } from "../store/useAppStore";
import type { TemplateEntry } from "../types";

function TemplateCard({ entry }: { entry: TemplateEntry }) {
  const currentId = useAppStore((s) => s.templateId);
  const previewUrl = useAppStore((s) => s.templatePreviewUrls[entry.template.id]);
  const switchTemplate = useAppStore((s) => s.switchTemplate);
  const selected = currentId === entry.template.id;
  const recommended = entry.template.id === "blur-frame";
  return (
    <button
      type="button"
      onClick={() => switchTemplate(entry.template.id)}
      className={`group relative flex w-full flex-col overflow-hidden rounded-2xl border text-left transition-all duration-200 ${
        selected
          ? "border-accent/80 bg-surface-raised ring-1 ring-accent/35 shadow-panel"
          : "border-line/80 bg-surface-panel/80 hover:-translate-y-0.5 hover:border-line-strong hover:bg-surface-raised/90"
      }`}
      aria-pressed={selected}
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-surface-inset">
        {previewUrl ? (
          <img
            src={previewUrl}
            alt={entry.template.name}
            draggable={false}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.025]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-surface-control to-surface-app text-content-faint">
            <ImagePlus size={26} />
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent opacity-70" />
        <div className="absolute left-2.5 top-2.5 flex gap-1.5">
          {recommended ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-ui-micro font-semibold text-on-accent shadow">
              <Sparkles size={10} /> 推荐
            </span>
          ) : null}
          {!entry.builtin ? <span className="chip bg-surface-app/80 text-content-secondary backdrop-blur">我的模板</span> : null}
        </div>
        {selected ? (
          <span className="absolute right-2.5 top-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-on-accent shadow">
            <Check size={12} strokeWidth={3} />
          </span>
        ) : null}
      </div>
      <div className="flex flex-1 flex-col gap-1 px-3.5 pb-3.5 pt-3">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-ui-label font-semibold text-content-strong">{entry.template.name}</span>
          {selected ? <span className="shrink-0 text-ui-caption font-medium text-accent-text">当前</span> : null}
        </div>
        <p className="line-clamp-2 text-ui-small leading-relaxed text-content-muted">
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

  const choosePhotos = async () => {
    const paths = await pickPhotos();
    if (paths.length) await importPaths(paths);
  };
  const chooseFolder = async () => {
    const folder = await pickFolder();
    if (folder) await importPaths([folder]);
  };

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[960px] flex-1 flex-col justify-center gap-8 px-8 py-10">
        <div className="text-center">
          <div className="mb-2.5 inline-flex items-center gap-2 rounded-full border border-line/80 bg-surface-panel/80 px-3 py-1 text-ui-caption font-medium text-content-secondary">
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
            拖入照片就出片 · 原生性能 · 本地离线
          </div>
          <h1 className="text-ui-display font-semibold tracking-[-0.025em] text-content-strong">
            给照片加一层恰到好处的<span className="text-accent-text">边框</span>
          </h1>
          <p className="mx-auto mt-2 max-w-[560px] text-ui-body leading-relaxed text-content-muted">
            画布随每张原图的分辨率自动构建，自动填入相机与拍摄参数。改文字、换字体、调署名，或者直接导出。
          </p>
        </div>

        <div
          onClick={choosePhotos}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") void choosePhotos();
          }}
          className="group relative mx-auto flex w-full max-w-[720px] cursor-pointer flex-col items-center justify-center gap-3 rounded-3xl border border-dashed border-line-strong bg-surface-panel/55 px-8 py-9 transition-all duration-200 hover:border-accent/60 hover:bg-surface-panel/85 focus-visible:border-accent"
        >
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-raised text-accent-text shadow-inner transition-transform duration-200 group-hover:-translate-y-0.5">
            {importing ? <UploadCloud size={26} className="animate-pulse" /> : <UploadCloud size={26} />}
          </div>
          <div className="text-center">
            <div className="text-ui-title font-semibold text-content-primary">
              {importing ? "正在读取照片与 EXIF 信息…" : "把 JPG / PNG 或文件夹拖到这里"}
            </div>
            <div className="mt-1 text-ui-small text-content-muted">支持多选与拖入文件夹；单张、批量都可以，原图只读不改动</div>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <button
              type="button"
              className="btn-primary px-4"
              disabled={importing}
              onClick={(e) => {
                e.stopPropagation();
                void choosePhotos();
              }}
            >
              <ImagePlus size={14} /> 选择照片
            </button>
            <button
              type="button"
              className="btn-secondary px-4"
              disabled={importing}
              onClick={(e) => {
                e.stopPropagation();
                void chooseFolder();
              }}
            >
              <FolderOpen size={14} /> 添加文件夹
            </button>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-ui-caption text-content-faint">
            <ShieldCheck size={12} /> 所有处理都在本机完成，照片不会上传
          </div>
        </div>

        <div>
          <div className="mb-3 flex items-end justify-between px-1">
            <div>
              <div className="text-ui-body font-semibold text-content-primary">先挑一张边框</div>
              <div className="mt-0.5 text-ui-small text-content-muted">导入照片后会自动套用，之后随时可以切换</div>
            </div>
            <span className="section-label">首发三款</span>
          </div>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            {templates.slice(0, 3).map((entry) => (
              <TemplateCard key={entry.template.id} entry={entry} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
