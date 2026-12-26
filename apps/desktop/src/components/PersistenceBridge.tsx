import { useEffect } from "react";
import {
  flushPersistence,
  scheduleSessionSave,
  scheduleSettingsSave,
  setPersistenceErrorListener,
} from "../lib/persistence";
import { useAppStore } from "../store/useAppStore";

/**
 * Debounced persistence of settings and the editable session. State changes
 * are funnelled into lib/persistence.ts (serial latest-wins queue), which
 * exposes immediate saves and flushPersistence for close flows.
 */
export default function PersistenceBridge() {
  const hydrated = useAppStore((s) => s.hydrated);

  // Settings fields (settings.json v2)
  const author = useAppStore((s) => s.author);
  const templateId = useAppStore((s) => s.templateId);
  const recentFontIds = useAppStore((s) => s.recentFontIds);
  const favoriteFontIds = useAppStore((s) => s.favoriteFontIds);
  const exportDir = useAppStore((s) => s.exportDir);
  const exportFormat = useAppStore((s) => s.exportFormat);
  const exportSizeMode = useAppStore((s) => s.exportSizeMode);
  const exportPresetId = useAppStore((s) => s.exportPresetId);
  const customMaxDimension = useAppStore((s) => s.customMaxDimension);
  const targetSizeMb = useAppStore((s) => s.targetSizeMb);
  const jpegQuality = useAppStore((s) => s.jpegQuality);
  const namingMode = useAppStore((s) => s.namingMode);
  const namingTemplate = useAppStore((s) => s.namingTemplate);
  const preserveCamera = useAppStore((s) => s.preserveCamera);
  const preserveCopyright = useAppStore((s) => s.preserveCopyright);
  const cameraAliases = useAppStore((s) => s.cameraAliases);
  const lensAliases = useAppStore((s) => s.lensAliases);
  const confirmOnClose = useAppStore((s) => s.confirmOnClose);
  const restorePhotosOnLaunch = useAppStore((s) => s.restorePhotosOnLaunch);
  const themeMode = useAppStore((s) => s.themeMode);
  const uiScale = useAppStore((s) => s.uiScale);
  const uiFontScale = useAppStore((s) => s.uiFontScale);
  const reduceMotion = useAppStore((s) => s.reduceMotion);
  const shortcutOverrides = useAppStore((s) => s.shortcutOverrides);
  const onboardingVersion = useAppStore((s) => s.onboardingVersion);
  const onboardingDismissed = useAppStore((s) => s.onboardingDismissed);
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
  const exportDirStrategy = useAppStore((s) => s.exportDirStrategy);
  const exportSubdirName = useAppStore((s) => s.exportSubdirName);
  const photoOverrides = useAppStore((s) => s.photoOverrides);
  const flaggedPaths = useAppStore((s) => s.flaggedPaths);

  // Session fields (session.json v2)
  const photoPathsKey = useAppStore((s) => s.photos.map((p) => p.path).join("\n"));
  const activePath = useAppStore((s) => s.activePath);
  const params = useAppStore((s) => s.params);
  const barsUnlinked = useAppStore((s) => s.barsUnlinked);
  const textContent = useAppStore((s) => s.textContent);
  const textVisible = useAppStore((s) => s.textVisible);
  const textFont = useAppStore((s) => s.textFont);
  const fontCustomized = useAppStore((s) => s.fontCustomized);
  const textColor = useAppStore((s) => s.textColor);
  const colorCustomized = useAppStore((s) => s.colorCustomized);
  const textOpacity = useAppStore((s) => s.textOpacity);
  const textAutoFit = useAppStore((s) => s.textAutoFit);
  const textLetterSpacingEm = useAppStore((s) => s.textLetterSpacingEm);
  const compositions = useAppStore((s) => s.compositions);

  // Surface persistence failures as toasts instead of failing silently.
  useEffect(() => {
    return setPersistenceErrorListener((kind, message) => {
      useAppStore.getState().pushToast({
        tone: "error",
        title: kind === "settings" ? "设置保存失败" : "会话保存失败",
        message,
        duration: 6500,
      });
    });
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    scheduleSettingsSave();
  }, [
    hydrated,
    author,
    templateId,
    recentFontIds,
    favoriteFontIds,
    exportDir,
    exportFormat,
    exportSizeMode,
    exportPresetId,
    customMaxDimension,
    targetSizeMb,
    jpegQuality,
    namingMode,
    namingTemplate,
    preserveCamera,
    preserveCopyright,
    cameraAliases,
    lensAliases,
    confirmOnClose,
    restorePhotosOnLaunch,
    themeMode,
    uiScale,
    uiFontScale,
    reduceMotion,
    shortcutOverrides,
    onboardingVersion,
    onboardingDismissed,
    brandLogoEnabled,
    brandLogoPosition,
    brandLogoSize,
    brandLogoOpacity,
    brandLogoTint,
    customLogoEnabled,
    customLogoPosition,
    customLogoSize,
    customLogoOpacity,
    customLogoTint,
    exportDirStrategy,
    exportSubdirName,
  ]);

  useEffect(() => {
    if (!hydrated) return;
    scheduleSessionSave();
  }, [
    hydrated,
    photoPathsKey,
    activePath,
    templateId,
    params,
    barsUnlinked,
    textContent,
    textVisible,
    textFont,
    fontCustomized,
    textColor,
    colorCustomized,
    textOpacity,
    textAutoFit,
    textLetterSpacingEm,
    author,
    compositions,
    photoOverrides,
    flaggedPaths,
  ]);

  // Best-effort flush when the window loses focus or the page is hidden.
  useEffect(() => {
    if (!hydrated) return;
    const flush = () => {
      void flushPersistence();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [hydrated]);

  return null;
}
