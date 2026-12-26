import {
  AlertTriangle,
  ArrowRight,
  Crop as CropIcon,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Scan,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { schedulePreview } from "../lib/previewScheduler";
import { computeCropWindow, normalizeAngle, panCropComposition } from "../lib/cropGeometry";
import { useShortcutLabel } from "../lib/useShortcutLabel";
import CropDimmingMask, { computeHoleRect } from "./CropDimmingMask";
import CropOverlay from "./CropOverlay";
import QuickAngleSlider from "./QuickAngleSlider";
import { clampComposition, DEFAULT_COMPOSITION, useAppStore } from "../store/useAppStore";
import { selectPhotoByPath } from "../store/selectors";
import type { Composition, CoverTransform, PhotoResolved, TextResolved } from "../types";
import { Tooltip } from "./ui";

interface HitResult {
  x: number;
  y: number;
  inText: boolean;
  inPhoto: boolean;
  textLayerId?: string;
}

type DragState =
  | {
      mode: "pan";
      pointerId: number;
      startX: number;
      startY: number;
      startPanX: number;
      startPanY: number;
      moved: boolean;
    }
  | {
      mode: "composition" | "crop";
      pointerId: number;
      startClientX: number;
      startClientY: number;
      startCanvasX: number;
      startCanvasY: number;
      startComp: Composition;
      cover: CoverTransform;
      slotW: number;
      slotH: number;
      sourceW: number;
      sourceH: number;
      winW: number;
      winH: number;
      moved: boolean;
    };

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

function isLightHex(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return true;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55;
}

export default function CanvasStage() {
  const activePath = useAppStore((s) => s.activePath);
  const photo = useAppStore(selectPhotoByPath);
  const template = useAppStore((s) => s.template);
  const templateId = useAppStore((s) => s.templateId);
  const params = useAppStore((s) => s.params);
  const barsUnlinked = useAppStore((s) => s.barsUnlinked);
  const activeTextLayerId = useAppStore((s) => s.activeTextLayerId);
  const setActiveTextLayer = useAppStore((s) => s.setActiveTextLayer);
  const photoOverrides = useAppStore((s) => s.photoOverrides);
  const globalTextContent = useAppStore((s) => s.textContent);
  const layerTextStyles = useAppStore((s) => s.layerTextStyles);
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
  const customLogoInfo = useAppStore((s) => s.customLogoInfo);
  const setPhotoTextOverride = useAppStore((s) => s.setPhotoTextOverride);
  const textVisible = useAppStore((s) => s.textVisible);
  const textFont = useAppStore((s) => s.textFont);
  const textColor = useAppStore((s) => s.textColor);
  const textOpacity = useAppStore((s) => s.textOpacity);
  const textAutoFit = useAppStore((s) => s.textAutoFit);
  const textLetterSpacingEm = useAppStore((s) => s.textLetterSpacingEm);
  const author = useAppStore((s) => s.author);
  const cameraAliases = useAppStore((s) => s.cameraAliases);
  const cropDraft = useAppStore((s) => s.cropDraft);
  const cropActive = Boolean(cropDraft && cropDraft.path === activePath);
  const composition = useAppStore((s) =>
    s.cropDraft && s.cropDraft.path === s.activePath
      ? s.cropDraft.draft
      : s.activePath
        ? s.compositions[s.activePath] ?? DEFAULT_COMPOSITION
        : DEFAULT_COMPOSITION,
  );

  const previewUrl = useAppStore((s) => s.previewUrl);
  const previewHeader = useAppStore((s) => s.previewHeader);
  const previewPhotoPath = useAppStore((s) => s.previewPhotoPath);
  const previewLoading = useAppStore((s) => s.previewLoading);
  const previewError = useAppStore((s) => s.previewError);
  const previewLatencyMs = useAppStore((s) => s.previewLatencyMs);
  const canvasView = useAppStore((s) => s.canvasView);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setFitView = useAppStore((s) => s.setFitView);
  const setActualSize = useAppStore((s) => s.setActualSize);
  const setZoomValue = useAppStore((s) => s.setZoomValue);
  const stepZoomAction = useAppStore((s) => s.stepZoom);
  const setPan = useAppStore((s) => s.setPan);
  const setCompositionLive = useAppStore((s) => s.setCompositionLive);
  const commitInteraction = useAppStore((s) => s.commitInteraction);
  const updateCropDraft = useAppStore((s) => s.updateCropDraft);
  const commitCropDraft = useAppStore((s) => s.commitCropDraft);
  const cancelCropDraft = useAppStore((s) => s.cancelCropDraft);
  const enterCrop = useAppStore((s) => s.enterCrop);

  const viewportRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const wheelCommitTimer = useRef<number | null>(null);
  const inlineInputRef = useRef<HTMLInputElement>(null);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [highBox, setHighBox] = useState({ w: 1280, h: 720 });
  const [spaceDown, setSpaceDown] = useState(false);
  const [hoverRegion, setHoverRegion] = useState<"none" | "photo" | "text">("none");
  const [draggingMode, setDraggingMode] = useState<"pan" | "composition" | null>(null);
  const [inlineEdit, setInlineEdit] = useState<string | null>(null);
  const [inlineLayerId, setInlineLayerId] = useState<string | null>(null);
  const inlineInitialRef = useRef<string>("");
  const [quickInteracting, setQuickInteracting] = useState(false);
  const [quickDimMounted, setQuickDimMounted] = useState(false);
  const [quickDimVisible, setQuickDimVisible] = useState(false);

  const hasCurrentPreview = Boolean(previewUrl && previewHeader && previewPhotoPath === activePath);
  const header = hasCurrentPreview ? previewHeader : null;
  const layout = header?.layout ?? null;
  const canvasW = layout?.naturalCanvas.width ?? 1;
  const canvasH = layout?.naturalCanvas.height ?? 1;

  // --- Viewport measurement + high-resolution preview box -------------------
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(0, rect.width);
      const h = Math.max(0, rect.height);
      setViewport((prev) => (Math.abs(prev.w - w) < 0.5 && Math.abs(prev.h - h) < 0.5 ? prev : { w, h }));
      const availW = Math.max(120, w - 64);
      const availH = Math.max(100, h - 48);
      const dpr = window.devicePixelRatio || 1;
      let hw = Math.max(320, Math.round(availW * dpr));
      let hh = Math.max(200, Math.round(availH * dpr));
      const cap = 2560;
      const sc = Math.min(1, cap / Math.max(hw, hh));
      hw = Math.round(hw * sc);
      hh = Math.round(hh * sc);
      setHighBox((prev) => (prev.w === hw && prev.h === hh ? prev : { w: hw, h: hh }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // --- Preview scheduling: interactive frame immediately, hi-res after idle --
  useEffect(() => {
    if (!photo || !template) return;
    let cancelled = false;
    const lowTimer = window.setTimeout(() => {
      if (!cancelled) schedulePreview(useAppStore.getState(), highBox, true);
    }, 0);
    const idleTimer = window.setTimeout(() => {
      if (!cancelled) schedulePreview(useAppStore.getState(), highBox, false);
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(lowTimer);
      window.clearTimeout(idleTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    photo?.path,
    photo?.modifiedMs,
    templateId,
    template,
    params,
    globalTextContent,
    layerTextStyles,
    photoOverrides,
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
    customLogoInfo,
    textVisible,
    textFont,
    textColor,
    textOpacity,
    textAutoFit,
    textLetterSpacingEm,
    author,
    composition,
    cameraAliases,
    barsUnlinked,
    highBox.w,
    highBox.h,
  ]);

  const fitScale = useMemo(() => {
    if (!header || viewport.w <= 0) return 0.1;
    const availW = Math.max(40, viewport.w - 64);
    const availH = Math.max(40, viewport.h - 48);
    return Math.max(0.005, Math.min(availW / canvasW, availH / canvasH, 8));
  }, [header, viewport.w, viewport.h, canvasW, canvasH]);

  useEffect(() => {
    useAppStore.getState().setCanvasFitScale(fitScale);
  }, [fitScale]);

  const scale = canvasView.fit ? fitScale : canvasView.zoom;
  const dispW = canvasW * scale;
  const dispH = canvasH * scale;
  const panX = canvasView.fit ? 0 : canvasView.panX;
  const panY = canvasView.fit ? 0 : canvasView.panY;
  const imgLeft = viewport.w / 2 - dispW / 2 + panX;
  const imgTop = viewport.h / 2 - dispH / 2 + panY;

  const allTextLayers = useMemo(
    () => (layout?.layers.filter((l) => l.kind === "text") as TextResolved[] | undefined) ?? [],
    [layout],
  );
  const textLayer = useMemo(
    () => allTextLayers.find((t) => t.id === activeTextLayerId) ?? allTextLayers[0] ?? null,
    [allTextLayers, activeTextLayerId],
  );
  const photoLayer = useMemo(
    () => (layout?.layers.find((l) => l.kind === "photo") as PhotoResolved | undefined) ?? null,
    [layout],
  );
  const isCover = photoLayer?.fit === "cover" || (template ? template.layers.some((l) => l.type === "photo" && l.fit === "cover") : false);
  const textRect = header?.texts[0]?.textRect ?? null;

  const clientToCanvas = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } | null => {
      const el = imgRef.current;
      if (!el || canvasW <= 0) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return {
        x: ((clientX - rect.left) / rect.width) * canvasW,
        y: ((clientY - rect.top) / rect.height) * canvasH,
      };
    },
    [canvasW, canvasH],
  );

  const hitTest = useCallback(
    (clientX: number, clientY: number): HitResult | null => {
      const p = clientToCanvas(clientX, clientY);
      if (!p) return null;
      let inText = false;
      let inPhoto = false;
      let hitTextId: string | undefined;
      const padX = Math.max(4, canvasW * 0.004);
      const padY = Math.max(4, canvasH * 0.004);
      for (const tl of allTextLayers) {
        const b = tl.bounds;
        const boxHit = p.x >= b.x - padX && p.x <= b.x + b.w + padX && p.y >= b.y - padY && p.y <= b.y + b.h + padY;
        const rt = header?.texts.find((h) => h.id === tl.id)?.textRect ?? null;
        const rectHit = rt
          ? p.x >= rt.x - padX * 3 && p.x <= rt.x + rt.w + padX * 3 && p.y >= rt.y - padY * 3 && p.y <= rt.y + rt.h + padY * 3
          : false;
        if (boxHit || rectHit) {
          inText = true;
          hitTextId = tl.id;
          break;
        }
      }
      if (photoLayer) {
        const f = photoLayer.frame;
        inPhoto = p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h;
      }
      return { x: p.x, y: p.y, inText, inPhoto, ...(hitTextId ? { textLayerId: hitTextId } : {}) };
    },
    [clientToCanvas, allTextLayers, photoLayer, header, canvasW, canvasH],
  );

  // --- Inline caption editing ------------------------------------------------
  const beginInlineEdit = useCallback((layerArg?: TextResolved) => {
    const target = layerArg ?? textLayer;
    if (cropActive || !target || !photo) return;
    setActiveTab("text");
    setActiveTextLayer(target.id);
    setInlineLayerId(target.id);
    const initial = photoOverrides[photo.path]?.text?.[target.id]?.content ?? target.rawText;
    inlineInitialRef.current = initial;
    setInlineEdit(initial);
    suppressClickRef.current = true;
  }, [cropActive, textLayer, photo, photoOverrides, setActiveTab, setActiveTextLayer]);

  useEffect(() => {
    if (inlineEdit !== null) {
      const t = window.setTimeout(() => {
        inlineInputRef.current?.focus();
        inlineInputRef.current?.select();
      }, 20);
      return () => window.clearTimeout(t);
    }
  }, [inlineEdit !== null]);

  const commitInlineEdit = useCallback(() => {
    const st = useAppStore.getState();
    const lid = inlineLayerId ?? activeTextLayerId;
    if (inlineEdit !== null && inlineEdit !== inlineInitialRef.current && st.activePath && lid) {
      st.setPhotoTextOverride(st.activePath, lid, { content: inlineEdit });
    }
    setInlineEdit(null);
    setInlineLayerId(null);
  }, [inlineEdit, inlineLayerId, activeTextLayerId]);

  // --- Wheel handling (non-passive) -----------------------------------------
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (useAppStore.getState().exportOpen) return;
      const hit = hitTest(e.clientX, e.clientY);
      const store = useAppStore.getState();
      const view = store.canvasView;
      const curScale = view.fit ? fitScale : view.zoom;
      const zoomView = (factor: number) => {
        const next = Math.min(8, Math.max(0.05, curScale * factor));
        if (view.fit) {
          store.setPan(0, 0);
        }
        store.setZoomValue(next);
      };
      if (store.cropDraft && store.cropDraft.path === store.activePath && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (hit?.inPhoto) {
          const d = store.cropDraft.draft;
          store.updateCropDraft({ ...d, zoom: Math.min(8, Math.max(1, d.zoom * Math.exp(-e.deltaY * 0.0014))) });
          return;
        }
      }
      const covers = Boolean(
        hit &&
          isCover &&
          hit.inPhoto &&
          useAppStore.getState().previewHeader?.layout.layers.some((l) => l.kind === "photo" && l.fit === "cover"),
      );
      if (!e.ctrlKey && !e.metaKey && covers && hit) {
        e.preventDefault();
        const st = useAppStore.getState();
        if (!st.activePath) return;
        const cur = clampComposition(st.compositions[st.activePath] ?? DEFAULT_COMPOSITION);
        const factor = Math.exp(-e.deltaY * 0.0014);
        const next = { ...cur, zoom: Math.min(8, Math.max(1, cur.zoom * factor)) };
        st.setCompositionLive(next);
        if (wheelCommitTimer.current) window.clearTimeout(wheelCommitTimer.current);
        wheelCommitTimer.current = window.setTimeout(() => {
          wheelCommitTimer.current = null;
          useAppStore.getState().commitInteraction();
        }, 220);
        return;
      }
      e.preventDefault();
      zoomView(Math.exp(-e.deltaY * 0.0016));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [fitScale, hitTest, isCover]);

  useEffect(() => {
    return () => {
      if (wheelCommitTimer.current) {
        window.clearTimeout(wheelCommitTimer.current);
        commitInteraction();
      }
    };
  }, [commitInteraction]);

  // Flush uncommitted quick-slider changes on photo switch or unmount.
  useEffect(() => {
    setQuickInteracting(false);
    return () => {
      commitInteraction();
    };
  }, [activePath, commitInteraction]);

  useEffect(() => {
    if (quickInteracting && cropActive === false && inlineEdit === null) {
      setQuickDimMounted(true);
      const raf = window.requestAnimationFrame(() => setQuickDimVisible(true));
      return () => window.cancelAnimationFrame(raf);
    }
    setQuickDimVisible(false);
    const t = window.setTimeout(() => setQuickDimMounted(false), 200);
    return () => window.clearTimeout(t);
  }, [quickInteracting, cropActive, inlineEdit]);

  // --- Space-to-pan key tracking --------------------------------------------
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (useAppStore.getState().recordingActionId != null) return;
      if (e.code === "Space" && !isEditableTarget(e.target)) {
        e.preventDefault();
        setSpaceDown(true);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceDown(false);
    };
    const blur = () => setSpaceDown(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  // --- Pointer handlers ------------------------------------------------------
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (inlineEdit !== null) return;
    const el = viewportRef.current;
    if (!el) return;
    // Pan with Space + drag or middle mouse button.
    if (spaceDown || e.button === 1) {
      e.preventDefault();
      suppressClickRef.current = false;
      const startComp = { ...canvasView };
      dragRef.current = {
        mode: "pan",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: startComp.fit ? 0 : startComp.panX,
        startPanY: startComp.fit ? 0 : startComp.panY,
        moved: false,
      };
      if (startComp.fit) {
        setPan(0, 0);
        setZoomValue(fitScale);
      }
      setDraggingMode("pan");
      el.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit || !photo) return;
    if (cropActive && hit.inPhoto && hasCurrentPreview) {
      e.preventDefault();
      suppressClickRef.current = false;
      const comp = clampComposition(composition);
      const win = computeCropWindow(photo.width, photo.height, photo.width / photo.height, comp);
      dragRef.current = {
        mode: "crop",
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCanvasX: hit.x,
        startCanvasY: hit.y,
        startComp: comp,
        cover: photoLayer?.cover ? { ...photoLayer.cover } : { srcX: 0, srcY: 0, srcW: photo.width, srcH: photo.height },
        slotW: photoLayer?.frame.w ?? win.cropW,
        slotH: photoLayer?.frame.h ?? win.cropH,
        sourceW: photo.width,
        sourceH: photo.height,
        winW: win.cropW,
        winH: win.cropH,
        moved: false,
      };
      setDraggingMode("composition");
      el.setPointerCapture(e.pointerId);
      return;
    }
    if (isCover && hit.inPhoto && photoLayer?.cover && hasCurrentPreview) {
      e.preventDefault();
      suppressClickRef.current = false;
      const comp = clampComposition(composition);
      dragRef.current = {
        mode: "composition",
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCanvasX: hit.x,
        startCanvasY: hit.y,
        startComp: comp,
        cover: { ...photoLayer.cover },
        slotW: photoLayer.frame.w,
        slotH: photoLayer.frame.h,
        sourceW: photo.width,
        sourceH: photo.height,
        winW: photoLayer.cover.srcW,
        winH: photoLayer.cover.srcH,
        moved: false,
      };
      setDraggingMode("composition");
      setActiveTab("photo");
      el.setPointerCapture(e.pointerId);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      if (!spaceDown) {
        const hit = hitTest(e.clientX, e.clientY);
        const region = hit?.inText ? "text" : hit?.inPhoto ? "photo" : "none";
        setHoverRegion((prev) => (prev === region ? prev : region));
      }
      return;
    }
    if (drag.pointerId !== e.pointerId) return;
    if (drag.mode === "pan") {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;
      setPan(drag.startPanX + dx, drag.startPanY + dy);
    } else if (drag.mode === "crop") {
      const p = clientToCanvas(e.clientX, e.clientY);
      if (!p || !photo) return;
      const dxCanvas = p.x - drag.startCanvasX;
      const dyCanvas = p.y - drag.startCanvasY;
      updateCropDraft(panCropComposition(
        drag.startComp,
        dxCanvas,
        dyCanvas,
        drag.slotW,
        drag.slotH,
        drag.winW,
        drag.winH,
        drag.sourceW,
        drag.sourceH,
      ));
    } else {
      const p = clientToCanvas(e.clientX, e.clientY);
      if (!p) return;
      if (Math.abs(e.clientX - drag.startClientX) > 2 || Math.abs(e.clientY - drag.startClientY) > 2) {
        drag.moved = true;
      }
      if (!drag.moved) return;
      const dxCanvas = p.x - drag.startCanvasX;
      const dyCanvas = p.y - drag.startCanvasY;
      const deltaX = -(dxCanvas * (drag.cover.srcW / drag.slotW)) / drag.sourceW;
      const deltaY = -(dyCanvas * (drag.cover.srcH / drag.slotH)) / drag.sourceH;
      const next: Composition = {
        zoom: drag.startComp.zoom,
        centerX: Math.min(1, Math.max(0, drag.startComp.centerX + deltaX)),
        centerY: Math.min(1, Math.max(0, drag.startComp.centerY + deltaY)),
        angle: drag.startComp.angle,
        cropRatio: drag.startComp.cropRatio,
      };
      setCompositionLive(next);
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    try {
      viewportRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (drag.mode === "composition" || drag.mode === "crop") {
      if (drag.moved) {
        commitInteraction();
        suppressClickRef.current = true;
      }
    } else if (drag.moved) {
      suppressClickRef.current = true;
    }
    dragRef.current = null;
    setDraggingMode(null);
  };

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit) return;
    if (hit.inText) {
      if (hit.textLayerId) setActiveTextLayer(hit.textLayerId);
      else setActiveTab("text");
    }
    else if (hit.inPhoto) setActiveTab("photo");
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const hit = hitTest(e.clientX, e.clientY);
    const targetLayer = (hit?.textLayerId ? allTextLayers.find((t) => t.id === hit.textLayerId) : undefined) ?? textLayer;
    if (hit?.inText && targetLayer) {
      e.preventDefault();
      e.stopPropagation();
      beginInlineEdit(targetLayer);
    }
  };

  // --- Zoom buttons ----------------------------------------------------------
  const stepZoom = (factor: number) => {
    if (canvasView.fit) setPan(0, 0);
    stepZoomAction(factor);
  };

  const zoomPct = Math.round(scale * 100);
  const showSpinner = !hasCurrentPreview && !previewError;
  const customizedComp = Boolean(composition && (composition.cropRatio != null || Math.abs(composition.angle ?? 0) > 1e-4));
  const cropShortcutLabel = useShortcutLabel("crop.toggle");
  const quickHole = computeHoleRect(photoLayer?.frame ?? null, { left: imgLeft, top: imgTop, width: dispW, height: dispH }, { width: canvasW, height: canvasH });

  const editLayer = (inlineLayerId ? allTextLayers.find((t) => t.id === inlineLayerId) : undefined) ?? textLayer;
  const inlineBox = (() => {
    if (inlineEdit === null || !editLayer || !hasCurrentPreview) return null;
    const b = editLayer.bounds;
    return {
      left: imgLeft + b.x * scale,
      top: imgTop + b.y * scale,
      width: Math.max(120, b.w * scale),
      height: Math.max(28, b.h * scale),
      fontSize: Math.max(12, Math.min(44, textLayer.size * scale)),
    };
  })();

  const cursor = spaceDown
    ? draggingMode === "pan"
      ? "grabbing"
      : "grab"
    : draggingMode === "composition"
      ? "grabbing"
      : (isCover || cropActive) && hoverRegion === "photo" && hasCurrentPreview
        ? "grab"
        : hoverRegion === "text"
          ? "text"
          : "default";

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-surface-app">
      <div
        ref={viewportRef}
        className="checker-bg relative min-h-0 flex-1 overflow-hidden"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      >
        {hasCurrentPreview && previewUrl && layout ? (
          <img
            ref={imgRef}
            src={previewUrl}
            alt="边框预览"
            draggable={false}
            className="preview-shadow absolute max-w-none select-none rounded-[2px]"
            style={{ left: imgLeft, top: imgTop, width: dispW, height: dispH }}
          />
        ) : null}

        {showSpinner ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-surface-panel/90 shadow-float">
              <Loader2 size={22} className="spin-slow text-accent-text" />
            </div>
            <div className="text-ui-small text-content-muted">正在生成预览…</div>
          </div>
        ) : null}

        {previewError ? (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="max-w-[420px] rounded-2xl border border-danger-border bg-surface-panel/95 p-5 shadow-panel">
              <div className="flex items-center gap-2 text-ui-body font-semibold text-danger">
                <AlertTriangle size={16} /> 预览生成失败
              </div>
              <div className="mt-2 break-words text-ui-small leading-relaxed text-content-secondary">{previewError}</div>
              <button
                type="button"
                className="btn-secondary mt-4"
                onClick={() => {
                  useAppStore.getState().setPreviewError("");
                  schedulePreview(useAppStore.getState(), highBox, false);
                }}
              >
                <RefreshCw size={13} /> 重试
              </button>
            </div>
          </div>
        ) : null}

        {/* Inline caption editor */}
        {inlineBox && inlineEdit !== null ? (
          <input
            ref={inlineInputRef}
            type="text"
            value={inlineEdit}
            onChange={(e) => setInlineEdit(e.target.value)}
            onBlur={commitInlineEdit}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitInlineEdit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setInlineEdit(null);
                setInlineLayerId(null);
              }
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="absolute z-20 rounded-lg border-2 border-accent px-2 text-center font-medium shadow-panel ring-2 ring-accent/20 outline-none backdrop-blur-sm"
            style={{
              left: inlineBox.left,
              top: inlineBox.top,
              width: inlineBox.width,
              height: inlineBox.height,
              fontSize: inlineBox.fontSize,
              lineHeight: `${inlineBox.height}px`,
              fontFamily: `'${textFont.family}', 'Segoe Print', 'Microsoft YaHei', sans-serif`,
              color: editLayer?.color ?? textColor,
              // Keep the editor legible over both black cinema bars and white paper.
              background: isLightHex(editLayer?.color ?? textColor) ? "rgba(12, 13, 15, 0.84)" : "rgba(255, 255, 255, 0.92)",
              caretColor: "rgb(var(--accent))",
            }}
            aria-label="编辑画布文字"
          />
        ) : null}

        {/* Warnings */}
        {layout && layout.warnings.length > 0 ? (
          <div className="pointer-events-none absolute left-3 top-3 z-10 flex max-w-[70%] flex-col gap-1.5">
            {layout.warnings.map((w) => (
              <div
                key={w.code}
                className="flex items-center gap-1.5 rounded-lg border border-warning-border bg-surface-app/85 px-2.5 py-1.5 text-ui-caption text-warning shadow backdrop-blur"
              >
                <AlertTriangle size={12} className="shrink-0" />
                <span>{w.message}</span>
              </div>
            ))}
          </div>
        ) : null}

        {/* Updating indicator while previous frame is still shown */}
        {previewLoading && hasCurrentPreview ? (
          <div className="pointer-events-none absolute right-3 top-3 z-10 flex items-center gap-1.5 rounded-full border border-line bg-surface-app/80 px-2.5 py-1 text-ui-caption text-content-secondary shadow backdrop-blur">
            <Loader2 size={11} className="spin-slow text-accent-text" /> 正在细化
          </div>
        ) : null}

        <CropOverlay
          active={cropActive}
          composition={composition}
          sourceWidth={photo?.width ?? 1}
          sourceHeight={photo?.height ?? 1}
          defaultRatio={isCover ? (photoLayer ? photoLayer.frame.w / Math.max(1, photoLayer.frame.h) : (photo?.width ?? 1) / (photo?.height ?? 1)) : (photo?.width ?? 1) / (photo?.height ?? 1)}
          frame={photoLayer?.frame ?? null}
          viewport={viewport}
          imgRect={{ left: imgLeft, top: imgTop, width: dispW, height: dispH }}
          naturalCanvas={{ width: canvasW, height: canvasH }}
          onChange={(patch) => updateCropDraft(patch)}
          onCommit={commitCropDraft}
          onCancel={cancelCropDraft}
        />

        {/* Quick angle dimming during direct rotation (non-crop-draft) */}
        {!cropActive && quickDimMounted && quickHole && viewport.w > 0 ? (
          <div
            className="pointer-events-none absolute inset-0 z-10 transition-opacity"
            style={{ opacity: quickDimVisible ? 1 : 0, transitionDuration: "170ms" }}
            data-testid="quick-rotate-dim"
          >
            <CropDimmingMask viewport={viewport} hole={quickHole} alpha={0.45} />
          </div>
        ) : null}

        {/* Quick angle slider or inline edit hint */}
        {cropActive ? null : inlineEdit !== null ? (
          <div className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-line bg-surface-app/90 px-3 py-1.5 text-ui-caption text-content-secondary">
            Enter 确认 · Esc 取消
          </div>
        ) : hasCurrentPreview ? (
          <QuickAngleSlider
            angle={normalizeAngle(composition.angle ?? 0)}
            onAngleLive={(angle) => {
              if (!photo) return;
              setCompositionLive(clampComposition({ ...composition, angle }));
            }}
            onCommit={commitInteraction}
            onOpenCrop={() => enterCrop()}
            onInteractingChange={setQuickInteracting}
          />
        ) : null}
      </div>

      {/* Status bar */}
      <div className="flex min-h-[36px] shrink-0 items-center justify-between gap-3 border-t border-line/70 bg-surface-panel/95 px-3 py-1 text-ui-caption text-content-muted">
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip content={cropActive ? "确认裁切与旋转（Enter）" : `裁切与旋转（${cropShortcutLabel}）`}>
            <button
              type="button"
              onClick={() => (cropActive ? commitCropDraft() : enterCrop())}
              disabled={!photo}
              className={`inline-flex min-h-[26px] items-center gap-1 border px-2.5 transition-colors ${
                cropActive ? "border-accent bg-accent text-on-accent" : "border-line text-content-secondary hover:bg-surface-panel"
              }`}
            >
              <CropIcon size={12} /> {cropActive ? "完成裁切" : "裁切"}
            </button>
          </Tooltip>
          <Tooltip content="适合窗口（0）">
            <button
              type="button"
              onClick={setFitView}
              className={`inline-flex min-h-[24px] items-center gap-1 rounded-md px-2 transition-colors ${
                canvasView.fit ? "bg-surface-control text-content-primary" : "text-content-secondary hover:bg-surface-control hover:text-content-primary"
              }`}
            >
              <Scan size={12} /> 适合窗口
            </button>
          </Tooltip>
          <Tooltip content="实际像素比例（1）">
            <button
              type="button"
              onClick={setActualSize}
              className={`inline-flex min-h-[24px] items-center rounded-md px-2 font-mono text-ui-caption transition-colors ${
                !canvasView.fit && Math.abs(canvasView.zoom - 1) < 0.001
                  ? "bg-surface-control text-content-primary"
                  : "text-content-secondary hover:bg-surface-control hover:text-content-primary"
              }`}
            >
              100%
            </button>
          </Tooltip>
          <Tooltip content="缩小视图（Ctrl+-）">
            <button type="button" className="icon-btn min-h-6 min-w-6" onClick={() => stepZoom(1 / 1.25)} aria-label="缩小视图">
              <Minus size={12} />
            </button>
          </Tooltip>
          <span className="w-[42px] text-center font-mono text-ui-caption text-content-secondary" title="当前显示缩放比例">
            {zoomPct}%
          </span>
          <Tooltip content="放大视图（Ctrl+=）">
            <button type="button" className="icon-btn min-h-6 min-w-6" onClick={() => stepZoom(1.25)} aria-label="放大视图">
              <Plus size={12} />
            </button>
          </Tooltip>
        </div>

        <div className="flex min-w-0 items-center justify-center gap-1.5 truncate">
          {photo ? (
            <>
              <span className="font-mono text-ui-caption text-content-secondary">
                {photo.width}×{photo.height}
              </span>
              <ArrowRight size={12} className="shrink-0 text-content-faint" />
              {layout ? (
                <span className="font-mono text-ui-caption text-content-primary">
                  {layout.naturalCanvas.width}×{layout.naturalCanvas.height}
                </span>
              ) : (
                <span className="font-mono text-ui-caption text-content-faint">计算中…</span>
              )}
              {customizedComp ? (
                <span className="chip-muted ml-1 hidden lg:inline-flex">自定义裁切{(composition.angle ?? 0) !== 0 ? ` · ${(composition.angle ?? 0).toFixed(1)}°` : ""}</span>
              ) : isCover ? (
                <span className="chip-muted ml-1 hidden lg:inline-flex">裁切构图</span>
              ) : (
                <span className="chip-muted ml-1 hidden lg:inline-flex">完整保留原图</span>
              )}
            </>
          ) : (
            <span>未选择照片</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2 font-mono text-ui-micro text-content-faint">
          {header ? (
            <>
              <span className="hidden xl:inline">
                预览 {header.width}×{header.height}
              </span>
              <span className="text-content-faint">·</span>
              <span title="预览帧端到端耗时">{previewLatencyMs != null ? `${Math.round(previewLatencyMs)} ms` : "—"}</span>
              <span className="text-content-faint">·</span>
              <span className="hidden xl:inline">GPU {Math.round(header.timings.gpuMs)} ms</span>
            </>
          ) : (
            <span>预览准备中</span>
          )}
        </div>
      </div>
    </section>
  );
}
