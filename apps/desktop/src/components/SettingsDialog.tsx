import { FolderOpen, Info, Keyboard, Monitor, Moon, Palette, RotateCcw, Settings2, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { bridge, describeError } from "../lib/bridge";
import { useAppStore } from "../store/useAppStore";
import type { ThemeMode, UiFontScale } from "../types";
import ShortcutsSection from "./ShortcutsSection";
import { Modal, SegmentedControl, SettingRow, Slider, Switch } from "./ui";

type SettingsSection = "general" | "appearance" | "shortcuts" | "about";

const SECTIONS: { value: SettingsSection; label: string; icon: React.ReactNode }[] = [
  { value: "general", label: "通用", icon: <Settings2 size={14} /> },
  { value: "appearance", label: "外观", icon: <Palette size={14} /> },
  { value: "shortcuts", label: "快捷键", icon: <Keyboard size={14} /> },
  { value: "about", label: "关于", icon: <Info size={14} /> },
];

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: React.ReactNode }[] = [
  { value: "system", label: "跟随系统", icon: <Monitor size={13} /> },
  { value: "light", label: "浅色", icon: <Sun size={13} /> },
  { value: "dark", label: "深色", icon: <Moon size={13} /> },
];

const FONT_OPTIONS: { value: UiFontScale; label: string }[] = [
  { value: "small", label: "小" },
  { value: "standard", label: "标准" },
  { value: "large", label: "大" },
  { value: "xlarge", label: "特大" },
];

function AboutRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line/50 py-2 last:border-0">
      <span className="shrink-0 text-ui-small text-content-muted">{label}</span>
      <span className="min-w-0 break-words text-right text-ui-small text-content-primary">{value}</span>
    </div>
  );
}

function FolderRow({
  label,
  path,
  onOpen,
}: {
  label: string;
  path: string;
  onOpen?: () => void;
}) {
  return (
    <div className="rounded-xl border border-line/70 bg-surface-raised/45 px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui-small font-medium text-content-primary">{label}</span>
        <button type="button" className="btn-secondary min-h-[28px] px-2.5 text-ui-caption" onClick={onOpen} disabled={!path || !onOpen}>
          <FolderOpen size={12} /> 打开文件夹
        </button>
      </div>
      <div className="mt-1.5 break-all font-mono text-ui-caption text-content-muted" title={path}>
        {path || "—"}
      </div>
    </div>
  );
}

export default function SettingsDialog() {
  const open = useAppStore((s) => s.settingsOpen);
  const closeSettings = useAppStore((s) => s.closeSettings);
  const appInfo = useAppStore((s) => s.appInfo);
  const confirmOnClose = useAppStore((s) => s.confirmOnClose);
  const restorePhotosOnLaunch = useAppStore((s) => s.restorePhotosOnLaunch);
  const themeMode = useAppStore((s) => s.themeMode);
  const uiScale = useAppStore((s) => s.uiScale);
  const uiFontScale = useAppStore((s) => s.uiFontScale);
  const reduceMotion = useAppStore((s) => s.reduceMotion);
  const setConfirmOnClose = useAppStore((s) => s.setConfirmOnClose);
  const setRestorePhotosOnLaunch = useAppStore((s) => s.setRestorePhotosOnLaunch);
  const setThemeMode = useAppStore((s) => s.setThemeMode);
  const setUiScale = useAppStore((s) => s.setUiScale);
  const setUiFontScale = useAppStore((s) => s.setUiFontScale);
  const setReduceMotion = useAppStore((s) => s.setReduceMotion);
  const resetAppearanceSettings = useAppStore((s) => s.resetAppearanceSettings);
  const pushToast = useAppStore((s) => s.pushToast);

  const [section, setSection] = useState<SettingsSection>("general");
  const onboardingDismissed = useAppStore((s) => s.onboardingDismissed);
  const setOnboardingNoRemind = useAppStore((s) => s.setOnboardingNoRemind);
  const startOnboarding = useAppStore((s) => s.startOnboarding);

  useEffect(() => {
    if (!open) useAppStore.getState().setRecordingActionId(null);
  }, [open]);

  useEffect(() => {
    useAppStore.getState().setRecordingActionId(null);
  }, [section]);

  const openFolder = async (path: string) => {
    if (!path) return;
    try {
      await bridge.openFolder(path);
    } catch (err) {
      pushToast({ tone: "error", title: "无法打开文件夹", message: describeError(err) });
    }
  };

  const scalePercent = Math.round(uiScale * 100);
  const appearanceIsDefault = themeMode === "system" && Math.abs(uiScale - 1) < 0.001 && uiFontScale === "standard" && !reduceMotion;

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) closeSettings();
      }}
      title="设置"
      widthClass="w-[720px]"
      bodyClassName="flex min-h-0 flex-1 overflow-hidden"
      footer={
        <button type="button" className="btn-primary min-w-[88px]" onClick={closeSettings}>
          完成
        </button>
      }
    >
      <nav className="flex w-[148px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-line/70 bg-surface-app/40 p-3" aria-label="设置分类">
        {SECTIONS.map((item) => {
          const active = item.value === section;
          return (
            <button
              key={item.value}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => setSection(item.value)}
              className={`flex min-h-[34px] items-center gap-2 rounded-lg px-2.5 text-left text-ui-small transition-colors ${
                active
                  ? "bg-surface-control font-medium text-content-strong"
                  : "text-content-secondary hover:bg-surface-hover hover:text-content-primary"
              }`}
            >
              <span className={active ? "text-accent-text" : "text-content-muted"}>{item.icon}</span>
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-5">
        {section === "general" ? (
          <div className="space-y-3">
            <div className="section-label">通用</div>
            <SettingRow
              title="关闭应用前确认"
              description="点击窗口关闭按钮或按 Alt+F4 时先询问，避免误退出。"
              control={<Switch checked={confirmOnClose} onCheckedChange={setConfirmOnClose} ariaLabel="关闭应用前确认" />}
            />
            <SettingRow
              title="启动时恢复上次照片"
              description="关闭时仍保留模板、参数、文字样式与设置；照片列表默认不恢复。开启后下次启动会重新载入当前这批照片。"
              control={
                <Switch
                  checked={restorePhotosOnLaunch}
                  onCheckedChange={(v) => void setRestorePhotosOnLaunch(v)}
                  ariaLabel="启动时恢复上次照片"
                />
              }
            />
            <SettingRow
              title="使用提示"
              description="首次启动时显示指向性操作引导；关闭后不再自动弹出。"
              control={
                <>
                  <Switch checked={!onboardingDismissed} onCheckedChange={(v) => setOnboardingNoRemind(!v)} ariaLabel="开启自动提示" />
                  <button
                    type="button"
                    className="btn-secondary min-h-[28px] px-3 text-ui-caption"
                    onClick={() => {
                      closeSettings();
                      window.setTimeout(() => startOnboarding(true), 0);
                    }}
                  >
                    立即查看
                  </button>
                </>
              }
            />
            <div className="rounded-xl border border-line/70 bg-surface-app/40 px-3.5 py-3 text-ui-caption leading-relaxed text-content-muted">
              所有设置即时生效并自动保存。关闭应用前会先把最新修改写入磁盘。
            </div>
          </div>
        ) : null}

        {section === "appearance" ? (
          <div className="space-y-3">
            <div className="section-label">外观</div>
            <SettingRow
              title="主题"
              description="跟随 Windows 的应用模式，或固定为浅色 / 深色。只影响界面，不影响导出结果。"
              control={
                <SegmentedControl
                  value={themeMode}
                  options={THEME_OPTIONS}
                  onChange={setThemeMode}
                  ariaLabel="主题"
                  size="compact"
                />
              }
            />
            <SettingRow
              title="界面缩放"
              description="缩放整个软件界面（80%–150%，步进 5%），不改变导出照片的像素尺寸。"
              control={
                <>
                  <span className="font-mono text-ui-title font-semibold text-accent-text">{scalePercent}%</span>
                  <button
                    type="button"
                    className="btn-ghost min-h-[28px] px-2 text-ui-caption"
                    onClick={() => setUiScale(1)}
                    disabled={Math.abs(uiScale - 1) < 0.001}
                  >
                    <RotateCcw size={11} /> 重置 100%
                  </button>
                </>
              }
            >
              <Slider
                value={uiScale}
                min={0.8}
                max={1.5}
                step={0.05}
                onChange={setUiScale}
                ariaLabel="界面缩放"
              />
              <div className="mt-0.5 flex justify-between font-mono text-ui-micro text-content-faint">
                <span>80%</span>
                <span>100%</span>
                <span>125%</span>
                <span>150%</span>
              </div>
            </SettingRow>
            <SettingRow
              title="界面字体大小"
              description="只调整软件界面里的按钮、标签、面板与弹窗文字；不影响照片边框上的署名文字。"
              control={
                <SegmentedControl
                  value={uiFontScale}
                  options={FONT_OPTIONS}
                  onChange={setUiFontScale}
                  ariaLabel="界面字体大小"
                  size="compact"
                />
              }
            >
              <div className="rounded-lg border border-line/60 bg-surface-panel px-3 py-2.5">
                <div className="text-ui-body font-medium text-content-primary">调整留白、切换边框、导出照片</div>
                <div className="mt-0.5 text-ui-caption text-content-muted">预览：这是当前界面字体大小下的正文与辅助说明。</div>
              </div>
            </SettingRow>
            <SettingRow
              title="减少动画"
              description="减少界面过渡与弹窗动效；同时始终遵循 Windows 的“减少动态效果”系统设置。"
              control={<Switch checked={reduceMotion} onCheckedChange={setReduceMotion} ariaLabel="减少动画" />}
            />
            <div className="flex justify-end pt-1">
              <button type="button" className="btn-secondary" onClick={resetAppearanceSettings} disabled={appearanceIsDefault}>
                <RotateCcw size={13} /> 恢复外观默认值
              </button>
            </div>
          </div>
        ) : null}

        {section === "shortcuts" ? <ShortcutsSection /> : null}

        {section === "about" ? (
          <div className="space-y-4">
            <div>
              <div className="section-label mb-2">关于 MarginS</div>
              <div className="rounded-xl border border-line/70 bg-surface-raised/45 px-3.5 py-1">
                <AboutRow label="版本号" value={<span className="font-mono">{appInfo?.version ?? "—"}</span>} />
                <AboutRow
                  label="渲染设备"
                  value={
                    appInfo
                      ? `${appInfo.gpu.name} · ${appInfo.gpu.backend}${appInfo.gpu.isSoftware ? " · 软件渲染（WARP）" : " · 硬件加速"}`
                      : "—"
                  }
                />
                <AboutRow label="系统字体" value={appInfo ? `${appInfo.fontsCount} 个字体 · Ink Free ${appInfo.inkFree ? "可用" : "未安装"}` : "—"} />
              </div>
            </div>
            <div className="space-y-2">
              <div className="section-label">本地目录</div>
              <FolderRow label="应用数据目录" path={appInfo?.dataDir ?? ""} onOpen={() => void openFolder(appInfo?.dataDir ?? "")} />
              <FolderRow label="我的模板目录" path={appInfo?.templatesDir ?? ""} onOpen={() => void openFolder(appInfo?.templatesDir ?? "")} />
            </div>
            <div className="rounded-xl border border-line/70 bg-surface-app/40 px-3.5 py-3 text-ui-caption leading-relaxed text-content-muted">
              本地离线运行：所有照片解码、渲染与导出都在本机完成，不上传照片，也没有遥测。设置与会话只保存在上面的应用数据目录中。
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
