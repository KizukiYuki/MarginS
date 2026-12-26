import {
  AlertTriangle,
  Aperture,
  ArrowLeftRight,
  CalendarDays,
  Camera,
  CopyCheck,
  Crop,
  Frame,
  Image as ImageIcon,
  Info,
  RotateCcw,
  ScanEye,
  X,
} from "lucide-react";
import { useMemo } from "react";
import { cameraKey, clampComposition, DEFAULT_COMPOSITION, useAppStore } from "../store/useAppStore";
import { selectPhotoByPath } from "../store/selectors";
import { CROP_PRESETS, applyCropPreset, getActivePresetKey, invertCropRatio, isDefaultCropComposition } from "../lib/cropGeometry";
import { useShortcutLabel } from "../lib/useShortcutLabel";
import { formatBytes } from "../lib/templates";
import type { PhotoMetadata, PhotoResolved } from "../types";
import { Slider, Tooltip } from "./ui";

function trimFloat(n: number, digits = 1): string {
  return String(Number(n.toFixed(digits)));
}

function formatFocal(mm?: number | null): string {
  return mm && mm > 0 ? `${trimFloat(mm, 1)} mm` : "—";
}

function formatAperture(f?: number | null): string {
  return f && f > 0 ? `f/${trimFloat(f, 1)}` : "—";
}

function formatShutter(t?: number | null): string {
  if (!t || t <= 0) return "—";
  if (t >= 1) return `${trimFloat(t, 2)} s`;
  return `1/${Math.round(1 / t)} s`;
}

function formatDate(raw?: string | null): string {
  if (!raw || raw.length < 10) return "—";
  return raw.slice(0, 10).replace(/:/g, ".");
}

function exifRows(meta: PhotoMetadata) {
  const camera = meta.make || meta.model ? `${meta.make ?? ""} ${meta.model ?? ""}`.trim() : "—";
  return [
    { icon: <Camera size={13} />, label: "相机 EXIF", value: camera },
    { icon: <ScanEye size={13} />, label: "镜头", value: meta.lens ?? "—" },
    {
      icon: <Aperture size={13} />,
      label: "曝光",
      value:
        meta.focalLength || meta.fNumber || meta.exposureTime || meta.iso
          ? `${formatFocal(meta.focalLength)} · ${formatAperture(meta.fNumber)} · ${formatShutter(meta.exposureTime)} · ${meta.iso ? `ISO ${meta.iso}` : "ISO —"}`
          : "—",
    },
    { icon: <CalendarDays size={13} />, label: "拍摄日期", value: formatDate(meta.dateTimeOriginal) },
  ];
}

export default function PhotoPanel() {
  const photo = useAppStore(selectPhotoByPath);
  const photosCount = useAppStore((s) => s.photos.length);
  const template = useAppStore((s) => s.template);
  const rawComposition = useAppStore((s) => (s.activePath ? s.compositions[s.activePath] : undefined));
  const composition = useMemo(
    () => clampComposition(rawComposition ?? DEFAULT_COMPOSITION),
    [rawComposition],
  );
  const layout = useAppStore((s) => (s.previewPhotoPath === s.activePath ? s.previewHeader?.layout ?? null : null));
  const cameraAliases = useAppStore((s) => s.cameraAliases);
  const setCompositionLive = useAppStore((s) => s.setCompositionLive);
  const commitInteraction = useAppStore((s) => s.commitInteraction);
  const resetComposition = useAppStore((s) => s.resetComposition);
  const applyCompositionToAll = useAppStore((s) => s.applyCompositionToAll);
  const enterCrop = useAppStore((s) => s.enterCrop);
  const commitCropDraft = useAppStore((s) => s.commitCropDraft);
  const cropActiveForPhoto = useAppStore((s) => Boolean(s.cropDraft && s.cropDraft.path === s.activePath));
  const updateCameraAlias = useAppStore((s) => s.updateCameraAlias);
  const clearCameraAlias = useAppStore((s) => s.clearCameraAlias);
  const lensAliases = useAppStore((s) => s.lensAliases);
  const updateLensAlias = useAppStore((s) => s.updateLensAlias);
  const clearLensAlias = useAppStore((s) => s.clearLensAlias);
  const closeActivePhoto = useAppStore((s) => s.closeActivePhoto);
  const cropShortcutLabel = useShortcutLabel("crop.toggle");
  const applyCompositionBatch = useAppStore((s) => s.applyCompositionBatch);
  const resetCompositionBatch = useAppStore((s) => s.resetCompositionBatch);
  const selectedPaths = useAppStore((s) => s.selectedPaths);
  const photoOverrides = useAppStore((s) => s.photoOverrides);
  const setPhotoCameraAliasOverride = useAppStore((s) => s.setPhotoCameraAliasOverride);

  if (!photo || !template) {
    return <div className="p-4 text-ui-small text-content-muted">未选择照片</div>;
  }

  const photoLayer = (layout?.layers.find((l) => l.kind === "photo") as PhotoResolved | undefined) ?? null;
  const templatePhotoSpec = template.layers.find((l) => l.type === "photo");
  const isCover = (photoLayer?.fit ?? (templatePhotoSpec?.type === "photo" ? templatePhotoSpec.fit : "natural")) === "cover";
  const portraitWarning = layout?.warnings.find((w) => w.code === "portraitCrop");
  const scaledWarning = layout?.warnings.find((w) => w.code === "canvasScaled");
  const key = cameraKey(photo);
  const alias = cameraAliases[key] ?? "";
  const lensKey = (photo.metadata.lens ?? "").trim().toUpperCase();
  const lensAlias = lensAliases[lensKey] ?? "";
  const exif = exifRows(photo.metadata);
  const compIsDefault = isDefaultCropComposition(composition);
  const activePresetKey = getActivePresetKey(composition, photo.width, photo.height);
  const defaultRatio = photoLayer?.fit === "cover" && photoLayer.frame.h > 0 ? photoLayer.frame.w / photoLayer.frame.h : photo.width / photo.height;

  const commitPresetPatch = (patch: Partial<typeof composition>) => {
    setCompositionLive(clampComposition({ ...composition, ...patch }));
    commitInteraction();
  };

  const quickPresetGrid = (
    <div className="flex flex-wrap items-center gap-1" data-tour="photo-panel-presets">
      {CROP_PRESETS.filter((p) => p.quick).map((p) => {
        const selected = activePresetKey === p.key;
        return (
          <button
            key={p.key}
            type="button"
            className={`border px-1.5 py-0.5 font-mono text-[11px] transition-colors ${
              selected ? "border-accent bg-accent text-on-accent" : "border-line text-content-secondary hover:bg-surface-panel"
            }`}
            onClick={() => commitPresetPatch(applyCropPreset(composition, p.key, photo.width, photo.height))}
          >
            {p.label}
          </button>
        );
      })}
      <Tooltip content="横竖互换当前比例（仅当前照片，可撤销）">
        <button
          type="button"
          className="inline-flex items-center border border-line px-1.5 py-0.5 text-content-secondary hover:bg-surface-panel disabled:opacity-40"
          onClick={() => commitPresetPatch(invertCropRatio(composition, photo.width, photo.height, defaultRatio))}
          disabled={Math.abs((composition.cropRatio ?? defaultRatio) - 1) < 1e-4 || activePresetKey === "1:1"}
          aria-label="快捷横竖互换比例"
        >
          <ArrowLeftRight size={11} />
        </button>
      </Tooltip>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Output size summary */}
      <div className="rounded-2xl border border-line/80 bg-surface-panel/75 p-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-ui-body font-semibold text-content-primary">
            <ImageIcon size={13} className="text-accent-text" /> 当前照片
          </span>
          <span className="chip-muted">{photo.format.toUpperCase()}</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl border border-line/60 bg-surface-app/60 px-3 py-2.5">
            <div className="section-label text-ui-micro">输入原图</div>
            <div className="mt-1 font-mono text-ui-body text-content-primary">
              {photo.width}×{photo.height}
            </div>
            <div className="mt-0.5 text-ui-micro text-content-faint">{formatBytes(photo.fileSize)}</div>
          </div>
          <div className="rounded-xl border border-accent/25 bg-accent/[0.06] px-3 py-2.5">
            <div className="section-label text-ui-micro text-accent-text/80">输出成图</div>
            <div className="mt-1 font-mono text-ui-body text-accent-text">
              {layout ? `${layout.naturalCanvas.width}×${layout.naturalCanvas.height}` : "计算中…"}
            </div>
            <div className="mt-0.5 text-ui-micro text-content-faint">
              {layout && layout.naturalCanvas.width === photo.width && layout.naturalCanvas.height === photo.height
                ? "与原图同尺寸"
                : "由模板按原图尺寸推导"}
            </div>
          </div>
        </div>
        {scaledWarning ? (
          <div className="mt-2.5 flex items-start gap-1.5 rounded-lg border border-warning-border bg-warning-soft px-2.5 py-2 text-ui-caption leading-relaxed text-warning">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {scaledWarning.message}
          </div>
        ) : null}
        {photo.warnings.length > 0 || photo.sourceBitDepth === 16 ? (
          <div className="mt-2.5 space-y-1.5" data-testid="photo-source-warnings">
            {(photo.warnings.length > 0 ? photo.warnings : ["16-bit 源图当前按 8-bit 处理（导出可能有细微色带）"]).map((w) => (
              <div key={w} className="flex items-start gap-1.5 border border-warning-border bg-warning-soft px-2.5 py-2 text-ui-caption leading-relaxed text-warning">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {w}
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {/* Crop & straighten entry (works for natural and cover templates) */}
      <div className="space-y-3 border border-line bg-surface-app p-4">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 text-ui-body font-semibold text-content-strong">
            <Crop size={14} className="text-accent-text" /> 裁切与拉直
          </span>
          {(composition.angle ?? 0) !== 0 || composition.cropRatio != null ? (
            <span className="chip-muted">
              {composition.cropRatio ? `${composition.cropRatio.toFixed(2)}:1` : "比例"} · {((composition.angle ?? 0) >= 0 ? "+" : "")}{(composition.angle ?? 0).toFixed(1)}°
            </span>
          ) : null}
        </div>
        <p className="text-ui-caption leading-relaxed text-content-muted">
          按比例裁切、无级角度微调与框内取景实时预览；全程无损处理，不修改原图。
        </p>
        <button
          type="button"
          className={cropActiveForPhoto ? "btn-primary w-full" : "btn-secondary w-full"}
          onClick={() => (cropActiveForPhoto ? commitCropDraft() : enterCrop(photo.path))}
        >
          {cropActiveForPhoto ? "完成当前裁切（Enter）" : `进入画布裁切与旋转（${cropShortcutLabel}）`}
        </button>
        {quickPresetGrid}
      </div>

      {/* Composition */}
      {isCover ? (
        <div className="space-y-3 rounded-2xl border border-line/80 bg-surface-panel/75 p-3.5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-ui-body font-semibold text-content-primary">
              <Crop size={13} className="text-accent-text" /> 构图（仅影响当前照片）
            </span>
            <span className="chip-muted">{Math.round(composition.zoom * 100)}%</span>
          </div>
          {portraitWarning ? (
            <div className="flex items-start gap-1.5 rounded-lg border border-warning-border bg-warning-soft px-2.5 py-2 text-ui-caption leading-relaxed text-warning">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {portraitWarning.message}
            </div>
          ) : null}
          <div>
            <div className="mb-1 flex items-baseline justify-between">
              <span className="text-ui-small font-medium text-content-secondary">照片缩放</span>
              <span className="font-mono text-ui-caption text-content-muted">
                100% = 居中铺满，最高 400%
              </span>
            </div>
            <Slider
              value={Math.min(4, Math.max(1, composition.zoom))}
              min={1}
              max={4}
              step={0.01}
              onChange={(v) => setCompositionLive({ ...composition, zoom: v })}
              onCommit={commitInteraction}
              ariaLabel="照片缩放"
            />
          </div>
          {selectedPaths.length > 1 ? (
            <div className="flex items-center gap-1.5">
              <button type="button" className="btn-secondary flex-1 text-ui-caption" onClick={() => applyCompositionBatch("selected")}>
                取景应用到选中（{selectedPaths.length}）
              </button>
              <button type="button" className="btn-ghost text-ui-caption" onClick={() => resetCompositionBatch("selected")}>重置选中</button>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              className="btn-secondary"
              onClick={resetComposition}
              disabled={compIsDefault}
              title="回到居中 cover 构图"
            >
              <RotateCcw size={13} /> 重置构图
            </button>
            <Tooltip content="把当前照片的缩放与位置复制到列表里的全部照片">
              <button
                type="button"
                className="btn-secondary"
                onClick={applyCompositionToAll}
                disabled={photosCount <= 1}
              >
                <CopyCheck size={13} /> 应用到全部
              </button>
            </Tooltip>
          </div>
          <div className="rounded-xl border border-line/60 bg-surface-app/50 px-3 py-2.5 text-ui-caption leading-relaxed text-content-muted">
            <div className="flex items-start gap-1.5">
              <Info size={13} className="mt-0.5 shrink-0 text-content-faint" />
              <span>
                回到画布：在照片上按住拖动可调整取景位置；在照片上滚动滚轮缩放照片；按住 <kbd className="rounded bg-surface-control px-1 font-mono text-ui-micro">Ctrl</kbd> 滚动（或
                <kbd className="rounded bg-surface-control px-1 font-mono text-ui-micro">空格</kbd>+拖动）缩放整个视图。构图会逐张保留，切换边框后再回来仍在。
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-line/80 bg-surface-panel/75 p-3.5">
          <div className="flex items-center gap-2 text-ui-body font-semibold text-content-primary">
            <Frame size={13} className="text-accent-text" /> {compIsDefault ? "完整保留原图" : "自定义裁切构图已生效"}
          </div>
          <p className="mt-1.5 text-ui-caption leading-relaxed text-content-muted">
            {compIsDefault
              ? `默认将 ${photo.width}×${photo.height} 的原图放进画布并四周留白。`
              : "白边与画布已按裁切后的比例重新包裹；文字与拍摄参数不会随裁切丢失。"}
          </p>
          <div className="mt-2.5 flex items-center justify-between border border-line bg-surface-panel px-3 py-2 text-ui-caption text-content-muted">
            <span>当前取景缩放</span>
            <span className="font-mono text-content-secondary">{Math.round(composition.zoom * 100)}%</span>
          </div>
          <div className="mt-2.5">{quickPresetGrid}</div>
          <div className="mt-3 flex items-center gap-1.5 border-t border-line pt-2.5">
            <button type="button" className="btn-secondary flex-1 px-2 py-1 text-ui-caption" onClick={() => applyCompositionBatch("all")} title="仅复制缩放与取景位置到全部（不复制角度与比例）">
              取景应用到全部
            </button>
            <button type="button" className="btn-ghost px-2 py-1 text-ui-caption" onClick={() => resetCompositionBatch("all")}>全部重置</button>
          </div>
        </div>
      )}

      {/* Camera display name */}
      <div className="space-y-2 rounded-2xl border border-line/80 bg-surface-panel/75 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-1.5 text-ui-body font-semibold text-content-primary" htmlFor="camera-alias">
            <Camera size={13} className="text-accent-text" /> 相机显示名
          </label>
          {alias ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-ui-caption text-content-muted hover:text-accent-text"
              onClick={() => clearCameraAlias(key)}
            >
              <X size={10} /> 清除覆盖
            </button>
          ) : (
            <span className="text-ui-micro text-content-faint">可选</span>
          )}
        </div>
        <input
          id="camera-alias"
          type="text"
          className="field"
          value={alias}
          onChange={(e) => updateCameraAlias(key, e.target.value)}
          onBlur={() => commitInteraction()}
          placeholder={
            photo.metadata.make || photo.metadata.model
              ? `${photo.metadata.make ?? ""} ${photo.metadata.model ?? ""}`.trim()
              : "未检测到相机信息，可手动填写显示名"
          }
          maxLength={60}
          spellCheck={false}
        />
        <div className="text-ui-caption leading-relaxed text-content-faint">
          只影响文字里的 <code className="rounded bg-surface-raised px-1 font-mono text-ui-micro text-content-secondary">{"{camera}"}</code>{" "}
          显示结果，例如把 EXIF 的 <span className="font-mono">SONY ILCE-7RM3</span> 显示为{" "}
          <span className="text-content-secondary">Sony a7RIII</span>。设置会被记住，并自动用于之后导入的同型号照片。
        </div>
        {!photo.metadata.hasExif ? (
          <div className="flex items-start gap-1.5 rounded-lg border border-line/60 bg-surface-app/50 px-2.5 py-2 text-ui-caption leading-relaxed text-content-muted">
            <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warning" />
            这张照片没有 EXIF 相机信息：预览中相机、镜头、曝光等变量显示 “—”，导出时会按模板策略留空。你可以手动填写上面的相机显示名。
          </div>
        ) : null}
        <div className="border-t border-line pt-2.5">
          <div className="mb-1 text-ui-caption text-content-muted">仅当前这张照片的相机显示名（留空跟随全局）</div>
          <input
            key={`pov-${photo.path}`}
            type="text"
            className="field"
            defaultValue={photoOverrides[photo.path]?.cameraAlias ?? ""}
            onBlur={(e) => {
              if (e.target.value.trim() !== (photoOverrides[photo.path]?.cameraAlias ?? "")) {
                setPhotoCameraAliasOverride(photo.path, e.target.value);
              }
            }}
            placeholder="留空使用全局相机名"
            aria-label="单张相机显示名覆盖"
            maxLength={60}
          />
        </div>
      </div>

      {photo.metadata.lens ? (
        <div className="space-y-2 border border-line bg-surface-app p-4">
          <div className="flex items-center justify-between">
            <label className="text-ui-body font-semibold text-content-strong" htmlFor="lens-alias">
              镜头显示名（{"{lens}"}）
            </label>
            {lensAlias ? (
              <button type="button" className="text-ui-caption text-content-muted hover:text-accent-text" onClick={() => clearLensAlias(lensKey)}>
                清除覆盖
              </button>
            ) : null}
          </div>
          <input
            id="lens-alias"
            type="text"
            className="field"
            value={lensAlias}
            onChange={(e) => updateLensAlias(lensKey, e.target.value)}
            placeholder={photo.metadata.lens}
            maxLength={60}
            spellCheck={false}
          />
          <div className="text-ui-caption leading-relaxed text-content-muted">
            原始镜头名：<span className="font-mono">{photo.metadata.lens}</span>。{"{lensRaw}"} 始终保留原始完整字符串；别名留空则使用精简词典。
          </div>
        </div>
      ) : null}

      {/* EXIF read-only summary */}
      <div className="space-y-2 rounded-2xl border border-line/80 bg-surface-panel/75 p-3.5">
        <div className="flex items-center justify-between">
          <span className="text-ui-body font-semibold text-content-primary">拍摄信息（只读）</span>
          <span className="chip-muted">EXIF</span>
        </div>
        <div className="space-y-1.5">
          {exif.map((row) => (
            <div key={row.label} className="flex items-start justify-between gap-3 border-b border-line/40 pb-1.5 last:border-0 last:pb-0">
              <span className="flex shrink-0 items-center gap-1.5 text-ui-caption text-content-muted">
                <span className="text-content-faint">{row.icon}</span>
                {row.label}
              </span>
              <span className="min-w-0 break-words text-right text-ui-caption text-content-secondary">{row.value}</span>
            </div>
          ))}
        </div>
        {photo.iccConverted ? (
          <div className="text-ui-micro leading-relaxed text-content-faint">已从内嵌 ICC 色彩空间转换为 sRGB 后再进入渲染。</div>
        ) : null}
        {photo.hasAlpha ? (
          <div className="text-ui-micro leading-relaxed text-content-faint">PNG 含透明区域：透明处会按模板背景/模糊背景合成，导出不保留透明通道。</div>
        ) : null}
        {photo.warnings.length > 0 ? (
          <div className="text-ui-micro leading-relaxed text-warning/90">{photo.warnings.join("；")}</div>
        ) : null}
      </div>

      {/* Close current image */}
      <div className="space-y-1.5 border-t border-line/60 pt-3">
        <button type="button" className="btn-secondary w-full" onClick={() => void closeActivePhoto()}>
          <X size={13} /> 关闭当前图片
        </button>
        <div className="text-center text-ui-caption leading-relaxed text-content-faint">
          只从当前列表移除，原文件不会删除、移动或修改（Ctrl+W）
        </div>
      </div>
    </div>
  );
}
