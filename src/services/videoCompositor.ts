import type {
  AnimeEffectSettings,
  AspectRatio,
  ClipKeyframe,
  ClipMaskSettings,
  ColorGradingSettings,
  FilterPresetId,
  MotionTrackData,
  ProceduralSceneId,
  StickerOverlay,
  TextOverlay,
  TransitionDirection,
  TransitionType,
  VfxLayer,
  VideoClip,
  VideoTrackId,
} from '../types/editor';
import {
  ASSET_IMAGES,
  DEFAULT_CLIP_MASK,
  DEFAULT_COLOR_GRADE,
  FILTER_PRESETS,
} from '../data/presets';
import { audioEngine } from './audioEngine';
import { applyFilmGrainToCanvas, applySharpenToCanvas, needsColorFinish } from './colorFinish';
import {
  applyAdvancedColorGradeToCanvas,
  getReusableGradingBufferCanvas,
  hasActiveAdvancedGrade,
} from './colorGradingEngine';
import {
  applyChromaKeyToCanvas,
  applyMaskToCanvas,
  getClipBlendConfig,
  hasActiveChromaKey,
  hasActiveMask,
} from './compositingEngine';
import { resolveAttachedOverlayPosition } from './motionTrackingEngine';
import { applyKeyframeEasing } from './keyframeEasing';
import { resolveVfxLayerAt } from './vfxKeyframes';
import { getClipEditState, getClipMediaTime, hasCrop, isFreezeFrame } from './clipEditTools';
import { evaluateTextAnimation } from './textAnimation';
import { glowBlur as textStyleGlowBlur, hexToRgba, resolveTextStyle, shadowGeometry, type ResolvedTextStyle } from './textStyle';
import { textFontCss } from '../data/textFonts';
import {
  computeTrackSpansLocal,
  getClipDurationSafe as sharedGetClipDuration,
} from './timelineEngine';
import {
  clampTransitionIntensity,
  disposeTransitionBuffers,
  evaluateBlurTransitionParams,
  evaluateFlashTransitionParams,
  evaluateGlitchTransitionParams,
  evaluateSmoothZoomParams,
  getEffectiveTransitionWindow,
  getReusableTransitionBufferCanvas,
} from './transitionEngine';

export interface MediaCache {
  videos: Map<string, HTMLVideoElement>;
  images: Map<string, HTMLImageElement>;
  onMediaReady?: () => void;
}

export const getClipDuration = sharedGetClipDuration;

const scanlinePatternCache = new Map<string, HTMLCanvasElement>();
let cachedHalftoneCanvas: HTMLCanvasElement | null = null;
let cachedHalftoneSizeKey = '';
let cachedCensorCanvas: HTMLCanvasElement | null = null;

function getScanlineTileCanvas(stepY: number, barHeight: number, color: string): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const h = Math.max(2, Math.round(stepY));
  const bar = Math.max(1, Math.min(h, Math.round(barHeight)));
  const key = `${h}_${bar}_${color}`;
  const existing = scanlinePatternCache.get(key);
  if (existing) return existing;
  if (scanlinePatternCache.size >= 16) {
    const firstKey = scanlinePatternCache.keys().next().value;
    if (firstKey !== undefined) scanlinePatternCache.delete(firstKey);
  }
  const tile = document.createElement('canvas');
  tile.width = 1;
  tile.height = h;
  const tctx = tile.getContext('2d');
  if (!tctx) return null;
  tctx.fillStyle = color;
  tctx.fillRect(0, 0, 1, bar);
  scanlinePatternCache.set(key, tile);
  return tile;
}

function getHalftoneOverlayCanvas(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || width <= 0 || height <= 0) return null;
  const key = `${width}x${height}`;
  if (cachedHalftoneCanvas && cachedHalftoneSizeKey === key) {
    return cachedHalftoneCanvas;
  }
  const canvas = cachedHalftoneCanvas ?? document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const hctx = canvas.getContext('2d');
  if (!hctx) return null;
  hctx.clearRect(0, 0, width, height);
  hctx.fillStyle = 'rgb(8, 7, 13)';
  const step = 18;
  const halfDiag = Math.hypot(width, height) * 0.5;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const dist = Math.hypot(x - width / 2, y - height / 2) / halfDiag;
      if (dist > 0.52) {
        const r = Math.min(5, (dist - 0.52) * 8);
        hctx.beginPath();
        hctx.arc(x, y, r, 0, Math.PI * 2);
        hctx.fill();
      }
    }
  }
  cachedHalftoneCanvas = canvas;
  cachedHalftoneSizeKey = key;
  return canvas;
}


export interface EvaluatedKeyframeState {
  positionX: number;
  positionY: number;
  scale: number;
  rotation: number;
  opacity: number;
  hasKeyframes: boolean;
  maskCenterX?: number;
  maskCenterY?: number;
  maskWidth?: number;
  maskHeight?: number;
  maskRotation?: number;
  maskFeather?: number;
  maskOpacity?: number;
}

export function evaluateClipKeyframes(
  clip: VideoClip,
  clipLocalTime: number
): EvaluatedKeyframeState {
  const rawList = clip.keyframes;
  if (!rawList || rawList.length === 0) {
    return {
      positionX: 0,
      positionY: 0,
      scale: 100,
      rotation: 0,
      opacity: 100,
      hasKeyframes: false,
    };
  }

  const sorted: ClipKeyframe[] = [...rawList].sort((a, b) => a.time - b.time);
  const t = Math.max(0, clipLocalTime);

  const pickMaskState = (k: ClipKeyframe) => ({
    maskCenterX: k.maskCenterX,
    maskCenterY: k.maskCenterY,
    maskWidth: k.maskWidth,
    maskHeight: k.maskHeight,
    maskRotation: k.maskRotation,
    maskFeather: k.maskFeather,
    maskOpacity: k.maskOpacity,
  });

  if (sorted.length === 1 || t <= sorted[0].time) {
    const k = sorted[0];
    return {
      positionX: k.positionX,
      positionY: k.positionY,
      scale: k.scale,
      rotation: k.rotation,
      opacity: k.opacity,
      hasKeyframes: true,
      ...pickMaskState(k),
    };
  }

  const last = sorted[sorted.length - 1];
  if (t >= last.time) {
    return {
      positionX: last.positionX,
      positionY: last.positionY,
      scale: last.scale,
      rotation: last.rotation,
      opacity: last.opacity,
      hasKeyframes: true,
      ...pickMaskState(last),
    };
  }

  const lerpOptional = (
    a: number | undefined,
    b: number | undefined,
    fallback: number | undefined,
    eased: number
  ): number | undefined => {
    if (a === undefined && b === undefined) return fallback;
    const va = a ?? fallback ?? b ?? 0;
    const vb = b ?? fallback ?? a ?? 0;
    return va + (vb - va) * eased;
  };

  for (let i = 0; i < sorted.length - 1; i++) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (t >= k0.time && t <= k1.time) {
      const span = Math.max(0.0001, k1.time - k0.time);
      const eased = applyKeyframeEasing((t - k0.time) / span, k1.easing ?? k0.easing ?? 'ease_out');
      const lerp = (a: number, b: number) => a + (b - a) * eased;
      return {
        positionX: lerp(k0.positionX, k1.positionX),
        positionY: lerp(k0.positionY, k1.positionY),
        scale: lerp(k0.scale, k1.scale),
        rotation: lerp(k0.rotation, k1.rotation),
        opacity: lerp(k0.opacity, k1.opacity),
        hasKeyframes: true,
        maskCenterX: lerpOptional(k0.maskCenterX, k1.maskCenterX, clip.mask?.centerX, eased),
        maskCenterY: lerpOptional(k0.maskCenterY, k1.maskCenterY, clip.mask?.centerY, eased),
        maskWidth: lerpOptional(k0.maskWidth, k1.maskWidth, clip.mask?.width, eased),
        maskHeight: lerpOptional(k0.maskHeight, k1.maskHeight, clip.mask?.height, eased),
        maskRotation: lerpOptional(k0.maskRotation, k1.maskRotation, clip.mask?.rotation, eased),
        maskFeather: lerpOptional(k0.maskFeather, k1.maskFeather, clip.mask?.feather, eased),
        maskOpacity: lerpOptional(k0.maskOpacity, k1.maskOpacity, clip.mask?.opacity, eased),
      };
    }
  }

  return {
    positionX: last.positionX,
    positionY: last.positionY,
    scale: last.scale,
    rotation: last.rotation,
    opacity: last.opacity,
    hasKeyframes: true,
    ...pickMaskState(last),
  };
}

/**
 * Split a clip's keyframes at `splitTime` (seconds from the clip start) so the animation does not
 * jump at the cut. Each half receives a keyframe at the cut holding the animated state at that
 * moment; the second half's keyframe times are shifted to start at 0. Keyframes exactly at the
 * cut are not duplicated. Clips without keyframes return empty lists.
 */
export function splitClipKeyframes(
  clip: VideoClip,
  splitTime: number,
  makeId: (half: 'first' | 'second', index: number) => string
): { first: ClipKeyframe[]; second: ClipKeyframe[] } {
  const list = [...(clip.keyframes ?? [])].sort((a, b) => a.time - b.time);
  if (list.length === 0) return { first: [], second: [] };

  const EPS = 0.005;
  const round = (n: number) => Number(n.toFixed(3));
  const state = evaluateClipKeyframes(clip, splitTime);
  const before = [...list].reverse().find((k) => k.time <= splitTime + EPS);
  const after = list.find((k) => k.time >= splitTime - EPS);
  const boundary: Omit<ClipKeyframe, 'id' | 'time'> = {
    positionX: round(state.positionX),
    positionY: round(state.positionY),
    scale: round(state.scale),
    rotation: round(state.rotation),
    opacity: round(state.opacity),
    // The cut point keeps the easing of the segment it was taken from.
    easing: after?.easing ?? before?.easing,
    maskCenterX: state.maskCenterX,
    maskCenterY: state.maskCenterY,
    maskWidth: state.maskWidth,
    maskHeight: state.maskHeight,
    maskRotation: state.maskRotation,
    maskFeather: state.maskFeather,
    maskOpacity: state.maskOpacity,
  };

  const first = list.filter((k) => k.time < splitTime - EPS);
  first.push({ ...boundary, id: makeId('first', first.length), time: round(splitTime) });

  const secondSource = list.filter((k) => k.time > splitTime + EPS);
  const second: ClipKeyframe[] = [
    { ...boundary, id: makeId('second', 0), time: 0 },
    ...secondSource.map((k, i) => ({
      ...k,
      id: makeId('second', i + 1),
      time: round(k.time - splitTime),
    })),
  ];
  return { first, second };
}

export function evaluateClipMask(
  clip: VideoClip,
  clipLocalTime: number
): ClipMaskSettings | null {
  if (!clip.mask || clip.mask.shape === 'none') return null;
  const kf = evaluateClipKeyframes(clip, clipLocalTime);
  if (!kf.hasKeyframes) return clip.mask;
  return {
    ...DEFAULT_CLIP_MASK,
    ...clip.mask,
    centerX: kf.maskCenterX ?? clip.mask.centerX,
    centerY: kf.maskCenterY ?? clip.mask.centerY,
    width: kf.maskWidth ?? clip.mask.width,
    height: kf.maskHeight ?? clip.mask.height,
    rotation: kf.maskRotation ?? clip.mask.rotation,
    feather: kf.maskFeather ?? clip.mask.feather,
    opacity: kf.maskOpacity ?? clip.mask.opacity,
  };
}

export interface ClipTimelineSpan {
  clip: VideoClip;
  start: number;
  end: number;
  duration: number;
  index: number;
  track: VideoTrackId;
}

export function computeClipSpans(clips: VideoClip[], track: VideoTrackId = 'V1'): ClipTimelineSpan[] {
  return computeTrackSpansLocal(clips, track).map((span) => ({
    ...span,
    track,
  }));
}

export function getTotalTimelineDuration(
  clips: VideoClip[],
  vfxLayers: VfxLayer[] = [],
  stickerOverlays: StickerOverlay[] = []
): number {
  if (clips.length === 0 && vfxLayers.length === 0 && stickerOverlays.length === 0) return 0;
  const v1End = computeClipSpans(clips, 'V1').reduce((max, s) => Math.max(max, s.end), 0);
  const v2End = computeClipSpans(clips, 'V2').reduce((max, s) => Math.max(max, s.end), 0);
  const v3End = computeClipSpans(clips, 'V3').reduce((max, s) => Math.max(max, s.end), 0);
  const v4End = computeClipSpans(clips, 'V4').reduce((max, s) => Math.max(max, s.end), 0);
  const vfxEnd = vfxLayers.reduce((max, l) => Math.max(max, l.startTime + l.duration), 0);
  const stickerEnd = stickerOverlays.reduce((max, s) => Math.max(max, s.startTime + s.duration), 0);
  return Math.max(v1End, v2End, v3End, v4End, vfxEnd, stickerEnd);
}

export function getCanvasResolution(
  aspectRatio: AspectRatio,
  quality: 'preview' | '480p' | '720p' | '1080p' = 'preview'
): { width: number; height: number } {
  if (quality === '480p') {
    if (aspectRatio === '9:16') return { width: 480, height: 854 };
    if (aspectRatio === '1:1') return { width: 480, height: 480 };
    return { width: 854, height: 480 };
  }
  const scale = quality === '1080p' ? 1.5 : quality === '720p' ? 1 : 0.75;
  if (aspectRatio === '9:16') {
    return { width: Math.round(720 * scale), height: Math.round(1280 * scale) };
  }
  if (aspectRatio === '1:1') {
    return { width: Math.round(720 * scale), height: Math.round(720 * scale) };
  }
  return { width: Math.round(1280 * scale), height: Math.round(720 * scale) };
}

function getOrLoadImage(src: string, cache: MediaCache): HTMLImageElement | null {
  let img = cache.images.get(src);
  if (!img) {
    img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      cache.onMediaReady?.();
    };
    img.src = src;
    cache.images.set(src, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

function loadAndDecodeImage(src: string, cache: MediaCache): Promise<void> {
  return new Promise((resolve) => {
    let img = cache.images.get(src);
    if (img && img.complete && img.naturalWidth > 0) {
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {}).finally(resolve);
      } else {
        resolve();
      }
      return;
    }

    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous';
      cache.images.set(src, img);
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    const onLoad = () => {
      cache.onMediaReady?.();
      if (img && typeof img.decode === 'function') {
        img.decode().catch(() => {}).finally(finish);
      } else {
        finish();
      }
    };

    img.addEventListener('load', onLoad, { once: true });
    img.addEventListener('error', finish, { once: true });
    if (!img.src) img.src = src;

    if (typeof window !== 'undefined') {
      window.setTimeout(finish, 2500);
    } else {
      finish();
    }
  });
}

/**
 * Eagerly decodes all image clips and clip thumbnails so Clip 3, 4, 5+ never render
 * blank/black frames waiting for async image decode on cut or export.
 */
export async function preloadProjectMedia(clips: VideoClip[], cache: MediaCache): Promise<void> {
  const urls = new Set<string>(Object.values(ASSET_IMAGES));
  for (const clip of clips) {
    if (clip.sourceType === 'image' && clip.srcUrl) {
      urls.add(clip.srcUrl);
    }
    if (clip.thumbnailUrl) {
      urls.add(clip.thumbnailUrl);
    }
  }
  await Promise.all(Array.from(urls).map((url) => loadAndDecodeImage(url, cache)));
}

const DESKTOP_MAX_CACHED_VIDEOS = 5;
const MOBILE_MAX_CACHED_VIDEOS = 3;

export function getRecommendedVideoCacheLimit(): number {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) {
      return MOBILE_MAX_CACHED_VIDEOS;
    }
  }
  if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth <= 820) {
    return MOBILE_MAX_CACHED_VIDEOS;
  }
  return DESKTOP_MAX_CACHED_VIDEOS;
}

function disposeSingleVideoElement(video: HTMLVideoElement): void {
  try {
    video.pause();
    video.onloadeddata = null;
    video.oncanplay = null;
    video.onseeked = null;
    video.removeAttribute('src');
    video.load();
  } catch {
    // Ignore cleanup errors
  }
}

export function getOrCreateVideoElement(
  src: string,
  cache: MediaCache,
  cacheKey = src,
  protectedKeys?: Set<string>
): HTMLVideoElement {
  const existing = cache.videos.get(cacheKey);
  if (existing) {
    // Refresh LRU order cleanly
    cache.videos.delete(cacheKey);
    cache.videos.set(cacheKey, existing);
    return existing;
  }

  const limit = getRecommendedVideoCacheLimit();
  if (cache.videos.size >= limit) {
    for (const [key, candidate] of cache.videos.entries()) {
      if (cache.videos.size < limit) break;
      if (key.endsWith('#track') || protectedKeys?.has(key)) continue;
      disposeSingleVideoElement(candidate);
      cache.videos.delete(key);
    }
  }

  const video = document.createElement('video');
  video.src = src;
  video.crossOrigin = 'anonymous';
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.muted = true;
  video.preload = 'auto';
  video.onloadeddata = () => cache.onMediaReady?.();
  video.oncanplay = () => cache.onMediaReady?.();
  video.onseeked = () => cache.onMediaReady?.();
  cache.videos.set(cacheKey, video);
  return video;
}

function waitForVideoReady(
  video: HTMLVideoElement,
  targetTime: number,
  maxWaitMs: number
): Promise<void> {
  if (video.readyState >= 2 && Math.abs(video.currentTime - targetTime) <= 0.12) {
    return Promise.resolve();
  }
  return Promise.race([
    new Promise<void>((resolve) => {
      let doneCalled = false;
      const done = () => {
        if (doneCalled) return;
        doneCalled = true;
        video.removeEventListener('canplay', onReady);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('seeked', onReady);
        video.removeEventListener('error', done);
        resolve();
      };
      const onReady = () => {
        if (!video.seeking && Math.abs(video.currentTime - targetTime) > 0.12) {
          try {
            video.currentTime = targetTime;
            return;
          } catch {
            // Ignore seek failure
          }
        }
        if (video.readyState >= 2) done();
      };
      video.addEventListener('canplay', onReady);
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('seeked', onReady);
      video.addEventListener('error', done);
      if (video.readyState >= 1 && !video.seeking) {
        try {
          video.currentTime = targetTime;
        } catch {
          // Ignore
        }
      }
    }),
    new Promise<void>((resolve) => window.setTimeout(resolve, maxWaitMs)),
  ]);
}

export async function warmInitialVideoFrames(
  clips: VideoClip[],
  cache: MediaCache,
  maxWaitMs = 900
): Promise<void> {
  const initialVideos: Array<{ video: HTMLVideoElement; targetTime: number }> = [];
  const cacheLimit = getRecommendedVideoCacheLimit();
  for (const clip of clips) {
    if (clip.sourceType !== 'video' || !clip.srcUrl) continue;
    const isStartRelevant = (clip.track ?? 'V1') === 'V1' || (clip.startTime ?? 0) <= 0.5;
    if (!isStartRelevant) continue;
    const video = getOrCreateVideoElement(clip.srcUrl, cache);
    initialVideos.push({ video, targetTime: getClipMediaTime(clip, 0) });
    if (initialVideos.length >= cacheLimit) break;
  }

  if (initialVideos.length === 0) return;

  await Promise.all(
    initialVideos.map(({ video, targetTime }) => waitForVideoReady(video, targetTime, maxWaitMs))
  );
}

/**
 * Checks whether all video clips active at `currentTime` are decoded (`readyState >= 2`).
 * Used by ExportModal to pause wall-clock advance briefly during Clip 2 -> Clip 3+ transitions
 * so slow mobile decoders never produce black frames in the exported file.
 */
export function areActiveClipsReady(
  clips: VideoClip[],
  currentTime: number,
  cache: MediaCache
): boolean {
  const v1Spans = computeClipSpans(clips, 'V1');
  const v2Spans = computeClipSpans(clips, 'V2');
  const v3Spans = computeClipSpans(clips, 'V3');
  const v4Spans = computeClipSpans(clips, 'V4');

  const activeV1 = v1Spans.find((s) => currentTime >= s.start && currentTime < s.end);
  const checkClips: Array<{ span: ClipTimelineSpan; isPrev?: boolean }> = [];
  if (activeV1) {
    checkClips.push({ span: activeV1 });
    const transDur = getEffectiveTransitionWindow(
      activeV1.duration,
      activeV1.clip.transitionDuration
    );
    if (
      activeV1.index > 0 &&
      activeV1.clip.transitionIn !== 'none' &&
      currentTime - activeV1.start < transDur
    ) {
      checkClips.push({ span: v1Spans[activeV1.index - 1], isPrev: true });
    }
  }
  for (const s of v2Spans) {
    if (currentTime >= s.start && currentTime <= s.end) checkClips.push({ span: s });
  }
  for (const s of v3Spans) {
    if (currentTime >= s.start && currentTime <= s.end) checkClips.push({ span: s });
  }
  for (const s of v4Spans) {
    if (currentTime >= s.start && currentTime <= s.end) checkClips.push({ span: s });
  }

  for (const { span, isPrev } of checkClips) {
    if (span.clip.sourceType === 'image' && span.clip.srcUrl) {
      const img = getOrLoadImage(span.clip.srcUrl, cache);
      if (!img) return false;
    } else if (span.clip.sourceType === 'video' && span.clip.srcUrl) {
      const key =
        isPrev && activeV1 && span.clip.srcUrl === activeV1.clip.srcUrl
          ? `${span.clip.srcUrl}#prev`
          : span.clip.srcUrl;
      const video = getOrCreateVideoElement(span.clip.srcUrl, cache, key);
      if (video.readyState < 2) return false;
    }
  }
  return true;
}

export function disposeTrackingVideoCache(cache: MediaCache): void {
  for (const [key, video] of cache.videos.entries()) {
    if (!key.endsWith('#track')) continue;
    try {
      video.pause();
      video.onloadeddata = null;
      video.oncanplay = null;
      video.onseeked = null;
      video.removeAttribute('src');
      video.load();
    } catch {
      // Ignore cleanup errors
    }
    cache.videos.delete(key);
  }
}

export async function renderClipAnalysisFrame(
  ctx: CanvasRenderingContext2D,
  clip: VideoClip,
  clipLocalTime: number,
  width: number,
  height: number,
  cache: MediaCache
): Promise<void> {
  if (clip.sourceType === 'image' && clip.srcUrl) {
    await loadAndDecodeImage(clip.srcUrl, cache);
  } else if (clip.sourceType === 'procedural') {
    const sceneSrc = getSceneImageSrc(clip.proceduralSceneId);
    await loadAndDecodeImage(sceneSrc, cache);
  } else if (clip.sourceType === 'video' && clip.srcUrl) {
    const trackKey = `${clip.srcUrl}#track`;
    const video = getOrCreateVideoElement(clip.srcUrl, cache, trackKey);
    const mediaTime = Math.min(
      clip.trimEnd,
      Math.max(clip.trimStart, clip.trimStart + clipLocalTime * clip.speed)
    );
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        video.removeEventListener('seeked', onReady);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('canplay', onReady);
        video.removeEventListener('error', done);
        resolve();
      };
      const onReady = () => {
        if (video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - mediaTime) <= 0.04) {
          done();
        }
      };

      if (video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - mediaTime) <= 0.04) {
        resolve();
        return;
      }

      video.addEventListener('seeked', onReady);
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('canplay', onReady);
      video.addEventListener('error', done);

      const attemptSeek = () => {
        if (settled) return;
        if (video.readyState >= 1) {
          try {
            if (Math.abs(video.currentTime - mediaTime) > 0.02) {
              video.currentTime = mediaTime;
            } else if (video.readyState >= 2) {
              done();
            }
          } catch {
            // Ignore seek failure
          }
        }
      };
      video.addEventListener('loadedmetadata', attemptSeek, { once: true });
      attemptSeek();
      window.setTimeout(done, 1500);
    });
  }

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#08070d';
  ctx.fillRect(0, 0, width, height);
  drawClipContent(
    ctx,
    clip,
    clipLocalTime,
    width,
    height,
    cache,
    false,
    true,
    clip.srcUrl ? `${clip.srcUrl}#track` : undefined,
    undefined,
    false,
    true
  );
}

export function disposeMediaCache(cache: MediaCache): void {
  for (const video of cache.videos.values()) {
    disposeSingleVideoElement(video);
  }
  cache.videos.clear();
  cache.images.clear();
  scanlinePatternCache.clear();
  if (cachedHalftoneCanvas) {
    cachedHalftoneCanvas.width = 0;
    cachedHalftoneCanvas.height = 0;
    cachedHalftoneCanvas = null;
    cachedHalftoneSizeKey = '';
  }
  if (cachedCensorCanvas) {
    cachedCensorCanvas.width = 0;
    cachedCensorCanvas.height = 0;
    cachedCensorCanvas = null;
  }
  disposeTransitionBuffers();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  zoom = 1,
  panX = 0,
  panY = 0
) {
  if (srcW <= 0 || srcH <= 0) return;
  const scale = Math.max(dstW / srcW, dstH / srcH) * zoom;
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = (dstW - drawW) / 2 + panX;
  const dy = (dstH - drawH) / 2 + panY;
  ctx.drawImage(source, dx, dy, drawW, drawH);
}

/**
 * Edit tools (Mirror / Flip / Rotate / Crop): set up `ctx` so media drawn into a
 * `w` x `h` box lands correctly in the `width` x `height` frame. Rotating by a
 * quarter turn swaps the box so the picture still fills the frame. Cropped edges
 * are clipped away (empty). Returns null when the clip has no edits (nothing changed).
 * The caller must call ctx.restore() when it gets a non-null result.
 */
function beginClipEditTransform(
  ctx: CanvasRenderingContext2D,
  clip: VideoClip,
  width: number,
  height: number
): { w: number; h: number } | null {
  const edit = getClipEditState(clip);
  const cropped = hasCrop(edit.crop);
  if (!edit.mirror && !edit.flipVertical && edit.rotation === 0 && !cropped) return null;
  ctx.save();
  if (cropped) {
    const { left, right, top, bottom } = edit.crop;
    ctx.beginPath();
    ctx.rect(
      left * width,
      top * height,
      Math.max(1, width * (1 - left - right)),
      Math.max(1, height * (1 - top - bottom))
    );
    ctx.clip();
  }
  ctx.translate(width / 2, height / 2);
  if (edit.mirror || edit.flipVertical) {
    ctx.scale(edit.mirror ? -1 : 1, edit.flipVertical ? -1 : 1);
  }
  if (edit.rotation !== 0) {
    ctx.rotate((edit.rotation * Math.PI) / 180);
  }
  const quarter = edit.rotation === 90 || edit.rotation === 270;
  const w = quarter ? height : width;
  const h = quarter ? width : height;
  ctx.translate(-w / 2, -h / 2);
  return { w, h };
}

function getSceneImageSrc(sceneId?: ProceduralSceneId): string {
  switch (sceneId) {
    case 'speedline_slash':
      return ASSET_IMAGES.speedlineSlash;
    case 'cyber_clutch':
      return ASSET_IMAGES.cyberClutch;
    case 'amv_neon':
      return ASSET_IMAGES.amvNeon;
    case 'domain_clash':
    default:
      return ASSET_IMAGES.domainClash;
  }
}

function drawProceduralScene(
  ctx: CanvasRenderingContext2D,
  sceneId: ProceduralSceneId | undefined,
  localTime: number,
  width: number,
  height: number,
  cache: MediaCache
) {
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, '#090710');
  bgGrad.addColorStop(0.5, '#160d29');
  bgGrad.addColorStop(1, '#07050c');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  if (sceneId !== 'neon_pulse') {
    const img = getOrLoadImage(getSceneImageSrc(sceneId), cache);
    if (img) {
      const zoom = 1.04 + Math.sin(localTime * 1.1) * 0.04;
      const panX = Math.cos(localTime * 0.7) * (width * 0.025);
      const panY = Math.sin(localTime * 0.9) * (height * 0.018);
      drawCoverImage(ctx, img, img.naturalWidth, img.naturalHeight, width, height, zoom, panX, panY);
    }
  } else {
    ctx.save();
    ctx.strokeStyle = 'rgba(168, 85, 247, 0.28)';
    ctx.lineWidth = 2;
    const horizon = height * 0.55;
    for (let i = -8; i <= 8; i++) {
      ctx.beginPath();
      ctx.moveTo(width / 2 + i * 25, horizon);
      ctx.lineTo(width / 2 + i * 160, height);
      ctx.stroke();
    }
    for (let j = 0; j < 10; j++) {
      const p = ((j / 10) + localTime * 0.35) % 1;
      const y = horizon + Math.pow(p, 1.8) * (height - horizon);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    const pulseRadius = 70 + Math.sin(localTime * 4) * 20;
    const orb = ctx.createRadialGradient(
      width / 2,
      horizon * 0.65,
      8,
      width / 2,
      horizon * 0.65,
      pulseRadius * 2.2
    );
    orb.addColorStop(0, '#f3e8ff');
    orb.addColorStop(0.35, '#a855f7');
    orb.addColorStop(1, 'rgba(139, 92, 246, 0)');
    ctx.fillStyle = orb;
    ctx.beginPath();
    ctx.arc(width / 2, horizon * 0.65, pulseRadius * 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.save();
  for (let i = 0; i < 16; i++) {
    const px = (Math.sin(i * 73.1 + localTime * 0.6) * 0.5 + 0.5) * width;
    const py = (1 - ((i * 0.13 + localTime * 0.18) % 1)) * height;
    const r = 1.5 + (i % 3) * 1.4;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(192, 132, 252, 0.65)' : 'rgba(139, 92, 246, 0.45)';
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function getCssFilter(
  preset: FilterPresetId,
  intensity: number,
  grade?: ColorGradingSettings
): string {
  const parts: string[] = [];

  if (preset !== 'none' && intensity > 0) {
    const def = FILTER_PRESETS.find((f) => f.id === preset);
    if (def && def.cssFilter !== 'none') {
      if (intensity >= 95) {
        parts.push(def.cssFilter);
      } else {
        const factor = intensity / 100;
        switch (preset) {
          case 'violet_neon':
            parts.push(
              `contrast(${1 + 0.22 * factor}) saturate(${1 + 0.45 * factor}) hue-rotate(${-10 * factor}deg)`
            );
            break;
          case 'anime_cel':
            parts.push(`contrast(${1 + 0.38 * factor}) saturate(${1 + 0.6 * factor})`);
            break;
          case 'hyper_contrast':
            parts.push(`contrast(${1 + 0.45 * factor}) saturate(${1 + 0.3 * factor})`);
            break;
          case 'retro_vhs':
            parts.push(
              `contrast(${1 + 0.1 * factor}) sepia(${0.22 * factor}) saturate(${1 - 0.15 * factor})`
            );
            break;
          case 'midnight_noir':
            parts.push(`grayscale(${factor}) contrast(${1 + 0.55 * factor})`);
            break;
          case 'sunset_ember':
            parts.push(
              `contrast(${1 + 0.18 * factor}) saturate(${1 + 0.35 * factor}) sepia(${0.18 * factor})`
            );
            break;
          case 'crisp_hdr':
            parts.push(`contrast(${1 + 0.25 * factor}) saturate(${1 + 0.2 * factor})`);
            break;
          case 'shibuya_cyber':
            parts.push(
              `contrast(${1 + 0.32 * factor}) saturate(${1 + 0.52 * factor}) hue-rotate(${-14 * factor}deg)`
            );
            break;
          case 'sakura_pastel':
            parts.push(
              `contrast(${1 + 0.05 * factor}) saturate(${1 + 0.25 * factor}) brightness(${1 + 0.1 * factor}) hue-rotate(${8 * factor}deg)`
            );
            break;
          case 'crimson_moon':
            parts.push(
              `contrast(${1 + 0.38 * factor}) saturate(${1 + 0.4 * factor}) hue-rotate(${-28 * factor}deg)`
            );
            break;
          case 'frost_aura':
            parts.push(
              `contrast(${1 + 0.24 * factor}) saturate(${1 + 0.15 * factor}) hue-rotate(${24 * factor}deg) brightness(${1 + 0.06 * factor})`
            );
            break;
          default:
            parts.push(def.cssFilter);
        }
      }
    }
  }

  if (grade) {
    const brightnessVal = Math.max(
      0.15,
      1 + grade.brightness * 0.006 + grade.exposure * 0.008
    );
    const contrastVal = Math.max(
      0.2,
      1 + grade.contrast * 0.007
    );
    const saturateVal = Math.max(0, 1 + grade.saturation * 0.01);

    if (Math.abs(brightnessVal - 1) > 0.005) parts.push(`brightness(${brightnessVal.toFixed(3)})`);
    if (Math.abs(contrastVal - 1) > 0.005) parts.push(`contrast(${contrastVal.toFixed(3)})`);
    if (Math.abs(saturateVal - 1) > 0.005) parts.push(`saturate(${saturateVal.toFixed(3)})`);
    if (Math.abs(grade.hue) > 0.5) parts.push(`hue-rotate(${grade.hue.toFixed(1)}deg)`);
  }

  return parts.length > 0 ? parts.join(' ') : 'none';
}

function applyPostColorGrading(
  ctx: CanvasRenderingContext2D,
  grade: ColorGradingSettings | undefined,
  width: number,
  height: number
) {
  if (!grade) return;

  // Temperature: warm amber (+) vs cool icy blue (-)
  if (Math.abs(grade.temperature) > 1) {
    ctx.save();
    ctx.globalCompositeOperation = 'soft-light';
    const alpha = (Math.abs(grade.temperature) / 100) * 0.42;
    ctx.fillStyle =
      grade.temperature > 0
        ? `rgba(255, 165, 70, ${alpha})`
        : `rgba(75, 160, 255, ${alpha})`;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // Tint: magenta (+) vs emerald green (-)
  if (Math.abs(grade.tint) > 1) {
    ctx.save();
    ctx.globalCompositeOperation = 'soft-light';
    const alpha = (Math.abs(grade.tint) / 100) * 0.36;
    ctx.fillStyle =
      grade.tint > 0 ? `rgba(232, 72, 180, ${alpha})` : `rgba(72, 220, 130, ${alpha})`;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // Highlights boost/recovery
  if (Math.abs(grade.highlights) > 1) {
    ctx.save();
    if (grade.highlights > 0) {
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = `rgba(255, 248, 255, ${(grade.highlights / 100) * 0.28})`;
    } else {
      ctx.globalCompositeOperation = 'multiply';
      const v = Math.round(255 - (Math.abs(grade.highlights) / 100) * 75);
      ctx.fillStyle = `rgb(${v}, ${v}, ${v})`;
    }
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // Shadows lift (+) or deepen (-)
  if (Math.abs(grade.shadows) > 1) {
    ctx.save();
    if (grade.shadows > 0) {
      ctx.globalCompositeOperation = 'lighten';
      ctx.fillStyle = `rgba(52, 42, 74, ${(grade.shadows / 100) * 0.65})`;
    } else {
      ctx.globalCompositeOperation = 'multiply';
      const v = Math.round(255 - (Math.abs(grade.shadows) / 100) * 95);
      ctx.fillStyle = `rgb(${v}, ${v}, ${v})`;
    }
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // Fade (lifted cinematic matte blacks)
  if (grade.fade > 1) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighten';
    ctx.fillStyle = `rgba(38, 30, 56, ${(grade.fade / 100) * 0.72})`;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // Sharpness and film grain: see colorFinish.ts (applied in drawClipContent).


  // Vignette radial shadow
  if (grade.vignette > 1) {
    ctx.save();
    const strength = (grade.vignette / 100) * 0.85;
    const vig = ctx.createRadialGradient(
      width / 2,
      height / 2,
      Math.min(width, height) * 0.25,
      width / 2,
      height / 2,
      Math.hypot(width, height) * 0.56
    );
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(0.65, `rgba(6, 4, 12, ${strength * 0.35})`);
    vig.addColorStop(1, `rgba(4, 3, 8, ${strength})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
}

function drawAnimeEffects(
  ctx: CanvasRenderingContext2D,
  fx: AnimeEffectSettings,
  time: number,
  width: number,
  height: number
) {
  if (fx.auraGlow > 0) {
    const strength = (fx.auraGlow / 100) * (0.45 + Math.sin(time * 8) * 0.12);
    ctx.save();
    const grad = ctx.createRadialGradient(
      width / 2,
      height / 2,
      Math.min(width, height) * 0.25,
      width / 2,
      height / 2,
      Math.max(width, height) * 0.72
    );
    grad.addColorStop(0, 'rgba(168, 85, 247, 0)');
    grad.addColorStop(0.7, `rgba(139, 92, 246, ${strength * 0.35})`);
    grad.addColorStop(1, `rgba(192, 132, 252, ${strength * 0.85})`);
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  const neonGlow = fx.neonGlow ?? 0;
  if (neonGlow > 0) {
    const alpha = (neonGlow / 100) * 0.42;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const glowGrad = ctx.createLinearGradient(0, 0, width, height);
    glowGrad.addColorStop(0, `rgba(168, 85, 247, ${alpha})`);
    glowGrad.addColorStop(0.5, `rgba(217, 70, 239, ${alpha * 0.55})`);
    glowGrad.addColorStop(1, `rgba(124, 58, 237, ${alpha})`);
    ctx.fillStyle = glowGrad;
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = `rgba(216, 180, 254, ${alpha * 1.4})`;
    ctx.lineWidth = Math.max(4, width * 0.012);
    ctx.strokeRect(0, 0, width, height);
    ctx.restore();
  }

  if (fx.speedlines > 0) {
    const count = Math.round(28 + (fx.speedlines / 100) * 52);
    const alpha = (fx.speedlines / 100) * 0.75;
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) * 0.7;
    ctx.save();
    ctx.strokeStyle = `rgba(244, 241, 255, ${alpha})`;
    for (let i = 0; i < count; i++) {
      const seed = Math.sin(i * 12.9898 + Math.floor(time * 18) * 78.233) * 43758.5453;
      const rand = seed - Math.floor(seed);
      const angle = (i / count) * Math.PI * 2 + rand * 0.15;
      const innerR = maxR * (0.34 + rand * 0.28);
      ctx.lineWidth = 1 + rand * 3;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * innerR, cy + Math.sin(angle) * innerR);
      ctx.lineTo(cx + Math.cos(angle) * maxR, cy + Math.sin(angle) * maxR);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (fx.chromaticSplit > 0) {
    const offset = (fx.chromaticSplit / 100) * 14 * (0.6 + Math.sin(time * 14) * 0.4);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.strokeStyle = 'rgba(236, 72, 153, 0.35)';
    ctx.lineWidth = Math.max(2, offset);
    ctx.strokeRect(offset, 0, width - offset * 2, height);
    ctx.strokeStyle = 'rgba(139, 92, 246, 0.45)';
    ctx.strokeRect(-offset * 0.5, 0, width, height);
    ctx.restore();
  }

  const glitchFx = fx.glitchFx ?? 0;
  if (glitchFx > 0) {
    const bandCount = Math.round(3 + (glitchFx / 100) * 7);
    const frameTick = Math.floor(time * 16);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (let i = 0; i < bandCount; i++) {
      const seed = Math.sin(i * 41.7 + frameTick * 19.3) * 43758.5453;
      const r = seed - Math.floor(seed);
      if (r > 0.45) {
        const y = r * height;
        const h = Math.max(4, height * (0.015 + (r % 0.04)));
        const shift = (r - 0.5) * 44 * (glitchFx / 100);
        ctx.fillStyle = i % 2 === 0 ? 'rgba(168, 85, 247, 0.38)' : 'rgba(236, 72, 153, 0.34)';
        ctx.fillRect(shift, y, width, h);
      }
    }
    ctx.restore();
  }

  if (fx.sakuraPetals > 0) {
    const petalCount = Math.round((fx.sakuraPetals / 100) * 32);
    ctx.save();
    for (let i = 0; i < petalCount; i++) {
      const progress = (time * (0.14 + (i % 5) * 0.03) + i * 0.17) % 1;
      const x = ((i * 97.3 + Math.sin(time * 2 + i) * 45) % (width + 60)) - 30;
      const y = progress * (height + 40) - 20;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(time * 1.6 + i);
      ctx.fillStyle = i % 3 === 0 ? 'rgba(244, 180, 212, 0.85)' : 'rgba(216, 180, 254, 0.78)';
      ctx.beginPath();
      ctx.ellipse(0, 0, 7, 3.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  if (fx.halftone > 0) {
    const alpha = (fx.halftone / 100) * 0.32;
    const overlay = getHalftoneOverlayCanvas(width, height);
    if (overlay) {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.drawImage(overlay, 0, 0);
      ctx.restore();
    }
  }

  if (fx.impactFlash > 0) {
    const pulse = Math.sin(time * 11);
    if (pulse > 0.86) {
      const flashAlpha = ((pulse - 0.86) / 0.14) * (fx.impactFlash / 100) * 0.55;
      ctx.save();
      ctx.fillStyle = `rgba(245, 243, 255, ${flashAlpha})`;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
  }

  const cinematicBars = fx.cinematicBars ?? 0;
  if (cinematicBars > 0) {
    const barHeight = Math.round(height * 0.12 * (cinematicBars / 100));
    ctx.save();
    ctx.fillStyle = '#050408';
    ctx.fillRect(0, 0, width, barHeight);
    ctx.fillRect(0, height - barHeight, width, barHeight);
    ctx.restore();
  }
}

function renderSingleVfxLayer(
  ctx: CanvasRenderingContext2D,
  layer: VfxLayer,
  localTime: number,
  width: number,
  height: number
) {
  const intensity = Math.max(0, Math.min(1, layer.intensity / 100));
  const opacity = Math.max(0, Math.min(1, layer.opacity / 100));
  if (intensity <= 0 || opacity <= 0) return;

  const sizeScale = Math.max(0.1, Math.min(2.2, layer.size / 100));
  const speed = Math.max(0.25, layer.speed);
  const cx = (layer.positionX / 100) * width;
  const cy = (layer.positionY / 100) * height;
  const t = localTime * speed;

  ctx.save();
  ctx.globalAlpha = opacity;

  switch (layer.type) {
    case 'glow': {
      const radius = Math.max(width, height) * 0.42 * sizeScale;
      const pulse = 0.85 + Math.sin(t * 4) * 0.15;
      const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius);
      grad.addColorStop(0, `rgba(233, 213, 255, ${intensity * 0.72 * pulse})`);
      grad.addColorStop(0.45, `rgba(168, 85, 247, ${intensity * 0.46 * pulse})`);
      grad.addColorStop(1, 'rgba(139, 92, 246, 0)');
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
      break;
    }

    case 'neon': {
      const pad = Math.max(4, (1 - Math.min(1, sizeScale)) * width * 0.15);
      const pulse = 0.7 + Math.sin(t * 6) * 0.3;
      ctx.globalCompositeOperation = 'screen';
      ctx.shadowColor = '#a855f7';
      ctx.shadowBlur = 24 * intensity * sizeScale;
      ctx.strokeStyle = `rgba(217, 70, 239, ${0.85 * intensity * pulse})`;
      ctx.lineWidth = Math.max(3, width * 0.012 * intensity * sizeScale);
      ctx.strokeRect(pad, pad, width - pad * 2, height - pad * 2);
      const rim = ctx.createRadialGradient(cx, cy, Math.min(width, height) * 0.15 * sizeScale, cx, cy, Math.max(width, height) * 0.7);
      rim.addColorStop(0, 'rgba(168, 85, 247, 0)');
      rim.addColorStop(1, `rgba(147, 51, 234, ${0.4 * intensity})`);
      ctx.fillStyle = rim;
      ctx.fillRect(0, 0, width, height);
      break;
    }

    case 'glitch': {
      const bands = Math.round(4 + intensity * 9);
      const tick = Math.floor(t * 16);
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < bands; i++) {
        const seed = Math.sin(i * 37.9 + tick * 17.1) * 43758.5453;
        const r = seed - Math.floor(seed);
        const bh = Math.max(4, height * (0.012 + (r % 0.045)) * sizeScale);
        const by = ((r * height + cy - height * 0.5 + height) % height);
        const shift = (r - 0.5) * 68 * intensity * sizeScale;
        ctx.fillStyle =
          i % 2 === 0
            ? `rgba(168, 85, 247, ${0.45 * intensity})`
            : `rgba(56, 189, 248, ${0.38 * intensity})`;
        ctx.fillRect(shift, by, width, bh);
      }
      break;
    }

    case 'rgb_split': {
      const offset = 18 * intensity * sizeScale * (0.65 + Math.sin(t * 10) * 0.35);
      ctx.globalCompositeOperation = 'screen';
      ctx.lineWidth = Math.max(3, offset * 0.7);
      ctx.strokeStyle = `rgba(244, 63, 94, ${0.65 * intensity})`;
      ctx.strokeRect(offset, -offset * 0.3, width - offset * 2, height);
      ctx.strokeStyle = `rgba(34, 211, 238, ${0.65 * intensity})`;
      ctx.strokeRect(-offset, offset * 0.3, width, height);
      const prism = ctx.createRadialGradient(cx, cy, 8, cx, cy, width * 0.45 * sizeScale);
      prism.addColorStop(0, `rgba(236, 72, 153, ${0.22 * intensity})`);
      prism.addColorStop(1, 'rgba(139, 92, 246, 0)');
      ctx.fillStyle = prism;
      ctx.fillRect(0, 0, width, height);
      break;
    }

    case 'motion_blur': {
      const streaks = Math.round(12 + intensity * 24);
      ctx.globalCompositeOperation = 'screen';
      const maxR = Math.hypot(width, height) * 0.65 * sizeScale;
      ctx.strokeStyle = `rgba(216, 180, 254, ${0.28 * intensity})`;
      for (let i = 0; i < streaks; i++) {
        const angle = (i / streaks) * Math.PI * 2 + t * 0.4;
        const inner = maxR * 0.25;
        ctx.lineWidth = Math.max(1.5, 4 * intensity);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angle) * inner, cy + Math.sin(angle) * inner);
        ctx.lineTo(cx + Math.cos(angle) * maxR, cy + Math.sin(angle) * maxR);
        ctx.stroke();
      }
      break;
    }

    case 'shake': {
      // Camera translation is handled before frame draw; add subtle kinetic impact border
      const pulse = Math.abs(Math.sin(t * 18));
      ctx.strokeStyle = `rgba(192, 132, 252, ${0.24 * intensity * pulse})`;
      ctx.lineWidth = Math.max(2, width * 0.008 * sizeScale);
      ctx.strokeRect(0, 0, width, height);
      break;
    }

    case 'flash': {
      const wave = Math.sin(t * 10);
      const flashAlpha = Math.max(0, wave) * intensity * 0.72;
      if (flashAlpha > 0.02) {
        const grad = ctx.createRadialGradient(
          cx,
          cy,
          4,
          cx,
          cy,
          Math.max(width, height) * 0.8 * sizeScale
        );
        grad.addColorStop(0, `rgba(255, 250, 255, ${flashAlpha})`);
        grad.addColorStop(1, `rgba(192, 132, 252, ${flashAlpha * 0.55})`);
        ctx.globalCompositeOperation = 'screen';
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);
      }
      break;
    }

    case 'lightning': {
      const bolts = Math.max(2, Math.round(2 + intensity * 4));
      const tick = Math.floor(t * 14);
      ctx.globalCompositeOperation = 'screen';
      for (let b = 0; b < bolts; b++) {
        ctx.beginPath();
        let x = cx + ((b - bolts / 2) * width * 0.14 * sizeScale);
        let y = Math.max(0, cy - height * 0.45 * sizeScale);
        ctx.moveTo(x, y);
        const segments = 7;
        for (let s = 1; s <= segments; s++) {
          const seed = Math.sin(b * 91.3 + s * 27.7 + tick * 13.1) * 43758.5453;
          const rand = seed - Math.floor(seed) - 0.5;
          x += rand * width * 0.16 * sizeScale;
          y += (height * 0.9 * sizeScale) / segments;
          ctx.lineTo(x, y);
        }
        ctx.shadowColor = '#c084fc';
        ctx.shadowBlur = 16 * intensity;
        ctx.strokeStyle = `rgba(233, 213, 255, ${0.85 * intensity})`;
        ctx.lineWidth = Math.max(1.5, 3.5 * intensity * sizeScale);
        ctx.stroke();
      }
      break;
    }

    case 'particles': {
      const count = Math.round(14 + intensity * 38);
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < count; i++) {
        const seedX = Math.sin(i * 45.2 + 1.3) * 0.5 + 0.5;
        const life = (t * (0.28 + (i % 5) * 0.06) + i * 0.13) % 1;
        const px =
          cx + (seedX - 0.5) * width * sizeScale + Math.sin(t * 3 + i) * 28 * sizeScale;
        const py = cy + (0.5 - life) * height * sizeScale;
        const r = (2 + (i % 4) * 1.5) * Math.max(0.5, sizeScale * 0.85);
        ctx.fillStyle =
          i % 3 === 0
            ? `rgba(244, 180, 255, ${0.9 * intensity})`
            : `rgba(168, 85, 247, ${0.75 * intensity})`;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }

    case 'cinematic': {
      const barH = Math.round(height * 0.11 * intensity * Math.min(1.5, sizeScale));
      ctx.fillStyle = '#040308';
      ctx.fillRect(0, 0, width, barH);
      ctx.fillRect(0, height - barH, width, barH);

      // Subtle anamorphic violet flare streak
      ctx.globalCompositeOperation = 'screen';
      const flareW = width * 0.85 * sizeScale;
      const flare = ctx.createLinearGradient(cx - flareW / 2, cy, cx + flareW / 2, cy);
      flare.addColorStop(0, 'rgba(168, 85, 247, 0)');
      flare.addColorStop(0.5, `rgba(216, 180, 254, ${0.38 * intensity})`);
      flare.addColorStop(1, 'rgba(168, 85, 247, 0)');
      ctx.fillStyle = flare;
      ctx.fillRect(cx - flareW / 2, cy - 3 * sizeScale, flareW, 6 * sizeScale);
      break;
    }
  }

  ctx.restore();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines.length > 0 ? lines : [text];
}

/** Looping glow (glow_pulse) for text styles other than Neon: a pulsing halo in the text's colour. */
function applyTextGlow(ctx: CanvasRenderingContext2D, color: string, blur: number) {
  ctx.shadowColor = color;
  ctx.shadowBlur = Math.max(0, blur);
}

/**
 * Canvas font for a text: the picked font (text style), else the preset's own font. With no
 * style this is exactly the font string the presets always used. pxSize is the text's size at
 * this frame width; killfeed draws at 80 % of it.
 */
export function textOverlayFontCss(
  overlay: TextOverlay,
  pxSize: number,
  ts: ResolvedTextStyle | null = resolveTextStyle(overlay.style, overlay.stylePreset)
): string {
  const size = overlay.stylePreset === 'killfeed' ? Math.round(pxSize * 0.8) : pxSize;
  if (ts?.font) return textFontCss(ts.font, size, ts.bold);
  const weight = (presetWeight: number) => (ts?.bold ? 800 : presetWeight);
  if (overlay.stylePreset === 'manga') return `${weight(800)} ${size}px "Outfit", sans-serif`;
  if (overlay.stylePreset === 'neon') return `${weight(700)} ${size}px "Outfit", sans-serif`;
  if (overlay.stylePreset === 'killfeed') return `${weight(700)} ${size}px "JetBrains Mono", monospace`;
  return `${weight(600)} ${size}px "Plus Jakarta Sans", sans-serif`;
}

/** Where a text sits on the frame, for touch editing in the preview. Canvas pixels. */
export interface TextOverlayLayout {
  /** Anchor point (the point the text is drawn around), after animation offsets. */
  x: number;
  y: number;
  /** Box around the text relative to the anchor, before scale and rotation. */
  left: number;
  right: number;
  top: number;
  bottom: number;
  scale: number;
  rotationDeg: number;
  /** Following a motion track: its position comes from the track, not xPercent/yPercent. */
  attached: boolean;
  /** The position the text uses when not animated (what dragging changes). */
  baseXPercent: number;
  baseYPercent: number;
}

/**
 * Same position, font, wrapping and line spacing as drawTextOverlay, without drawing.
 * Measures the full text (not the typewriter's visible part) so the box does not jump.
 */
export function getTextOverlayLayout(
  ctx: CanvasRenderingContext2D,
  overlay: TextOverlay,
  currentTime: number,
  width: number,
  height: number,
  motionTracks?: MotionTrackData[],
  allClipSpans: ClipTimelineSpan[] = []
): TextOverlayLayout | null {
  if (!overlay.text.trim()) return null;
  const scaleFactor = width / 720;
  const pxSize = Math.round(overlay.fontSize * Math.max(0.75, scaleFactor));
  const align = overlay.textAlign ?? 'center';
  const baseXPercent = overlay.xPercent ?? (align === 'left' ? 8 : align === 'right' ? 92 : 50);
  const baseYPercent =
    overlay.yPercent ?? (overlay.positionY === 'top' ? 16 : overlay.positionY === 'center' ? 50 : 84);
  const resolvedPos = resolveAttachedOverlayPosition(
    overlay.motionTrackAttachment,
    motionTracks,
    currentTime,
    allClipSpans,
    baseXPercent,
    baseYPercent
  );
  let y = height * (resolvedPos.yPercent / 100);
  let x = width * (resolvedPos.xPercent / 100);
  const anim = evaluateTextAnimation(overlay, currentTime);
  if (anim.offsetRefY !== 0) y += anim.offsetRefY * scaleFactor;
  if (anim.offsetRefX !== 0) x += anim.offsetRefX * scaleFactor;
  if (anim.offsetPctX !== 0) x += (anim.offsetPctX / 100) * width;
  if (anim.offsetPctY !== 0) y += (anim.offsetPctY / 100) * height;

  const ts = resolveTextStyle(overlay.style, overlay.stylePreset);
  const lhScale = ts ? ts.lineHeight / 100 : 1;
  const font = textOverlayFontCss(overlay, pxSize, ts);
  let lineH: number;
  let padRef = 18;
  let extraH = pxSize * 0.35;
  let text = overlay.text;
  if (overlay.stylePreset === 'manga') {
    text = text.toUpperCase();
    lineH = pxSize * 1.18 * lhScale;
  } else if (overlay.stylePreset === 'neon') {
    lineH = pxSize * 1.18 * lhScale;
  } else if (overlay.stylePreset === 'killfeed') {
    const kfSize = Math.round(pxSize * 0.8);
    lineH = kfSize * 1.3 * lhScale;
    padRef = 20;
    extraH = kfSize * 0.45;
  } else {
    lineH = pxSize * 1.24 * lhScale;
  }

  ctx.save();
  ctx.font = font;
  if (ts && ts.letterSpacing !== 0 && 'letterSpacing' in ctx) {
    ctx.letterSpacing = `${ts.letterSpacing * scaleFactor}px`;
  }
  const lines = wrapTextLines(ctx, text, width * 0.84);
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
  ctx.restore();

  const padX = padRef * scaleFactor;
  const boxW = widest + padX * 2;
  const boxH = lines.length * lineH + extraH;
  const left = align === 'left' ? -padX : align === 'right' ? -boxW + padX : -boxW / 2;
  return {
    x,
    y,
    left,
    right: left + boxW,
    top: -boxH / 2,
    bottom: boxH / 2,
    scale: anim.scale,
    rotationDeg: anim.rotationDeg + (ts?.rotation ?? 0),
    attached: Boolean(overlay.motionTrackAttachment),
    baseXPercent,
    baseYPercent,
  };
}

/** Exported for tests; the app calls it through renderTimelineFrame. */
export function drawTextOverlay(
  ctx: CanvasRenderingContext2D,
  overlay: TextOverlay,
  currentTime: number,
  width: number,
  height: number,
  motionTracks?: MotionTrackData[],
  allClipSpans: ClipTimelineSpan[] = []
) {
  if (!overlay.text.trim()) return;
  const scaleFactor = width / 720;
  const pxSize = Math.round(overlay.fontSize * Math.max(0.75, scaleFactor));

  const align = overlay.textAlign ?? 'center';
  const defaultXPct =
    overlay.xPercent ?? (align === 'left' ? 8 : align === 'right' ? 92 : 50);
  const defaultYPct =
    overlay.yPercent ??
    (overlay.positionY === 'top' ? 16 : overlay.positionY === 'center' ? 50 : 84);

  const resolvedPos = resolveAttachedOverlayPosition(
    overlay.motionTrackAttachment,
    motionTracks,
    currentTime,
    allClipSpans,
    defaultXPct,
    defaultYPct
  );

  let y = height * (resolvedPos.yPercent / 100);
  let x = width * (resolvedPos.xPercent / 100);

  // Entrance, exit, looping glow and keyframes (textAnimation.ts). Without the Phase 2 fields
  // this gives exactly the values the original fade / pop / slide_up / typewriter code did.
  const anim = evaluateTextAnimation(overlay, currentTime);
  const alpha = anim.alpha;
  const animScale = anim.scale;
  const visibleText = anim.visibleChars === null ? overlay.text : overlay.text.slice(0, anim.visibleChars);
  const glowBlur = anim.glowBlurRef === null ? null : anim.glowBlurRef * scaleFactor;

  if (anim.offsetRefY !== 0) y += anim.offsetRefY * scaleFactor;
  if (anim.offsetRefX !== 0) x += anim.offsetRefX * scaleFactor;
  if (anim.offsetPctX !== 0) x += (anim.offsetPctX / 100) * width;
  if (anim.offsetPctY !== 0) y += (anim.offsetPctY / 100) * height;

  // Stage 4 per-text style. null when the text has none: then every step below draws exactly
  // what it did before (the legacy drawing test checks this).
  const ts = resolveTextStyle(overlay.style, overlay.stylePreset);
  const lhScale = ts ? ts.lineHeight / 100 : 1;
  const fontCss = textOverlayFontCss(overlay, pxSize, ts);

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.translate(x, y);
  const rotationDeg = anim.rotationDeg + (ts?.rotation ?? 0);
  if (rotationDeg !== 0) ctx.rotate((rotationDeg * Math.PI) / 180);
  ctx.scale(animScale, animScale);
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  if (ts && ts.letterSpacing !== 0 && 'letterSpacing' in ctx) {
    ctx.letterSpacing = `${ts.letterSpacing * scaleFactor}px`;
  }

  const maxLineWidth = width * 0.84;

  /** Box behind the text: the preset's own box, or the style's background override. */
  const boxFill = (presetFill: string | null): string | null => {
    if (!ts?.background) return presetFill;
    return ts.background.opacity > 0 ? hexToRgba(ts.background.color, ts.background.opacity / 100) : null;
  };
  const drawBox = (
    lines: string[],
    lineH: number,
    extraH: number,
    padRef: number,
    radiusRef: number,
    fill: string,
    border: string | null
  ) => {
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const padX = padRef * scaleFactor;
    const boxW = widest + padX * 2;
    const boxH = lines.length * lineH + extraH;
    const boxX = align === 'left' ? -padX : align === 'right' ? -boxW + padX : -boxW / 2;
    ctx.fillStyle = fill;
    if (border) {
      ctx.strokeStyle = border;
      ctx.lineWidth = 2;
    }
    ctx.beginPath();
    ctx.roundRect(boxX, -boxH / 2, boxW, boxH, radiusRef * scaleFactor);
    ctx.fill();
    if (border) ctx.stroke();
  };
  /** Glow, drop shadow and outline drawn under one line, before the preset's own fill. */
  const underlay = (line: string, ly: number, withOutline: boolean) => {
    if (!ts) return;
    const outlinePx = withOutline ? ts.outlineWidth * scaleFactor : 0;
    if (ts.glow > 0) {
      ctx.save();
      ctx.shadowColor = ts.glowColor;
      ctx.shadowBlur = textStyleGlowBlur(ts.glow) * scaleFactor;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
      ctx.fillStyle = ts.glowColor;
      ctx.fillText(line, 0, ly);
      ctx.restore();
    }
    if (ts.shadow > 0) {
      const geo = shadowGeometry(ts.shadow);
      ctx.save();
      ctx.shadowColor = ts.shadowColor;
      ctx.shadowBlur = geo.blur * scaleFactor;
      ctx.shadowOffsetX = geo.offset * scaleFactor;
      ctx.shadowOffsetY = geo.offset * scaleFactor;
      if (outlinePx > 0) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = outlinePx * 2;
        ctx.strokeStyle = ts.outlineColor;
        ctx.strokeText(line, 0, ly);
      }
      ctx.fillStyle = overlay.color;
      ctx.fillText(line, 0, ly);
      ctx.restore();
    }
    if (outlinePx > 0) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0)';
      ctx.shadowBlur = 0;
      ctx.lineJoin = 'round';
      ctx.lineWidth = outlinePx * 2;
      ctx.strokeStyle = ts.outlineColor;
      ctx.strokeText(line, 0, ly);
      ctx.restore();
    }
  };

  if (overlay.stylePreset === 'manga') {
    const txt = visibleText.toUpperCase();
    ctx.font = fontCss;
    const lines = wrapTextLines(ctx, txt, maxLineWidth);
    const lineH = pxSize * 1.18 * lhScale;
    const startY = -((lines.length - 1) * lineH) / 2;
    const mangaBox = boxFill(null);
    if (mangaBox) drawBox(lines, lineH, pxSize * 0.35, 18, 6, mangaBox, null);
    // Manga already has an outline: the style's outline replaces it instead of adding a second.
    const customOutline = ts !== null && ts.outlineWidth > 0;
    ctx.lineWidth = customOutline ? ts.outlineWidth * scaleFactor * 2 : Math.max(4, pxSize * 0.16);
    ctx.strokeStyle = customOutline ? ts.outlineColor : '#08070d';
    if (customOutline) ctx.lineJoin = 'round';
    ctx.fillStyle = overlay.color;
    if (glowBlur !== null) applyTextGlow(ctx, overlay.color, glowBlur);
    lines.forEach((line, idx) => {
      const ly = startY + idx * lineH;
      if (ts) {
        underlay(line, ly, false);
        ctx.fillStyle = overlay.color;
      }
      ctx.strokeText(line, 0, ly);
      ctx.fillText(line, 0, ly);
    });
  } else if (overlay.stylePreset === 'neon') {
    const pulseBlur = glowBlur !== null ? glowBlur / scaleFactor : 22;
    ctx.font = fontCss;
    const lines = wrapTextLines(ctx, visibleText, maxLineWidth);
    const lineH = pxSize * 1.18 * lhScale;
    const startY = -((lines.length - 1) * lineH) / 2;
    const neonBox = boxFill(null);
    if (neonBox) drawBox(lines, lineH, pxSize * 0.35, 18, 6, neonBox, null);
    lines.forEach((line, idx) => {
      const ly = startY + idx * lineH;
      if (ts) underlay(line, ly, true);
      ctx.shadowColor = '#a855f7';
      ctx.shadowBlur = pulseBlur * scaleFactor;
      ctx.fillStyle = overlay.color;
      ctx.fillText(line, 0, ly);
      ctx.shadowBlur = 6;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(line, 0, ly);
    });
  } else if (overlay.stylePreset === 'killfeed') {
    const kfSize = Math.round(pxSize * 0.8);
    ctx.font = fontCss;
    const lines = wrapTextLines(ctx, visibleText, maxLineWidth);
    const lineH = kfSize * 1.3 * lhScale;
    const kfBox = boxFill('rgba(14, 11, 24, 0.86)');
    if (kfBox) drawBox(lines, lineH, kfSize * 0.45, 20, 8, kfBox, '#a855f7');
    ctx.fillStyle = overlay.color;
    if (glowBlur !== null) applyTextGlow(ctx, overlay.color, glowBlur);
    const startY = -((lines.length - 1) * lineH) / 2;
    lines.forEach((line, idx) => {
      const ly = startY + idx * lineH;
      if (ts) {
        underlay(line, ly, true);
        ctx.fillStyle = overlay.color;
      }
      ctx.fillText(line, 0, ly);
    });
  } else {
    ctx.font = fontCss;
    const lines = wrapTextLines(ctx, visibleText, maxLineWidth);
    const lineH = pxSize * 1.24 * lhScale;
    const subBox = boxFill('rgba(8, 7, 13, 0.72)');
    if (subBox) drawBox(lines, lineH, pxSize * 0.35, 18, 6, subBox, null);
    ctx.fillStyle = overlay.color;
    if (glowBlur !== null) applyTextGlow(ctx, overlay.color, glowBlur);
    const startY = -((lines.length - 1) * lineH) / 2;
    lines.forEach((line, idx) => {
      const ly = startY + idx * lineH;
      if (ts) {
        underlay(line, ly, true);
        ctx.fillStyle = overlay.color;
      }
      ctx.fillText(line, 0, ly);
    });
  }

  ctx.restore();
}

function drawClipContent(
  ctx: CanvasRenderingContext2D,
  clip: VideoClip,
  clipLocalTime: number,
  width: number,
  height: number,
  cache: MediaCache,
  isPlaying: boolean,
  isMuted: boolean,
  videoCacheKeyOverride?: string,
  extraFilter?: string,
  bypassColorGrade = false,
  bypassChromaKey = false
) {
  const kf = evaluateClipKeyframes(clip, clipLocalTime);

  ctx.save();
  if (kf.hasKeyframes) {
    const kfAlpha = Math.max(0, Math.min(1, kf.opacity / 100));
    ctx.globalAlpha = ctx.globalAlpha * kfAlpha;
    const scaleFactor = Math.max(0.1, kf.scale / 100);
    ctx.translate(
      width / 2 + (kf.positionX / 100) * width,
      height / 2 + (kf.positionY / 100) * height
    );
    if (Math.abs(kf.rotation) > 0.05) {
      ctx.rotate((kf.rotation * Math.PI) / 180);
    }
    if (Math.abs(scaleFactor - 1) > 0.002) {
      ctx.scale(scaleFactor, scaleFactor);
    }
    ctx.translate(-width / 2, -height / 2);
  }

  const grade = clip.colorGrade ?? DEFAULT_COLOR_GRADE;
  const needsAdvancedGrade = !bypassColorGrade && hasActiveAdvancedGrade(grade);
  const needsChromaKey = !bypassChromaKey && hasActiveChromaKey(clip.chromaKey);
  const evaluatedMask = evaluateClipMask(clip, clipLocalTime);
  const needsMask = hasActiveMask(evaluatedMask);
  const blendConfig = getClipBlendConfig(clip);
  const needsBlendSplit = blendConfig.blendMode !== 'normal' && blendConfig.intensityNorm < 0.995;
  const needsFinish = !bypassColorGrade && needsColorFinish(grade);
  const needsScratchBuffer =
    needsAdvancedGrade || needsChromaKey || needsMask || needsBlendSplit || needsFinish;

  const scratchCanvas = needsScratchBuffer
    ? getReusableGradingBufferCanvas(width, height)
    : null;
  const scratchCtx = scratchCanvas ? scratchCanvas.getContext('2d') : null;
  const drawTargetCtx = scratchCtx ?? ctx;

  if (scratchCtx && scratchCanvas) {
    scratchCtx.setTransform(1, 0, 0, 1, 0, 0);
    scratchCtx.clearRect(0, 0, width, height);
  } else if (blendConfig.blendMode !== 'normal') {
    ctx.globalCompositeOperation = blendConfig.compositeOp;
  }

  drawTargetCtx.save();
  const baseFilter = bypassColorGrade
    ? 'none'
    : getCssFilter(clip.filter, clip.filterIntensity, clip.colorGrade);
  const combinedFilter =
    extraFilter && extraFilter !== 'none'
      ? baseFilter !== 'none'
        ? `${baseFilter} ${extraFilter}`
        : extraFilter
      : baseFilter;
  if ('filter' in drawTargetCtx) {
    drawTargetCtx.filter = combinedFilter;
  }

  const mediaTime = getClipMediaTime(clip, clipLocalTime);
  const frozen = isFreezeFrame(clip);

  // Edit tools: draw the media through the clip's Mirror / Flip / Rotate / Crop.
  const editBox = beginClipEditTransform(drawTargetCtx, clip, width, height);
  const mw = editBox ? editBox.w : width;
  const mh = editBox ? editBox.h : height;

  const exportFrame =
    activeFrameSource && clip.sourceType === 'video' && clip.srcUrl
      ? activeFrameSource.getFrame(clip, mediaTime, videoCacheKeyOverride ?? clip.srcUrl)
      : null;

  if (activeFrameSource && clip.sourceType === 'video' && clip.srcUrl) {
    // Frame-accurate export: exact decoded frame, no live <video> element involved.
    if (exportFrame) {
      drawCoverImage(drawTargetCtx, exportFrame.image, exportFrame.width, exportFrame.height, mw, mh);
    } else {
      const thumb = clip.thumbnailUrl ? getOrLoadImage(clip.thumbnailUrl, cache) : null;
      if (thumb) {
        drawCoverImage(drawTargetCtx, thumb, thumb.naturalWidth, thumb.naturalHeight, mw, mh);
      }
    }
  } else if (clip.sourceType === 'video' && clip.srcUrl) {
    const video = getOrCreateVideoElement(
      clip.srcUrl,
      cache,
      videoCacheKeyOverride ?? clip.srcUrl
    );
    if (video.readyState >= 2) {
      try {
        video.playbackRate = Math.min(4, Math.max(0.25, clip.speed));
      } catch {
        // Fallback if WebView limits playbackRate range
      }
      video.muted = isMuted || clip.volume <= 0 || frozen;
      video.volume = Math.min(1, Math.max(0, clip.volume / 100));
      if (!isMuted && clip.volume > 0 && !frozen) {
        audioEngine.attachVideoElement(video);
      }
      if (isPlaying && !frozen) {
        const needsResync =
          !video.seeking &&
          (Math.abs(video.currentTime - mediaTime) > 0.18 ||
            (video.ended && mediaTime < clip.trimEnd - 0.08));
        if (needsResync) {
          try {
            video.currentTime = mediaTime;
          } catch {
            // Ignore seek failure before metadata settle
          }
        }
        if (video.paused && mediaTime < clip.trimEnd - 0.04) {
          video.play().catch(() => {});
        }
      } else {
        if (!video.paused) video.pause();
        if (!video.seeking && Math.abs(video.currentTime - mediaTime) > 0.06) {
          try {
            video.currentTime = mediaTime;
          } catch {
            // Ignore seek failure before metadata settle
          }
        }
      }
      drawCoverImage(drawTargetCtx, video, video.videoWidth, video.videoHeight, mw, mh);
    } else {
      const thumb = clip.thumbnailUrl ? getOrLoadImage(clip.thumbnailUrl, cache) : null;
      if (thumb) {
        drawCoverImage(drawTargetCtx, thumb, thumb.naturalWidth, thumb.naturalHeight, mw, mh);
      } else {
        drawProceduralScene(drawTargetCtx, 'cyber_clutch', clipLocalTime, mw, mh, cache);
      }
    }
  } else if (clip.sourceType === 'image' && clip.srcUrl) {
    const img =
      getOrLoadImage(clip.srcUrl, cache) ??
      (clip.thumbnailUrl ? getOrLoadImage(clip.thumbnailUrl, cache) : null);
    if (img) {
      const zoom = kf.hasKeyframes || frozen
        ? 1
        : 1 + (clipLocalTime / Math.max(1, getClipDuration(clip))) * 0.06;
      drawCoverImage(drawTargetCtx, img, img.naturalWidth, img.naturalHeight, mw, mh, zoom);
    } else {
      drawProceduralScene(drawTargetCtx, 'amv_neon', clipLocalTime, mw, mh, cache);
    }
  } else {
    drawProceduralScene(drawTargetCtx, clip.proceduralSceneId, mediaTime, mw, mh, cache);
  }
  if (editBox) drawTargetCtx.restore();

  if (!bypassColorGrade && clip.filter === 'retro_vhs' && clip.filterIntensity > 10) {
    if ('filter' in drawTargetCtx) drawTargetCtx.filter = 'none';
    const vhsColor = `rgba(10, 6, 20, ${((clip.filterIntensity / 100) * 0.25).toFixed(3)})`;
    const tile = getScanlineTileCanvas(6, 2, vhsColor);
    const pattern = tile ? drawTargetCtx.createPattern(tile, 'repeat') : null;
    if (pattern) {
      drawTargetCtx.fillStyle = pattern;
      drawTargetCtx.fillRect(0, 0, width, height);
    } else {
      drawTargetCtx.fillStyle = vhsColor;
      for (let y = 0; y < height; y += 6) {
        drawTargetCtx.fillRect(0, y, width, 2);
      }
    }
  }

  drawTargetCtx.restore();

  if (!bypassColorGrade) {
    applyPostColorGrading(drawTargetCtx, grade, width, height);
  }

  if (scratchCanvas && scratchCtx) {
    if (needsAdvancedGrade) {
      applyAdvancedColorGradeToCanvas(scratchCanvas, grade);
    }
    if (needsFinish) {
      applySharpenToCanvas(scratchCanvas, grade.sharpness);
      applyFilmGrainToCanvas(scratchCanvas, grade.grain ?? 0, frozen ? 0 : clipLocalTime);
    }
    if (needsChromaKey) {
      applyChromaKeyToCanvas(scratchCanvas, clip.chromaKey);
    }
    if (needsMask) {
      applyMaskToCanvas(scratchCanvas, evaluatedMask);
    }

    const callerAlpha = ctx.globalAlpha;
    if (blendConfig.blendMode === 'normal' || blendConfig.intensityNorm >= 0.995) {
      ctx.globalCompositeOperation = blendConfig.compositeOp;
      ctx.globalAlpha = callerAlpha;
      ctx.drawImage(scratchCanvas, 0, 0, width, height);
    } else {
      if (blendConfig.intensityNorm < 0.999) {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = callerAlpha * (1 - blendConfig.intensityNorm);
        ctx.drawImage(scratchCanvas, 0, 0, width, height);
      }
      if (blendConfig.intensityNorm > 0.001) {
        ctx.globalCompositeOperation = blendConfig.compositeOp;
        ctx.globalAlpha = callerAlpha * blendConfig.intensityNorm;
        ctx.drawImage(scratchCanvas, 0, 0, width, height);
      }
    }
  }

  // Freeze frames hold their effects still too, so the whole picture stops.
  drawAnimeEffects(ctx, clip.animeFx, frozen ? 0 : clipLocalTime, width, height);
  ctx.restore();
}

function drawOverlayTrackClip(
  ctx: CanvasRenderingContext2D,
  span: ClipTimelineSpan,
  currentTime: number,
  width: number,
  height: number,
  cache: MediaCache,
  isPlaying: boolean,
  isMuted: boolean,
  bypassColorGrade = false,
  bypassChromaKey = false,
  motionTracks?: MotionTrackData[],
  allClipSpans: ClipTimelineSpan[] = []
) {
  const clip = span.clip;
  const clipLocalTime = Math.max(0, currentTime - span.start);
  const opacityNorm = Math.min(1, Math.max(0, (clip.opacity ?? 92) / 100));
  const scaleNorm = Math.min(1, Math.max(0.25, (clip.scale ?? 45) / 100));
  const hasCutout =
    (!bypassChromaKey && hasActiveChromaKey(clip.chromaKey)) || hasActiveMask(clip.mask);

  ctx.save();
  ctx.globalAlpha = opacityNorm;

  const boxW = Math.round(width * scaleNorm);
  const boxH = Math.round(height * scaleNorm);
  const defaultOffsetX =
    scaleNorm < 0.99
      ? span.track === 'V4'
        ? Math.round(width * 0.05)
        : Math.round(width - boxW - width * 0.05)
      : 0;
  const defaultOffsetY =
    scaleNorm < 0.99
      ? Math.round(
          span.track === 'V4'
            ? height * 0.06
            : span.track === 'V3'
              ? height * 0.06
              : height * 0.14
        )
      : 0;

  const defaultCenterXPct = ((defaultOffsetX + boxW / 2) / Math.max(1, width)) * 100;
  const defaultCenterYPct = ((defaultOffsetY + boxH / 2) / Math.max(1, height)) * 100;
  const trackedPos = resolveAttachedOverlayPosition(
    clip.motionTrackAttachment,
    motionTracks,
    currentTime,
    allClipSpans,
    defaultCenterXPct,
    defaultCenterYPct
  );

  const offsetX = trackedPos.active
    ? Math.round((trackedPos.xPercent / 100) * width - boxW / 2)
    : defaultOffsetX;
  const offsetY = trackedPos.active
    ? Math.round((trackedPos.yPercent / 100) * height - boxH / 2)
    : defaultOffsetY;

  if (scaleNorm < 0.99 && !hasCutout) {
    ctx.beginPath();
    ctx.roundRect(offsetX, offsetY, boxW, boxH, 14);
    ctx.clip();
  }

  ctx.translate(offsetX, offsetY);
  drawClipContent(
    ctx,
    clip,
    clipLocalTime,
    boxW,
    boxH,
    cache,
    isPlaying,
    isMuted,
    undefined,
    undefined,
    bypassColorGrade,
    bypassChromaKey
  );
  ctx.restore();

  if (scaleNorm < 0.99 && opacityNorm > 0.05 && !hasCutout) {
    ctx.save();
    ctx.globalAlpha = opacityNorm;
    ctx.strokeStyle = 'rgba(168, 85, 247, 0.75)';
    ctx.lineWidth = Math.max(2, width * 0.004);
    ctx.beginPath();
    ctx.roundRect(offsetX, offsetY, boxW, boxH, 14);
    ctx.stroke();
    ctx.restore();
  }
}

function drawStickerOverlay(
  ctx: CanvasRenderingContext2D,
  sticker: StickerOverlay,
  currentTime: number,
  width: number,
  height: number,
  motionTracks?: MotionTrackData[],
  allClipSpans: ClipTimelineSpan[] = []
) {
  const resolved = resolveAttachedOverlayPosition(
    sticker.motionTrackAttachment,
    motionTracks,
    currentTime,
    allClipSpans,
    sticker.xPercent,
    sticker.yPercent
  );

  const cx = (resolved.xPercent / 100) * width;
  const cy = (resolved.yPercent / 100) * height;
  const scaleFactor = (width / 720) * Math.max(0.2, Math.min(2.5, sticker.scale / 100));
  const alpha = Math.max(0, Math.min(1, sticker.opacity / 100));
  if (alpha <= 0.01) return;

  const accent = sticker.color || '#a855f7';
  const r = Math.max(18, 44 * scaleFactor);

  if (sticker.presetId === 'censor_blur') {
    const boxSize = Math.max(24, Math.round(r * 2.1));
    const sx = Math.max(0, Math.min(width - 4, Math.round(cx - boxSize / 2)));
    const sy = Math.max(0, Math.min(height - 4, Math.round(cy - boxSize / 2)));
    const sw = Math.min(boxSize, width - sx);
    const sh = Math.min(boxSize, height - sy);
    if (sw >= 4 && sh >= 4) {
      ctx.save();
      ctx.globalAlpha = alpha;
      try {
        const cols = Math.max(4, Math.min(12, Math.round(sw / Math.max(6, Math.min(sw, sh) / 7))));
        const rows = Math.max(4, Math.min(12, Math.round(sh / Math.max(6, Math.min(sw, sh) / 7))));
        if (!cachedCensorCanvas && typeof document !== 'undefined') {
          cachedCensorCanvas = document.createElement('canvas');
        }
        const cCanvas = cachedCensorCanvas;
        const cCtx = cCanvas ? cCanvas.getContext('2d') : null;
        if (cCanvas && cCtx && ctx.canvas) {
          if (cCanvas.width !== cols) cCanvas.width = cols;
          if (cCanvas.height !== rows) cCanvas.height = rows;
          cCtx.clearRect(0, 0, cols, rows);
          cCtx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, cols, rows);
          const prevSmoothing = ctx.imageSmoothingEnabled;
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(cCanvas, 0, 0, cols, rows, sx, sy, sw, sh);
          ctx.imageSmoothingEnabled = prevSmoothing;
        } else {
          ctx.fillStyle = 'rgba(14, 11, 24, 0.85)';
          ctx.fillRect(sx, sy, sw, sh);
        }
      } catch {
        ctx.fillStyle = 'rgba(14, 11, 24, 0.85)';
        ctx.fillRect(sx, sy, sw, sh);
      }
      ctx.strokeStyle = 'rgba(168, 85, 247, 0.45)';
      ctx.lineWidth = Math.max(1.5, 2 * scaleFactor);
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.restore();
    }
    return;
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  if (Math.abs(sticker.rotation) > 0.1) {
    ctx.rotate((sticker.rotation * Math.PI) / 180);
  }

  switch (sticker.presetId) {
    case 'target_reticle': {
      ctx.strokeStyle = accent;
      ctx.shadowColor = accent;
      ctx.shadowBlur = 12 * scaleFactor;
      ctx.lineWidth = Math.max(2, 3 * scaleFactor);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, r * 0.32, 0, Math.PI * 2);
      ctx.stroke();

      const tick = r * 1.05;
      const gap = r * 0.48;
      ctx.beginPath();
      ctx.moveTo(-tick, 0);
      ctx.lineTo(-gap, 0);
      ctx.moveTo(gap, 0);
      ctx.lineTo(tick, 0);
      ctx.moveTo(0, -tick);
      ctx.lineTo(0, -gap);
      ctx.moveTo(0, gap);
      ctx.lineTo(0, tick);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(2.5, 3.5 * scaleFactor), 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case 'arrow_pointer': {
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = 10 * scaleFactor;
      ctx.fillStyle = accent;
      ctx.strokeStyle = '#08070d';
      ctx.lineWidth = Math.max(2.5, 3.5 * scaleFactor);
      ctx.beginPath();
      ctx.moveTo(0, r * 0.65);
      ctx.lineTo(-r * 0.55, -r * 0.15);
      ctx.lineTo(-r * 0.2, -r * 0.15);
      ctx.lineTo(-r * 0.2, -r * 0.85);
      ctx.lineTo(r * 0.2, -r * 0.85);
      ctx.lineTo(r * 0.2, -r * 0.15);
      ctx.lineTo(r * 0.55, -r * 0.15);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'hit_marker': {
      ctx.strokeStyle = accent;
      ctx.shadowColor = accent;
      ctx.shadowBlur = 10 * scaleFactor;
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(3, 5 * scaleFactor);
      const inner = r * 0.28;
      const outer = r * 0.82;
      const dirs = [
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
      ];
      ctx.beginPath();
      for (const [dx, dy] of dirs) {
        ctx.moveTo(dx * inner, dy * inner);
        ctx.lineTo(dx * outer, dy * outer);
      }
      ctx.stroke();
      break;
    }

    case 'crown_gold': {
      ctx.shadowColor = accent;
      ctx.shadowBlur = 12 * scaleFactor;
      ctx.fillStyle = accent;
      ctx.strokeStyle = '#08070d';
      ctx.lineWidth = Math.max(2, 3 * scaleFactor);
      ctx.beginPath();
      ctx.moveTo(-r * 0.82, r * 0.45);
      ctx.lineTo(-r * 0.92, -r * 0.42);
      ctx.lineTo(-r * 0.38, r * 0.02);
      ctx.lineTo(0, -r * 0.68);
      ctx.lineTo(r * 0.38, r * 0.02);
      ctx.lineTo(r * 0.92, -r * 0.42);
      ctx.lineTo(r * 0.82, r * 0.45);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillRect(-r * 0.78, r * 0.52, r * 1.56, r * 0.18);
      break;
    }

    case 'spark_star': {
      ctx.shadowColor = accent;
      ctx.shadowBlur = 16 * scaleFactor;
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(2, 3 * scaleFactor);
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        const rad = i % 2 === 0 ? r * 0.95 : r * 0.24;
        const px = Math.cos(ang) * rad;
        const py = Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'bolt_violet': {
      ctx.shadowColor = accent;
      ctx.shadowBlur = 14 * scaleFactor;
      ctx.fillStyle = accent;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.5, 2.5 * scaleFactor);
      ctx.beginPath();
      ctx.moveTo(r * 0.15, -r * 0.95);
      ctx.lineTo(-r * 0.55, r * 0.06);
      ctx.lineTo(-r * 0.04, r * 0.06);
      ctx.lineTo(-r * 0.25, r * 0.95);
      ctx.lineTo(r * 0.58, -r * 0.12);
      ctx.lineTo(r * 0.06, -r * 0.12);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      break;
    }

    case 'neon_badge':
    default: {
      const labelText = (sticker.label?.trim() || sticker.name || 'TRACKED').toUpperCase();
      const fontPx = Math.max(12, Math.round(22 * scaleFactor));
      ctx.font = `700 ${fontPx}px "Outfit", sans-serif`;
      const textW = ctx.measureText(labelText).width;
      const padX = 18 * scaleFactor;
      const boxW = Math.max(r * 1.4, textW + padX * 2);
      const boxH = fontPx + 16 * scaleFactor;
      ctx.shadowColor = accent;
      ctx.shadowBlur = 16 * scaleFactor;
      ctx.fillStyle = 'rgba(11, 8, 22, 0.88)';
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(2, 2.5 * scaleFactor);
      ctx.beginPath();
      ctx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, 999);
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, 0, 1);
      break;
    }
  }

  ctx.restore();
}

function getDirectionVector(dir: TransitionDirection | undefined): { dx: number; dy: number } {
  switch (dir) {
    case 'right':
      return { dx: 1, dy: 0 };
    case 'up':
      return { dx: 0, dy: -1 };
    case 'down':
      return { dx: 0, dy: 1 };
    case 'left':
    default:
      return { dx: -1, dy: 0 };
  }
}

function renderClipTransition(
  ctx: CanvasRenderingContext2D,
  prevSpan: ClipTimelineSpan,
  activeV1: ClipTimelineSpan,
  clipLocalTime: number,
  transDur: number,
  width: number,
  height: number,
  cache: MediaCache,
  isPlaying: boolean,
  isMuted: boolean,
  bypassColorGrade = false,
  bypassChromaKey = false
) {
  const transitionType: TransitionType = activeV1.clip.transitionIn;
  const dir: TransitionDirection = activeV1.clip.transitionDirection ?? 'left';
  const intensityPct = clampTransitionIntensity(activeV1.clip.transitionIntensity);
  const intensityNorm = intensityPct / 100;
  const { dx, dy } = getDirectionVector(dir);
  const t = Math.min(1, Math.max(0, clipLocalTime / Math.max(0.05, transDur)));
  const ease = 1 - Math.pow(1 - t, 3);
  const prevLocal = Math.max(0, prevSpan.duration - Math.max(0.05, transDur - clipLocalTime));
  const prevCacheKey =
    prevSpan.clip.srcUrl && prevSpan.clip.srcUrl === activeV1.clip.srcUrl
      ? `${prevSpan.clip.srcUrl}#prev`
      : undefined;

  if (transitionType === 'crossfade') {
    drawClipContent(ctx, prevSpan.clip, prevLocal, width, height, cache, false, true, prevCacheKey, undefined, bypassColorGrade, bypassChromaKey);
    ctx.save();
    ctx.globalAlpha = t;
    drawClipContent(ctx, activeV1.clip, clipLocalTime, width, height, cache, isPlaying, isMuted, undefined, undefined, bypassColorGrade, bypassChromaKey);
    ctx.restore();
  } else if (transitionType === 'smooth_zoom') {
    const params = evaluateSmoothZoomParams(t, intensityNorm, dir);
    const zoomBlur = params.blurPx > 0.4 ? `blur(${params.blurPx}px)` : undefined;

    if (params.outAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = params.outAlpha;
      ctx.translate(
        width / 2 + params.outOffsetXNorm * width,
        height / 2 + params.outOffsetYNorm * height
      );
      ctx.scale(params.outScale, params.outScale);
      ctx.translate(-width / 2, -height / 2);
      drawClipContent(
        ctx,
        prevSpan.clip,
        prevLocal,
        width,
        height,
        cache,
        false,
        true,
        prevCacheKey,
        zoomBlur,
        bypassColorGrade,
        bypassChromaKey
      );
      ctx.restore();
    }

    if (params.inAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = params.inAlpha;
      ctx.translate(
        width / 2 + params.inOffsetXNorm * width,
        height / 2 + params.inOffsetYNorm * height
      );
      ctx.scale(params.inScale, params.inScale);
      ctx.translate(-width / 2, -height / 2);
      drawClipContent(
        ctx,
        activeV1.clip,
        clipLocalTime,
        width,
        height,
        cache,
        isPlaying,
        isMuted,
        undefined,
        zoomBlur,
        bypassColorGrade,
        bypassChromaKey
      );
      ctx.restore();
    }
  } else if (transitionType === 'slide_left') {
    const outX = dx * width * ease;
    const outY = dy * height * ease;
    const inX = -dx * width * (1 - ease);
    const inY = -dy * height * (1 - ease);

    ctx.save();
    ctx.translate(outX, outY);
    drawClipContent(ctx, prevSpan.clip, prevLocal, width, height, cache, false, true, prevCacheKey, undefined, bypassColorGrade, bypassChromaKey);
    ctx.restore();

    ctx.save();
    ctx.translate(inX, inY);
    drawClipContent(ctx, activeV1.clip, clipLocalTime, width, height, cache, isPlaying, isMuted, undefined, undefined, bypassColorGrade, bypassChromaKey);
    ctx.restore();

    if (intensityNorm > 0.05) {
      ctx.save();
      ctx.fillStyle = `rgba(168, 85, 247, ${(0.22 * intensityNorm * Math.sin(t * Math.PI)).toFixed(3)})`;
      if (dir === 'left' || dir === 'right') {
        const seamX = dir === 'right' ? inX + width : inX;
        ctx.fillRect(seamX - 6, 0, 12, height);
      } else {
        const seamY = dir === 'down' ? inY + height : inY;
        ctx.fillRect(0, seamY - 6, width, 12);
      }
      ctx.restore();
    }
  } else if (transitionType === 'zoom_whip') {
    const scaleBoost = 0.12 + 0.35 * (intensityNorm / 0.75);
    if (t < 0.45) {
      const k = t / 0.45;
      const scale = 1 + k * scaleBoost;
      ctx.save();
      ctx.translate(
        width / 2 + dx * width * (0.04 + 0.05 * intensityNorm) * k,
        height / 2 + dy * height * (0.04 + 0.05 * intensityNorm) * k
      );
      ctx.scale(scale, scale);
      ctx.translate(-width / 2, -height / 2);
      ctx.globalAlpha = 1 - k * 0.4;
      drawClipContent(
        ctx,
        prevSpan.clip,
        prevLocal,
        width,
        height,
        cache,
        false,
        true,
        prevCacheKey,
        undefined,
        bypassColorGrade,
        bypassChromaKey
      );
      ctx.restore();
    }
    const inBoost = scaleBoost * 1.08;
    const scaleIn = 1 + inBoost - ease * inBoost;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(scaleIn, scaleIn);
    ctx.translate(-width / 2, -height / 2);
    ctx.globalAlpha = Math.min(1, 0.25 + t * 0.75);
    drawClipContent(ctx, activeV1.clip, clipLocalTime, width, height, cache, isPlaying, isMuted, undefined, undefined, bypassColorGrade, bypassChromaKey);
    ctx.restore();
  } else if (transitionType === 'blur_dissolve') {
    const params = evaluateBlurTransitionParams(t, intensityNorm);
    const blurFilter = params.blurPx > 0.4 ? `blur(${params.blurPx}px)` : undefined;

    if (params.prevAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = params.prevAlpha;
      ctx.translate(width / 2, height / 2);
      ctx.scale(params.overscanScale, params.overscanScale);
      ctx.translate(-width / 2, -height / 2);
      drawClipContent(
        ctx,
        prevSpan.clip,
        prevLocal,
        width,
        height,
        cache,
        false,
        true,
        prevCacheKey,
        blurFilter,
        bypassColorGrade,
        bypassChromaKey
      );
      ctx.restore();
    }

    if (params.nextAlpha > 0.01) {
      ctx.save();
      ctx.globalAlpha = params.nextAlpha;
      ctx.translate(width / 2, height / 2);
      ctx.scale(params.overscanScale, params.overscanScale);
      ctx.translate(-width / 2, -height / 2);
      drawClipContent(
        ctx,
        activeV1.clip,
        clipLocalTime,
        width,
        height,
        cache,
        isPlaying,
        isMuted,
        undefined,
        blurFilter,
        bypassColorGrade,
        bypassChromaKey
      );
      ctx.restore();
    }
  } else if (transitionType === 'spin') {
    const sign = dir === 'right' || dir === 'down' ? 1 : -1;
    const rotAmt = Math.PI * (0.2 + 0.35 * intensityNorm);
    const scaleAmt = 0.12 + 0.24 * intensityNorm;
    if (t < 0.5) {
      const p = t / 0.5;
      ctx.save();
      ctx.translate(width / 2, height / 2);
      ctx.rotate(sign * p * rotAmt);
      ctx.scale(1 + p * scaleAmt, 1 + p * scaleAmt);
      ctx.translate(-width / 2, -height / 2);
      ctx.globalAlpha = 1 - p * 0.6;
      drawClipContent(
        ctx,
        prevSpan.clip,
        prevLocal,
        width,
        height,
        cache,
        false,
        true,
        prevCacheKey,
        undefined,
        bypassColorGrade,
        bypassChromaKey
      );
      ctx.restore();
    } else {
      const p = (t - 0.5) / 0.5;
      const easeIn = 1 - Math.pow(1 - p, 3);
      ctx.save();
      ctx.translate(width / 2, height / 2);
      ctx.rotate(sign * (1 - easeIn) * -rotAmt);
      ctx.scale(1 + scaleAmt - easeIn * scaleAmt, 1 + scaleAmt - easeIn * scaleAmt);
      ctx.translate(-width / 2, -height / 2);
      ctx.globalAlpha = Math.min(1, 0.4 + p * 0.6);
      drawClipContent(ctx, activeV1.clip, clipLocalTime, width, height, cache, isPlaying, isMuted, undefined, undefined, bypassColorGrade, bypassChromaKey);
      ctx.restore();
    }
  } else if (transitionType === 'cinematic_wipe') {
    drawClipContent(ctx, prevSpan.clip, prevLocal, width, height, cache, false, true, prevCacheKey, undefined, bypassColorGrade, bypassChromaKey);
    ctx.save();
    ctx.beginPath();
    if (dir === 'right') {
      ctx.rect(0, 0, width * ease, height);
    } else if (dir === 'up') {
      ctx.rect(0, height * (1 - ease), width, height * ease);
    } else if (dir === 'down') {
      ctx.rect(0, 0, width, height * ease);
    } else {
      ctx.rect(width * (1 - ease), 0, width * ease, height);
    }
    ctx.clip();
    drawClipContent(ctx, activeV1.clip, clipLocalTime, width, height, cache, isPlaying, isMuted, undefined, undefined, bypassColorGrade, bypassChromaKey);
    ctx.restore();

    // Soft glowing seam edge along wipe curtain
    ctx.save();
    ctx.fillStyle = `rgba(192, 132, 252, ${((0.25 + 0.5 * intensityNorm) * (1 - t)).toFixed(3)})`;
    if (dir === 'left' || dir === 'right') {
      const seamX = dir === 'right' ? width * ease : width * (1 - ease);
      ctx.fillRect(seamX - 3, 0, 6, height);
    } else {
      const seamY = dir === 'down' ? height * ease : height * (1 - ease);
      ctx.fillRect(0, seamY - 3, width, 6);
    }
    ctx.restore();
  } else if (transitionType === 'glitch_cut') {
    const params = evaluateGlitchTransitionParams(t, intensityNorm);
    const prevBuf = getReusableTransitionBufferCanvas('prev', width, height);
    const nextBuf = getReusableTransitionBufferCanvas('next', width, height);

    if (prevBuf && nextBuf) {
      prevBuf.ctx.clearRect(0, 0, width, height);
      drawClipContent(
        prevBuf.ctx,
        prevSpan.clip,
        prevLocal,
        width,
        height,
        cache,
        false,
        true,
        prevCacheKey,
        undefined,
        bypassColorGrade,
        bypassChromaKey
      );
      nextBuf.ctx.clearRect(0, 0, width, height);
      drawClipContent(
        nextBuf.ctx,
        activeV1.clip,
        clipLocalTime,
        width,
        height,
        cache,
        isPlaying,
        isMuted,
        undefined,
        undefined,
        bypassColorGrade,
        bypassChromaKey
      );

      const baseCanvas = params.baseSource === 'prev' ? prevBuf.canvas : nextBuf.canvas;
      ctx.drawImage(baseCanvas, 0, 0, width, height);

      // RGB chromatic ghosting across base frame
      const rgbPx = params.rgbOffsetNorm * width;
      if (rgbPx > 0.75) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.globalAlpha = Math.min(0.45, params.burst * 0.42);
        ctx.drawImage(nextBuf.canvas, -rgbPx, 0, width, height);
        ctx.drawImage(prevBuf.canvas, rgbPx, 0, width, height);
        ctx.restore();
      }

      // Displaced horizontal tear slices swapping between outgoing & incoming clips
      for (const slice of params.slices) {
        const sy = Math.max(0, Math.floor(slice.yNorm * height));
        const sh = Math.max(2, Math.min(height - sy, Math.ceil(slice.hNorm * height)));
        const shiftPx = Math.round(slice.shiftXNorm * width);
        const src = slice.useIncoming ? nextBuf.canvas : prevBuf.canvas;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, sy, width, sh);
        ctx.clip();
        ctx.drawImage(src, 0, sy, width, sh, shiftPx, sy, width, sh);
        ctx.fillStyle = slice.tintColor;
        ctx.fillRect(0, sy, width, Math.max(2, sh * 0.45));
        ctx.restore();
      }

      // Scanline bars
      if (params.scanlineAlpha > 0.02) {
        ctx.save();
        const scanColor = `rgba(8, 7, 13, ${params.scanlineAlpha.toFixed(3)})`;
        const stepY = Math.max(4, Math.round(height / 64));
        const barH = Math.max(1, Math.floor(stepY * 0.45));
        const tile = getScanlineTileCanvas(stepY * 2, barH, scanColor);
        const pattern = tile ? ctx.createPattern(tile, 'repeat') : null;
        if (pattern) {
          ctx.fillStyle = pattern;
          ctx.fillRect(0, 0, width, height);
        } else {
          ctx.fillStyle = scanColor;
          for (let y = 0; y < height; y += stepY * 2) {
            ctx.fillRect(0, y, width, barH);
          }
        }
        ctx.restore();
      }
    } else {
      // Fallback when offscreen scratch canvas unavailable
      const fallbackSrc = params.baseSource === 'prev' ? prevSpan.clip : activeV1.clip;
      drawClipContent(
        ctx,
        fallbackSrc,
        params.baseSource === 'prev' ? prevLocal : clipLocalTime,
        width,
        height,
        cache,
        params.baseSource === 'next' ? isPlaying : false,
        params.baseSource === 'next' ? isMuted : true,
        params.baseSource === 'prev' ? prevCacheKey : undefined,
        undefined,
        bypassColorGrade,
        bypassChromaKey
      );
      for (const slice of params.slices) {
        ctx.fillStyle = slice.tintColor;
        ctx.fillRect(
          slice.shiftXNorm * width,
          slice.yNorm * height,
          width,
          slice.hNorm * height * 0.5
        );
      }
    }
  } else if (transitionType === 'flash_impact') {
    const params = evaluateFlashTransitionParams(t, intensityNorm);
    ctx.save();
    if (params.bloomScale !== 1) {
      ctx.translate(width / 2, height / 2);
      ctx.scale(params.bloomScale, params.bloomScale);
      ctx.translate(-width / 2, -height / 2);
    }
    if (params.showIncoming) {
      drawClipContent(
        ctx,
        activeV1.clip,
        clipLocalTime,
        width,
        height,
        cache,
        isPlaying,
        isMuted,
        undefined,
        undefined,
        bypassColorGrade,
        bypassChromaKey
      );
    } else {
      drawClipContent(
        ctx,
        prevSpan.clip,
        prevLocal,
        width,
        height,
        cache,
        false,
        true,
        prevCacheKey,
        undefined,
        bypassColorGrade,
        bypassChromaKey
      );
    }
    ctx.restore();

    if (params.radialGlowAlpha > 0.01) {
      ctx.save();
      const grad = ctx.createRadialGradient(
        width / 2,
        height / 2,
        width * 0.05,
        width / 2,
        height / 2,
        Math.max(width, height) * 0.72
      );
      grad.addColorStop(0, `rgba(255, 255, 255, ${params.radialGlowAlpha.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(216, 180, 254, ${(params.violetTintAlpha).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(139, 92, 246, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }

    if (params.flashAlpha > 0.01) {
      ctx.save();
      ctx.fillStyle = `rgba(250, 247, 255, ${Math.min(1, params.flashAlpha).toFixed(3)})`;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
  } else {
    drawClipContent(ctx, activeV1.clip, clipLocalTime, width, height, cache, isPlaying, isMuted, undefined, undefined, bypassColorGrade, bypassChromaKey);
  }
}

/** A decoded picture handed to the compositor by a frame source. */
export interface ExportFrameImage {
  image: CanvasImageSource;
  width: number;
  height: number;
}

/**
 * Supplies the exact picture of a video clip at a media time. Used by the frame-accurate export
 * engine: when set, video clips are drawn from these frames and no <video> element is created,
 * played or seeked. `cacheKey` separates two uses of the same file in one frame (transitions).
 * Returning null draws the clip's thumbnail instead.
 */
export interface ExportFrameSource {
  getFrame(clip: VideoClip, mediaTime: number, cacheKey: string): ExportFrameImage | null;
}

export interface RenderTimelineFrameOptions {
  bypassColorGrade?: boolean;
  bypassChromaKey?: boolean;
  motionTracks?: MotionTrackData[];
  stickerOverlays?: StickerOverlay[];
  /** Export only: draw video clips from exact decoded frames instead of live <video> elements. */
  frameSource?: ExportFrameSource;
}

// Set only for the duration of one renderTimelineFrame call (rendering is synchronous).
let activeFrameSource: ExportFrameSource | null = null;

export function renderTimelineFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  currentTime: number,
  clips: VideoClip[],
  textOverlays: TextOverlay[],
  cache: MediaCache,
  isPlaying: boolean,
  isMuted = true,
  vfxLayers: VfxLayer[] = [],
  options?: RenderTimelineFrameOptions
) {
  const previousFrameSource = activeFrameSource;
  activeFrameSource = options?.frameSource ?? null;
  try {
    renderTimelineFrameImpl(
      ctx,
      width,
      height,
      currentTime,
      clips,
      textOverlays,
      cache,
      isPlaying,
      isMuted,
      vfxLayers,
      options
    );
  } finally {
    activeFrameSource = previousFrameSource;
  }
}

function renderTimelineFrameImpl(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  currentTime: number,
  clips: VideoClip[],
  textOverlays: TextOverlay[],
  cache: MediaCache,
  isPlaying: boolean,
  isMuted: boolean,
  vfxLayers: VfxLayer[],
  options?: RenderTimelineFrameOptions
) {
  const bypassColorGrade = Boolean(options?.bypassColorGrade);
  const bypassChromaKey = Boolean(options?.bypassChromaKey);
  const motionTracks = options?.motionTracks ?? [];
  const stickerOverlays = options?.stickerOverlays ?? [];
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#08070d';
  ctx.fillRect(0, 0, width, height);

  const v1Spans = computeClipSpans(clips, 'V1');
  const v2Spans = computeClipSpans(clips, 'V2');
  const v3Spans = computeClipSpans(clips, 'V3');
  const v4Spans = computeClipSpans(clips, 'V4');
  const allClipSpans = [...v1Spans, ...v2Spans, ...v3Spans, ...v4Spans];

  // Always resolve an active V1 span cleanly (never drop to black when >= last end)
  const activeV1 =
    v1Spans.find((s) => currentTime >= s.start && currentTime < s.end) ??
    (v1Spans.length > 0 ? v1Spans[v1Spans.length - 1] : undefined);

  const activeV2List = v2Spans.filter((s) => currentTime >= s.start && currentTime <= s.end);
  const activeV3List = v3Spans.filter((s) => currentTime >= s.start && currentTime <= s.end);
  const activeV4List = v4Spans.filter((s) => currentTime >= s.start && currentTime <= s.end);

  const projectSrcUrls = new Set<string>();
  for (const c of clips) {
    if (c.srcUrl) projectSrcUrls.add(c.srcUrl);
  }

  const activeCacheKeys = new Set<string>();
  if (activeV1?.clip.srcUrl) activeCacheKeys.add(activeV1.clip.srcUrl);
  for (const s of activeV2List) if (s.clip.srcUrl) activeCacheKeys.add(s.clip.srcUrl);
  for (const s of activeV3List) if (s.clip.srcUrl) activeCacheKeys.add(s.clip.srcUrl);
  for (const s of activeV4List) if (s.clip.srcUrl) activeCacheKeys.add(s.clip.srcUrl);

  const cacheLimit = getRecommendedVideoCacheLimit();
  // Lookahead-warm next V1 clip only when approaching cut or desktop budget allows
  if (!activeFrameSource && activeV1 && activeV1.index + 1 < v1Spans.length) {
    const nextClip = v1Spans[activeV1.index + 1].clip;
    const nearCut = activeV1.end - currentTime <= 1.25;
    if (nextClip.sourceType === 'video' && nextClip.srcUrl && (nearCut || cacheLimit > 3)) {
      getOrCreateVideoElement(nextClip.srcUrl, cache, nextClip.srcUrl, activeCacheKeys);
      activeCacheKeys.add(nextClip.srcUrl);
    }
  }

  for (const [key, vid] of cache.videos.entries()) {
    const baseSrc = key.endsWith('#prev')
      ? key.slice(0, -5)
      : key.endsWith('#track')
        ? key.slice(0, -6)
        : key;
    if (!projectSrcUrls.has(baseSrc)) {
      disposeSingleVideoElement(vid);
      cache.videos.delete(key);
      continue;
    }
    if (key.endsWith('#track')) continue;
    const isCurrentActive =
      key === activeV1?.clip.srcUrl ||
      activeV2List.some((s) => s.clip.srcUrl === key) ||
      activeV3List.some((s) => s.clip.srcUrl === key) ||
      activeV4List.some((s) => s.clip.srcUrl === key);
    if (!isCurrentActive && !vid.paused) {
      vid.pause();
    }
  }

  if (cache.videos.size > cacheLimit) {
    for (const [key, vid] of cache.videos.entries()) {
      if (cache.videos.size <= cacheLimit) break;
      if (!activeCacheKeys.has(key) && !key.endsWith('#track')) {
        disposeSingleVideoElement(vid);
        cache.videos.delete(key);
      }
    }
  }

  if (clips.length === 0) {
    ctx.save();
    ctx.fillStyle = '#141022';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#9ca3af';
    ctx.font = '600 24px "Outfit", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Import a video or photo to start', width / 2, height / 2);
    ctx.restore();
    return;
  }

  // Gather active VFX layers at currentTime
  const activeVfx = vfxLayers
    .filter((l) => l.enabled && currentTime >= l.startTime && currentTime <= l.startTime + l.duration)
    // Keyframed layers: intensity/opacity at this moment (unchanged layers pass straight through).
    .map((l) => resolveVfxLayerAt(l, currentTime));

  // Check if any active Shake VFX layer needs camera transform around the scene
  let shakeTx = 0;
  let shakeTy = 0;
  let shakeZoom = 1;
  for (const layer of activeVfx) {
    if (layer.type !== 'shake') continue;
    const localT = (currentTime - layer.startTime) * Math.max(0.25, layer.speed);
    const amp = (layer.intensity / 100) * (layer.opacity / 100) * (layer.size / 100);
    shakeTx += Math.sin(localT * 34) * width * 0.025 * amp;
    shakeTy += Math.cos(localT * 41) * height * 0.025 * amp;
    shakeZoom = Math.max(shakeZoom, 1 + 0.05 * amp);
  }

  ctx.save();
  if (shakeTx !== 0 || shakeTy !== 0 || shakeZoom !== 1) {
    ctx.translate(width / 2 + shakeTx, height / 2 + shakeTy);
    ctx.scale(shakeZoom, shakeZoom);
    ctx.translate(-width / 2, -height / 2);
  }

  // 1. Render Base Track V1 (sequential clips + transitions)
  if (activeV1) {
    const clipLocalTime = Math.min(
      activeV1.duration,
      Math.max(0, currentTime - activeV1.start)
    );
    const transitionType: TransitionType = activeV1.clip.transitionIn;
    const transDur = getEffectiveTransitionWindow(
      activeV1.duration,
      activeV1.clip.transitionDuration
    );
    const inTransition =
      activeV1.index > 0 && transitionType !== 'none' && clipLocalTime < transDur;

    if (inTransition) {
      renderClipTransition(
        ctx,
        v1Spans[activeV1.index - 1],
        activeV1,
        clipLocalTime,
        transDur,
        width,
        height,
        cache,
        isPlaying,
        isMuted,
        bypassColorGrade,
        bypassChromaKey
      );
    } else {
      drawClipContent(
        ctx,
        activeV1.clip,
        clipLocalTime,
        width,
        height,
        cache,
        isPlaying,
        isMuted,
        undefined,
        undefined,
        bypassColorGrade,
        bypassChromaKey
      );
    }
  }

  // 2. Render Overlay / PiP Track V2
  for (const activeV2 of activeV2List) {
    drawOverlayTrackClip(
      ctx,
      activeV2,
      currentTime,
      width,
      height,
      cache,
      isPlaying,
      isMuted,
      bypassColorGrade,
      bypassChromaKey,
      motionTracks,
      allClipSpans
    );
  }

  // 3. Render Overlay / PiP Track V3
  for (const activeV3 of activeV3List) {
    drawOverlayTrackClip(
      ctx,
      activeV3,
      currentTime,
      width,
      height,
      cache,
      isPlaying,
      isMuted,
      bypassColorGrade,
      bypassChromaKey,
      motionTracks,
      allClipSpans
    );
  }

  // 3B. Render Overlay / PiP Track V4
  for (const activeV4 of activeV4List) {
    drawOverlayTrackClip(
      ctx,
      activeV4,
      currentTime,
      width,
      height,
      cache,
      isPlaying,
      isMuted,
      bypassColorGrade,
      bypassChromaKey,
      motionTracks,
      allClipSpans
    );
  }

  // 4. Render stackable VFX layers (FX1 / FX2 Tracks), resolving any tracked coordinates
  for (const layer of activeVfx) {
    const localTime = Math.max(0, currentTime - layer.startTime);
    const resolvedPos = resolveAttachedOverlayPosition(
      layer.motionTrackAttachment,
      motionTracks,
      currentTime,
      allClipSpans,
      layer.positionX,
      layer.positionY
    );
    const effectiveLayer = resolvedPos.active
      ? { ...layer, positionX: resolvedPos.xPercent, positionY: resolvedPos.yPercent }
      : layer;
    renderSingleVfxLayer(ctx, effectiveLayer, localTime, width, height);
  }

  ctx.restore();

  // 4B. Render active sticker overlays (optionally attached to motion tracks)
  for (const sticker of stickerOverlays) {
    if (currentTime >= sticker.startTime && currentTime <= sticker.startTime + sticker.duration) {
      drawStickerOverlay(ctx, sticker, currentTime, width, height, motionTracks, allClipSpans);
    }
  }

  // 5. Render active timed text & subtitle overlays (on top of shake/FX/stickers for legibility)
  for (const overlay of textOverlays) {
    if (currentTime >= overlay.startTime && currentTime <= overlay.startTime + overlay.duration) {
      drawTextOverlay(ctx, overlay, currentTime, width, height, motionTracks, allClipSpans);
    }
  }
}

export function formatTimecode(seconds: number): string {
  // Work in whole tenths. The small epsilon stops binary float error (11.7 is stored as
  // 11.6999…) from showing one tenth too little, without rounding real values like 11.66 up.
  const totalTenths = Math.floor(Math.max(0, seconds) * 10 + 1e-6);
  const mins = Math.floor(totalTenths / 600);
  const secs = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}
