export type ShortcutScope = "global" | "canvas" | "crop";

export type ShortcutActionId =
  | "crop.toggle"
  | "crop.swapRatio"
  | "file.importPhotos"
  | "file.importFolder"
  | "file.closePhoto"
  | "export.open"
  | "clipboard.pasteImage"
  | "settings.open"
  | "edit.undo"
  | "edit.redo"
  | "view.zoomIn"
  | "view.zoomOut"
  | "view.fit"
  | "view.actualSize"
  | "photo.remove"
  | "canvas.panHold"
  | "crop.confirm"
  | "crop.cancel";

export interface ShortcutDef {
  id: ShortcutActionId;
  group: string;
  label: string;
  description: string;
  scope: ShortcutScope;
  defaultChord: string | null;
  /** Extra default chords active only while the action follows its default main binding. */
  altChords?: string[];
  fixed?: boolean;
}

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: "crop.toggle", group: "裁切与旋转", label: "进入裁切 / 完成裁切", description: "非文字输入时触发；进入后为草稿态，再按确认。", scope: "canvas", defaultChord: "R" },
  { id: "crop.swapRatio", group: "裁切与旋转", label: "横竖互换裁切比例", description: "仅在裁切草稿模式内生效（如 16:9↔9:16、2.35:1↔1:2.35）。", scope: "crop", defaultChord: "X" },
  { id: "file.importPhotos", group: "文件与分享", label: "导入照片", description: "打开文件选择器导入 JPG / PNG / WebP / TIFF / HEIC。", scope: "global", defaultChord: "Ctrl+O" },
  { id: "file.importFolder", group: "文件与分享", label: "导入文件夹", description: "选择文件夹并导入其中的照片。", scope: "global", defaultChord: "Ctrl+Shift+O" },
  { id: "file.closePhoto", group: "文件与分享", label: "移除当前照片", description: "移除当前激活照片（无照片时请求关闭应用）。慎改。", scope: "global", defaultChord: "Ctrl+W" },
  { id: "export.open", group: "文件与分享", label: "打开导出设置与导出", description: "打开导出面板配置尺寸、质量与命名。", scope: "global", defaultChord: "Ctrl+E" },
  { id: "clipboard.pasteImage", group: "文件与分享", label: "从剪贴板粘贴图片", description: "非文字输入时粘贴剪贴板图片；输入框内仍是粘贴文本。", scope: "canvas", defaultChord: "Ctrl+V" },
  { id: "settings.open", group: "通用", label: "打开 / 关闭设置", description: "打开或关闭设置对话框。", scope: "global", defaultChord: "Ctrl+," },
  { id: "edit.undo", group: "编辑", label: "撤销", description: "非文字输入时撤销上一步编辑。", scope: "canvas", defaultChord: "Ctrl+Z" },
  { id: "edit.redo", group: "编辑", label: "重做", description: "非文字输入时重做（默认副键 Ctrl+Y）。", scope: "canvas", defaultChord: "Ctrl+Shift+Z", altChords: ["Ctrl+Y"] },
  { id: "view.zoomIn", group: "视图", label: "放大画布视图", description: "放大预览画布显示比例（兼容 Ctrl++）。", scope: "canvas", defaultChord: "Ctrl+=" },
  { id: "view.zoomOut", group: "视图", label: "缩小画布视图", description: "缩小预览画布显示比例。", scope: "canvas", defaultChord: "Ctrl+-" },
  { id: "view.fit", group: "视图", label: "视图适应窗口", description: "让画布完整适应可视区域（兼容 Ctrl+0）。", scope: "canvas", defaultChord: "0", altChords: ["Ctrl+0"] },
  { id: "view.actualSize", group: "视图", label: "视图 100%（1:1）", description: "按逻辑像素 1:1 显示画布（兼容 Ctrl+1）。", scope: "canvas", defaultChord: "1", altChords: ["Ctrl+1"] },
  { id: "photo.remove", group: "编辑", label: "移除当前照片", description: "从会话移除当前照片，不修改原文件。", scope: "canvas", defaultChord: "Delete" },
  { id: "canvas.panHold", group: "固定交互键", label: "按住平移画布", description: "按住空格并拖动画布平移视图。", scope: "canvas", defaultChord: "Space", fixed: true },
  { id: "crop.confirm", group: "固定交互键", label: "确认 / 完成当前操作", description: "固定交互键，用于确认裁切草稿或弹窗默认操作。", scope: "crop", defaultChord: "Enter", fixed: true },
  { id: "crop.cancel", group: "固定交互键", label: "取消 / 关闭当前操作", description: "固定交互键，用于取消裁切草稿或关闭顶层弹窗。", scope: "crop", defaultChord: "Escape", fixed: true },
];

export const SHORTCUT_MAP: Record<ShortcutActionId, ShortcutDef> = Object.fromEntries(
  SHORTCUT_DEFS.map((d) => [d.id, d]),
) as Record<ShortcutActionId, ShortcutDef>;

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "CapsLock", "NumLock", "ScrollLock", "ContextMenu"]);

export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey?: boolean;
}

export function isModifierKey(key: string): boolean {
  return MODIFIER_KEYS.has(key);
}

function normalizeKeyName(key: string): string | null {
  if (!key || isModifierKey(key)) return null;
  if (key === "=" || key === "+") return "=";
  if (key.length === 1) {
    if (key >= "a" && key <= "z") return key.toUpperCase();
    if (key >= "A" && key <= "Z") return key;
    return key;
  }
  const known: Record<string, string> = {
    Enter: "Enter",
    Escape: "Escape",
    Esc: "Escape",
    Space: "Space",
    " ": "Space",
    Delete: "Delete",
    Backspace: "Backspace",
    Tab: "Tab",
    Insert: "Insert",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
  };
  if (known[key]) return known[key];
  if (/^F([1-9]|1\d|2[0-4])$/.test(key)) return key;
  if (key.startsWith("Numpad")) return key.slice(6);
  return null;
}

function buildChord(normalizedKey: string, ctrl: boolean, shift: boolean, alt: boolean): string {
  const parts: string[] = [];
  if (ctrl) parts.push("Ctrl");
  if (shift && normalizedKey !== "=") parts.push("Shift");
  if (alt) parts.push("Alt");
  parts.push(normalizedKey);
  return parts.join("+");
}

/** Normalize a keyboard event into a canonical chord string, or null for pure modifier presses. */
export function normalizeChordFromEvent(e: KeyEventLike): string | null {
  const k = normalizeKeyName(e.key);
  if (!k) return null;
  if (e.metaKey) return null;
  return buildChord(k, Boolean(e.ctrlKey), Boolean(e.shiftKey), Boolean(e.altKey));
}

/** Parse and canonicalize a stored chord string such as "Ctrl+Shift+O" or "Ctrl++". */
export function canonicalizeChord(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.endsWith("++") || trimmed.endsWith("+=")) {
    const mods = trimmed.slice(0, -1).split("+").filter(Boolean).map((s) => s.trim().toLowerCase());
    return buildChord("=", mods.includes("ctrl") || mods.includes("control"), mods.includes("shift"), mods.includes("alt"));
  }
  const parts = trimmed.split("+").map((p) => p.trim());
  if (parts.some((p) => !p)) return null;
  let ctrl = false;
  let shift = false;
  let alt = false;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i].toLowerCase();
    if (p === "ctrl" || p === "control") ctrl = true;
    else if (p === "shift") shift = true;
    else if (p === "alt") alt = true;
    else return null;
  }
  const k = normalizeKeyName(parts[parts.length - 1]);
  if (!k || k === "Meta") return null;
  return buildChord(k, ctrl, shift, alt);
}

export function parseChord(chord: string): { key: string; ctrl: boolean; shift: boolean; alt: boolean } | null {
  const canon = canonicalizeChord(chord);
  if (!canon) return null;
  const parts = canon.split("+");
  const key = parts.pop() as string;
  return {
    key,
    ctrl: parts.includes("Ctrl"),
    shift: parts.includes("Shift"),
    alt: parts.includes("Alt"),
  };
}

const KEY_DISPLAY: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
  Space: "Space",
  Delete: "Del",
  Backspace: "Backspace",
  "=": "=",
};

/** Compact keycap labels for a chord, e.g. ["Ctrl", "Shift", "O"]. */
export function formatChordParts(chord: string | null | undefined): string[] {
  if (!chord) return [];
  const canon = canonicalizeChord(chord);
  if (!canon) return [chord];
  return canon.split("+").map((p) => KEY_DISPLAY[p] ?? p);
}

export function formatChordLabel(chord: string | null | undefined, separator = "+"): string {
  if (!chord) return "未设置";
  return formatChordParts(chord).join(separator) || "未设置";
}

export function isFixedAction(id: string): id is ShortcutActionId {
  return Boolean(SHORTCUT_MAP[id as ShortcutActionId]?.fixed);
}

export function isShortcutActionId(id: string): id is ShortcutActionId {
  return Object.prototype.hasOwnProperty.call(SHORTCUT_MAP, id);
}

export function getEffectiveBindings(overrides: Record<string, string | null>): Record<ShortcutActionId, string | null> {
  const out = {} as Record<ShortcutActionId, string | null>;
  for (const def of SHORTCUT_DEFS) {
    if (def.fixed) out[def.id] = def.defaultChord;
    else if (Object.prototype.hasOwnProperty.call(overrides, def.id)) out[def.id] = overrides[def.id] ?? null;
    else out[def.id] = def.defaultChord;
  }
  return out;
}

/** All chords an action responds to given current overrides (main override replaces altChords). */
export function chordsForAction(id: ShortcutActionId, overrides: Record<string, string | null>): string[] {
  const def = SHORTCUT_MAP[id];
  if (!def) return [];
  if (def.fixed) return def.defaultChord ? [def.defaultChord] : [];
  const hasOverride = Object.prototype.hasOwnProperty.call(overrides, id);
  if (hasOverride) return overrides[id] ? [overrides[id] as string] : [];
  return [def.defaultChord, ...(def.altChords ?? [])].filter((c): c is string => Boolean(c));
}

const BLOCKED_CHORDS = new Set(["Ctrl+R", "Ctrl+Shift+R", "F5", "Alt+F4", "F12", "Ctrl+Shift+I", "Enter", "Escape"]);
const BLOCKED_REASONS: Record<string, string> = {
  "Ctrl+R": "Ctrl+R 会刷新界面导致未导出状态丢失，不能绑定",
  "Ctrl+Shift+R": "Ctrl+Shift+R 会强制刷新界面，不能绑定",
  F5: "F5 会刷新界面导致未导出状态丢失，不能绑定",
  "Alt+F4": "Alt+F4 为系统关闭窗口保留组合，不能绑定",
  F12: "F12 会打开开发者工具，不能绑定",
  "Ctrl+Shift+I": "Ctrl+Shift+I 会打开开发者工具，不能绑定",
  Enter: "Enter 为固定确认键，不能绑定给其他动作",
  Escape: "Esc 为固定取消键，不能绑定给其他动作",
};

export interface ShortcutConflict {
  actionId: ShortcutActionId;
  label: string;
  chord: string;
}

export type ShortcutValidation =
  | { ok: true; chord: string | null }
  | { ok: false; reason: string; conflict?: ShortcutConflict };

export function validateShortcutChord(
  actionId: string,
  rawChord: string | null,
  overrides: Record<string, string | null>,
): ShortcutValidation {
  const def = SHORTCUT_MAP[actionId as ShortcutActionId];
  if (!def) return { ok: false, reason: "未知的快捷键动作" };
  if (def.fixed) return { ok: false, reason: "固定交互键不可修改或清空" };
  if (rawChord === null) return { ok: true, chord: null };
  const chord = canonicalizeChord(rawChord);
  if (!chord) return { ok: false, reason: "无法识别的按键组合" };
  if (BLOCKED_CHORDS.has(chord)) {
    return { ok: false, reason: BLOCKED_REASONS[chord] ?? "该组合为系统保留键" };
  }
  const parsed = parseChord(chord)!;
  if (!parsed.ctrl && !parsed.alt && def.scope === "global") {
    return { ok: false, reason: "不带 Ctrl / Alt 的按键只能绑定到画布或裁切类动作，避免输入时误触" };
  }
  if (chord === "Space") {
    return { ok: false, reason: "空格保留给按住平移画布，不能绑定" };
  }

  for (const other of SHORTCUT_DEFS) {
    if (other.id === def.id || other.fixed) continue;
    const otherChords = chordsForAction(other.id, overrides);
    if (otherChords.includes(chord)) {
      return {
        ok: false,
        reason: `与「${other.label}」的快捷键 ${formatChordLabel(chord)} 冲突`,
        conflict: { actionId: other.id, label: other.label, chord },
      };
    }
  }
  return { ok: true, chord };
}

/** Swap two conflicting bindings. Returns cleaned overrides on success. */
export function swapShortcutBindings(
  actionId: ShortcutActionId,
  otherActionId: ShortcutActionId,
  chord: string,
  overrides: Record<string, string | null>,
): { ok: true; overrides: Record<string, string | null> } | { ok: false; reason: string } {
  const self = SHORTCUT_MAP[actionId];
  const other = SHORTCUT_MAP[otherActionId];
  if (!self || !other || self.fixed || other.fixed) return { ok: false, reason: "固定交互键不可参与交换" };
  const next = { ...overrides };
  const selfEffective = getEffectiveBindings(overrides)[actionId] ?? null;

  // Temporarily clear both sides so the candidate chord is not blocked by the old binding.
  next[otherActionId] = null;
  next[actionId] = chord;
  const checkSelf = validateShortcutChord(actionId, chord, next);
  if (!checkSelf.ok) return { ok: false, reason: checkSelf.reason };

  const targetOther = selfEffective;
  next[actionId] = chord;
  if (targetOther === null) {
    next[otherActionId] = null;
  } else {
    next[otherActionId] = targetOther;
  }
  // If other ends up on its own default chord, drop the override entry so defaults keep tracking code.
  if (next[otherActionId] === other.defaultChord) delete next[otherActionId];
  if (next[actionId] === self.defaultChord) delete next[actionId];

  // Final sanity check that neither binding collides with a third action.
  for (const id of [actionId, otherActionId] as ShortcutActionId[]) {
    const eff = getEffectiveBindings(next)[id];
    if (!eff) continue;
    const v = validateShortcutChord(id, eff, next);
    if (!v.ok) return { ok: false, reason: v.reason };
  }
  return { ok: true, overrides: next };
}

/** Sanitize persisted overrides: drop unknown/fixed/invalid/blacklisted entries and resolve collisions deterministically. */
export function sanitizeShortcutOverrides(raw: unknown): Record<string, string | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string | null> = {};
  for (const def of SHORTCUT_DEFS) {
    if (def.fixed) continue;
    if (!Object.prototype.hasOwnProperty.call(raw, def.id)) continue;
    const val = (raw as Record<string, unknown>)[def.id];
    if (val !== null && typeof val !== "string") continue;
    const canon = val === null ? null : canonicalizeChord(val);
    if (val !== null && !canon) continue;
    const candidate = canon;
    const v = validateShortcutChord(def.id, candidate, { ...out, [def.id]: candidate });
    if (v.ok) {
      out[def.id] = candidate;
    } else if (v.conflict) {
      // Omit key so the action falls back to its default chord; if default also conflicts, set explicit null.
      if (def.defaultChord) {
        const fbCheck = validateShortcutChord(def.id, def.defaultChord, out);
        if (!fbCheck.ok) out[def.id] = null;
      }
    }
  }
  return out;
}

export type ActiveShortcutScope = "global" | "canvas" | "crop";

/** Match a keyboard event to an action given active scopes. */
export function resolveShortcut(
  e: KeyEventLike,
  effectiveMap: Record<ShortcutActionId, string | null>,
  activeScopes: ShortcutScope[],
  overrides: Record<string, string | null> = {},
): ShortcutDef | null {
  const chord = normalizeChordFromEvent(e);
  if (!chord) return null;
  for (const def of SHORTCUT_DEFS) {
    if (!activeScopes.includes(def.scope)) continue;
    if (effectiveMap[def.id] === chord) return def;
    if (!Object.prototype.hasOwnProperty.call(overrides, def.id) || def.fixed) {
      for (const alt of def.altChords ?? []) {
        if (canonicalizeChord(alt) === chord) return def;
      }
    }
  }
  return null;
}

export function formatActionShortcut(id: ShortcutActionId, overrides: Record<string, string | null>, separator = "+"): string {
  return formatChordLabel(getEffectiveBindings(overrides)[id], separator);
}
