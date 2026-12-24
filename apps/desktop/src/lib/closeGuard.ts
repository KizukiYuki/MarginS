import { bridge, describeError, isTauriRuntime } from "./bridge";
import { flushPersistence } from "./persistence";
import { useAppStore } from "../store/useAppStore";

let refCount = 0;
let unlisten: (() => void) | null = null;
let registering: Promise<void> | null = null;
let closing = false;
let flowBusy = false;

async function runCloseFlow(): Promise<void> {
  if (closing || flowBusy) return;
  flowBusy = true;
  try {
    const flush = await flushPersistence();
    const store = useAppStore.getState();
    store.setExitSaveError(flush.ok ? null : flush.error ?? "设置保存失败");
    const latest = useAppStore.getState();
    const needConfirm = latest.confirmOnClose || latest.exportRunning || !flush.ok;
    if (needConfirm) {
      latest.openExitConfirm();
    } else {
      await confirmExit();
    }
  } finally {
    flowBusy = false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export interface ConfirmExitOptions {
  dontAskAgain?: boolean;
  force?: boolean;
}

export interface ConfirmExitResult {
  ok: boolean;
  error?: string;
}

/**
 * Only after the user has confirmed exiting (or when confirmation is off and
 * no export is running): flush, cancel any export, then destroy the window.
 */
export async function confirmExit(options: ConfirmExitOptions = {}): Promise<ConfirmExitResult> {
  if (closing) return { ok: true };
  const store = useAppStore.getState();
  if (options.dontAskAgain && store.confirmOnClose) {
    store.setConfirmOnClose(false);
  }
  const flush = await flushPersistence();
  const latest = useAppStore.getState();
  if (!flush.ok && !options.force) {
    const message = flush.error ?? "设置保存失败";
    latest.setExitSaveError(message);
    return { ok: false, error: message };
  }
  latest.setExitSaveError(null);

  if (latest.exportRunning) {
    try {
      await bridge.cancelExport();
    } catch (err) {
      console.warn("cancel export before exit failed", err);
    }
    // Give the current render/write step a moment to observe cancellation
    // before the window (and its backend task) is torn down.
    await sleep(320);
  }

  if (!isTauriRuntime()) {
    return { ok: false, error: "当前不在桌面运行环境中，无法关闭窗口" };
  }
  closing = true;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().destroy();
    return { ok: true };
  } catch (err) {
    closing = false;
    const message = describeError(err);
    useAppStore.getState().setExitSaveError(message);
    return { ok: false, error: message };
  }
}

/** Programmatic close request used by Ctrl+W when no photo is open. */
export function requestClose(): void {
  const store = useAppStore.getState();
  if (!store.hydrated) {
    if (isTauriRuntime()) {
      void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().destroy()).catch(() => undefined);
    }
    return;
  }
  void runCloseFlow();
}

/**
 * Register the native close-requested interceptor. Ref-counted so React
 * StrictMode double-invoked effects do not register two listeners.
 */
export async function initCloseGuard(): Promise<() => void> {
  if (!isTauriRuntime()) return () => undefined;
  refCount += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    refCount = Math.max(0, refCount - 1);
    if (refCount === 0 && unlisten) {
      unlisten();
      unlisten = null;
    }
  };

  if (!unlisten && !registering) {
    registering = (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const fn = await getCurrentWindow().onCloseRequested((event) => {
          if (closing) return;
          const store = useAppStore.getState();
          if (!store.hydrated) {
            // Splash / startup failure: let the window close so it never hangs.
            return;
          }
          event.preventDefault();
          void runCloseFlow();
        });
        if (refCount <= 0) {
          fn();
        } else {
          unlisten = fn;
        }
      } catch (err) {
        console.warn("close guard registration failed", err);
      } finally {
        registering = null;
      }
    })();
  }
  await registering;
  return release;
}

/** Test hook */
export function resetCloseGuardForTests(): void {
  refCount = 0;
  unlisten = null;
  registering = null;
  closing = false;
  flowBusy = false;
}
