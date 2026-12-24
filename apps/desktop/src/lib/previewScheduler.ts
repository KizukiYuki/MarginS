import { bridge, describeError } from "./bridge";
import { activePhotoOf, buildSceneRequest, useAppStore, type AppState } from "../store/useAppStore";
import type { PreviewRequest } from "../types";

// Frontend half of latest-wins: at most one preview request is in flight; while
// it runs only the newest pending request is kept (intermediate requests are
// dropped). The backend also coalesces by revision.

interface PendingJob {
  request: PreviewRequest;
  photoPath: string;
  startedAt: number;
}

let inFlight = false;
let pending: PendingJob | null = null;
let latestRevision = 0;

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
  latestRevision += 1;
  const request: PreviewRequest = {
    revision: latestRevision,
    photoPath: photo.path,
    scene: buildSceneRequest(state, photo, true),
    maxWidth,
    maxHeight,
  };
  pending = {
    request,
    photoPath: photo.path,
    startedAt: performance.now(),
  };
  pump();
}

function pump(): void {
  if (inFlight || !pending) return;
  const job = pending;
  pending = null;
  inFlight = true;
  const store = useAppStore.getState();
  store.setPreviewPending(job.photoPath);

  void (async () => {
    try {
      const packet = await bridge.renderPreview(job.request);
      if (packet) {
        const cur = useAppStore.getState();
        // Discard frames that are no longer for the active photo or that were
        // superseded by a newer revision while in flight.
        if (cur.activePath === job.photoPath && packet.header.revision >= latestRevision) {
          const blob = new Blob([packet.imageBytes], { type: "image/jpeg" });
          const url = URL.createObjectURL(blob);
          cur.setPreviewResult(job.photoPath, packet.header, url, performance.now() - job.startedAt);
        }
      }
    } catch (err) {
      const cur = useAppStore.getState();
      if (job.request.revision >= latestRevision && cur.activePath === job.photoPath) {
        cur.setPreviewError(describeError(err));
      }
    } finally {
      inFlight = false;
      pump();
    }
  })();
}

/** Reset scheduling state (used when the session ends or for tests). */
export function resetPreviewScheduler(): void {
  latestRevision += 1;
  pending = null;
}
