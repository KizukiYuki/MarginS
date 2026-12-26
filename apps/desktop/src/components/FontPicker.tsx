import * as Popover from "@radix-ui/react-popover";
import { AlertCircle, Check, ChevronDown, Search, Star } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../store/useAppStore";
import type { FontRequest, SystemFont } from "../types";

const ROW_H = 52;
const LIST_H = 316;
const OVERSCAN = 3;

export function normalizeTextPreview(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (!oneLine) return "MarginS 照片边框 Aa 123";
  return oneLine.length > 42 ? `${oneLine.slice(0, 42)}…` : oneLine;
}

export function fontMatchesRequest(font: SystemFont, req: { postscript: string; family: string; style: string }): boolean {
  if (req.postscript && font.postscript.toLowerCase() === req.postscript.trim().toLowerCase()) return true;
  return (
    font.family.toLowerCase() === req.family.trim().toLowerCase() &&
    (!req.style || font.style.toLowerCase() === req.style.trim().toLowerCase())
  );
}

export function isCurrentFontInstalled(fonts: SystemFont[], req: { postscript: string; family: string; style: string }): boolean {
  return fonts.some((f) => fontMatchesRequest(f, req));
}

export default function FontPicker({
  open,
  onOpenChange,
  invalid,
  overrideFont,
  onSelectFont,
  overrideText,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invalid?: boolean;
  overrideFont?: FontRequest;
  onSelectFont?: (font: SystemFont) => void;
  overrideText?: string;
}) {
  const fonts = useAppStore((s) => s.fonts);
  const storeFont = useAppStore((s) => s.textFont);
  const currentFont = overrideFont ?? storeFont;
  const recentIds = useAppStore((s) => s.recentFontIds);
  const favoriteIds = useAppStore((s) => s.favoriteFontIds);
  const storeSetFont = useAppStore((s) => s.setFont);
  const setFont = onSelectFont ?? storeSetFont;
  const toggleFavoriteFont = useAppStore((s) => s.toggleFavoriteFont);
  const resolvedText = useAppStore((s) => {
    const layer = s.previewHeader?.layout.layers.find((l) => l.kind === "text");
    return layer && layer.kind === "text" ? layer.resolved.text : "";
  });

  const [query, setQuery] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const sampleText = useMemo(() => normalizeTextPreview(overrideText ?? resolvedText), [overrideText, resolvedText]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setScrollTop(0);
      if (listRef.current) listRef.current.scrollTop = 0;
      const t = window.setTimeout(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      }, 30);
      return () => window.clearTimeout(t);
    }
  }, [open]);

  const favSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const recentSet = useMemo(() => new Set(recentIds), [recentIds]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    let base: SystemFont[];
    if (!q) {
      const byId = new Map(fonts.map((f) => [f.id, f]));
      const ordered: SystemFont[] = [];
      const seen = new Set<string>();
      for (const id of recentIds) {
        const f = byId.get(id);
        if (f && !seen.has(f.id)) {
          ordered.push(f);
          seen.add(f.id);
        }
      }
      for (const id of favoriteIds) {
        const f = byId.get(id);
        if (f && !seen.has(f.id)) {
          ordered.push(f);
          seen.add(f.id);
        }
      }
      for (const f of fonts) {
        if (!seen.has(f.id)) {
          ordered.push(f);
          seen.add(f.id);
        }
      }
      base = ordered;
    } else {
      const tokens = q.split(/\s+/).filter(Boolean);
      base = fonts.filter((f) => {
        const hay = `${f.family} ${f.localizedFamily ?? ""} ${f.postscript} ${f.style} ${f.id}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      });
    }
    return base;
  }, [fonts, query, recentIds, favoriteIds]);

  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const end = Math.min(rows.length, start + Math.ceil(LIST_H / ROW_H) + OVERSCAN * 2);
  const visible = rows.slice(start, end);

  const pick = (font: SystemFont) => {
    setFont(font);
    onOpenChange(false);
  };

  const onListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  };

  const installed = isCurrentFontInstalled(fonts, currentFont);

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
            invalid
              ? "border-warning-border bg-warning-soft hover:border-warning"
              : "border-line bg-surface-app/80 hover:border-line-strong hover:bg-surface-raised"
          }`}
          aria-label="选择字体"
        >
          <span className="flex min-w-0 items-center gap-2">
            {invalid ? <AlertCircle size={14} className="shrink-0 text-warning" /> : null}
            <span className="min-w-0">
              <span
                className="block truncate text-ui-body text-content-primary"
                style={{ fontFamily: `'${currentFont.family}', 'Microsoft YaHei', sans-serif` }}
              >
                {currentFont.family}
              </span>
              <span className="mt-0.5 block truncate text-ui-micro text-content-faint">
                {currentFont.style || "Regular"}
                {currentFont.postscript ? ` · ${currentFont.postscript}` : ""}
                {!installed ? " · 未安装" : ""}
              </span>
            </span>
          </span>
          <ChevronDown size={14} className="shrink-0 text-content-muted" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="left"
          align="start"
          sideOffset={10}
          collisionPadding={14}
          className="z-[90] w-[336px] overflow-hidden rounded-2xl border border-line bg-surface-panel shadow-panel outline-none data-[state=open]:animate-fade-in"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <div className="border-b border-line/70 p-3">
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-content-faint" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setScrollTop(0);
                  if (listRef.current) listRef.current.scrollTop = 0;
                }}
                placeholder="搜索字体名称或 PostScript 名…"
                className="field py-1.5 pl-8 pr-2 text-ui-small"
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between px-0.5 text-ui-micro text-content-faint">
              <span>当前文字在该字体下的预览</span>
              <span>
                {rows.length} / {fonts.length} 个字体
              </span>
            </div>
          </div>
          <div
            ref={listRef}
            className="overflow-y-auto overscroll-contain"
            style={{ height: LIST_H }}
            onScroll={onListScroll}
          >
            <div style={{ height: rows.length * ROW_H, position: "relative" }}>
              <div style={{ transform: `translateY(${start * ROW_H}px)` }}>
                {visible.map((font) => {
                  const selected = fontMatchesRequest(font, currentFont);
                  const isFav = favSet.has(font.id);
                  const isRecent = recentSet.has(font.id);
                  return (
                    <div
                      key={font.id}
                      className={`group flex h-[52px] items-center gap-1 border-b border-line/35 px-2 ${
                        selected ? "bg-accent/10" : "hover:bg-surface-raised/80"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => pick(font)}
                        className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-lg px-1.5 py-1 text-left outline-none focus-visible:bg-surface-control"
                        title={`${font.family} · ${font.style} (${font.postscript || font.id})`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="truncate text-ui-label leading-[18px] text-content-strong"
                            style={{ fontFamily: `'${font.family}', '${font.localizedFamily ?? font.family}', sans-serif` }}
                          >
                            {sampleText}
                          </span>
                          {selected ? <Check size={12} className="shrink-0 text-accent-text" /> : null}
                        </span>
                        <span className="flex min-w-0 items-center gap-1.5 truncate text-ui-micro text-content-faint">
                          <span className="truncate">{font.family}</span>
                          {font.style !== "Regular" ? <span className="shrink-0">· {font.style}</span> : null}
                          {font.localizedFamily ? <span className="shrink-0 text-content-muted">· {font.localizedFamily}</span> : null}
                          {isRecent ? <span className="shrink-0 rounded bg-surface-control/70 px-1 text-ui-micro text-content-secondary">最近</span> : null}
                          {isFav ? <span className="shrink-0 rounded bg-accent/15 px-1 text-ui-micro text-accent-text">收藏</span> : null}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={isFav ? "取消收藏" : "收藏字体"}
                        title={isFav ? "取消收藏" : "收藏字体"}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFavoriteFont(font.id);
                        }}
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
                          isFav ? "text-accent-text hover:bg-surface-control" : "text-content-faint opacity-0 hover:bg-surface-control hover:text-content-secondary group-hover:opacity-100 focus-visible:opacity-100"
                        }`}
                      >
                        <Star size={13} fill={isFav ? "currentColor" : "none"} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
            {rows.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 text-content-faint">
                <Search size={18} />
                <span className="text-ui-small">没有找到匹配的字体</span>
              </div>
            ) : null}
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-line/70 bg-surface-panel/95 px-3 py-2 text-ui-micro text-content-faint">
            <span className="truncate">只列出系统已安装字体，不下载、不打包</span>
            <span className="shrink-0 text-content-muted">点击行选用 · ★ 收藏</span>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
