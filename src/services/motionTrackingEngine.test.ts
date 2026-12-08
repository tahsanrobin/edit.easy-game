import test from 'node:test';
import assert from 'node:assert/strict';
import type { MotionTrackData, Project, StickerOverlay } from '../types/editor';
import {
  cloneMotionTracks,
  cloneStickerOverlays,
  createDefaultMotionTrack,
  deleteTrackPointAtTime,
  duplicateClipMotionTracks,
  evaluateMotionTrackPoint,
  resolveAttachedOverlayPosition,
  rgbaToLumaBuffer,
  splitClipMotionTracks,
  trackStepPixelBuffer,
  truncateTrackPointsAfter,
  upsertManualTrackPoint,
} from './motionTrackingEngine';

function createTexturedFrame(
  width: number,
  height: number,
  targetCx: number,
  targetCy: number,
  options?: { brightnessBias?: number; hideTarget?: boolean; flatBackground?: boolean }
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const bias = options?.brightnessBias ?? 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      let luma = options?.flatBackground
        ? 90
        : 24 + ((Math.sin(x * 0.08) + Math.cos(y * 0.07)) * 8);

      if (!options?.hideTarget) {
        const dx = x - targetCx;
        const dy = y - targetCy;
        if (Math.abs(dx) <= 10 && Math.abs(dy) <= 10) {
          // Distinctive high-contrast asymmetric target corner + cross
          const checker = ((Math.floor((x - targetCx) / 3) + Math.floor((y - targetCy) / 3)) & 1) === 0;
          luma = checker ? 220 : 35;
          if (dx > 0 && dy > 0) luma = Math.min(255, luma + 25);
          if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2) luma = 245;
        }
      }

      const v = Math.max(0, Math.min(255, Math.round(luma + bias)));
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

test('NCC tracks a moving textured target accurately across frames', () => {
  const W = 160;
  const H = 120;
  const f1 = rgbaToLumaBuffer(createTexturedFrame(W, H, 60, 50), W, H);
  const f2 = rgbaToLumaBuffer(createTexturedFrame(W, H, 72, 58), W, H);

  const step = trackStepPixelBuffer({
    prevLuma: f1,
    currLuma: f2,
    width: W,
    height: H,
    prevX: 60 / W,
    prevY: 50 / H,
    patchRadiusNorm: 0.08,
    searchRadiusNorm: 0.2,
    algorithm: 'ncc',
    confidenceThreshold: 0.5,
  });

  assert.equal(step.ok, true);
  assert.ok(step.confidence > 0.9, `expected confidence > 0.9, got ${step.confidence}`);
  assert.ok(Math.abs(step.x * W - 72) <= 0.75, `expected X near 72, got ${step.x * W}`);
  assert.ok(Math.abs(step.y * H - 58) <= 0.75, `expected Y near 58, got ${step.y * H}`);
});

test('SAD tracks a moving textured target accurately and differs from NCC under illumination shift', () => {
  const W = 160;
  const H = 120;
  const f1 = rgbaToLumaBuffer(createTexturedFrame(W, H, 80, 60), W, H);
  const f2NoShift = rgbaToLumaBuffer(createTexturedFrame(W, H, 70, 66), W, H);
  const f2Bright = rgbaToLumaBuffer(
    createTexturedFrame(W, H, 70, 66, { brightnessBias: 60 }),
    W,
    H
  );

  const sadDirect = trackStepPixelBuffer({
    prevLuma: f1,
    currLuma: f2NoShift,
    width: W,
    height: H,
    prevX: 80 / W,
    prevY: 60 / H,
    patchRadiusNorm: 0.08,
    searchRadiusNorm: 0.18,
    algorithm: 'sad',
    confidenceThreshold: 0.5,
  });

  assert.equal(sadDirect.ok, true);
  assert.ok(sadDirect.confidence > 0.9);
  assert.ok(Math.abs(sadDirect.x * W - 70) <= 0.75);
  assert.ok(Math.abs(sadDirect.y * H - 66) <= 0.75);

  const nccShifted = trackStepPixelBuffer({
    prevLuma: f1,
    currLuma: f2Bright,
    width: W,
    height: H,
    prevX: 80 / W,
    prevY: 60 / H,
    patchRadiusNorm: 0.08,
    searchRadiusNorm: 0.18,
    algorithm: 'ncc',
    confidenceThreshold: 0.8,
  });
  const sadShifted = trackStepPixelBuffer({
    prevLuma: f1,
    currLuma: f2Bright,
    width: W,
    height: H,
    prevX: 80 / W,
    prevY: 60 / H,
    patchRadiusNorm: 0.08,
    searchRadiusNorm: 0.18,
    algorithm: 'sad',
    confidenceThreshold: 0.8,
  });

  // NCC is invariant to constant brightness offset while SAD drops due to absolute intensity delta
  assert.equal(nccShifted.ok, true);
  assert.ok(nccShifted.confidence > 0.9);
  assert.ok(nccShifted.confidence > sadShifted.confidence + 0.15);
  assert.equal(sadShifted.ok, false);
  assert.ok(sadShifted.failureReason && sadShifted.failureReason.includes('threshold'));
});

test('fails cleanly on low-texture regions, target occlusion, and frame boundaries', () => {
  const W = 160;
  const H = 120;
  const flatFrame = rgbaToLumaBuffer(
    createTexturedFrame(W, H, 80, 60, { hideTarget: true, flatBackground: true }),
    W,
    H
  );

  const lowTex = trackStepPixelBuffer({
    prevLuma: flatFrame,
    currLuma: flatFrame,
    width: W,
    height: H,
    prevX: 0.5,
    prevY: 0.5,
    patchRadiusNorm: 0.08,
    searchRadiusNorm: 0.18,
    algorithm: 'ncc',
    confidenceThreshold: 0.45,
  });
  assert.equal(lowTex.ok, false);
  assert.ok(lowTex.failureReason?.toLowerCase().includes('low texture'));

  // Target vanishes (occlusion)
  const withTarget = rgbaToLumaBuffer(createTexturedFrame(W, H, 80, 60), W, H);
  const occluded = trackStepPixelBuffer({
    prevLuma: withTarget,
    currLuma: flatFrame,
    width: W,
    height: H,
    prevX: 80 / W,
    prevY: 60 / H,
    patchRadiusNorm: 0.08,
    searchRadiusNorm: 0.18,
    algorithm: 'ncc',
    confidenceThreshold: 0.5,
  });
  assert.equal(occluded.ok, false);
  assert.ok(occluded.confidence < 0.5);

  // Frame boundary guard
  const atEdge = trackStepPixelBuffer({
    prevLuma: withTarget,
    currLuma: withTarget,
    width: W,
    height: H,
    prevX: 0.005,
    prevY: 0.5,
    patchRadiusNorm: 0.08,
    searchRadiusNorm: 0.18,
    algorithm: 'ncc',
    confidenceThreshold: 0.45,
  });
  assert.equal(atEdge.ok, false);
  assert.ok(atEdge.failureReason?.toLowerCase().includes('boundary'));
});

test('manual tracking correction, truncation, interpolation, and smoothing work deterministically', () => {
  let track = createDefaultMotionTrack('clip_1', 'Subject Track', 0);
  track = {
    ...track,
    points: [
      { time: 0, x: 0.2, y: 0.3, confidence: 1, manual: true },
      { time: 0.5, x: 0.4, y: 0.4, confidence: 0.94 },
      { time: 1.0, x: 0.6, y: 0.5, confidence: 0.91 },
      { time: 1.5, x: 0.55, y: 0.52, confidence: 0.22, failed: true, failureReason: 'Occluded' },
    ],
    status: 'failed',
    failureReason: 'Occluded',
  };

  // Interpolating between valid points ignores failed tail point
  const mid = evaluateMotionTrackPoint(track, 0.25, 0);
  assert.equal(mid.hasValidPoints, true);
  assert.equal(mid.withinTrackedRange, true);
  assert.ok(Math.abs(mid.x - 0.3) < 1e-4);
  assert.ok(Math.abs(mid.y - 0.35) < 1e-4);

  // Past last valid point clamps cleanly and marks out of tracked range
  const afterLast = evaluateMotionTrackPoint(track, 1.4, 0);
  assert.equal(afterLast.withinTrackedRange, false);
  assert.ok(Math.abs(afterLast.x - 0.6) < 1e-4);

  // Manual correction replaces point and clears failed status
  track = upsertManualTrackPoint(track, 1.5, 0.7, 0.6);
  assert.equal(track.status, 'paused');
  assert.equal(track.failureReason, undefined);
  const corrected = evaluateMotionTrackPoint(track, 1.5, 0);
  assert.equal(corrected.withinTrackedRange, true);
  assert.ok(Math.abs(corrected.x - 0.7) < 1e-4);
  assert.ok(Math.abs(corrected.y - 0.6) < 1e-4);

  // Delete and truncate helpers
  const deleted = deleteTrackPointAtTime(track, 0.5);
  assert.equal(deleted.points.length, 3);
  const truncated = truncateTrackPointsAfter(track, 0.5);
  assert.deepEqual(
    truncated.points.map((p) => p.time),
    [0, 0.5]
  );

  // Temporal smoothing reduces jitter while preserving exact manual point if unsmoothed
  const jitterTrack: MotionTrackData = {
    ...createDefaultMotionTrack('clip_1', 'Jitter', 0),
    points: [
      { time: 0, x: 0.4, y: 0.5, confidence: 0.9 },
      { time: 0.1, x: 0.5, y: 0.5, confidence: 0.9 },
      { time: 0.2, x: 0.3, y: 0.5, confidence: 0.9 },
      { time: 0.3, x: 0.5, y: 0.5, confidence: 0.9 },
      { time: 0.4, x: 0.4, y: 0.5, confidence: 0.9 },
    ],
  };
  const rawSample = evaluateMotionTrackPoint(jitterTrack, 0.2, 0);
  const smoothSample = evaluateMotionTrackPoint(jitterTrack, 0.2, 85);
  assert.ok(Math.abs(rawSample.x - 0.3) < 1e-4);
  assert.ok(smoothSample.x > 0.34, `expected smoothed X > 0.34, got ${smoothSample.x}`);
});

test('resolveAttachedOverlayPosition and cloning respect clip spans and remap IDs cleanly', () => {
  const track: MotionTrackData = {
    ...createDefaultMotionTrack('clip_2', 'Player Head', 0),
    points: [
      { time: 0, x: 0.3, y: 0.25, confidence: 1, manual: true },
      { time: 2, x: 0.7, y: 0.45, confidence: 0.92 },
    ],
    status: 'completed',
  };
  const spans = [
    { clip: { id: 'clip_1' }, start: 0, end: 3, duration: 3 },
    { clip: { id: 'clip_2' }, start: 3, end: 6, duration: 3 },
  ];

  // Outside target clip span -> falls back cleanly
  const beforeClip = resolveAttachedOverlayPosition(
    { trackId: track.id, offsetX: 5, offsetY: -10, smoothing: 0 },
    [track],
    1.5,
    spans,
    50,
    80
  );
  assert.equal(beforeClip.active, false);
  assert.equal(beforeClip.xPercent, 50);
  assert.equal(beforeClip.yPercent, 80);

  // Midpoint inside clip_2 (t=4.0 -> clipLocal=1.0 -> x=0.5, y=0.35 -> +offset = 55%, 25%)
  const insideClip = resolveAttachedOverlayPosition(
    { trackId: track.id, offsetX: 5, offsetY: -10, smoothing: 0 },
    [track],
    4.0,
    spans,
    50,
    80
  );
  assert.equal(insideClip.active, true);
  assert.ok(Math.abs(insideClip.xPercent - 55) < 0.05);
  assert.ok(Math.abs(insideClip.yPercent - 25) < 0.05);

  // Cloning remaps clip IDs & sticker attachment track IDs
  const clipIdMap = new Map([['clip_2', 'clip_2_copy']]);
  const { cloned, trackIdMap } = cloneMotionTracks([track], clipIdMap, 'dup');
  assert.equal(cloned.length, 1);
  assert.notEqual(cloned[0].id, track.id);
  assert.equal(cloned[0].clipId, 'clip_2_copy');

  const sticker: StickerOverlay = {
    id: 'stk_1',
    presetId: 'target_reticle',
    name: 'Target',
    startTime: 3,
    duration: 2,
    xPercent: 50,
    yPercent: 50,
    scale: 100,
    rotation: 0,
    opacity: 100,
    motionTrackAttachment: { trackId: track.id, offsetX: 0, offsetY: -5, smoothing: 20 },
  };
  const clonedStickers = cloneStickerOverlays([sticker], trackIdMap, 'dup');
  assert.equal(clonedStickers[0].motionTrackAttachment?.trackId, cloned[0].id);
});

test('splitClipMotionTracks and duplicateClipMotionTracks preserve and remap clip tracking cleanly', () => {
  const baseTrack: MotionTrackData = {
    ...createDefaultMotionTrack('clip_1', 'Hero', 0),
    id: 'trk_base',
    points: [
      { time: 0, x: 0.2, y: 0.2, confidence: 1, manual: true },
      { time: 2, x: 0.6, y: 0.4, confidence: 0.95 },
      { time: 4, x: 0.8, y: 0.6, confidence: 0.9 },
    ],
    status: 'completed',
    lastTrackedTime: 4,
  };

  // Duplicate clip clones track for duplicateClipId cleanly
  const dupRes = duplicateClipMotionTracks([baseTrack], 'clip_1', 'clip_1_dup', 555);
  assert.equal(dupRes.nextTracks.length, 2);
  const dupTrack = dupRes.nextTracks[1];
  assert.equal(dupTrack.clipId, 'clip_1_dup');
  assert.notEqual(dupTrack.id, baseTrack.id);
  assert.equal(dupTrack.points.length, 3);
  assert.equal(dupRes.trackIdMap.get('trk_base'), dupTrack.id);

  // Split clip_1 at t=2s (clipLocal=2s) creates remapped track on clip_1_split and remaps post-split overlays
  const projectBeforeSplit: Project = {
    id: 'proj_split',
    title: 'Split Test',
    updatedAt: 1,
    aspectRatio: '9:16',
    coverImage: 'cover.jpg',
    category: 'custom',
    videoClips: [
      {
        id: 'clip_1',
        name: 'First Half',
        sourceType: 'video',
        thumbnailUrl: 't.jpg',
        originalDuration: 4,
        trimStart: 0,
        trimEnd: 2,
        speed: 1,
        filter: 'none',
        filterIntensity: 100,
        transitionIn: 'none',
        transitionDuration: 0.35,
        volume: 100,
        animeFx: { speedlines: 0, auraGlow: 0, chromaticSplit: 0, sakuraPetals: 0, impactFlash: 0, halftone: 0 },
      },
      {
        id: 'clip_1_split',
        name: 'Second Half',
        sourceType: 'video',
        thumbnailUrl: 't.jpg',
        originalDuration: 4,
        trimStart: 2,
        trimEnd: 4,
        speed: 1,
        filter: 'none',
        filterIntensity: 100,
        transitionIn: 'none',
        transitionDuration: 0.35,
        volume: 100,
        animeFx: { speedlines: 0, auraGlow: 0, chromaticSplit: 0, sakuraPetals: 0, impactFlash: 0, halftone: 0 },
      },
    ],
    vfxLayers: [],
    textOverlays: [
      {
        id: 'txt_before',
        text: 'Before',
        startTime: 0.5,
        duration: 1,
        stylePreset: 'neon',
        color: '#fff',
        fontSize: 32,
        positionY: 'bottom',
        motionTrackAttachment: { trackId: 'trk_base', offsetX: 0, offsetY: 0 },
      },
      {
        id: 'txt_after',
        text: 'After',
        startTime: 2.5,
        duration: 1,
        stylePreset: 'neon',
        color: '#fff',
        fontSize: 32,
        positionY: 'bottom',
        motionTrackAttachment: { trackId: 'trk_base', offsetX: 0, offsetY: 0 },
      },
    ],
    audioClips: [],
    motionTracks: [baseTrack],
    stickerOverlays: [
      {
        id: 'stk_after',
        presetId: 'target_reticle',
        name: 'Target',
        startTime: 2.0,
        duration: 1.5,
        xPercent: 50,
        yPercent: 50,
        scale: 100,
        rotation: 0,
        opacity: 100,
        motionTrackAttachment: { trackId: 'trk_base', offsetX: 0, offsetY: 0 },
      },
    ],
  };

  const afterSplit = splitClipMotionTracks({
    project: projectBeforeSplit,
    sourceClipId: 'clip_1',
    secondHalfClipId: 'clip_1_split',
    splitOffsetClipLocal: 2,
    splitTimelineTime: 2,
    ts: 777,
  });

  assert.equal(afterSplit.motionTracks?.length, 2);
  const firstTrack = afterSplit.motionTracks!.find((t) => t.clipId === 'clip_1')!;
  const secondTrack = afterSplit.motionTracks!.find((t) => t.clipId === 'clip_1_split')!;

  assert.equal(firstTrack.id, 'trk_base');
  assert.deepEqual(firstTrack.points.map((p) => p.time), [0, 2]);
  assert.equal(firstTrack.lastTrackedTime, 2);

  assert.notEqual(secondTrack.id, 'trk_base');
  assert.deepEqual(secondTrack.points.map((p) => p.time), [0, 2]);
  assert.ok(Math.abs(secondTrack.points[0].x - 0.6) < 1e-4);
  assert.ok(Math.abs(secondTrack.points[1].x - 0.8) < 1e-4);
  assert.equal(secondTrack.lastTrackedTime, 2);

  // Overlays before split stay on trk_base; overlays at/after split remap to secondTrack
  assert.equal(afterSplit.textOverlays[0].motionTrackAttachment?.trackId, 'trk_base');
  assert.equal(afterSplit.textOverlays[1].motionTrackAttachment?.trackId, secondTrack.id);
  assert.equal(afterSplit.stickerOverlays![0].motionTrackAttachment?.trackId, secondTrack.id);
});

