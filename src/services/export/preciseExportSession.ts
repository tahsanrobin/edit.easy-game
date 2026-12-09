/**
 * Glue between the export screen and the frame-accurate pipeline: which engine to use, how
 * progress is shown, when to fall back to the old engine, and when the finished file is deleted.
 * Kept out of the React component so it can be tested.
 */
import type { ExportPlan } from './codecLadder';
import {
  isPreciseExportResolution,
  type ExportPipelineFailure,
  type ExportPipelineResult,
  type PipelineProgress,
} from './exportPipeline';

/**
 * Off switch for the frame-accurate engine. Set to false to make every export use the previous
 * real-time engine again (no other change needed).
 */
export const PRECISE_EXPORT_ENABLED = true;

export type ExportEngine = 'precise' | 'legacy';

/** 720p and 1080p use the frame-accurate engine; 480p (no approved bitrate) uses the old one. */
export function chooseExportEngine(quality: string, enabled: boolean = PRECISE_EXPORT_ENABLED): ExportEngine {
  return enabled && isPreciseExportResolution(quality) ? 'precise' : 'legacy';
}

/**
 * Percentage for the progress bar: encoded frames only. Stays at 99% or below until the
 * written file has been read back and checked ('done'); only then 100%.
 */
export function progressPercent(p: PipelineProgress): number {
  if (p.phase === 'done') return 100;
  return Math.min(99, Math.floor(p.fraction * 100));
}

/** "~Ns" for the progress line: measured time left while frames are encoded, otherwise none. */
export function progressEtaSec(p: PipelineProgress): number | null {
  if (p.phase === 'done') return 0;
  if (p.phase !== 'rendering' || p.secondsLeft === null || !Number.isFinite(p.secondsLeft)) return null;
  return Math.max(0, Math.ceil(p.secondsLeft));
}

/**
 * Only "this browser/device cannot do it" results go to the old engine. Real errors (space,
 * storage, encoder failure) are shown as they are, never hidden behind a silent retry.
 */
export function shouldFallBackToLegacy(result: ExportPipelineResult): boolean {
  return !result.ok && (result.reason === 'no-webcodecs' || result.reason === 'unsupported-profile');
}

export function legacyFallbackNote(result: ExportPipelineFailure): string {
  return result.reason === 'no-webcodecs'
    ? 'This browser cannot export frame by frame, so compatibility mode (real-time recording) was used. Frames may be dropped on slow devices.'
    : `Frame-by-frame export is not available for this setting on this device (${result.message}) Compatibility mode (real-time recording) was used instead.`;
}

/** Joins notes for the existing single note box; null when there are none. */
export function joinNotes(...notes: Array<string | null | undefined>): string | null {
  const parts = notes.map((n) => n?.trim()).filter((n): n is string => Boolean(n));
  return parts.length ? parts.join(' ') : null;
}

/** "MP4 · H.264 High + AAC" for the Detected Format row. */
export function planFormatLabel(plan: ExportPlan): string {
  return `${plan.container.toUpperCase()} · ${plan.video.label}${plan.audio ? ` + ${plan.audio.label}` : ''}`;
}

/** How long a finished export file is kept after the export screen closes. */
export const FILE_RELEASE_DELAY_MS = 2 * 60 * 1000;

/**
 * Holds the finished file's release() and decides when to call it. The file stays on disk
 * while its download link may still be in use; it is deleted when the next export starts,
 * on Re-export, or FILE_RELEASE_DELAY_MS after the screen closes.
 */
export function createFileReleaser(
  timers: { set: (fn: () => void, ms: number) => unknown; clear: (id: unknown) => void } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  }
) {
  let pending: (() => Promise<void>) | null = null;
  let timer: unknown = null;

  const clearTimer = () => {
    if (timer !== null) {
      timers.clear(timer);
      timer = null;
    }
  };

  const releaseNow = async () => {
    clearTimer();
    const release = pending;
    pending = null;
    if (release) {
      try {
        await release();
      } catch {
        // Already deleted; the 6-hour stale cleanup covers anything left over
      }
    }
  };

  return {
    /** Keep this file until a release is triggered (any previously held file is released now). */
    hold(release: () => Promise<void>) {
      void releaseNow();
      pending = release;
    },
    releaseNow,
    /** Release after `ms` unless something releases sooner. */
    releaseLater(ms: number = FILE_RELEASE_DELAY_MS) {
      if (!pending) return;
      clearTimer();
      timer = timers.set(() => {
        timer = null;
        void releaseNow();
      }, ms);
    },
    get holding() {
      return pending !== null;
    },
  };
}

export type FileReleaser = ReturnType<typeof createFileReleaser>;
