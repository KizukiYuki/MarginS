import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PhotoInfo } from "../types";

const bridgeMocks = vi.hoisted(() => ({
  saveSettings: vi.fn(async (_value: unknown) => undefined),
  saveSession: vi.fn(async (_value: unknown) => undefined),
  forgetPhoto: vi.fn(async (_path: string) => undefined),
  importPaths: vi.fn(async (_paths: string[]) => ({ imported: [], skipped: [] })),
  renderPreview: vi.fn(async () => null),
}));

vi.mock("./bridge", () => ({
  bridge: {
    saveSettings: bridgeMocks.saveSettings,
    saveSession: bridgeMocks.saveSession,
    forgetPhoto: bridgeMocks.forgetPhoto,
    importPaths: bridgeMocks.importPaths,
    renderPreview: bridgeMocks.renderPreview,
  },
  describeError: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  isTauriRuntime: () => false,
}));

import { clampUiScale, normalizeUiFontScale, resolveTheme } from "./appearance";
import {
  buildSessionPayload,
  normalizeSession,
  normalizeSettings,
  SETTINGS_VERSION,
  useAppStore,
} from "../store/useAppStore";

function photo(path: string, name: string): PhotoInfo {
  return {
    path,
    fileName: name,
    width: 6000,
    height: 4000,
    metadata: { hasExif: true },
    format: "jpeg",
    fileSize: 1024,
    modifiedMs: 1,
    iccConverted: false,
    hasAlpha: false,
    warnings: [],
  };
}

describe("settings v3 migration", () => {
  it("fills new defaults while keeping every v1 field", () => {
    const migrated = normalizeSettings({
      version: 1,
      author: "Kizuki",
      lastTemplateId: "cinema-black",
      recentFontIds: ["InkFree"],
      favoriteFontIds: ["SegoeUI"],
      exportDir: "D:\\Exports",
      exportFormat: "png",
      preserveCamera: true,
      preserveCopyright: true,
      cameraAliases: { sony: "Sony a7RIII" },
    });
    expect(migrated).toMatchObject({
      version: SETTINGS_VERSION,
      exportSizeMode: "original",
      jpegQuality: 95,
      namingMode: "template",
      author: "Kizuki",
      lastTemplateId: "cinema-black",
      recentFontIds: ["InkFree"],
      favoriteFontIds: ["SegoeUI"],
      exportDir: "D:\\Exports",
      preserveCamera: true,
      preserveCopyright: true,
      cameraAliases: { sony: "Sony a7RIII" },
      confirmOnClose: true,
      restorePhotosOnLaunch: false,
      themeMode: "system",
      uiScale: 1,
      uiFontScale: "standard",
      reduceMotion: false,
    });
  });

  it("clamps/quantizes uiScale and falls back for invalid enums", () => {
    expect(clampUiScale(9)).toBe(1.5);
    expect(clampUiScale(0.1)).toBe(0.8);
    expect(clampUiScale(0.83)).toBe(0.85);
    expect(clampUiScale(1.23)).toBe(1.25);
    expect(clampUiScale(Number.NaN)).toBe(1);
    expect(clampUiScale("1.2")).toBe(1);
    expect(normalizeUiFontScale("large")).toBe("large");
    expect(normalizeUiFontScale("huge")).toBe("standard");
    expect(normalizeUiFontScale(0.9)).toBe("small");
    expect(normalizeUiFontScale(1.0)).toBe("standard");
    expect(normalizeUiFontScale(1.1)).toBe("large");
    expect(normalizeUiFontScale(1.2)).toBe("xlarge");

    const fixed = normalizeSettings({
      confirmOnClose: false,
      restorePhotosOnLaunch: true,
      themeMode: "neon" as never,
      uiScale: 0.82,
      uiFontScale: "bogus" as never,
      reduceMotion: true,
    });
    expect(fixed.confirmOnClose).toBe(false);
    expect(fixed.restorePhotosOnLaunch).toBe(true);
    expect(fixed.themeMode).toBe("system");
    expect(fixed.uiScale).toBe(0.8);
    expect(fixed.uiFontScale).toBe("standard");
    expect(fixed.reduceMotion).toBe(true);
  });

  it("migrates onboarding and shortcut overrides across v1-v4 boundaries", () => {
    const fresh = normalizeSettings(null);
    expect(fresh.onboardingVersion).toBe(0);
    expect(fresh.onboardingDismissed).toBe(false);
    expect(fresh.shortcuts).toEqual({});

    const legacy = normalizeSettings({ version: 3, shortcuts: { "crop.toggle": "Q" } });
    expect(legacy.version).toBe(SETTINGS_VERSION);
    expect(legacy.onboardingVersion).toBe(1);
    expect(legacy.onboardingDismissed).toBe(false);
    expect(legacy.shortcuts).toEqual({ "crop.toggle": "Q" });

    const v4 = normalizeSettings({
      version: 4,
      onboardingVersion: 0,
      onboardingDismissed: true,
      shortcuts: {
        "crop.toggle": "Ctrl+R",
        "file.importPhotos": "Ctrl+O",
        "file.importFolder": "Ctrl+O",
        "crop.confirm": "Q",
        unknownAction: "A",
        "edit.undo": null,
      },
    });
    expect(v4.onboardingVersion).toBe(0);
    expect(v4.onboardingDismissed).toBe(true);
    expect(v4.shortcuts["crop.toggle"]).toBeUndefined();
    expect(v4.shortcuts["file.importPhotos"]).toBe("Ctrl+O");
    expect(v4.shortcuts["file.importFolder"]).toBeUndefined();
    expect(v4.shortcuts["crop.confirm"]).toBeUndefined();
    expect(v4.shortcuts.unknownAction).toBeUndefined();
    expect("edit.undo" in v4.shortcuts).toBe(true);
    expect(v4.shortcuts["edit.undo"]).toBeNull();
  });

  it("normalizes session data as v2", () => {
    const session = normalizeSession({
      version: 1,
      photoPaths: ["C:/a.jpg"],
      activePath: "C:/a.jpg",
      templateId: "blur-frame",
      params: { sideRatio: 0.06 },
      barsUnlinked: false,
      author: "K",
      compositions: { "C:/a.jpg": { zoom: 1, centerX: 0.5, centerY: 0.5 } },
    });
    expect(session?.version).toBe(3);
    expect(session?.photoPaths).toEqual(["C:/a.jpg"]);
    expect(session?.templateId).toBe("blur-frame");
  });

  it("resolves theme modes", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("session payload and closing photos", () => {
  beforeEach(() => {
    bridgeMocks.saveSettings.mockClear();
    bridgeMocks.saveSession.mockClear();
    bridgeMocks.forgetPhoto.mockClear();
    useAppStore.setState({
      hydrated: true,
      photos: [],
      activePath: null,
      thumbUrls: {},
      compositions: {},
      templateId: "blur-frame",
      params: { sideRatio: 0.06 },
      textContent: "{camera} × {author}",
      author: "Kizuki",
      restorePhotosOnLaunch: false,
      toasts: [],
      previewUrl: null,
      previewHeader: null,
      previewPhotoPath: null,
      previewLoading: false,
      previewError: null,
    });
  });

  it("omits photo paths/compositions when launch restore is off", () => {
    const p1 = photo("C:/a.jpg", "a.jpg");
    const p2 = photo("C:/b.jpg", "b.jpg");
    useAppStore.setState({
      photos: [p1, p2],
      activePath: p1.path,
      restorePhotosOnLaunch: false,
      compositions: {
        [p1.path]: { zoom: 1.2, centerX: 0.4, centerY: 0.6 },
        "C:/stale.jpg": { zoom: 2, centerX: 0.5, centerY: 0.5 },
      },
    });
    const payload = buildSessionPayload(useAppStore.getState());
    expect(payload.version).toBe(3);
    expect(payload.photoPaths).toEqual([]);
    expect(payload.activePath).toBeNull();
    expect(payload.compositions).toEqual({});
    // Style fields are still written.
    expect(payload.templateId).toBe("blur-frame");
    expect(payload.author).toBe("Kizuki");
  });

  it("writes only existing photos when launch restore is on", () => {
    const p1 = photo("C:/a.jpg", "a.jpg");
    const p2 = photo("C:/b.jpg", "b.jpg");
    useAppStore.setState({
      photos: [p1, p2],
      activePath: p2.path,
      restorePhotosOnLaunch: true,
      compositions: {
        [p1.path]: { zoom: 1.2, centerX: 0.4, centerY: 0.6 },
        "C:/stale.jpg": { zoom: 2, centerX: 0.5, centerY: 0.5 },
      },
    });
    const payload = buildSessionPayload(useAppStore.getState());
    expect(payload.photoPaths).toEqual([p1.path, p2.path]);
    expect(payload.activePath).toBe(p2.path);
    expect(Object.keys(payload.compositions)).toEqual([p1.path]);
  });

  it("closeActivePhoto selects the next photo, forgets backend cache and persists immediately", async () => {
    const p1 = photo("C:/a.jpg", "a.jpg");
    const p2 = photo("C:/b.jpg", "b.jpg");
    const p3 = photo("C:/c.jpg", "c.jpg");
    useAppStore.setState({
      photos: [p1, p2, p3],
      activePath: p2.path,
      restorePhotosOnLaunch: true,
      compositions: {
        [p1.path]: { zoom: 1, centerX: 0.5, centerY: 0.5 },
        [p2.path]: { zoom: 1.5, centerX: 0.4, centerY: 0.5 },
        [p3.path]: { zoom: 2, centerX: 0.5, centerY: 0.6 },
      },
    });
    await useAppStore.getState().closeActivePhoto();
    const s = useAppStore.getState();
    expect(s.photos.map((p) => p.path)).toEqual([p1.path, p3.path]);
    expect(s.activePath).toBe(p3.path);
    expect(s.compositions[p2.path]).toBeUndefined();
    expect(bridgeMocks.forgetPhoto).toHaveBeenCalledWith(p2.path);
    expect(bridgeMocks.saveSession).toHaveBeenCalled();
    const lastPayload = bridgeMocks.saveSession.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(lastPayload.photoPaths).toEqual([p1.path, p3.path]);
    expect(lastPayload.activePath).toBe(p3.path);
    expect((lastPayload.compositions as Record<string, unknown>)[p2.path]).toBeUndefined();
    expect(s.toasts.at(-1)?.title).toContain("原文件未改动");
  });

  it("closing the last photo returns to the empty state", async () => {
    const p1 = photo("C:/a.jpg", "a.jpg");
    useAppStore.setState({ photos: [p1], activePath: p1.path, restorePhotosOnLaunch: false });
    await useAppStore.getState().closeActivePhoto();
    const s = useAppStore.getState();
    expect(s.photos).toEqual([]);
    expect(s.activePath).toBeNull();
    expect(s.compositions).toEqual({});
    expect(bridgeMocks.forgetPhoto).toHaveBeenCalledWith(p1.path);
  });

  it("closeAllPhotos clears list, thumbnails, preview and composition state", async () => {
    const p1 = photo("C:/a.jpg", "a.jpg");
    const p2 = photo("C:/b.jpg", "b.jpg");
    useAppStore.setState({
      photos: [p1, p2],
      activePath: p1.path,
      restorePhotosOnLaunch: true,
      thumbUrls: {},
      compositions: {
        [p1.path]: { zoom: 1.2, centerX: 0.5, centerY: 0.5 },
        [p2.path]: { zoom: 1.4, centerX: 0.5, centerY: 0.5 },
      },
      previewPhotoPath: p1.path,
      previewLoading: true,
    });
    await useAppStore.getState().closeAllPhotos();
    const s = useAppStore.getState();
    expect(s.photos).toEqual([]);
    expect(s.activePath).toBeNull();
    expect(s.compositions).toEqual({});
    expect(s.previewPhotoPath).toBeNull();
    expect(s.previewLoading).toBe(false);
    expect(bridgeMocks.forgetPhoto).toHaveBeenCalledTimes(2);
    const lastPayload = bridgeMocks.saveSession.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(lastPayload.photoPaths).toEqual([]);
    expect(lastPayload.activePath).toBeNull();
  });
});
