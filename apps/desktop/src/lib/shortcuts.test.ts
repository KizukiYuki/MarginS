import { describe, expect, it } from "vitest";
import {
  SHORTCUT_DEFS,
  canonicalizeChord,
  formatChordLabel,
  formatChordParts,
  getEffectiveBindings,
  normalizeChordFromEvent,
  resolveShortcut,
  sanitizeShortcutOverrides,
  swapShortcutBindings,
  validateShortcutChord,
} from "./shortcuts";

describe("D12 shortcuts pure functions", () => {
  it("normalizes keyboard events and chord strings", () => {
    expect(normalizeChordFromEvent({ key: "r", ctrlKey: false, shiftKey: false, altKey: false })).toBe("R");
    expect(normalizeChordFromEvent({ key: "R", ctrlKey: true, shiftKey: true, altKey: false })).toBe("Ctrl+Shift+R");
    expect(normalizeChordFromEvent({ key: "Control", ctrlKey: true, shiftKey: false, altKey: false })).toBeNull();
    expect(normalizeChordFromEvent({ key: "r", ctrlKey: false, shiftKey: false, altKey: false, metaKey: true })).toBeNull();
    expect(normalizeChordFromEvent({ key: "+", ctrlKey: true, shiftKey: true, altKey: false })).toBe("Ctrl+=");
    expect(normalizeChordFromEvent({ key: "=", ctrlKey: true, shiftKey: false, altKey: false })).toBe("Ctrl+=");
    expect(canonicalizeChord("ctrl+shift+o")).toBe("Ctrl+Shift+O");
    expect(canonicalizeChord("Ctrl++")).toBe("Ctrl+=");
    expect(canonicalizeChord("garbage")).toBeNull();
    expect(formatChordParts("Ctrl+Shift+ArrowUp")).toEqual(["Ctrl", "Shift", "↑"]);
    expect(formatChordLabel(null)).toBe("未设置");
  });

  it("enforces blacklist, scope rules and fixed keys", () => {
    expect(validateShortcutChord("crop.toggle", "Ctrl+R", {}).ok).toBe(false);
    expect(validateShortcutChord("crop.toggle", "Ctrl+Shift+R", {}).ok).toBe(false);
    expect(validateShortcutChord("crop.toggle", "F5", {}).ok).toBe(false);
    expect(validateShortcutChord("file.importPhotos", "Alt+F4", {}).ok).toBe(false);
    expect(validateShortcutChord("file.importPhotos", "Ctrl+Shift+I", {}).ok).toBe(false);
    expect(validateShortcutChord("file.importPhotos", "Enter", {}).ok).toBe(false);
    expect(validateShortcutChord("file.importPhotos", "Escape", {}).ok).toBe(false);
    expect(validateShortcutChord("file.importPhotos", "Q", {}).ok).toBe(false);
    expect(validateShortcutChord("crop.toggle", "Q", {}).ok).toBe(true);
    expect(validateShortcutChord("crop.toggle", null, {}).ok).toBe(true);
    expect(validateShortcutChord("crop.confirm", "A", {}).ok).toBe(false);
    expect(validateShortcutChord("crop.cancel", null, {}).ok).toBe(false);
    expect(validateShortcutChord("crop.swapRatio", "X", { "crop.toggle": "Q" }).ok).toBe(true);
  });

  it("detects conflicts with default alt chords and swaps cleanly", () => {
    expect(validateShortcutChord("crop.toggle", "Ctrl+Y", {})).toMatchObject({ ok: false, conflict: { actionId: "edit.redo" } });
    expect(validateShortcutChord("edit.undo", "Q", { "crop.toggle": "Q" })).toMatchObject({ ok: false, conflict: { actionId: "crop.toggle" } });

    const swapped = swapShortcutBindings("edit.undo", "crop.toggle", "Q", { "crop.toggle": "Q" });
    expect(swapped.ok).toBe(true);
    if (swapped.ok) {
      const eff = getEffectiveBindings(swapped.overrides);
      expect(eff["edit.undo"]).toBe("Q");
      expect(eff["crop.toggle"]).toBe("Ctrl+Z");
    }
  });

  it("resolves shortcuts with active scopes and ignores cleared bindings", () => {
    const eff = getEffectiveBindings({});
    expect(resolveShortcut({ key: "r", ctrlKey: false, shiftKey: false, altKey: false }, eff, ["global", "canvas"])?.id).toBe("crop.toggle");
    expect(resolveShortcut({ key: "x", ctrlKey: false, shiftKey: false, altKey: false }, eff, ["global", "canvas"])).toBeNull();
    expect(resolveShortcut({ key: "x", ctrlKey: false, shiftKey: false, altKey: false }, eff, ["global", "canvas", "crop"])?.id).toBe("crop.swapRatio");
    expect(resolveShortcut({ key: "z", ctrlKey: true, shiftKey: true, altKey: false }, eff, ["global", "canvas"])?.id).toBe("edit.redo");
    expect(resolveShortcut({ key: "y", ctrlKey: true, shiftKey: false, altKey: false }, eff, ["global", "canvas"])?.id).toBe("edit.redo");
    expect(resolveShortcut({ key: "0", ctrlKey: true, shiftKey: false, altKey: false }, eff, ["global", "canvas"])?.id).toBe("view.fit");

    const effCleared = getEffectiveBindings({ "crop.toggle": null });
    expect(resolveShortcut({ key: "r", ctrlKey: false, shiftKey: false, altKey: false }, effCleared, ["global", "canvas"])).toBeNull();
    expect(SHORTCUT_DEFS.filter((d) => d.fixed)).toHaveLength(3);
  });

  it("sanitizes dirty persisted overrides deterministically", () => {
    const clean = sanitizeShortcutOverrides({
      "crop.toggle": "Q",
      "edit.undo": "Q",
      "file.importPhotos": 123,
      "crop.swapRatio": "F5",
    });
    expect(clean["crop.toggle"]).toBe("Q");
    expect(clean["edit.undo"]).not.toBe("Q");
    expect(clean["file.importPhotos"]).toBeUndefined();
    expect(clean["crop.swapRatio"]).toBeUndefined();
  });
});
