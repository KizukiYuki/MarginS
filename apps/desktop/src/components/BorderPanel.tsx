import { Images, Info, RotateCcw, Save, SlidersHorizontal } from "lucide-react";
import { useMemo, useState } from "react";
import { rectFromElement } from "../lib/galleryMotion";
import { formatRatioPercent, paramsModified } from "../lib/templates";
import { useAppStore } from "../store/useAppStore";
import type { ParamSpec } from "../types";
import ParamSliderRow from "./ParamControls";
import { Modal, Switch } from "./ui";

export default function BorderPanel() {
  const template = useAppStore((s) => s.template);
  const templateId = useAppStore((s) => s.templateId);
  const params = useAppStore((s) => s.params);
  const barsUnlinked = useAppStore((s) => s.barsUnlinked);
  const templates = useAppStore((s) => s.templates);
  const previewUrl = useAppStore((s) => s.templatePreviewUrls[s.templateId]);
  const layout = useAppStore((s) => (s.previewPhotoPath === s.activePath ? s.previewHeader?.layout ?? null : null));
  const textVisible = useAppStore((s) => s.textVisible);
  const textColor = useAppStore((s) => s.textColor);
  const setParamLive = useAppStore((s) => s.setParamLive);
  const commitInteraction = useAppStore((s) => s.commitInteraction);
  const resetParams = useAppStore((s) => s.resetParams);
  const setBarsUnlinked = useAppStore((s) => s.setBarsUnlinked);
  const openGallery = useAppStore((s) => s.openGallery);
  const saveAsTemplate = useAppStore((s) => s.saveAsTemplate);
  const saveCurrentTemplate = useAppStore((s) => s.saveCurrentTemplate);

  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saving, setSaving] = useState(false);

  const entry = templates.find((t) => t.template.id === templateId);
  const isBuiltin = entry?.builtin ?? false;

  const resolvedByKey = useMemo(() => {
    const map: Record<string, { pixelLabel?: string }> = {};
    if (layout) for (const p of layout.params) map[p.key] = { pixelLabel: p.pixelLabel };
    return map;
  }, [layout]);

  if (!template) {
    return <div className="p-4 text-ui-small text-content-muted">正在加载模板…</div>;
  }

  const isCinema = template.id === "cinema-black";
  const modified = paramsModified(template, params);

  const groups: { name: string; items: [string, ParamSpec][] }[] = [];
  for (const [key, spec] of Object.entries(template.params)) {
    if (spec.group === "文字") continue;
    if (key === "bottomBarRatio") {
      if (!isCinema || !barsUnlinked) continue;
    }
    const groupName = spec.group ?? "边框参数";
    let group = groups.find((g) => g.name === groupName);
    if (!group) {
      group = { name: groupName, items: [] };
      groups.push(group);
    }
    group.items.push([key, spec]);
  }

  const openSaveAs = () => {
    setSaveName(isBuiltin ? `${template.name} 副本` : `${template.name} 副本`);
    setSaveOpen(true);
  };

  const confirmSaveAs = async () => {
    setSaving(true);
    const ok = await saveAsTemplate(saveName);
    setSaving(false);
    if (ok) setSaveOpen(false);
  };

  const dim = params.dim ?? 0;
  const colorLum = hexLuminance(textColor);
  const brightWarning = template.id === "blur-frame" && textVisible && dim < 0.07 && colorLum > 0.55;

  return (
    <div className="space-y-4">
      {/* Current template card */}
      <div className="overflow-hidden rounded-2xl border border-line/80 bg-surface-panel/80">
        <div className="relative aspect-[16/9] w-full overflow-hidden bg-surface-inset">
          {previewUrl ? (
            <img src={previewUrl} alt={template.name} className="h-full w-full object-cover" draggable={false} />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-surface-control to-surface-app text-content-faint">
              <Images size={24} />
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent" />
          <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-ui-label font-semibold text-white drop-shadow">{template.name}</span>
                {isBuiltin ? <span className="chip bg-white/15 text-white/90 backdrop-blur">内置</span> : <span className="chip bg-accent/90 text-on-accent">我的模板</span>}
                {modified ? <span className="chip bg-warning-solid text-on-warning">已修改</span> : null}
              </div>
              <p className="mt-1 line-clamp-2 text-ui-caption leading-relaxed text-white/70">
                {template.description ?? "自定义边框模板"}
              </p>
            </div>
            <button
              type="button"
              className="btn shrink-0 border border-white/20 bg-black/45 px-2.5 py-1.5 text-ui-caption text-white backdrop-blur hover:bg-black/65"
              onClick={(e) => openGallery(rectFromElement(e.currentTarget))}
            >
              切换边框
            </button>
          </div>
        </div>
      </div>

      {isCinema ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-line/70 bg-surface-panel/60 px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-ui-small font-medium text-content-secondary">解锁上下留白</div>
            <div className="mt-0.5 text-ui-caption leading-relaxed text-content-faint">
              {barsUnlinked ? "顶部与底部分别调节；重新联动时底部会跟随顶部" : "上下留白保持相等，像电影画幅一样居中"}
            </div>
          </div>
          <Switch checked={barsUnlinked} onCheckedChange={setBarsUnlinked} ariaLabel="解锁上下留白" />
        </div>
      ) : null}

      {groups.length > 0 ? (
        <div className="space-y-4">
          {groups.map((group) => (
            <div key={group.name} className="space-y-3.5">
              <div className="flex items-center gap-2">
                <SlidersHorizontal size={12} className="text-content-faint" />
                <span className="section-label">{group.name}</span>
                <div className="h-px flex-1 bg-line/60" />
              </div>
              {group.items.map(([key, spec]) => {
                const value = params[key] ?? spec.default;
                let labelOverride: string | undefined;
                if (isCinema && key === "barRatio") labelOverride = barsUnlinked ? "顶部留白" : "上下留白";
                if (isCinema && key === "bottomBarRatio") labelOverride = "底部留白";
                return (
                  <ParamSliderRow
                    key={key}
                    spec={spec}
                    value={value}
                    labelOverride={labelOverride}
                    pixelLabel={resolvedByKey[key]?.pixelLabel}
                    onChange={(v) => setParamLive(key, v)}
                    onCommit={commitInteraction}
                  />
                );
              })}
              {group.name === "背景" && brightWarning ? (
                <div className="flex items-start gap-1.5 rounded-lg border border-warning-border bg-warning-soft px-2.5 py-2 text-ui-caption leading-relaxed text-warning">
                  <Info size={13} className="mt-0.5 shrink-0" />
                  背景较亮，白色文字可能不够清晰。可以调高“背景明暗”，或在“文字”页签更换文字颜色。
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-line/70 bg-surface-panel/50 p-3 text-ui-small leading-relaxed text-content-muted">
          这个模板没有可调节的边框参数，可以直接在“文字”页签调整内容与字体。
        </div>
      )}

      {isCinema ? (
        <div className="flex items-start gap-2 rounded-xl border border-line/60 bg-surface-panel/50 px-3 py-2.5 text-ui-caption leading-relaxed text-content-muted">
          <Info size={13} className="mt-0.5 shrink-0 text-content-faint" />
          <span>
            画布按 16:9 生成，照片会被裁成约 2.35:1 铺满中间。竖图会被大幅裁切，可在“照片”页签拖动调整构图，或直接换用高斯模糊 / 纯白相纸边框。
          </span>
        </div>
      ) : (
        <div className="flex items-start gap-2 rounded-xl border border-line/60 bg-surface-panel/50 px-3 py-2.5 text-ui-caption leading-relaxed text-content-muted">
          <Info size={13} className="mt-0.5 shrink-0 text-content-faint" />
          <span>
            画布 = 原图尺寸 + 边距，照片保持 1:1 原始像素、不裁切；边距按原图短边等比换算，所以不同分辨率下的观感一致。
          </span>
        </div>
      )}

      <div className="divider" />

      <div className="space-y-2">
        {!isBuiltin && modified ? (
          <button
            type="button"
            className="btn-primary w-full"
            onClick={() => void saveCurrentTemplate()}
            title="把当前参数保存为该模板的新默认值"
          >
            <Save size={14} /> 保存修改到“{template.name}”
          </button>
        ) : null}
        <button type="button" className={isBuiltin || modified ? "btn-primary w-full" : "btn-secondary w-full"} onClick={openSaveAs}>
          <Save size={14} /> 另存为我的模板
        </button>
        <div className="flex gap-2">
          <button
            type="button"
            className="btn-secondary flex-1"
            onClick={resetParams}
            disabled={!modified && !barsUnlinked}
          >
            <RotateCcw size={13} /> 恢复默认
          </button>
          <button
            type="button"
            className="btn-secondary flex-1"
            onClick={(e) => openGallery(rectFromElement(e.currentTarget))}
          >
            <Images size={13} /> 模板图库
          </button>
        </div>
      </div>

      <Modal
        open={saveOpen}
        onOpenChange={setSaveOpen}
        title="另存为我的模板"
        description="内置模板不会被覆盖。新模板会保存当前参数作为默认值，并可以在模板图库中重命名、导出或分享。"
        widthClass="w-[420px]"
        footer={
          <>
            <button type="button" className="btn-ghost" onClick={() => setSaveOpen(false)} disabled={saving}>
              取消
            </button>
            <button type="button" className="btn-primary" onClick={() => void confirmSaveAs()} disabled={saving || !saveName.trim()}>
              {saving ? "正在保存…" : "保存模板"}
            </button>
          </>
        }
      >
        <label className="field-label" htmlFor="save-template-name">
          模板名称
        </label>
        <input
          id="save-template-name"
          className="field"
          value={saveName}
          maxLength={60}
          autoFocus
          onChange={(e) => setSaveName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void confirmSaveAs();
          }}
          placeholder="例如：我的白纸边框 · 窄边"
        />
        <div className="mt-3 rounded-lg border border-line/70 bg-surface-app/60 px-3 py-2 text-ui-caption leading-relaxed text-content-muted">
          当前参数：
          {Object.entries(template.params)
            .filter(([, spec]) => spec.group !== "文字")
            .slice(0, 4)
            .map(([key, spec]) => (
              <span key={key} className="ml-1.5 inline-block">
                {spec.label}{" "}
                <span className="font-mono text-content-secondary">
                  {spec.type === "ratio" ? formatRatioPercent(params[key] ?? spec.default, spec.step) : `${Math.round((params[key] ?? spec.default) * 100)}%`}
                </span>
              </span>
            ))}
        </div>
      </Modal>
    </div>
  );
}

function hexLuminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 1;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
