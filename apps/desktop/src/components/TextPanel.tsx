import {
  AlertTriangle,
  Check,
  Info,
  Palette,
  RotateCcw,
  Sparkles,
  Type,
  UserRound,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { replaceCaptionSeparator, textLayerSpecs } from "../lib/templates";
import { useAppStore } from "../store/useAppStore";
import { selectPhotoByPath } from "../store/selectors";
import type { FontRequest, TextLayerSpec } from "../types";
import FontPicker, { isCurrentFontInstalled } from "./FontPicker";
import ParamSliderRow from "./ParamControls";
import { CollapsibleSection, Slider, Switch } from "./ui";

const VARIABLE_CHIPS: { label: string; token: string }[] = [
  { label: "相机", token: "{camera}" },
  { label: "镜头", token: "{lens}" },
  { label: "焦距", token: "{focal}" },
  { label: "光圈", token: "{aperture}" },
  { label: "快门", token: "{shutter}" },
  { label: "ISO", token: "{iso}" },
  { label: "日期", token: "{date}" },
  { label: "原镜头名", token: "{lensRaw}" },
  { label: "署名", token: "{author}" },
];

const VARIABLE_NAMES: Record<string, string> = {
  camera: "相机",
  make: "品牌",
  model: "型号",
  lens: "镜头",
  focal: "焦距",
  aperture: "光圈",
  shutter: "快门",
  iso: "ISO",
  date: "日期",
  dateDot: "点分日期",
  dateCompact: "紧凑日期",
  year: "年份",
  time: "拍摄时间",
  lensRaw: "原始镜头名",
  author: "署名",
};

const COLOR_SWATCHES = ["#FFFFFF", "#111111", "#E8A06A", "#C5C9D2", "#F4D35E", "#7FB7BE"];

export default function TextPanel() {
  const template = useAppStore((s) => s.template);
  const params = useAppStore((s) => s.params);
  const author = useAppStore((s) => s.author);
  const globalTextContent = useAppStore((s) => s.textContent);
  const globalTextVisible = useAppStore((s) => s.textVisible);
  const globalTextFont = useAppStore((s) => s.textFont);
  const globalFontCustomized = useAppStore((s) => s.fontCustomized);
  const globalTextColor = useAppStore((s) => s.textColor);
  const globalColorCustomized = useAppStore((s) => s.colorCustomized);
  const globalTextOpacity = useAppStore((s) => s.textOpacity);
  const globalTextAutoFit = useAppStore((s) => s.textAutoFit);
  const globalLetterSpacingEm = useAppStore((s) => s.textLetterSpacingEm);
  const activeTextLayerId = useAppStore((s) => s.activeTextLayerId);
  const layerTextStyles = useAppStore((s) => s.layerTextStyles);
  const photoOverrides = useAppStore((s) => s.photoOverrides);
  const activePath = useAppStore((s) => s.activePath);
  const activePhoto = useAppStore(selectPhotoByPath);
  const fonts = useAppStore((s) => s.fonts);
  const layout = useAppStore((s) => (s.previewPhotoPath === s.activePath ? s.previewHeader?.layout ?? null : null));
  const headerTexts = useAppStore((s) => (s.previewPhotoPath === s.activePath ? s.previewHeader?.texts ?? [] : []));

  const storeSetFont = useAppStore((s) => s.setFont);
  const updateAuthor = useAppStore((s) => s.updateAuthor);
  const appendCopyright = useAppStore((s) => s.appendCopyright);
  const storeUpdateTextContent = useAppStore((s) => s.updateTextContent);
  const storeCommitTextContent = useAppStore((s) => s.commitTextContent);
  const storeSetTextVisible = useAppStore((s) => s.setTextVisible);
  const storeSetTextAutoFit = useAppStore((s) => s.setTextAutoFit);
  const storeSetTextOpacityLive = useAppStore((s) => s.setTextOpacityLive);
  const storeSetLetterSpacingLive = useAppStore((s) => s.setLetterSpacingLive);
  const commitInteraction = useAppStore((s) => s.commitInteraction);
  const storeUpdateTextColor = useAppStore((s) => s.updateTextColor);
  const storeSetTextColorDirect = useAppStore((s) => s.setTextColorDirect);
  const storeResetTextColor = useAppStore((s) => s.resetTextColor);
  const setParamLive = useAppStore((s) => s.setParamLive);
  const setParamDirect = useAppStore((s) => s.setParamDirect);
  const storeUseTemplateDefaultFont = useAppStore((s) => s.useTemplateDefaultFont);
  const setActiveTextLayer = useAppStore((s) => s.setActiveTextLayer);
  const setLayerTextStyle = useAppStore((s) => s.setLayerTextStyle);
  const setLayerTextStyleLive = useAppStore((s) => s.setLayerTextStyleLive);
  const resetLayerTextStyle = useAppStore((s) => s.resetLayerTextStyle);
  const setPhotoTextOverride = useAppStore((s) => s.setPhotoTextOverride);
  const clearPhotoOverrides = useAppStore((s) => s.clearPhotoOverrides);
  const refreshFonts = useAppStore((s) => s.refreshFonts);
  const fontScanning = useAppStore((s) => s.fontScanning);

  const [fontPickerOpen, setFontPickerOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const contentRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  const textSpecs = useMemo(() => (template ? textLayerSpecs(template) : []), [template]);
  const primaryLayerId = textSpecs[0]?.id ?? "";
  const activeLayerId = textSpecs.some((t) => t.id === activeTextLayerId) ? (activeTextLayerId as string) : primaryLayerId;
  const isPrimaryLayer = activeLayerId === primaryLayerId;
  const textSpec = useMemo(
    () => textSpecs.find((t) => t.id === activeLayerId) ?? textSpecs[0],
    [textSpecs, activeLayerId],
  );
  const activeOverride = layerTextStyles[activeLayerId] ?? {};
  const textContent = isPrimaryLayer ? globalTextContent : (activeOverride.content ?? textSpec?.text ?? "");
  const textVisible = isPrimaryLayer ? globalTextVisible : (activeOverride.visible ?? true);
  const textFont: FontRequest = isPrimaryLayer
    ? globalTextFont
    : activeOverride.font
      ? activeOverride.font
      : textSpec
        ? { postscript: textSpec.font.postscript, family: textSpec.font.family, style: textSpec.font.style, fallback: [...textSpec.font.fallback] }
        : globalTextFont;
  const fontCustomized = isPrimaryLayer ? globalFontCustomized : Boolean(activeOverride.font);
  const textColor = isPrimaryLayer ? globalTextColor : (activeOverride.color ?? textSpec?.color ?? globalTextColor);
  const colorCustomized = isPrimaryLayer ? globalColorCustomized : Boolean(activeOverride.color);
  const textOpacity = isPrimaryLayer ? globalTextOpacity : (activeOverride.opacity ?? textSpec?.opacity ?? 1);
  const textAutoFit = isPrimaryLayer ? globalTextAutoFit : (activeOverride.autoFit ?? textSpec?.autoFit.enabled ?? true);
  const sizeScale = isPrimaryLayer ? 1 : (activeOverride.sizeScale ?? 1);
  const resolvedLayer = useMemo(
    () => (layout?.layers.find((l) => l.kind === "text" && l.id === activeLayerId) as import("../types").TextResolved | undefined)
      ?? (layout?.layers.find((l) => l.kind === "text") as import("../types").TextResolved | undefined)
      ?? null,
    [layout, activeLayerId],
  );
  const letterSpacingEm = isPrimaryLayer
    ? globalLetterSpacingEm
    : (activeOverride.letterSpacing ?? 0) / Math.max(8, resolvedLayer?.size ?? 32);
  const diagnostics = useMemo(
    () => headerTexts.find((t) => t.id === activeLayerId)?.diagnostics ?? headerTexts[0]?.diagnostics ?? null,
    [headerTexts, activeLayerId],
  );
  const photoEntry = (activePath ? photoOverrides[activePath] : undefined);
  const photoTextOv = photoEntry?.text?.[activeLayerId]?.content ?? "";
  const photoOverrideCount = photoEntry ? Object.keys(photoEntry).filter((k) => k !== "text" || Object.keys(photoEntry.text ?? {}).length > 0).length : 0;
  const resolvedParams = useMemo(() => {
    const map: Record<string, { pixelLabel?: string | null; value: number }> = {};
    if (layout) for (const p of layout.params) map[p.key] = { pixelLabel: p.pixelLabel, value: p.value };
    return map;
  }, [layout]);

  if (!template) return null;

  const updateTextContent = (v: string) => {
    if (isPrimaryLayer) storeUpdateTextContent(v);
    else setLayerTextStyleLive(activeLayerId, { content: v });
  };
  const commitTextContent = (v: string) => {
    if (isPrimaryLayer) storeCommitTextContent(v);
    else setLayerTextStyle(activeLayerId, { content: v });
  };
  const setTextVisible = (v: boolean) => {
    if (isPrimaryLayer) storeSetTextVisible(v);
    else setLayerTextStyle(activeLayerId, { visible: v });
  };
  const setTextAutoFit = (v: boolean) => {
    if (isPrimaryLayer) storeSetTextAutoFit(v);
    else setLayerTextStyle(activeLayerId, { autoFit: v });
  };
  const setTextOpacityLive = (v: number) => {
    if (isPrimaryLayer) storeSetTextOpacityLive(v);
    else setLayerTextStyleLive(activeLayerId, { opacity: v });
  };
  const setLetterSpacingLive = (v: number) => {
    if (isPrimaryLayer) storeSetLetterSpacingLive(v);
    else setLayerTextStyleLive(activeLayerId, { letterSpacing: v * Math.max(8, resolvedLayer?.size ?? 32) });
  };
  const updateTextColor = (hex: string) => {
    if (isPrimaryLayer) storeUpdateTextColor(hex);
    else setLayerTextStyleLive(activeLayerId, { color: hex });
  };
  const setTextColorDirect = (hex: string) => {
    if (isPrimaryLayer) storeSetTextColorDirect(hex);
    else setLayerTextStyle(activeLayerId, { color: hex });
  };
  const resetTextColor = () => {
    if (isPrimaryLayer) storeResetTextColor();
    else setLayerTextStyle(activeLayerId, { color: undefined });
  };
  const useTemplateDefaultFont = () => {
    if (isPrimaryLayer) storeUseTemplateDefaultFont();
    else setLayerTextStyle(activeLayerId, { font: undefined });
  };
  const handleSelectFont = (f: (typeof fonts)[number]) => {
    const req = { postscript: f.postscript, family: f.family, style: f.style, fallback: textFont.fallback };
    if (isPrimaryLayer) storeSetFont(f);
    else setLayerTextStyle(activeLayerId, { font: req });
  };

  const multiLine = (textSpec?.autoFit.maxLines ?? 1) > 1;
  const resolvedText = resolvedLayer?.resolved.text ?? "（等待预览…）";
  const missing = resolvedLayer?.resolved.missing ?? [];
  const unknown = resolvedLayer?.resolved.unknown ?? [];
  const installed = isCurrentFontInstalled(fonts, textFont);
  const primaryMissing = diagnostics ? !diagnostics.primaryFound : !installed;
  const usedFamilies = diagnostics?.usedFamilies ?? [];
  const sameFamily = (a: string, b: string) => {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `);
  };
  const fallbackFamilies = usedFamilies.filter((f) => !sameFamily(f, textFont.family));

  const insertToken = (token: string) => {
    const el = contentRef.current;
    const start = el?.selectionStart ?? textContent.length;
    const end = el?.selectionEnd ?? start;
    const next = textContent.slice(0, start) + token + textContent.slice(end);
    commitTextContent(next);
    window.requestAnimationFrame(() => {
      const node = contentRef.current;
      if (!node) return;
      node.focus();
      const pos = start + token.length;
      try {
        node.setSelectionRange(pos, pos);
      } catch {
        /* ignore */
      }
    });
  };

  const captionSpec = template.params.captionScale;
  const offsetSpec = template.params.captionOffsetRatio;

  return (
    <div className="space-y-4">
      {/* Global author */}
      <div className="rounded-2xl border border-line/80 bg-surface-panel/75 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-ui-body font-semibold text-content-primary">
            <UserRound size={13} className="text-accent-text" /> 署名（全局）
          </span>
          <span className="chip-accent">应用于全部照片</span>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            className="field flex-1"
            value={author}
            onChange={(e) => updateAuthor(e.target.value)}
            onBlur={() => commitInteraction()}
            placeholder="例如 ©Kizuki 或 摄影：小明"
            maxLength={80}
            aria-label="署名"
            spellCheck={false}
          />
          <button
            type="button"
            className="btn-secondary min-h-[36px] w-[38px] shrink-0 px-0 text-ui-title"
            onClick={appendCopyright}
            title="在署名开头加上 ©（不做强制，可随时修改）"
            aria-label="添加版权符号"
          >
            ©
          </button>
        </div>
        {author.trim() === "" ? (
          <div className="mt-2 flex items-start gap-1.5 text-ui-caption leading-relaxed text-warning/90">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" />
            <span>还没有填写署名：预览中显示 “—”，导出时留空。填写一次，所有照片与模板中的 {"{author}"} 会立即更新。</span>
          </div>
        ) : (
          <div className="mt-1.5 text-ui-caption leading-relaxed text-content-faint">
            按原样显示，不加前后缀；留空时预览用 “—” 占位、导出时留空。
          </div>
        )}
      </div>

      {textSpecs.length > 1 ? (
        <div className="space-y-2 border border-line bg-surface-app p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-body font-semibold text-content-strong">文字图层</span>
            <span className="chip-muted">共 {textSpecs.length} 层</span>
          </div>
          <select
            className="field"
            value={activeLayerId}
            onChange={(e) => setActiveTextLayer(e.target.value)}
            aria-label="选择文字图层"
          >
            {textSpecs.map((t, idx) => (
              <option key={t.id} value={t.id}>
                第 {idx + 1} 层 · {(layerTextStyles[t.id]?.content ?? t.text).slice(0, 18)}
              </option>
            ))}
          </select>
          {!isPrimaryLayer && Object.keys(activeOverride).length > 0 ? (
            <button type="button" className="btn-ghost px-2 py-1 text-ui-caption" onClick={() => resetLayerTextStyle(activeLayerId)}>
              <RotateCcw size={11} /> 恢复此层模板默认
            </button>
          ) : null}
        </div>
      ) : null}

      {activePhoto ? (
        <div className="space-y-2 border border-line bg-surface-app p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-small font-semibold text-content-strong">仅此张自定义文字</span>
            {photoOverrideCount > 0 ? (
              <button type="button" className="text-ui-caption text-accent-text underline underline-offset-2" onClick={() => clearPhotoOverrides(activePhoto.path)}>
                恢复跟随全局
              </button>
            ) : null}
          </div>
          <p className="text-ui-caption leading-relaxed text-content-muted">
            只作用于当前这张照片（{activePhoto.fileName}），其余照片保持上方全局设置。
          </p>
          <input
            type="text"
            className="field"
            value={photoTextOv}
            onChange={(e) => setPhotoTextOverride(activePhoto.path, activeLayerId, { content: e.target.value || undefined })}
            placeholder="本张专属文案（留空则跟随上方文字内容）"
            maxLength={120}
            aria-label="本张专属文案"
            spellCheck={false}
          />
        </div>
      ) : null}

      {/* Text content */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label className="field-label mb-0" htmlFor="caption-content">
            文字内容
          </label>
          <span className="text-ui-micro text-content-faint">{textContent.length} 字符</span>
        </div>
        {multiLine ? (
          <textarea
            id="caption-content"
            ref={(node) => {
              contentRef.current = node;
            }}
            className="field min-h-[64px] resize-y leading-relaxed"
            value={textContent}
            onChange={(e) => updateTextContent(e.target.value)}
            onBlur={() => commitInteraction()}
            placeholder="输入文字，或点击下方按钮插入信息变量"
            spellCheck={false}
          />
        ) : (
          <input
            id="caption-content"
            ref={(node) => {
              contentRef.current = node;
            }}
            type="text"
            className="field"
            value={textContent}
            onChange={(e) => updateTextContent(e.target.value)}
            onBlur={() => commitInteraction()}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.currentTarget.blur();
              }
            }}
            placeholder="输入文字，或点击下方按钮插入信息变量"
            spellCheck={false}
          />
        )}

        <div>
          <div className="mb-1.5 flex items-center gap-1 text-ui-caption text-content-faint">
            <Sparkles size={11} /> 插入信息
          </div>
          <div className="flex flex-wrap gap-1.5">
            {VARIABLE_CHIPS.map((v) => (
              <button
                key={v.token}
                type="button"
                className="rounded-md border border-line bg-surface-raised/80 px-2 py-1 text-ui-caption text-content-secondary transition-colors hover:border-accent/50 hover:bg-surface-control hover:text-content-strong"
                onClick={() => insertToken(v.token)}
                title={`插入 ${v.token}`}
              >
                {v.label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-ui-caption text-content-muted">
            <select
              className="field w-auto px-2 py-1 text-ui-caption"
              value=""
              onChange={(e) => {
                if (e.target.value) insertToken(e.target.value);
              }}
              aria-label="插入日期时间格式"
            >
              <option value="" disabled>日期/时间格式…</option>
              <option value="{dateDot}">2026.12.25（点分日期）</option>
              <option value="{dateCompact}">20261225（紧凑日期）</option>
              <option value="{year}">2026（年份）</option>
              <option value="{time}">09:05（拍摄时间）</option>
            </select>
            <span className="ml-1">分隔符：</span>
            {["×", "|", "·", "—"].map((sep) => (
              <button
                key={sep}
                type="button"
                className="border border-line bg-surface-app px-2.5 py-1 font-mono text-ui-caption text-content-secondary hover:bg-surface-panel"
                onClick={() => commitTextContent(replaceCaptionSeparator(textContent, sep))}
                title={`把首个分隔符替换为 ${sep}`}
              >
                {sep}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-line/60 bg-surface-app/60 px-3 py-2.5">
          <div className="section-label mb-1 text-ui-micro">当前照片实际显示</div>
          <div
            className="break-words text-ui-small leading-relaxed text-content-primary"
            style={{ fontFamily: `'${textFont.family}', 'Microsoft YaHei', sans-serif` }}
          >
            {textVisible ? resolvedText || "（空）" : "（已隐藏文字）"}
          </div>
          {missing.length > 0 ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-1 text-ui-caption text-warning/90">
              <AlertTriangle size={11} />
              当前照片缺少：{missing.map((m) => VARIABLE_NAMES[m] ?? m).join("、")}
              <span className="text-content-faint">（预览显示 —，导出时留空）</span>
            </div>
          ) : null}
          {unknown.length > 0 ? (
            <div className="mt-1.5 text-ui-caption leading-relaxed text-warning/80">
              未识别的变量 {unknown.map((u) => `{${u}}`).join("、")} 会按原样显示。可用变量：相机、镜头、焦距、光圈、快门、ISO、日期、署名。
            </div>
          ) : null}
        </div>
      </div>

      <div className="divider" />

      {/* Font */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="field-label mb-0">字体</span>
          {fontCustomized ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-ui-caption text-content-muted hover:text-accent-text"
              onClick={useTemplateDefaultFont}
              title="恢复为模板声明的默认字体"
            >
              <RotateCcw size={10} /> 使用模板默认
            </button>
          ) : (
            <span className="text-ui-micro text-content-faint">模板默认</span>
          )}
        </div>
        <FontPicker open={fontPickerOpen} onOpenChange={setFontPickerOpen} invalid={primaryMissing} overrideFont={textFont} onSelectFont={handleSelectFont} overrideText={textContent} />

        {primaryMissing ? (
          <div className="rounded-xl border border-warning-border bg-warning-soft p-3 text-ui-caption leading-relaxed text-warning">
            <div className="flex items-start gap-1.5">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              <div>
                未安装字体 <span className="font-medium">“{textFont.family}”</span>
                {usedFamilies.length > 0 ? (
                  <>
                    ，已使用 <span className="font-medium">{usedFamilies.join(" / ")}</span>
                  </>
                ) : (
                  "，正在使用系统回退字体"
                )}
                。不会阻塞导出。
              </div>
            </div>
            <div className="mt-2 flex gap-2">
              <button type="button" className="btn-secondary min-h-[28px] px-2.5 text-ui-caption" onClick={() => setFontPickerOpen(true)}>
                选择替代字体
              </button>
              <button
                type="button"
                className="btn-secondary min-h-[28px] px-2.5 text-ui-caption"
                disabled={fontScanning}
                onClick={() => void refreshFonts()}
              >
                {fontScanning ? "正在扫描并热加载…" : "重新扫描字体"}
              </button>
            </div>
          </div>
        ) : null}

        {!primaryMissing && diagnostics?.fallbackUsed && fallbackFamilies.length > 0 ? (
          <div className="flex items-start gap-1.5 rounded-xl border border-info-border bg-info-soft p-2.5 text-ui-caption leading-relaxed text-info">
            <Info size={13} className="mt-0.5 shrink-0" />
            <div>
              部分字符使用了回退字体（{fallbackFamilies.join("、")}），常见于当前字体不含中文时。
              <button
                type="button"
                className="ml-1 underline underline-offset-2 hover:text-content-strong"
                onClick={() => setFontPickerOpen(true)}
              >
                换一个完整支持中文的字体
              </button>
            </div>
          </div>
        ) : null}

        {!primaryMissing && (!diagnostics?.fallbackUsed || fallbackFamilies.length === 0) && diagnostics ? (
          <div className="flex items-center gap-1.5 px-0.5 text-ui-caption text-content-faint">
            <Check size={11} className="text-success" />
            当前文字由 {usedFamilies.join(" / ") || textFont.family} 渲染
            {diagnostics.lines > 1 ? ` · ${diagnostics.lines} 行` : ""}
          </div>
        ) : null}

        {diagnostics && diagnostics.missingGlyphs > 0 ? (
          <div className="flex items-start gap-1.5 rounded-xl border border-warning-border bg-warning-soft p-2.5 text-ui-caption leading-relaxed text-warning">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <div>有 {diagnostics.missingGlyphs} 个字符无法显示（可能显示为方块）。请换用支持这些字符的字体，例如微软雅黑。</div>
          </div>
        ) : null}

        {diagnostics?.overflow ? (
          <div className="flex items-start gap-1.5 rounded-xl border border-danger-border bg-danger-soft p-2.5 text-ui-caption leading-relaxed text-danger">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <div>文字超出可用宽度，已缩到最小比例仍放不下。请缩短文字、调小字号，或关闭“自动缩放”后自行控制长度。</div>
          </div>
        ) : null}

        {captionSpec ? (
          <ParamSliderRow
            spec={captionSpec}
            value={params.captionScale ?? captionSpec.default}
            pixelLabel={resolvedParams.captionScale?.pixelLabel}
            onChange={(v) => setParamLive("captionScale", v)}
            onCommit={commitInteraction}
          />
        ) : null}
      </div>

      <div className="divider" />

      {/* Color */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="field-label mb-0 flex items-center gap-1.5">
            <Palette size={12} className="text-content-faint" /> 文字颜色
          </span>
          {colorCustomized ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-ui-caption text-content-muted hover:text-accent-text"
              onClick={resetTextColor}
            >
              <RotateCcw size={10} /> 模板默认
            </button>
          ) : (
            <span className="text-ui-micro text-content-faint">模板默认</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <input
            type="color"
            className="swatch-input"
            value={/^#[0-9A-Fa-f]{6}$/.test(textColor) ? textColor : "#FFFFFF"}
            onChange={(e) => updateTextColor(e.target.value)}
            onBlur={() => commitInteraction()}
            aria-label="自定义文字颜色"
          />
          <div className="flex flex-1 items-center gap-1.5">
            {COLOR_SWATCHES.map((hex) => {
              const active = textColor.toUpperCase() === hex;
              return (
                <button
                  key={hex}
                  type="button"
                  className={`h-6 w-6 rounded-md border transition-transform hover:scale-110 ${
                    active ? "border-accent ring-2 ring-accent/40" : "border-line-strong"
                  }`}
                  style={{ backgroundColor: hex }}
                  onClick={() => setTextColorDirect(hex)}
                  title={hex}
                  aria-label={`文字颜色 ${hex}`}
                />
              );
            })}
          </div>
          <span className="w-[62px] shrink-0 text-right font-mono text-ui-caption text-content-muted">{textColor.toUpperCase()}</span>
        </div>
      </div>

      {offsetSpec ? (
        <ParamSliderRow
          spec={{ ...offsetSpec, label: "垂直位置" }}
          value={params.captionOffsetRatio ?? offsetSpec.default}
          pixelLabel={resolvedParams.captionOffsetRatio?.pixelLabel}
          onChange={(v) => setParamLive("captionOffsetRatio", v)}
          onCommit={commitInteraction}
        />
      ) : null}

      <div className="divider" />

      {/* Toggles */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-ui-small font-medium text-content-secondary">显示文字</div>
            <div className="mt-0.5 text-ui-caption text-content-faint">关闭后隐藏底部署名区文字，参数仍会保留</div>
          </div>
          <Switch checked={textVisible} onCheckedChange={setTextVisible} ariaLabel="显示文字" />
        </div>
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-ui-small font-medium text-content-secondary">自动缩放</div>
            <div className="mt-0.5 text-ui-caption text-content-faint">文字过长时自动缩小字号，最小保留模板设定比例</div>
          </div>
          <Switch checked={textAutoFit} onCheckedChange={setTextAutoFit} ariaLabel="自动缩放" />
        </div>
      </div>

      <CollapsibleSection
        title={
          <span className="flex items-center gap-1.5">
            <Type size={12} /> 更多文字选项
          </span>
        }
        open={moreOpen}
        onToggle={() => setMoreOpen((v) => !v)}
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-small font-medium text-content-secondary">水平对齐</span>
            <div className="flex border border-line">
              {([["left", "左"], ["center", "中"], ["right", "右"]] as const).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`px-2.5 py-1 text-ui-caption ${(activeOverride.align ?? textSpec?.align ?? "center") === val ? "bg-accent text-on-accent" : "text-content-secondary"}`}
                  onClick={() => setLayerTextStyle(activeLayerId, { align: val })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {!isPrimaryLayer ? (
            <div>
              <div className="mb-1 flex items-baseline justify-between">
                <span className="text-ui-small font-medium text-content-secondary">字号比例（相对模板）</span>
                <span className="font-mono text-ui-small text-accent-text">{Math.round(sizeScale * 100)}%</span>
              </div>
              <Slider
                value={sizeScale}
                min={0.5}
                max={2}
                step={0.05}
                onChange={(v) => setLayerTextStyleLive(activeLayerId, { sizeScale: v })}
                onCommit={commitInteraction}
                ariaLabel="文字图层字号比例"
              />
            </div>
          ) : null}
          <div>
            <div className="mb-1 flex items-baseline justify-between">
              <span className="text-ui-small font-medium text-content-secondary">不透明度</span>
              <span className="font-mono text-ui-small text-accent-text">{Math.round(textOpacity * 100)}%</span>
            </div>
            <Slider
              value={textOpacity}
              min={0.05}
              max={1}
              step={0.01}
              onChange={setTextOpacityLive}
              onCommit={commitInteraction}
              ariaLabel="文字不透明度"
            />
          </div>
          <div>
            <div className="mb-1 flex items-baseline justify-between">
              <span className="text-ui-small font-medium text-content-secondary">字距</span>
              <span className="font-mono text-ui-small text-accent-text">
                {letterSpacingEm >= 0 ? "+" : ""}
                {letterSpacingEm.toFixed(3)} em
              </span>
            </div>
            <Slider
              value={letterSpacingEm}
              min={-0.05}
              max={0.3}
              step={0.005}
              onChange={setLetterSpacingLive}
              onCommit={commitInteraction}
              ariaLabel="字距"
            />
            <div className="mt-1 text-ui-micro leading-relaxed text-content-faint">
              按当前字号换算成像素，负值收紧、正值放松；不会改变文字的居中与垂直位置。
            </div>
          </div>
        </div>
      </CollapsibleSection>
    </div>
  );
}
