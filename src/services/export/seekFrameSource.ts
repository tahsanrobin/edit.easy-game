/**
 * Exact-frame video source that works with any file the browser can play.
 *
 * For each output frame the engine first asks which video frames the compositor will need
 * (collectFrameRequests), then this source seeks a hidden, muted <video> per (file, use) to the
 * exact media time and waits until that frame is actually presented before drawing. Nothing is
 * played in real time, so a slow device makes export slower but never shows a wrong frame.
 *
 * This is the fallback path. The primary path decodes files with WebCodecs, which reads frames
 * in order instead of seeking for each one and is much faster.
 */
import type { VideoClip, TextOverlay, VfxLayer, MotionTrackData, StickerOverlay } from '../../types/editor';
import {
  renderTimelineFrame,
  type ExportFrameImage,
  type ExportFrameSource,
  type MediaCache,
} from '../videoCompositor';

export interface FrameRequest {
  clip: VideoClip;
  mediaTime: number;
  cacheKey: string;
}

export interface TimelineSnapshot {
  clips: VideoClip[];
  textOverlays: TextOverlay[];
  vfxLayers: VfxLayer[];
  motionTracks?: MotionTrackData[];
  stickerOverlays?: StickerOverlay[];
}

/**
 * Ask the compositor which video frames it needs for `timeSec`, by rendering once into a tiny
 * canvas with a recording frame source. The compositor decides transitions and overlay tracks,
 * so this stays correct for every feature without duplicating its logic.
 */
export function collectFrameRequests(
  timeSec: number,
  snapshot: TimelineSnapshot,
  cache: MediaCache,
  probeCtx: CanvasRenderingContext2D
): FrameRequest[] {
  const requests: FrameRequest[] = [];
  const recorder: ExportFrameSource = {
    getFrame(clip, mediaTime, cacheKey) {
      requests.push({ clip, mediaTime, cacheKey });
      return null;
    },
  };
  renderTimelineFrame(
    probeCtx,
    probeCtx.canvas.width,
    probeCtx.canvas.height,
    timeSec,
    snapshot.clips,
    snapshot.textOverlays,
    cache,
    true,
    true,
    snapshot.vfxLayers,
    {
      motionTracks: snapshot.motionTracks,
      stickerOverlays: snapshot.stickerOverlays,
      frameSource: recorder,
    }
  );
  return requests;
}

/** Seconds added to a seek target so float rounding never lands on the previous frame. */
const SEEK_EPSILON = 1e-4;
const FRAME_WAIT_TIMEOUT_MS = 4000;

function waitForEvent(target: EventTarget, type: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      target.removeEventListener(type, onEvent);
      resolve(false);
    }, timeoutMs);
    const onEvent = () => {
      clearTimeout(timer);
      target.removeEventListener(type, onEvent);
      resolve(true);
    };
    target.addEventListener(type, onEvent);
  });
}

export class SeekFrameSource implements ExportFrameSource {
  private readonly videos = new Map<string, HTMLVideoElement>();
  private readonly ready = new Map<string, number>();

  /** Make every requested frame current. Resolves once all are presented (or timed out). */
  async prepare(requests: FrameRequest[], signal?: AbortSignal): Promise<void> {
    for (const req of requests) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      await this.seekTo(req);
    }
  }

  getFrame(clip: VideoClip, mediaTime: number, cacheKey: string): ExportFrameImage | null {
    const video = this.videos.get(cacheKey);
    if (!video || video.readyState < 2 || !video.videoWidth) return null;
    void clip;
    void mediaTime;
    return { image: video, width: video.videoWidth, height: video.videoHeight };
  }

  dispose() {
    for (const video of this.videos.values()) {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // Element already released
      }
    }
    this.videos.clear();
    this.ready.clear();
  }

  private async getVideo(req: FrameRequest): Promise<HTMLVideoElement | null> {
    let video = this.videos.get(req.cacheKey);
    if (!video) {
      if (!req.clip.srcUrl) return null;
      video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = req.clip.srcUrl;
      this.videos.set(req.cacheKey, video);
    }
    if (video.readyState < 1) {
      const ok = await waitForEvent(video, 'loadedmetadata', FRAME_WAIT_TIMEOUT_MS);
      if (!ok) return null;
    }
    return video;
  }

  private async seekTo(req: FrameRequest) {
    const video = await this.getVideo(req);
    if (!video) return;
    const duration = Number.isFinite(video.duration) ? video.duration : req.clip.originalDuration;
    const target = Math.max(0, Math.min(req.mediaTime + SEEK_EPSILON, Math.max(0, duration - 0.001)));
    const last = this.ready.get(req.cacheKey);
    if (last !== undefined && Math.abs(last - target) < 1e-7 && video.readyState >= 2) return;

    // 'seeked' fires once the frame at the new position is available for drawImage. (Waiting
    // for requestVideoFrameCallback instead stalls: after a detached video has been drawn to a
    // canvas once, Chromium stops presenting its frames, so the callback never fires.)
    const seeked = waitForEvent(video, 'seeked', FRAME_WAIT_TIMEOUT_MS);
    video.currentTime = target;
    await seeked;
    if (video.readyState < 2) await waitForEvent(video, 'loadeddata', FRAME_WAIT_TIMEOUT_MS);
    this.ready.set(req.cacheKey, target);
  }
}
