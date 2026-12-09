/**
 * Frame clock for the frame-accurate export engine.
 *
 * Export is driven by a frame counter, never by wall-clock time: frame i is shown at exactly
 * i / fps seconds. Timestamps are integers in microseconds (the unit WebCodecs uses) and are
 * computed from the frame index each time, so rounding never accumulates over long videos.
 */

export const MICROSECONDS_PER_SECOND = 1_000_000;

/** Number of frames needed to cover `durationSec` at `fps` (the last partial frame counts). */
export function computeFrameCount(durationSec: number, fps: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || !(fps > 0)) return 0;
  // Tolerate float noise such as 10.000000001 s at 30 fps (would otherwise add a frame).
  return Math.max(1, Math.ceil(durationSec * fps - 1e-6));
}

/** Timeline time (seconds) that frame `index` shows. */
export function frameTimeSec(index: number, fps: number): number {
  return index / fps;
}

/** Presentation timestamp of frame `index`, in whole microseconds. */
export function frameTimestampUs(index: number, fps: number): number {
  return Math.round((index * MICROSECONDS_PER_SECOND) / fps);
}

/** Duration of frame `index` in whole microseconds, so consecutive frames tile exactly. */
export function frameDurationUs(index: number, fps: number): number {
  return frameTimestampUs(index + 1, fps) - frameTimestampUs(index, fps);
}

/** Total exported length in seconds for a given frame count (what the file will report). */
export function exportedDurationSec(frameCount: number, fps: number): number {
  return frameCount / fps;
}
