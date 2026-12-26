import { Keyboard, RotateCcw, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  SHORTCUT_DEFS,
  canonicalizeChord,
  formatChordLabel,
  formatChordParts,
  getEffectiveBindings,
  isModifierKey,
  normalizeChordFromEvent,
  swapShortcutBindings,
  validateShortcutChord,
  type ShortcutActionId,
  type ShortcutConflict,
} from "../lib/shortcuts";
import { useAppStore } from "../store/useAppStore";

interface RowConflictState {
  chord: string;
  conflict: ShortcutConflict;
}

export default function ShortcutsSection() {
  const shortcutOverrides = useAppStore((s) => s.shortcutOverrides);
  const recordingId = useAppStore((s) => s.recordingActionId);
  const setRecordingActionId = useAppStore((s) => s.setRecordingActionId);
  const setShortcutOverride = useAppStore((s) => s.setShortcutOverride);
  const resetShortcutOverride = useAppStore((s) => s.resetShortcutOverride);
  const resetAllShortcutOverrides = useAppStore((s) => s.resetAllShortcutOverrides);
  const applyShortcutOverridesMap = useAppStore((s) => s.applyShortcutOverridesMap);
  const pushToast = useAppStore((s) => s.pushToast);

  const [search, setSearch] = useState("");
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [conflicts, setConflicts] = useState<Record<string, RowConflictState>>({});

  useEffect(() => {
    return () => {
      useAppStore.getState().setRecordingActionId(null);
    };
  }, []);

  useEffect(() => {
    if (!recordingId) return;
    const clearErrorFor = (id: string) => {
      setRowErrors((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();

      if (e.key === "Escape") {
        clearErrorFor(recordingId);
        setConflicts((prev) => {
          if (!(recordingId in prev)) return prev;
          const next = { ...prev };
          delete next[recordingId];
          return next;
        });
        setRecordingActionId(null);
        return;
      }
      if (e.key === "Backspace") {
        const check = validateShortcutChord(recordingId, null, useAppStore.getState().shortcutOverrides);
        if (check.ok) {
          setShortcutOverride(recordingId, null);
          setRecordingActionId(null);
        } else {
          setRowErrors((prev) => ({ ...prev, [recordingId]: check.reason }));
        }
        return;
      }
      if (isModifierKey(e.key)) return;
      if (e.metaKey) {
        setRowErrors((prev) => ({ ...prev, [recordingId]: "Windows 键组合可能被系统占用，请改用 Ctrl" }));
        return;
      }
      const chord = normalizeChordFromEvent(e);
      if (!chord) return;
      const canonical = canonicalizeChord(chord) ?? chord;
      const currentEffective = getEffectiveBindings(useAppStore.getState().shortcutOverrides)[recordingId] ?? null;
      if (canonical === currentEffective) {
        setRecordingActionId(null);
        return;
      }
      const check = validateShortcutChord(recordingId, canonical, useAppStore.getState().shortcutOverrides);
      if (check.ok) {
        setShortcutOverride(recordingId, check.chord);
        clearErrorFor(recordingId);
        setConflicts((prev) => {
          if (!(recordingId in prev)) return prev;
          const next = { ...prev };
          delete next[recordingId];
          return next;
        });
        setRecordingActionId(null);
      } else if (check.conflict) {
        setConflicts((prev) => ({ ...prev, [recordingId]: { chord: canonical, conflict: check.conflict! } }));
        clearErrorFor(recordingId);
        setRecordingActionId(null);
      } else {
        setRowErrors((prev) => ({ ...prev, [recordingId]: check.reason }));
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
    };
    const onBlur = () => setRecordingActionId(null);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [recordingId, setRecordingActionId, setShortcutOverride]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = SHORTCUT_DEFS.filter(
      (d) => !q || d.label.toLowerCase().includes(q) || d.description.toLowerCase().includes(q) || d.id.toLowerCase().includes(q),
    );
    const map = new Map<string, typeof SHORTCUT_DEFS>();
    for (const d of filtered) {
      const arr = map.get(d.group) ?? [];
      arr.push(d);
      map.set(d.group, arr);
    }
    return Array.from(map.entries());
  }, [search]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="section-label flex items-center gap-1.5">
          <Keyboard size={13} /> 快捷键
        </div>
        <button
          type="button"
          className="btn-secondary min-h-[30px] px-2.5 text-ui-caption"
          onClick={() => {
            setRecordingActionId(null);
            setRowErrors({});
            setConflicts({});
            resetAllShortcutOverrides();
          }}
          disabled={Object.keys(shortcutOverrides).length === 0}
        >
          <RotateCcw size={12} /> 全部恢复默认
        </button>
      </div>
      <div className="relative">
        <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-content-faint" />
        <input
          type="text"
          className="field w-full pl-8"
          placeholder="搜索动作名称或按键…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="搜索快捷键"
        />
      </div>
      <p className="text-ui-caption leading-relaxed text-content-muted">
        点击键帽后按下新组合即可生效。Esc 取消录制，Backspace 清空为「未设置」。为避免误触与刷新页面，Ctrl+R、F5 等保留组合不可绑定。
      </p>

      {groups.map(([group, items]) => (
        <div key={group} className="space-y-1">
          <div className="pt-2 text-ui-caption font-semibold text-content-muted">{group}</div>
          {items.map((def) => {
            const recording = recordingId === def.id;
            const effective = getEffectiveBindings(shortcutOverrides)[def.id];
            const parts = formatChordParts(effective);
            const overridden = Object.prototype.hasOwnProperty.call(shortcutOverrides, def.id);
            const err = rowErrors[def.id];
            const conflictEntry = conflicts[def.id];
            return (
              <div key={def.id} className={`border px-3 py-2.5 ${recording ? "border-accent bg-surface-panel" : "border-line bg-surface-app"}`}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-ui-small font-medium text-content-primary">
                      <span>{def.label}</span>
                      {def.fixed ? <span className="border border-line px-1.5 py-0.5 text-[10px] font-normal text-content-muted">固定交互键</span> : null}
                    </div>
                    <div className="mt-0.5 text-ui-caption leading-relaxed text-content-muted">{def.description}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {def.fixed ? (
                      <kbd className="border border-line-strong bg-surface-panel px-2.5 py-1 font-mono text-ui-caption text-content-secondary">
                        {formatChordLabel(effective)}
                      </kbd>
                    ) : (
                      <button
                        type="button"
                        className={`min-w-[76px] border px-2.5 py-1 font-mono text-ui-caption transition-colors ${
                          recording
                            ? "border-accent bg-accent text-on-accent"
                            : "border-line-strong bg-surface-panel text-content-primary hover:border-accent"
                        }`}
                        onClick={() => {
                          setConflicts({});
                          setRowErrors((prev) => {
                            const next = { ...prev };
                            delete next[def.id];
                            return next;
                          });
                          setRecordingActionId(recording ? null : def.id);
                        }}
                        aria-label={`${def.label}快捷键`}
                      >
                        {recording ? (
                          <span className="font-sans text-ui-caption">请按下新快捷键…</span>
                        ) : parts.length > 0 ? (
                          <span className="inline-flex flex-wrap items-center justify-center gap-1">
                            {parts.map((p, idx) => (
                              <span key={`${p}-${idx}`} className="inline-flex items-center gap-1">
                                {idx > 0 ? <span className="text-content-faint">+</span> : null}
                                <span>{p}</span>
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="font-sans text-content-muted">未设置</span>
                        )}
                      </button>
                    )}
                    {!def.fixed ? (
                      <button
                        type="button"
                        className="icon-btn min-h-7 min-w-7"
                        title="恢复此行默认"
                        aria-label={`恢复${def.label}默认快捷键`}
                        onClick={() => {
                          resetShortcutOverride(def.id);
                          setRowErrors({});
                          setConflicts({});
                          if (recording) setRecordingActionId(null);
                        }}
                        disabled={!overridden}
                      >
                        <RotateCcw size={12} />
                      </button>
                    ) : null}
                  </div>
                </div>

                {recording ? (
                  <div className="mt-1.5 text-ui-caption text-accent-text">Esc 取消 · Backspace 清空 · 点击其他键位可直接切换录制</div>
                ) : null}
                {err ? (
                  <div className="mt-1.5 text-ui-caption text-danger" role="alert">
                    {err}
                  </div>
                ) : null}
                {conflictEntry ? (
                  <div className="mt-2 space-y-2 border border-danger-border bg-danger-soft px-2.5 py-2 text-ui-caption text-danger">
                    <div className="flex items-start justify-between gap-2">
                      <span>
                        与「{conflictEntry.conflict.label}」的快捷键 {formatChordLabel(conflictEntry.chord)} 冲突
                      </span>
                      <button
                        type="button"
                        className="icon-btn min-h-5 min-w-5"
                        aria-label="关闭冲突提示"
                        onClick={() =>
                          setConflicts((prev) => {
                            const next = { ...prev };
                            delete next[def.id];
                            return next;
                          })
                        }
                      >
                        <X size={11} />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="btn-secondary min-h-6 px-2 text-ui-caption"
                        onClick={() => {
                          const res = swapShortcutBindings(
                            def.id,
                            conflictEntry.conflict.actionId,
                            conflictEntry.chord,
                            useAppStore.getState().shortcutOverrides,
                          );
                          if (res.ok) {
                            applyShortcutOverridesMap(res.overrides);
                            setConflicts((prev) => {
                              const next = { ...prev };
                              delete next[def.id];
                              return next;
                            });
                          } else {
                            pushToast({ tone: "warning", title: "无法交换快捷键", message: res.reason });
                          }
                        }}
                      >
                        {getEffectiveBindings(shortcutOverrides)[def.id] ? "交换键位" : "将对方设为未设置"}
                      </button>
                      <button
                        type="button"
                        className="btn-ghost min-h-6 px-2 text-ui-caption"
                        onClick={() =>
                          setConflicts((prev) => {
                            const next = { ...prev };
                            delete next[def.id];
                            return next;
                          })
                        }
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
