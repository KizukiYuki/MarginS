import { bridge, describeError, type ParsedPreviewPacket } from "./bridge";
import { activePhotoOf, buildSceneRequest, useAppStore, type AppState } from "../store/useAppStore";
import type { PreviewRequest, Template } from "../types";

const templateKeyCache = new WeakMap<Template, string>();
let confirmedTemplateKey: string | null = null;

function templateKeyOf(t: Template): string {
  const cached = templateKeyCache.get(t);
  if (cached) return cached;
  const text = JSON.stringify(t);
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) {
    h = ((h << 5) + h) ^ text.charCodeAt(i);
  }
  const key = `${t.id}:${(h >>> 0).toString(36)}:${text.length}`;
  templateKeyCache.set(t, key);
  return key;
}

interface PendingJob {
  request: PreviewRequest;
  photoPath: string;
  startedAt: number;
}

export interface PreviewSchedulerDeps {
  render: (request: PreviewRequest) => Promise<ParsedPreviewPacket | null>;
  prepareUrl: (bytes: Uint8Array<ArrayBuffer>) => Promise<string>;
  revokeUrl: (url: string) => void;
  onPending: (photoPath: string) => void;
  onResult: (photoPath: string, header: PreviewHeaderLike, url: string, latencyMs: number) => void;
  onError: (message: string) => void;
  isCurrent: (photoPath: string, revision: number) => boolean;
}

type PreviewHeaderLike = NonNullable<ParsedPreviewPacket>["header"];

async function decodePreviewUrl(imageBytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const blob = new Blob([imageBytes], { type: "image/png" });
  const url = URL.createObjectURL(blob);
  try {
    if (typeof Image !== "undefined") {
      const img = new Image();
      img.src = url;
      if (typeof img.decode === "function") {
        await img.decode();
      } else {
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("预览图像解码失败"));
        });
      }
    } else if (typeof createImageBitmap !== "undefined") {
      const bitmap = await createImageBitmap(blob);
      bitmap.close();
    }
    return url;
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export class PreviewScheduler {
  private inFlight = false;
  private pending: PendingJob | null = null;
  private latestRevision = 0;

  constructor(private readonly deps: PreviewSchedulerDeps) {}

  enqueue(request: PreviewRequest, photoPath: string): void {
    this.latestRevision = Math.max(this.latestRevision, request.revision);
    this.pending = { request, photoPath, startedAt: performance.now() };
    this.pump();
  }

  reset(): void {
    this.latestRevision += 1;
    this.pending = null;
  }

  get pendingCount(): number {
    return (this.inFlight ? 1 : 0) + (this.pending ? 1 : 0);
  }

  private pump(): void {
    if (this.inFlight || !this.pending) return;
    const job = this.pending;
    this.pending = null;
    this.inFlight = true;
    this.deps.onPending(job.photoPath);

    void (async () => {
      try {
        const packet = await this.deps.render(job.request);
        if (!packet) return;
        const url = await this.deps.prepareUrl(packet.imageBytes);
        if (this.deps.isCurrent(job.photoPath, packet.header.revision) && packet.header.revision >= this.latestRevision) {
          this.deps.onResult(job.photoPath, packet.header, url, performance.now() - job.startedAt);
        } else {
          this.deps.revokeUrl(url);
        }
      } catch (err) {
        if (this.deps.isCurrent(job.photoPath, job.request.revision) && job.request.revision >= this.latestRevision) {
          this.deps.onError(describeError(err));
        }
      } finally {
        this.inFlight = false;
        this.pump();
      }
    })();
  }
}

const defaultScheduler = new PreviewScheduler({
  render: async (req) => {
    try {
      const packet = await bridge.renderPreview(req);
      const inline = req.scene.template;
      if (packet) {
        if (inline) confirmedTemplateKey = templateKeyOf(inline);
      }
      return packet;
    } catch (err) {
      if (String(err).includes("模板缓存未命中")) confirmedTemplateKey = null;
      throw err;
    }
  },
  prepareUrl: decodePreviewUrl,
  revokeUrl: (url) => URL.revokeObjectURL(url),
  onPending: (photoPath) => useAppStore.getState().setPreviewPending(photoPath),
  onResult: (photoPath, header, url, latencyMs) =>
    useAppStore.getState().setPreviewResult(photoPath, header, url, latencyMs),
  onError: (message) => useAppStore.getState().setPreviewError(message),
  isCurrent: (photoPath) => useAppStore.getState().activePath === photoPath,
});

export function schedulePreview(
  state: AppState,
  highBox: { w: number; h: number },
  interactive: boolean,
): void {
  const photo = activePhotoOf(state);
  if (!photo || !state.template) return;
  const highW = Math.max(64, Math.min(2560, Math.round(highBox.w || 1280)));
  const highH = Math.max(64, Math.min(2560, Math.round(highBox.h || 720)));
  const maxWidth = interactive ? Math.min(1280, highW) : highW;
  const maxHeight = interactive ? Math.min(720, highH) : highH;
  const idx = state.photos.findIndex((p) => p.path === photo.path);
  const revision = (state.__previewRevisionCounter ?? 0) + 1;
  useAppStore.setState({ __previewRevisionCounter: revision } as Partial<AppState>);
  const key = templateKeyOf(state.template);
  const canOmitTemplate = confirmedTemplateKey === key;
  const fullScene = buildSceneRequest(state, photo, true);
  let scenePayload: PreviewRequest["scene"] = fullScene;
  if (canOmitTemplate) {
    const { template: _tpl, ...rest } = fullScene;
    void _tpl;
    scenePayload = rest;
  }
  const request: PreviewRequest = {
    revision,
    photoPath: photo.path,
    templateKey: key,
    scene: scenePayload,
    maxWidth,
    maxHeight,
    neighborPaths: !interactive
      ? [state.photos[idx - 1]?.path, state.photos[idx + 1]?.path].filter((p): p is string => Boolean(p))
      : [],
  };
  defaultScheduler.enqueue(request, photo.path);
}

export const previewScheduler = defaultScheduler;

export function resetPreviewScheduler(): void {
  defaultScheduler.reset();
}
