import { bridge, describeError } from "./bridge";
import { buildSessionPayload, buildSettingsPayload, useAppStore } from "../store/useAppStore";

type PersistKind = "settings" | "session";

interface Channel {
  timer: number | null;
  dirty: boolean;
  running: Promise<void> | null;
  lastError: string | null;
}

const settingsChannel: Channel = { timer: null, dirty: false, running: null, lastError: null };
const sessionChannel: Channel = { timer: null, dirty: false, running: null, lastError: null };

const SETTINGS_DELAY_MS = 300;
const SESSION_DELAY_MS = 600;

type PersistenceErrorListener = (kind: PersistKind, message: string) => void;
let errorListener: PersistenceErrorListener | null = null;

export function setPersistenceErrorListener(listener: PersistenceErrorListener | null): () => void {
  errorListener = listener;
  return () => {
    if (errorListener === listener) errorListener = null;
  };
}

function channelOf(kind: PersistKind): Channel {
  return kind === "settings" ? settingsChannel : sessionChannel;
}

function notifyError(kind: PersistKind, message: string): void {
  if (errorListener) {
    try {
      errorListener(kind, message);
    } catch {
      /* listener failures must not break persistence */
    }
  }
}

async function savePayload(kind: PersistKind): Promise<void> {
  const state = useAppStore.getState();
  if (kind === "settings") {
    await bridge.saveSettings(buildSettingsPayload(state));
  } else {
    await bridge.saveSession(buildSessionPayload(state));
  }
}

function startDrain(kind: PersistKind): Promise<void> {
  const ch = channelOf(kind);
  if (ch.running) return ch.running;
  ch.running = (async () => {
    try {
      while (ch.dirty) {
        ch.dirty = false;
        // Always build from the latest store state right before writing.
        try {
          await savePayload(kind);
          ch.lastError = null;
        } catch (err) {
          const message = describeError(err);
          ch.lastError = message;
          console.warn(`save ${kind} failed`, err);
          notifyError(kind, message);
        }
      }
    } finally {
      ch.running = null;
    }
  })();
  return ch.running;
}

function markDirty(kind: PersistKind, delayMs: number | null): Promise<void> {
  const ch = channelOf(kind);
  ch.dirty = true;
  if (ch.timer !== null) {
    window.clearTimeout(ch.timer);
    ch.timer = null;
  }
  if (delayMs !== null) {
    ch.timer = window.setTimeout(() => {
      ch.timer = null;
      void startDrain(kind);
    }, delayMs);
    return ch.running ?? Promise.resolve();
  }
  return startDrain(kind);
}

export function scheduleSettingsSave(): void {
  void markDirty("settings", SETTINGS_DELAY_MS);
}

export function scheduleSessionSave(): void {
  void markDirty("session", SESSION_DELAY_MS);
}

export function persistSettingsNow(): Promise<void> {
  return markDirty("settings", null);
}

export function persistSessionNow(): Promise<void> {
  return markDirty("session", null);
}

export interface FlushResult {
  ok: boolean;
  error?: string;
}

/**
 * Cancel pending debounce timers and write the latest settings/session now.
 * Retries a previous failure; returns ok=false when either file could not be
 * written so the exit flow can ask the user before quitting.
 */
export async function flushPersistence(): Promise<FlushResult> {
  const kinds: PersistKind[] = ["settings", "session"];
  for (const kind of kinds) {
    const ch = channelOf(kind);
    if (ch.timer !== null) {
      window.clearTimeout(ch.timer);
      ch.timer = null;
      ch.dirty = true;
    }
    if (ch.lastError !== null) ch.dirty = true;
  }
  await Promise.all(kinds.map((kind) => startDrain(kind)));
  const errors = kinds
    .map((kind) => channelOf(kind).lastError)
    .filter((message): message is string => Boolean(message));
  return errors.length > 0 ? { ok: false, error: errors.join("；") } : { ok: true };
}

/** Test helper: clear pending timers/errors between tests. */
export function resetPersistenceForTests(): void {
  for (const ch of [settingsChannel, sessionChannel]) {
    if (ch.timer !== null) window.clearTimeout(ch.timer);
    ch.timer = null;
    ch.dirty = false;
    ch.running = null;
    ch.lastError = null;
  }
  errorListener = null;
}

export function getLastPersistenceError(kind: PersistKind): string | null {
  return channelOf(kind).lastError;
}

export type { PersistKind };
