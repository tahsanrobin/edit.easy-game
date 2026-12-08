import type {
  MotionTrackAlgorithm,
  MotionTrackAttachment,
  MotionTrackData,
  MotionTrackPoint,
  MotionTrackRegion,
  Project,
  StickerOverlay,
} from '../types/editor';
import { DEFAULT_MOTION_TRACK_REGION } from '../data/presets';

export const MIN_TEXTURE_VARIANCE = 14;
export const FRAME_BOUNDARY_MARGIN = 0.015;
export const ANALYSIS_TARGET_WIDTH = 320;

export interface LumaPatch {
  cx: number;
  cy: number;
  radius: number;
  size: number;
  values: Float32Array;
  mean: number;
  variance: number;
  energy: number;
}

export interface PatchMatchResult {
  x: number;
  y: number;
  score: number;
}

export interface TrackStepInput {
  prevLuma: Float32Array;
  currLuma: Float32Array;
  width: number;
  height: number;
  prevX: number;
  prevY: number;
  patchRadiusNorm: number;
  searchRadiusNorm: number;
  algorithm: MotionTrackAlgorithm;
  confidenceThreshold: number;
}

export interface TrackStepResult {
  ok: boolean;
  x: number;
  y: number;
  confidence: number;
  failureReason?: string;
}

export interface EvaluatedTrackSample {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  confidence: number;
  hasValidPoints: boolean;
  withinTrackedRange: boolean;
}

export interface ClipSpanLike {
  clip: { id: string };
  start: number;
  end: number;
  duration: number;
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(0, Math.min(1, v));
}

export function createDefaultMotionTrack(
  clipId: string,
  name: string,
  anchorTime = 0,
  region: MotionTrackRegion = DEFAULT_MOTION_TRACK_REGION,
  algorithm: MotionTrackAlgorithm = 'ncc'
): MotionTrackData {
  const now = Date.now();
  return {
    id: `trk_${now}_${Math.random().toString(36).slice(2, 6)}`,
    clipId,
    name,
    algorithm,
    region: {
      centerX: clamp01(region.centerX),
      centerY: clamp01(region.centerY),
      patchRadiusNorm: Math.max(0.04, Math.min(0.18, region.patchRadiusNorm)),
      searchRadiusNorm: Math.max(0.08, Math.min(0.32, region.searchRadiusNorm)),
    },
    sampleFps: 15,
    confidenceThreshold: 0.45,
    anchorTime: Math.max(0, Number(anchorTime.toFixed(3))),
    points: [
      {
        time: Math.max(0, Number(anchorTime.toFixed(3))),
        x: clamp01(region.centerX),
        y: clamp01(region.centerY),
        confidence: 1,
        manual: true,
      },
    ],
    status: 'idle',
    createdAt: now,
    updatedAt: now,
  };
}

export function rgbaToLumaBuffer(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  target?: Float32Array
): Float32Array {
  const count = Math.max(0, width * height);
  const out = target && target.length >= count ? target : new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const idx = i * 4;
    out[i] = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
  }
  return out;
}

export interface ThrottledTrackingProgressEmitterOptions<T extends { progress: number }> {
  minIntervalMs?: number;
  minProgressDelta?: number;
  nowFn?: () => number;
  onEmit: (payload: T) => void;
}

/**
 * Coalesces per-frame motion tracking progress callbacks so React state and
 * storage aren't flooded at 15-30Hz while still flushing the latest snapshot
 * immediately when paused, cancelled, or completed.
 */
export function createThrottledTrackingProgressEmitter<T extends { progress: number }>(
  options: ThrottledTrackingProgressEmitterOptions<T>
) {
  const minIntervalMs = options.minIntervalMs ?? 240;
  const minProgressDelta = options.minProgressDelta ?? 8;
  const nowFn = options.nowFn ?? (() => Date.now());
  let lastEmitTime = -Infinity;
  let lastEmitProgress = -Infinity;
  let pending: T | null = null;
  let hasEmitted = false;

  const emitNow = (payload: T) => {
    lastEmitTime = nowFn();
    lastEmitProgress = payload.progress;
    pending = null;
    hasEmitted = true;
    options.onEmit(payload);
  };

  return {
    push(payload: T): boolean {
      const now = nowFn();
      const timeReady = !hasEmitted || now - lastEmitTime >= minIntervalMs;
      const deltaReady = Math.abs(payload.progress - lastEmitProgress) >= minProgressDelta;
      if (timeReady || deltaReady || payload.progress >= 100) {
        emitNow(payload);
        return true;
      }
      pending = payload;
      return false;
    },
    flush(): boolean {
      if (!pending) return false;
      emitNow(pending);
      return true;
    },
    clear() {
      pending = null;
    },
    hasPending() {
      return pending !== null;
    },
  };
}

export function extractLumaPatch(
  luma: Float32Array,
  width: number,
  height: number,
  cxPx: number,
  cyPx: number,
  radiusPx: number
): LumaPatch {
  const r = Math.max(2, Math.round(radiusPx));
  const size = r * 2 + 1;
  const total = size * size;
  const values = new Float32Array(total);
  const centerX = Math.round(cxPx);
  const centerY = Math.round(cyPx);

  let sum = 0;
  let k = 0;
  for (let dy = -r; dy <= r; dy++) {
    const sy = Math.max(0, Math.min(height - 1, centerY + dy));
    const rowOffset = sy * width;
    for (let dx = -r; dx <= r; dx++) {
      const sx = Math.max(0, Math.min(width - 1, centerX + dx));
      const val = luma[rowOffset + sx];
      values[k++] = val;
      sum += val;
    }
  }

  const mean = sum / total;
  let energy = 0;
  for (let i = 0; i < total; i++) {
    const diff = values[i] - mean;
    energy += diff * diff;
  }
  const variance = energy / total;

  return {
    cx: centerX,
    cy: centerY,
    radius: r,
    size,
    values,
    mean,
    variance,
    energy,
  };
}

export function scoreCandidatePatch(
  template: LumaPatch,
  currLuma: Float32Array,
  width: number,
  height: number,
  candCx: number,
  candCy: number,
  algorithm: MotionTrackAlgorithm
): number {
  const r = template.radius;
  const total = template.values.length;

  if (algorithm === 'sad') {
    let absDiffSum = 0;
    let k = 0;
    for (let dy = -r; dy <= r; dy++) {
      const sy = Math.max(0, Math.min(height - 1, candCy + dy));
      const rowOffset = sy * width;
      for (let dx = -r; dx <= r; dx++) {
        const sx = Math.max(0, Math.min(width - 1, candCx + dx));
        absDiffSum += Math.abs(template.values[k++] - currLuma[rowOffset + sx]);
      }
    }
    const meanAbsDiff = absDiffSum / total;
    return Math.max(0, Math.min(1, 1 - meanAbsDiff / 128));
  }

  // NCC (Zero-Mean Normalized Cross-Correlation)
  if (template.energy <= 1e-3) return 0;

  let sumCand = 0;
  for (let dy = -r; dy <= r; dy++) {
    const sy = Math.max(0, Math.min(height - 1, candCy + dy));
    const rowOffset = sy * width;
    for (let dx = -r; dx <= r; dx++) {
      const sx = Math.max(0, Math.min(width - 1, candCx + dx));
      sumCand += currLuma[rowOffset + sx];
    }
  }
  const meanCand = sumCand / total;

  let dot = 0;
  let candEnergy = 0;
  let k = 0;
  for (let dy = -r; dy <= r; dy++) {
    const sy = Math.max(0, Math.min(height - 1, candCy + dy));
    const rowOffset = sy * width;
    for (let dx = -r; dx <= r; dx++) {
      const sx = Math.max(0, Math.min(width - 1, candCx + dx));
      const da = template.values[k++] - template.mean;
      const db = currLuma[rowOffset + sx] - meanCand;
      dot += da * db;
      candEnergy += db * db;
    }
  }

  const denom = Math.sqrt(template.energy * candEnergy);
  if (denom <= 1e-4) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

function parabolicSubpixelOffset(sNeg: number, sZero: number, sPos: number): number {
  const denom = 2 * (sNeg - 2 * sZero + sPos);
  if (Math.abs(denom) < 1e-6) return 0;
  const delta = (sNeg - sPos) / denom;
  if (!Number.isFinite(delta)) return 0;
  return Math.max(-0.5, Math.min(0.5, delta));
}

export function matchPatchInWindow(
  template: LumaPatch,
  currLuma: Float32Array,
  width: number,
  height: number,
  centerCxPx: number,
  centerCyPx: number,
  searchRadiusPx: number,
  algorithm: MotionTrackAlgorithm
): PatchMatchResult {
  const r = template.radius;
  const searchR = Math.max(4, Math.round(searchRadiusPx));
  const minX = Math.min(width - 1, Math.max(0, r));
  const maxX = Math.max(minX, width - 1 - r);
  const minY = Math.min(height - 1, Math.max(0, r));
  const maxY = Math.max(minY, height - 1 - r);

  const startX = Math.max(minX, Math.round(centerCxPx - searchR));
  const endX = Math.min(maxX, Math.round(centerCxPx + searchR));
  const startY = Math.max(minY, Math.round(centerCyPx - searchR));
  const endY = Math.min(maxY, Math.round(centerCyPx + searchR));

  const coarseStep = searchR >= 18 ? 2 : 1;
  let bestX = Math.max(minX, Math.min(maxX, Math.round(centerCxPx)));
  let bestY = Math.max(minY, Math.min(maxY, Math.round(centerCyPx)));
  let bestScore = -1;

  for (let cy = startY; cy <= endY; cy += coarseStep) {
    for (let cx = startX; cx <= endX; cx += coarseStep) {
      const s = scoreCandidatePatch(template, currLuma, width, height, cx, cy, algorithm);
      if (s > bestScore) {
        bestScore = s;
        bestX = cx;
        bestY = cy;
      }
    }
  }

  if (coarseStep > 1) {
    const fineMinX = Math.max(minX, bestX - coarseStep);
    const fineMaxX = Math.min(maxX, bestX + coarseStep);
    const fineMinY = Math.max(minY, bestY - coarseStep);
    const fineMaxY = Math.min(maxY, bestY + coarseStep);
    for (let cy = fineMinY; cy <= fineMaxY; cy++) {
      for (let cx = fineMinX; cx <= fineMaxX; cx++) {
        const s = scoreCandidatePatch(template, currLuma, width, height, cx, cy, algorithm);
        if (s > bestScore) {
          bestScore = s;
          bestX = cx;
          bestY = cy;
        }
      }
    }
  }

  // Parabolic sub-pixel refinement inside search bounds
  let subX = 0;
  let subY = 0;
  if (bestX - 1 >= minX && bestX + 1 <= maxX) {
    const sL = scoreCandidatePatch(template, currLuma, width, height, bestX - 1, bestY, algorithm);
    const sR = scoreCandidatePatch(template, currLuma, width, height, bestX + 1, bestY, algorithm);
    subX = parabolicSubpixelOffset(sL, bestScore, sR);
  }
  if (bestY - 1 >= minY && bestY + 1 <= maxY) {
    const sU = scoreCandidatePatch(template, currLuma, width, height, bestX, bestY - 1, algorithm);
    const sD = scoreCandidatePatch(template, currLuma, width, height, bestX, bestY + 1, algorithm);
    subY = parabolicSubpixelOffset(sU, bestScore, sD);
  }

  return {
    x: bestX + subX,
    y: bestY + subY,
    score: Math.max(0, Math.min(1, bestScore)),
  };
}

export function trackStepPixelBuffer(input: TrackStepInput): TrackStepResult {
  const {
    prevLuma,
    currLuma,
    width,
    height,
    prevX,
    prevY,
    patchRadiusNorm,
    searchRadiusNorm,
    algorithm,
    confidenceThreshold,
  } = input;

  if (width < 16 || height < 16) {
    return {
      ok: false,
      x: clamp01(prevX),
      y: clamp01(prevY),
      confidence: 0,
      failureReason: 'Analysis frame dimensions too small for tracking',
    };
  }

  if (
    prevX < FRAME_BOUNDARY_MARGIN ||
    prevX > 1 - FRAME_BOUNDARY_MARGIN ||
    prevY < FRAME_BOUNDARY_MARGIN ||
    prevY > 1 - FRAME_BOUNDARY_MARGIN
  ) {
    return {
      ok: false,
      x: clamp01(prevX),
      y: clamp01(prevY),
      confidence: 0,
      failureReason: 'Tracked point reached frame boundary',
    };
  }

  const minDim = Math.min(width, height);
  const patchRadiusPx = Math.max(4, Math.min(36, Math.round(minDim * patchRadiusNorm)));
  const searchRadiusPx = Math.max(
    patchRadiusPx + 2,
    Math.min(Math.floor(minDim * 0.45), Math.round(minDim * searchRadiusNorm))
  );

  const prevCxPx = prevX * width;
  const prevCyPx = prevY * height;
  const template = extractLumaPatch(prevLuma, width, height, prevCxPx, prevCyPx, patchRadiusPx);

  if (template.variance < MIN_TEXTURE_VARIANCE) {
    return {
      ok: false,
      x: clamp01(prevX),
      y: clamp01(prevY),
      confidence: 0,
      failureReason: 'Low texture in tracking region — pick a high-contrast edge or corner',
    };
  }

  const match = matchPatchInWindow(
    template,
    currLuma,
    width,
    height,
    prevCxPx,
    prevCyPx,
    searchRadiusPx,
    algorithm
  );

  const nextX = clamp01(match.x / width);
  const nextY = clamp01(match.y / height);

  if (
    nextX < FRAME_BOUNDARY_MARGIN ||
    nextX > 1 - FRAME_BOUNDARY_MARGIN ||
    nextY < FRAME_BOUNDARY_MARGIN ||
    nextY > 1 - FRAME_BOUNDARY_MARGIN
  ) {
    return {
      ok: false,
      x: nextX,
      y: nextY,
      confidence: match.score,
      failureReason: 'Tracked point exited frame boundary',
    };
  }

  if (match.score < confidenceThreshold) {
    return {
      ok: false,
      x: nextX,
      y: nextY,
      confidence: match.score,
      failureReason: `Match confidence ${Math.round(match.score * 100)}% fell below ${Math.round(
        confidenceThreshold * 100
      )}% threshold`,
    };
  }

  return {
    ok: true,
    x: Number(nextX.toFixed(5)),
    y: Number(nextY.toFixed(5)),
    confidence: Number(match.score.toFixed(4)),
  };
}

export function sortMotionTrackPoints(points: MotionTrackPoint[]): MotionTrackPoint[] {
  return [...points].sort((a, b) => a.time - b.time);
}

export function upsertManualTrackPoint(
  track: MotionTrackData,
  clipLocalTime: number,
  x: number,
  y: number
): MotionTrackData {
  const safeTime = Math.max(0, Number(clipLocalTime.toFixed(3)));
  const nextPoint: MotionTrackPoint = {
    time: safeTime,
    x: Number(clamp01(x).toFixed(5)),
    y: Number(clamp01(y).toFixed(5)),
    confidence: 1,
    manual: true,
    failed: false,
  };

  const idx = track.points.findIndex((p) => Math.abs(p.time - safeTime) <= 0.03);
  const nextPoints =
    idx >= 0
      ? track.points.map((p, i) => (i === idx ? nextPoint : p))
      : [...track.points, nextPoint];

  const sorted = sortMotionTrackPoints(nextPoints);
  const shouldMoveAnchor = sorted.length === 1 || safeTime <= track.anchorTime + 0.03;

  return {
    ...track,
    anchorTime: shouldMoveAnchor ? safeTime : track.anchorTime,
    region: shouldMoveAnchor
      ? {
          ...track.region,
          centerX: nextPoint.x,
          centerY: nextPoint.y,
        }
      : track.region,
    points: sorted,
    status: track.status === 'failed' ? 'paused' : track.status,
    failureReason: undefined,
    updatedAt: Date.now(),
  };
}

export function deleteTrackPointAtTime(
  track: MotionTrackData,
  clipLocalTime: number
): MotionTrackData {
  const nextPoints = track.points.filter((p) => Math.abs(p.time - clipLocalTime) > 0.03);
  return {
    ...track,
    points: nextPoints,
    updatedAt: Date.now(),
  };
}

export function truncateTrackPointsAfter(
  track: MotionTrackData,
  clipLocalTime: number
): MotionTrackData {
  const cutoff = Math.max(0, clipLocalTime);
  return {
    ...track,
    points: track.points.filter((p) => p.time <= cutoff + 0.005),
    failureReason: undefined,
    updatedAt: Date.now(),
  };
}

export function evaluateMotionTrackPoint(
  track: MotionTrackData | undefined | null,
  clipLocalTime: number,
  smoothing = 0
): EvaluatedTrackSample {
  if (!track) {
    return {
      x: 0.5,
      y: 0.5,
      confidence: 0,
      hasValidPoints: false,
      withinTrackedRange: false,
    };
  }

  const valid = sortMotionTrackPoints(track.points.filter((p) => !p.failed));
  if (valid.length === 0) {
    return {
      x: clamp01(track.region.centerX),
      y: clamp01(track.region.centerY),
      confidence: 0,
      hasValidPoints: false,
      withinTrackedRange: false,
    };
  }

  const t = Math.max(0, clipLocalTime);
  const first = valid[0];
  const last = valid[valid.length - 1];
  const withinTrackedRange = t >= first.time - 0.001 && t <= last.time + 0.001;

  const sampleRaw = (targetT: number): { x: number; y: number; confidence: number } => {
    if (valid.length === 1 || targetT <= first.time) {
      return { x: first.x, y: first.y, confidence: first.confidence };
    }
    if (targetT >= last.time) {
      return { x: last.x, y: last.y, confidence: last.confidence };
    }
    for (let i = 0; i < valid.length - 1; i++) {
      const p0 = valid[i];
      const p1 = valid[i + 1];
      if (targetT >= p0.time && targetT <= p1.time) {
        const span = Math.max(0.0001, p1.time - p0.time);
        const alpha = (targetT - p0.time) / span;
        return {
          x: p0.x + (p1.x - p0.x) * alpha,
          y: p0.y + (p1.y - p0.y) * alpha,
          confidence: p0.confidence + (p1.confidence - p0.confidence) * alpha,
        };
      }
    }
    return { x: last.x, y: last.y, confidence: last.confidence };
  };

  const base = sampleRaw(t);
  const smoothNorm = Math.max(0, Math.min(1, smoothing / 100));
  if (smoothNorm <= 0.01 || valid.length < 3) {
    return {
      x: clamp01(base.x),
      y: clamp01(base.y),
      confidence: base.confidence,
      hasValidPoints: true,
      withinTrackedRange,
    };
  }

  const exactManual = valid.find((p) => p.manual && Math.abs(p.time - t) <= 0.01);
  if (exactManual) {
    return {
      x: clamp01(exactManual.x),
      y: clamp01(exactManual.y),
      confidence: 1,
      hasValidPoints: true,
      withinTrackedRange,
    };
  }

  // Gaussian temporal smoothing across nearby valid samples
  const windowSec = 0.04 + smoothNorm * 0.4;
  const sigma = Math.max(0.02, windowSec * 0.5);
  let wSum = 0;
  let xSum = 0;
  let ySum = 0;
  let cSum = 0;

  for (const pt of valid) {
    const dt = pt.time - t;
    if (Math.abs(dt) > windowSec) continue;
    const w = Math.exp(-(dt * dt) / (2 * sigma * sigma));
    wSum += w;
    xSum += pt.x * w;
    ySum += pt.y * w;
    cSum += pt.confidence * w;
  }

  if (wSum <= 1e-6) {
    return {
      x: clamp01(base.x),
      y: clamp01(base.y),
      confidence: base.confidence,
      hasValidPoints: true,
      withinTrackedRange,
    };
  }

  return {
    x: clamp01(xSum / wSum),
    y: clamp01(ySum / wSum),
    confidence: cSum / wSum,
    hasValidPoints: true,
    withinTrackedRange,
  };
}

export function resolveAttachedOverlayPosition(
  attachment: MotionTrackAttachment | undefined,
  tracks: MotionTrackData[] | undefined,
  currentTime: number,
  allClipSpans: ClipSpanLike[],
  fallbackXPercent: number,
  fallbackYPercent: number
): {
  xPercent: number;
  yPercent: number;
  active: boolean;
  confidence: number;
} {
  if (!attachment || !tracks || tracks.length === 0) {
    return {
      xPercent: fallbackXPercent,
      yPercent: fallbackYPercent,
      active: false,
      confidence: 0,
    };
  }

  const track = tracks.find((t) => t.id === attachment.trackId);
  if (!track) {
    return {
      xPercent: fallbackXPercent,
      yPercent: fallbackYPercent,
      active: false,
      confidence: 0,
    };
  }

  const span = allClipSpans.find((s) => s.clip.id === track.clipId);
  if (!span || currentTime < span.start - 0.005 || currentTime > span.end + 0.005) {
    return {
      xPercent: fallbackXPercent,
      yPercent: fallbackYPercent,
      active: false,
      confidence: 0,
    };
  }

  const clipLocalTime = Math.max(0, Math.min(span.duration, currentTime - span.start));
  const evaluated = evaluateMotionTrackPoint(track, clipLocalTime, attachment.smoothing ?? 0);
  if (!evaluated.hasValidPoints) {
    return {
      xPercent: fallbackXPercent,
      yPercent: fallbackYPercent,
      active: false,
      confidence: 0,
    };
  }

  const xPercent = Math.max(0, Math.min(100, evaluated.x * 100 + (attachment.offsetX ?? 0)));
  const yPercent = Math.max(0, Math.min(100, evaluated.y * 100 + (attachment.offsetY ?? 0)));

  return {
    xPercent,
    yPercent,
    active: true,
    confidence: evaluated.confidence,
  };
}

export function cloneMotionTracks(
  tracks: MotionTrackData[] | undefined,
  clipIdMap?: Map<string, string>,
  idSuffix = 'copy'
): { cloned: MotionTrackData[]; trackIdMap: Map<string, string> } {
  const trackIdMap = new Map<string, string>();
  if (!tracks || tracks.length === 0) {
    return { cloned: [], trackIdMap };
  }

  const baseTs = Date.now();
  const cloned = tracks.map((trk, idx) => {
    const newId = `trk_${baseTs}_${idSuffix}_${idx}`;
    trackIdMap.set(trk.id, newId);
    const nextClipId = clipIdMap ? (clipIdMap.get(trk.clipId) ?? trk.clipId) : trk.clipId;
    return {
      ...trk,
      id: newId,
      clipId: nextClipId,
      region: { ...trk.region },
      points: trk.points.map((p) => ({ ...p })),
    };
  });

  return { cloned, trackIdMap };
}

export function cloneMotionTrackAttachment(
  attachment: MotionTrackAttachment | undefined,
  trackIdMap?: Map<string, string>
): MotionTrackAttachment | undefined {
  if (!attachment) return undefined;
  return {
    ...attachment,
    trackIdMap: undefined,
    trackId: trackIdMap ? (trackIdMap.get(attachment.trackId) ?? attachment.trackId) : attachment.trackId,
  } as MotionTrackAttachment;
}

export function cloneStickerOverlays(
  stickers: StickerOverlay[] | undefined,
  trackIdMap?: Map<string, string>,
  idSuffix = 'copy'
): StickerOverlay[] {
  if (!stickers || stickers.length === 0) return [];
  const baseTs = Date.now();
  return stickers.map((s, idx) => ({
    ...s,
    id: `stk_${baseTs}_${idSuffix}_${idx}`,
    motionTrackAttachment: s.motionTrackAttachment
      ? {
          ...s.motionTrackAttachment,
          trackId: trackIdMap
            ? (trackIdMap.get(s.motionTrackAttachment.trackId) ??
              s.motionTrackAttachment.trackId)
            : s.motionTrackAttachment.trackId,
        }
      : undefined,
  }));
}

export function duplicateClipMotionTracks(
  tracks: MotionTrackData[] | undefined,
  sourceClipId: string,
  duplicateClipId: string,
  ts = Date.now()
): { nextTracks: MotionTrackData[]; trackIdMap: Map<string, string> } {
  const existing = tracks ?? [];
  const trackIdMap = new Map<string, string>();
  const duplicated: MotionTrackData[] = [];
  let dupIdx = 0;

  for (const trk of existing) {
    if (trk.clipId !== sourceClipId) continue;
    const nextId = `trk_${ts}_dup_${dupIdx++}`;
    trackIdMap.set(trk.id, nextId);
    duplicated.push({
      ...trk,
      id: nextId,
      clipId: duplicateClipId,
      name: `${trk.name} Copy`,
      region: { ...trk.region },
      points: trk.points.map((p) => ({ ...p })),
      createdAt: ts,
      updatedAt: ts,
    });
  }

  return {
    nextTracks: [...existing, ...duplicated],
    trackIdMap,
  };
}

export function splitClipMotionTracks(params: {
  project: Project;
  sourceClipId: string;
  secondHalfClipId: string;
  splitOffsetClipLocal: number;
  splitTimelineTime: number;
  ts?: number;
}): Project {
  const {
    project,
    sourceClipId,
    secondHalfClipId,
    splitOffsetClipLocal,
    splitTimelineTime,
    ts = Date.now(),
  } = params;

  const existingTracks = project.motionTracks ?? [];
  const matching = existingTracks.filter((t) => t.clipId === sourceClipId);
  if (matching.length === 0) return project;

  const splitTrackIdMap = new Map<string, string>();
  const nextTracks: MotionTrackData[] = [];
  let splitIdx = 0;

  for (const trk of existingTracks) {
    if (trk.clipId !== sourceClipId) {
      nextTracks.push(trk);
      continue;
    }

    const sorted = sortMotionTrackPoints(trk.points);
    const hasPostSplitPoints = sorted.some((p) => p.time > splitOffsetClipLocal - 0.02);
    const hasPreSplitValid = sorted.some((p) => !p.failed && p.time <= splitOffsetClipLocal + 0.005);
    const hasPostSplitValid = sorted.some((p) => !p.failed && p.time >= splitOffsetClipLocal - 0.005);
    const boundary =
      hasPreSplitValid && hasPostSplitValid
        ? evaluateMotionTrackPoint(trk, splitOffsetClipLocal, 0)
        : null;

    // 1. Keep trimmed track on firstHalf
    const firstPoints = sorted
      .filter((p) => p.time <= splitOffsetClipLocal + 0.005)
      .map((p) => ({ ...p }));
    if (
      boundary?.hasValidPoints &&
      !firstPoints.some((p) => Math.abs(p.time - splitOffsetClipLocal) <= 0.02)
    ) {
      firstPoints.push({
        time: Number(splitOffsetClipLocal.toFixed(3)),
        x: boundary.x,
        y: boundary.y,
        confidence: boundary.confidence,
        manual: false,
      });
    }

    const firstLastTracked =
      trk.lastTrackedTime !== undefined
        ? Number(Math.min(splitOffsetClipLocal, trk.lastTrackedTime).toFixed(3))
        : undefined;

    nextTracks.push({
      ...trk,
      points: sortMotionTrackPoints(firstPoints),
      anchorTime: Number(Math.min(splitOffsetClipLocal, trk.anchorTime).toFixed(3)),
      lastTrackedTime: firstLastTracked,
      updatedAt: ts,
    });

    // 2. Create remapped continuation track on secondHalf if tracking extends past split
    if (hasPostSplitPoints || trk.anchorTime >= splitOffsetClipLocal - 0.02) {
      const secondTrackId = `trk_${ts}_split_${splitIdx++}`;
      splitTrackIdMap.set(trk.id, secondTrackId);

      const secondPoints: MotionTrackPoint[] = sorted
        .filter((p) => p.time >= splitOffsetClipLocal - 0.005)
        .map((p) => ({
          ...p,
          time: Number(Math.max(0, p.time - splitOffsetClipLocal).toFixed(3)),
        }));

      if (
        boundary?.hasValidPoints &&
        !secondPoints.some((p) => p.time <= 0.02)
      ) {
        secondPoints.unshift({
          time: 0,
          x: boundary.x,
          y: boundary.y,
          confidence: boundary.confidence,
          manual: false,
        });
      }

      const sortedSecond = sortMotionTrackPoints(secondPoints);
      const startAnchorPt = sortedSecond.find((p) => !p.failed);

      nextTracks.push({
        ...trk,
        id: secondTrackId,
        clipId: secondHalfClipId,
        name: `${trk.name} (2)`,
        region: startAnchorPt
          ? {
              ...trk.region,
              centerX: startAnchorPt.x,
              centerY: startAnchorPt.y,
            }
          : { ...trk.region },
        anchorTime: Number(Math.max(0, trk.anchorTime - splitOffsetClipLocal).toFixed(3)),
        lastTrackedTime:
          trk.lastTrackedTime !== undefined
            ? Number(Math.max(0, trk.lastTrackedTime - splitOffsetClipLocal).toFixed(3))
            : undefined,
        points: sortedSecond,
        createdAt: ts,
        updatedAt: ts,
      });
    }
  }

  if (splitTrackIdMap.size === 0) {
    return {
      ...project,
      motionTracks: nextTracks,
    };
  }

  const remapIfStartsAfterSplit = (
    attachment: MotionTrackAttachment | undefined,
    itemStartTime: number
  ): MotionTrackAttachment | undefined => {
    if (!attachment) return undefined;
    if (itemStartTime < splitTimelineTime - 0.005) return attachment;
    const mapped = splitTrackIdMap.get(attachment.trackId);
    return mapped ? { ...attachment, trackId: mapped } : attachment;
  };

  return {
    ...project,
    motionTracks: nextTracks,
    videoClips: project.videoClips.map((c) => {
      if (!c.motionTrackAttachment) return c;
      if (c.id === secondHalfClipId) {
        const mapped = splitTrackIdMap.get(c.motionTrackAttachment.trackId);
        return mapped
          ? { ...c, motionTrackAttachment: { ...c.motionTrackAttachment, trackId: mapped } }
          : c;
      }
      if ((c.track ?? 'V1') !== 'V1') {
        return {
          ...c,
          motionTrackAttachment: remapIfStartsAfterSplit(
            c.motionTrackAttachment,
            c.startTime ?? 0
          ),
        };
      }
      return c;
    }),
    vfxLayers: (project.vfxLayers ?? []).map((v) =>
      v.motionTrackAttachment
        ? {
            ...v,
            motionTrackAttachment: remapIfStartsAfterSplit(
              v.motionTrackAttachment,
              v.startTime
            ),
          }
        : v
    ),
    textOverlays: project.textOverlays.map((t) =>
      t.motionTrackAttachment
        ? {
            ...t,
            motionTrackAttachment: remapIfStartsAfterSplit(
              t.motionTrackAttachment,
              t.startTime
            ),
          }
        : t
    ),
    stickerOverlays: (project.stickerOverlays ?? []).map((s) =>
      s.motionTrackAttachment
        ? {
            ...s,
            motionTrackAttachment: remapIfStartsAfterSplit(
              s.motionTrackAttachment,
              s.startTime
            ),
          }
        : s
    ),
  };
}

export interface TrackingSessionRunParams {
  track: MotionTrackData;
  clipDuration: number;
  canvasAspectWidth: number;
  canvasAspectHeight: number;
  startFromTime?: number;
  renderFrameToCanvas: (
    ctx: CanvasRenderingContext2D,
    clipLocalTime: number,
    width: number,
    height: number
  ) => Promise<void>;
  onProgress: (payload: {
    track: MotionTrackData;
    progress: number;
    currentTime: number;
  }) => void;
  onComplete: (finalTrack: MotionTrackData) => void;
  onCleanup?: () => void;
}

export interface TrackingSessionController {
  pause: () => void;
  resume: () => void;
  cancel: () => void;
  isPaused: () => boolean;
}

export function runClipMotionTrackingSession(
  params: TrackingSessionRunParams
): TrackingSessionController {
  const {
    track: initialTrack,
    clipDuration,
    canvasAspectWidth,
    canvasAspectHeight,
    startFromTime,
    renderFrameToCanvas,
    onProgress,
    onComplete,
    onCleanup,
  } = params;

  let cancelled = false;
  let paused = false;
  let resumeResolver: (() => void) | null = null;

  const waitIfPaused = async () => {
    while (paused && !cancelled) {
      await new Promise<void>((resolve) => {
        resumeResolver = resolve;
      });
    }
  };

  const progressEmitter = createThrottledTrackingProgressEmitter<
    Parameters<TrackingSessionRunParams['onProgress']>[0]
  >({
    minIntervalMs: 240,
    minProgressDelta: 8,
    onEmit: onProgress,
  });

  const controller: TrackingSessionController = {
    pause() {
      paused = true;
      progressEmitter.flush();
    },
    resume() {
      if (!paused) return;
      paused = false;
      const r = resumeResolver;
      resumeResolver = null;
      r?.();
    },
    cancel() {
      cancelled = true;
      paused = false;
      progressEmitter.flush();
      const r = resumeResolver;
      resumeResolver = null;
      r?.();
    },
    isPaused() {
      return paused;
    },
  };

  void (async () => {
    const analysisW = ANALYSIS_TARGET_WIDTH;
    const aspectRatio = canvasAspectWidth > 0 ? canvasAspectHeight / canvasAspectWidth : 16 / 9;
    const analysisH = Math.max(180, Math.round(analysisW * aspectRatio));
    const canvas = document.createElement('canvas');
    canvas.width = analysisW;
    canvas.height = analysisH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    let workingTrack: MotionTrackData = {
      ...initialTrack,
      points: sortMotionTrackPoints(initialTrack.points),
      status: 'tracking',
      failureReason: undefined,
      updatedAt: Date.now(),
    };

    if (!ctx) {
      workingTrack = {
        ...workingTrack,
        status: 'failed',
        failureReason: 'Canvas 2D context unavailable for motion tracking',
        updatedAt: Date.now(),
      };
      onComplete(workingTrack);
      onCleanup?.();
      return;
    }

    try {
      const fps = Math.max(10, Math.min(30, workingTrack.sampleFps || 15));
      const dt = 1 / fps;
      const anchorT = Math.max(
        0,
        Math.min(clipDuration, startFromTime ?? workingTrack.anchorTime ?? 0)
      );

      // Keep valid seed at anchorT
      const existingAtAnchor = workingTrack.points.find(
        (p) => !p.failed && Math.abs(p.time - anchorT) <= 0.03
      );
      let seedX = existingAtAnchor?.x ?? workingTrack.region.centerX;
      let seedY = existingAtAnchor?.y ?? workingTrack.region.centerY;

      const basePoints = workingTrack.points.filter((p) => p.time <= anchorT + 0.005);
      if (!existingAtAnchor) {
        basePoints.push({
          time: Number(anchorT.toFixed(3)),
          x: clamp01(seedX),
          y: clamp01(seedY),
          confidence: 1,
          manual: true,
        });
      }
      workingTrack = {
        ...workingTrack,
        points: sortMotionTrackPoints(basePoints),
        lastTrackedTime: anchorT,
      };

      await renderFrameToCanvas(ctx, anchorT, analysisW, analysisH);
      if (cancelled) {
        onComplete({ ...workingTrack, status: 'cancelled', updatedAt: Date.now() });
        return;
      }

      const seedRgba = ctx.getImageData(0, 0, analysisW, analysisH).data;
      const lumaPoolA = new Float32Array(analysisW * analysisH);
      const lumaPoolB = new Float32Array(analysisW * analysisH);
      let prevLuma = rgbaToLumaBuffer(seedRgba, analysisW, analysisH, lumaPoolA);

      // Verify initial anchor patch texture before marching forward
      const minDim = Math.min(analysisW, analysisH);
      const patchRadiusPx = Math.max(
        4,
        Math.min(36, Math.round(minDim * workingTrack.region.patchRadiusNorm))
      );
      const initialPatch = extractLumaPatch(
        prevLuma,
        analysisW,
        analysisH,
        seedX * analysisW,
        seedY * analysisH,
        patchRadiusPx
      );
      if (initialPatch.variance < MIN_TEXTURE_VARIANCE) {
        workingTrack = {
          ...workingTrack,
          status: 'failed',
          failureReason:
            'Low texture at anchor point — place target on a corner, edge, or high-contrast feature',
          updatedAt: Date.now(),
        };
        progressEmitter.clear();
        onComplete(workingTrack);
        return;
      }

      const totalSpan = Math.max(0.001, clipDuration - anchorT);
      let stepIdx = 1;
      while (true) {
        await waitIfPaused();
        if (cancelled) {
          progressEmitter.clear();
          onComplete({ ...workingTrack, status: 'cancelled', updatedAt: Date.now() });
          return;
        }

        const nextTime = Math.min(clipDuration, Number((anchorT + stepIdx * dt).toFixed(3)));
        if (nextTime <= anchorT + (stepIdx - 1) * dt + 0.002 && stepIdx > 1) {
          break;
        }

        await renderFrameToCanvas(ctx, nextTime, analysisW, analysisH);
        if (cancelled) {
          progressEmitter.clear();
          onComplete({ ...workingTrack, status: 'cancelled', updatedAt: Date.now() });
          return;
        }

        const currRgba = ctx.getImageData(0, 0, analysisW, analysisH).data;
        const targetLumaBuf = prevLuma === lumaPoolA ? lumaPoolB : lumaPoolA;
        const currLuma = rgbaToLumaBuffer(currRgba, analysisW, analysisH, targetLumaBuf);

        const stepRes = trackStepPixelBuffer({
          prevLuma,
          currLuma,
          width: analysisW,
          height: analysisH,
          prevX: seedX,
          prevY: seedY,
          patchRadiusNorm: workingTrack.region.patchRadiusNorm,
          searchRadiusNorm: workingTrack.region.searchRadiusNorm,
          algorithm: workingTrack.algorithm,
          confidenceThreshold: workingTrack.confidenceThreshold,
        });

        if (!stepRes.ok) {
          const failPoint: MotionTrackPoint = {
            time: nextTime,
            x: stepRes.x,
            y: stepRes.y,
            confidence: stepRes.confidence,
            failed: true,
            failureReason: stepRes.failureReason,
          };
          workingTrack = {
            ...workingTrack,
            points: [...workingTrack.points, failPoint],
            status: 'failed',
            failureReason: stepRes.failureReason,
            lastTrackedTime: nextTime,
            updatedAt: Date.now(),
          };
          progressEmitter.clear();
          onComplete(workingTrack);
          return;
        }

        const goodPoint: MotionTrackPoint = {
          time: nextTime,
          x: stepRes.x,
          y: stepRes.y,
          confidence: stepRes.confidence,
          manual: false,
          failed: false,
        };

        seedX = stepRes.x;
        seedY = stepRes.y;
        prevLuma = currLuma;

        workingTrack = {
          ...workingTrack,
          points: [...workingTrack.points, goodPoint],
          lastTrackedTime: nextTime,
          updatedAt: Date.now(),
        };

        const progress = Math.min(100, Math.round(((nextTime - anchorT) / totalSpan) * 100));
        progressEmitter.push({
          track: workingTrack,
          progress,
          currentTime: nextTime,
        });

        if (nextTime >= clipDuration - 0.005) {
          break;
        }
        stepIdx += 1;

        // Yield back to UI event loop every frame so Pause/Cancel stay crisp on mobile
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }

      progressEmitter.clear();
      workingTrack = {
        ...workingTrack,
        status: 'completed',
        failureReason: undefined,
        updatedAt: Date.now(),
      };
      onComplete(workingTrack);
    } finally {
      progressEmitter.clear();
      canvas.width = 0;
      canvas.height = 0;
      onCleanup?.();
    }
  })();

  return controller;
}
