import { BadgeCheck, ImagePlus, Sparkles, Trash2 } from "lucide-react";
import { pickLogoImage } from "../lib/dialogs";
import { useAppStore } from "../store/useAppStore";
import { Slider, Switch } from "./ui";

const POSITIONS: { value: string; label: string }[] = [
  { value: "topLeft", label: "左上" },
  { value: "topCenter", label: "正上" },
  { value: "topRight", label: "右上" },
  { value: "middleLeft", label: "左中" },
  { value: "center", label: "正中" },
  { value: "middleRight", label: "右中" },
  { value: "bottomLeft", label: "左下" },
  { value: "bottomCenter", label: "正下" },
  { value: "bottomRight", label: "右下" },
];

export default function LogoSettingsCard() {
  const brandLogoEnabled = useAppStore((s) => s.brandLogoEnabled);
  const brandLogoPosition = useAppStore((s) => s.brandLogoPosition);
  const brandLogoSize = useAppStore((s) => s.brandLogoSize);
  const brandLogoOpacity = useAppStore((s) => s.brandLogoOpacity);
  const brandLogoTint = useAppStore((s) => s.brandLogoTint);
  const customLogoEnabled = useAppStore((s) => s.customLogoEnabled);
  const customLogoPosition = useAppStore((s) => s.customLogoPosition);
  const customLogoSize = useAppStore((s) => s.customLogoSize);
  const customLogoOpacity = useAppStore((s) => s.customLogoOpacity);
  const customLogoTint = useAppStore((s) => s.customLogoTint);
  const customLogoInfo = useAppStore((s) => s.customLogoInfo);
  const setLogoStyle = useAppStore((s) => s.setLogoStyle);
  const applyCustomLogoFile = useAppStore((s) => s.applyCustomLogoFile);
  const clearCustomLogo = useAppStore((s) => s.clearCustomLogo);
  const pushToast = useAppStore((s) => s.pushToast);

  const chooseLogo = async () => {
    try {
      const picked = await pickLogoImage();
      if (picked) await applyCustomLogoFile(picked);
    } catch (err) {
      pushToast({ tone: "error", title: "选择图片失败", message: String(err) });
    }
  };

  return (
    <div className="space-y-4 border border-line bg-surface-app p-4" data-tour="logo-settings">
      <div className="flex items-center gap-2 text-ui-body font-semibold text-content-strong">
        <BadgeCheck size={14} className="text-accent-text" /> 品牌标识与水印 Logo
      </div>

      {/* Brand logo */}
      <div className="space-y-3 border-b border-line pb-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-ui-small font-medium text-content-secondary">自动相机品牌标识</div>
            <div className="text-ui-caption text-content-faint">按当前照片 EXIF 品牌自动匹配，未知品牌不显示</div>
          </div>
          <Switch checked={brandLogoEnabled} onCheckedChange={(v) => setLogoStyle({ brandLogoEnabled: v })} ariaLabel="开启品牌 Logo" />
        </div>
        {brandLogoEnabled ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-ui-caption text-content-muted">
                位置
                <select className="field mt-1 w-full" value={brandLogoPosition} onChange={(e) => setLogoStyle({ brandLogoPosition: e.target.value })} aria-label="品牌 Logo 位置">
                  {POSITIONS.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
              </label>
              <label className="text-ui-caption text-content-muted">
                颜色
                <select className="field mt-1 w-full" value={brandLogoTint} onChange={(e) => setLogoStyle({ brandLogoTint: e.target.value })} aria-label="品牌 Logo 颜色">
                  <option value="auto">自动（随底色黑白）</option>
                  <option value="#1C1917">单色黑</option>
                  <option value="#FAFAF9">单色白</option>
                </select>
              </label>
            </div>
            <div>
              <div className="mb-1 flex justify-between text-ui-caption text-content-muted">
                <span>大小（短边比例）</span>
                <span className="font-mono">{Math.round(brandLogoSize * 100)}%</span>
              </div>
              <Slider value={brandLogoSize} min={0.012} max={0.08} step={0.002} onChange={(v) => setLogoStyle({ brandLogoSize: v })} ariaLabel="品牌 Logo 大小" />
            </div>
            <div>
              <div className="mb-1 flex justify-between text-ui-caption text-content-muted">
                <span>不透明度</span>
                <span className="font-mono">{Math.round(brandLogoOpacity * 100)}%</span>
              </div>
              <Slider value={brandLogoOpacity} min={0.1} max={1} step={0.05} onChange={(v) => setLogoStyle({ brandLogoOpacity: v })} ariaLabel="品牌 Logo 不透明度" />
            </div>
          </>
        ) : null}
        <p className="text-ui-micro leading-relaxed text-content-faint">
          内置品牌字形仅作拍摄设备信息标识用途，商标归原厂商所有；可随时一键关闭。
        </p>
      </div>

      {/* Custom watermark */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-ui-small font-medium text-content-secondary">自定义水印贴图</div>
            <div className="text-ui-caption text-content-faint">
              {customLogoInfo ? `已加载 ${customLogoInfo.width}×${customLogoInfo.height}（已去 EXIF）` : "支持 PNG / JPG，转码为透明 PNG"}
            </div>
          </div>
          <Switch
            checked={customLogoEnabled && Boolean(customLogoInfo)}
            disabled={!customLogoInfo}
            onCheckedChange={(v) => setLogoStyle({ customLogoEnabled: v })}
            ariaLabel="显示自定义水印"
          />
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={() => void chooseLogo()}>
            <ImagePlus size={13} /> {customLogoInfo ? "更换水印图片" : "选择水印图片"}
          </button>
          {customLogoInfo ? (
            <button type="button" className="btn-ghost px-2" onClick={() => void clearCustomLogo()} aria-label="删除自定义水印" title="删除自定义水印">
              <Trash2 size={13} />
            </button>
          ) : null}
        </div>
        {customLogoInfo ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-ui-caption text-content-muted">
                位置
                <select className="field mt-1 w-full" value={customLogoPosition} onChange={(e) => setLogoStyle({ customLogoPosition: e.target.value })} aria-label="自定义水印位置">
                  {POSITIONS.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
              </label>
              <label className="text-ui-caption text-content-muted">
                着色
                <select className="field mt-1 w-full" value={customLogoTint} onChange={(e) => setLogoStyle({ customLogoTint: e.target.value })} aria-label="自定义水印着色">
                  <option value="none">保留原色</option>
                  <option value="auto">自动黑白</option>
                  <option value="#FFFFFF">纯白</option>
                  <option value="#1C1917">纯黑</option>
                </select>
              </label>
            </div>
            <div>
              <div className="mb-1 flex justify-between text-ui-caption text-content-muted">
                <span>大小</span>
                <span className="font-mono">{Math.round(customLogoSize * 100)}%</span>
              </div>
              <Slider value={customLogoSize} min={0.015} max={0.15} step={0.002} onChange={(v) => setLogoStyle({ customLogoSize: v })} ariaLabel="自定义水印大小" />
            </div>
            <div>
              <div className="mb-1 flex justify-between text-ui-caption text-content-muted">
                <span>不透明度</span>
                <span className="font-mono">{Math.round(customLogoOpacity * 100)}%</span>
              </div>
              <Slider value={customLogoOpacity} min={0.05} max={1} step={0.05} onChange={(v) => setLogoStyle({ customLogoOpacity: v })} ariaLabel="自定义水印不透明度" />
            </div>
          </>
        ) : null}
        {customLogoInfo ? (
          <div className="flex items-center gap-1 text-ui-caption text-success">
            <Sparkles size={11} /> 预览与导出使用同一张原图重绘贴图
          </div>
        ) : null}
      </div>
    </div>
  );
}
