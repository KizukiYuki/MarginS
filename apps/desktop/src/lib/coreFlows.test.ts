import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const closeTestHook: { fire: (ev: { preventDefault: () => void }) => void; unlisten: ReturnType<typeof vi.fn> } = { fire: () => undefined, unlisten: vi.fn() };

const mocks = vi.hoisted(() => ({
  saveSettings: vi.fn(),
  saveSession: vi.fn(),
  cancelExport: vi.fn(async () => true),
  flushPersistence: vi.fn(async () => ({ ok: true })),
  onCloseRequested: vi.fn(),
  destroy: vi.fn(async () => undefined),
}));

vi.mock("./bridge", () => ({
  bridge: {
    saveSettings: mocks.saveSettings,
    saveSession: mocks.saveSession,
    cancelExport: mocks.cancelExport,
  },
  describeError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isTauriRuntime: () => true,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: mocks.onCloseRequested,
    destroy: mocks.destroy,
  }),
}));

// Node test environment has no window; alias global timers onto a window stub.
if (typeof globalThis.window === "undefined") {
  (globalThis as Record<string, unknown>).window = globalThis;
}

import {
  flushPersistence,
  persistSettingsNow,
  resetPersistenceForTests,
  scheduleSettingsSave,
  setPersistenceErrorListener,
} from "./persistence";
import { confirmExit, initCloseGuard, resetCloseGuardForTests } from "./closeGuard";
import { useAppStore } from "../store/useAppStore";

describe("C3 persistence queue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetPersistenceForTests();
    mocks.saveSettings.mockReset();
    mocks.saveSession.mockReset();
    mocks.saveSettings.mockResolvedValue(undefined);
    mocks.saveSession.mockResolvedValue(undefined);
    useAppStore.setState({ author: "A", templateId: "blur-frame", restorePhotosOnLaunch: false });
  });

  afterEach(() => {
    resetPersistenceForTests();
    vi.useRealTimers();
  });

  it("debounces multiple schedules into one write of the latest state", async () => {
    scheduleSettingsSave();
    useAppStore.setState({ author: "B" });
    scheduleSettingsSave();
    useAppStore.setState({ author: "C" });
    expect(mocks.saveSettings).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(310);
    expect(mocks.saveSettings).toHaveBeenCalledTimes(1);
    expect(mocks.saveSettings.mock.calls[0][0].author).toBe("C");
  });

  it("serializes concurrent writes without interleaving and builds latest state", async () => {
    const gate: { release?: () => void } = {};
    let active = 0;
    let maxActive = 0;
    mocks.saveSettings.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (!gate.release) {
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
      }
      active -= 1;
    });
    useAppStore.setState({ author: "first" });
    const p1 = persistSettingsNow();
    useAppStore.setState({ author: "second" });
    const p2 = persistSettingsNow();
    gate.release?.();
    await Promise.all([p1, p2]);
    expect(maxActive).toBe(1);
    expect(mocks.saveSettings.mock.calls.at(-1)?.[0].author).toBe("second");
  });

  it("notifies listener on failure, flush reports failure and retry recovers", async () => {
    const listener = vi.fn();
    setPersistenceErrorListener(listener);
    mocks.saveSettings.mockRejectedValue(new Error("disk full"));
    await persistSettingsNow();
    expect(listener).toHaveBeenCalledWith("settings", "disk full");

    const flushedFail = await flushPersistence();
    expect(flushedFail.ok).toBe(false);
    mocks.saveSettings.mockResolvedValue(undefined);
    const flushedOk = await flushPersistence();
    expect(flushedOk.ok).toBe(true);
  });
});

describe("C3 closeGuard", () => {
  beforeEach(() => {
    resetCloseGuardForTests();
    resetPersistenceForTests();
    mocks.saveSettings.mockReset().mockResolvedValue(undefined);
    mocks.saveSession.mockReset().mockResolvedValue(undefined);
    mocks.cancelExport.mockClear();
    mocks.destroy.mockClear();
    mocks.onCloseRequested.mockReset();
    const holder: { handler?: (event: { preventDefault: () => void }) => void } = {};
    const unlisten = vi.fn();
    mocks.onCloseRequested.mockImplementation(async (cb) => {
      holder.handler = cb;
      return unlisten;
    });
    closeTestHook.fire = (ev: { preventDefault: () => void }) => holder.handler?.(ev);
    closeTestHook.unlisten = unlisten;
    useAppStore.setState({
      hydrated: true, confirmOnClose: false, exportRunning: false, exitConfirmOpen: false, exitSaveError: null,
    });
  });

  it("does not intercept native close before hydration and ref-counts listeners", async () => {
    const preventDefault = vi.fn();
    const release1 = await initCloseGuard();
    const release2 = await initCloseGuard();
    expect(mocks.onCloseRequested).toHaveBeenCalledTimes(1);
    useAppStore.setState({ hydrated: false });
    closeTestHook.fire({ preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    release1();
    expect(closeTestHook.unlisten).not.toHaveBeenCalled();
    release2();
    expect(closeTestHook.unlisten).toHaveBeenCalledTimes(1);
  });

  it("intercepts when hydrated and cancels running export before destroying window", async () => {
    const preventDefault = vi.fn();
    const order: string[] = [];
    mocks.cancelExport.mockImplementation(async () => {
      order.push("cancel");
      return true;
    });
    mocks.destroy.mockImplementation(async () => {
      order.push("destroy");
    });
    await initCloseGuard();
    useAppStore.setState({ hydrated: true, exportRunning: true, confirmOnClose: false });
    closeTestHook.fire({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(useAppStore.getState().exitConfirmOpen).toBe(true));

    const res = await confirmExit({ force: true });
    expect(res.ok).toBe(true);
    expect(order).toEqual(["cancel", "destroy"]);
  });
});
