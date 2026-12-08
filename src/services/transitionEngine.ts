import type { Project, TransitionDirection, TransitionType, VideoClip } from '../types/editor';

export const DEFAULT_TRANSITION_DURATION = 0.35;
export const MIN_TRANSITION_DURATION = 0.15;
export const MAX_TRANSITION_DURATION = 2.0;
export const DEFAULT_TRANSITION_INTENSITY = 75;

const scratchBufferPool: Partial<Record<'prev' | 'next', HTMLCanvasElement>> = {};

export function getReusableTransitionBufferCanvas(
  slot: 'prev' | 'next',
  width: number,
  height: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  let canvas = scratchBufferPool[slot];
  if (!canvas) {
    canvas = document.createElement('canvas');
    scratchBufferPool[slot] = canvas;
  }
  const w = Math.max(2, Math.round(width));
  const h = Math.max(2, Math.round(height));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

export function disposeTransitionBuffers(): void {
  (['prev', 'next'] as const).forEach((slot) => {
    const c = scratchBufferPool[slot];
    if (c) {
      c.width = 0;
      c.height = 0;
      delete scratchBufferPool[slot];
    }
  });
}

export function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

export function clampTransitionDuration(sec: number | undefined): number {
  if (sec === undefined || !Number.isFinite(sec)) return DEFAULT_TRANSITION_DURATION;
  return Math.max(MIN_TRANSITION_DURATION, Math.min(MAX_TRANSITION_DURATION, Number(sec.toFixed(2))));
}

export function clampTransitionIntensity(intensity: number | undefined): number {
  if (intensity === undefined || !Number.isFinite(intensity)) return DEFAULT_TRANSITION_INTENSITY;
  return Math.max(0, Math.min(100, Math.round(intensity)));
}

export function getEffectiveTransitionWindow(
  clipDuration: number,
  transitionDuration: number | undefined
): number {
  const safeClipDur = Math.max(0.2, clipDuration);
  const clamped = clampTransitionDuration(transitionDuration);
  return Math.min(safeClipDur * 0.65, clamped);
}

export interface TimelineTransitionMarker {
  clipId: string;
  clipName: string;
  cutTime: number;
  effectiveDuration: number;
  windowEnd: number;
  transitionIn: TransitionType;
  transitionDuration: number;
  transitionIntensity: number;
  transitionDirection?: TransitionDirection;
  isActive: boolean;
}

export function buildV1TransitionMarkers(
  spans: Array<{ clip: VideoClip; start: number; duration: number; index: number }>
): TimelineTransitionMarker[] {
  return spans
    .filter((s) => s.index > 0)
    .map((s) => {
      const transitionIn = s.clip.transitionIn ?? 'none';
      const transitionDuration = clampTransitionDuration(s.clip.transitionDuration);
      const transitionIntensity = clampTransitionIntensity(s.clip.transitionIntensity);
      const effectiveDuration =
        transitionIn === 'none' ? 0 : getEffectiveTransitionWindow(s.duration, transitionDuration);
      return {
        clipId: s.clip.id,
        clipName: s.clip.name,
        cutTime: s.start,
        effectiveDuration,
        windowEnd: s.start + effectiveDuration,
        transitionIn,
        transitionDuration,
        transitionIntensity,
        transitionDirection: s.clip.transitionDirection,
        isActive: transitionIn !== 'none',
      };
    });
}

export function isClipEligibleForTransition(
  clips: VideoClip[],
  selectedClip: VideoClip | null
): boolean {
  if (!selectedClip) return false;
  if ((selectedClip.track ?? 'V1') !== 'V1') return false;
  const v1Clips = clips.filter((c) => (c.track ?? 'V1') === 'V1');
  return v1Clips.findIndex((c) => c.id === selectedClip.id) > 0;
}

export function applyTransitionToAllV1Cuts(
  project: Project,
  params: {
    transitionIn: TransitionType;
    transitionDuration: number;
    transitionDirection?: TransitionDirection;
    transitionIntensity?: number;
  }
): { nextProject: Project; appliedCount: number } {
  if ((project.lockedTracks ?? []).includes('V1')) {
    return { nextProject: project, appliedCount: 0 };
  }

  let seenFirstV1 = false;
  let appliedCount = 0;
  const nextClips = project.videoClips.map((c) => {
    const track = c.track ?? 'V1';
    if (track !== 'V1') return c;
    if (!seenFirstV1) {
      seenFirstV1 = true;
      return c;
    }
    appliedCount += 1;
    return {
      ...c,
      transitionIn: params.transitionIn,
      transitionDuration: params.transitionDuration,
      transitionDirection: params.transitionDirection,
      transitionIntensity: params.transitionIntensity ?? c.transitionIntensity,
    };
  });

  if (appliedCount === 0) {
    return { nextProject: project, appliedCount: 0 };
  }

  return {
    nextProject: {
      ...project,
      videoClips: nextClips,
    },
    appliedCount,
  };
}

export function easeInOutCubic(rawT: number): number {
  const t = clamp01(rawT);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function easeInOutQuint(rawT: number): number {
  const t = clamp01(rawT);
  return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2;
}

export function easeOutCubic(rawT: number): number {
  const t = clamp01(rawT);
  return 1 - Math.pow(1 - t, 3);
}

export function bellCurve(rawT: number): number {
  const t = clamp01(rawT);
  return Math.sin(t * Math.PI);
}

export interface SmoothZoomParams {
  outScale: number;
  outAlpha: number;
  outOffsetXNorm: number;
  outOffsetYNorm: number;
  inScale: number;
  inAlpha: number;
  inOffsetXNorm: number;
  inOffsetYNorm: number;
  blurPx: number;
}

export function evaluateSmoothZoomParams(
  rawT: number,
  intensityNorm: number,
  direction: TransitionDirection = 'left'
): SmoothZoomParams {
  const t = clamp01(rawT);
  const k = clamp01(intensityNorm);
  const blend = easeInOutCubic(t);
  const motion = easeInOutQuint(t);
  const peak = bellCurve(t);

  // 'up' or 'right' pulls out smoothly; 'left' or 'down' punches in smoothly
  const isPullOut = direction === 'right' || direction === 'up';
  const amp = 0.14 + k * 0.72; // 1.14x .. 1.86x optical excursion

  const outScale = isPullOut
    ? Math.max(0.62, 1 - motion * Math.min(0.36, amp * 0.42))
    : 1 + motion * amp;
  const inScale = isPullOut
    ? 1 + (1 - motion) * amp
    : Math.max(0.62, 1 - (1 - motion) * Math.min(0.36, amp * 0.42));

  const driftAmp = 0.04 * k;
  const dirVec =
    direction === 'right'
      ? { x: 1, y: 0 }
      : direction === 'up'
        ? { x: 0, y: -1 }
        : direction === 'down'
          ? { x: 0, y: 1 }
          : { x: -1, y: 0 };

  return {
    outScale,
    outAlpha: 1 - blend,
    outOffsetXNorm: dirVec.x * driftAmp * motion,
    outOffsetYNorm: dirVec.y * driftAmp * motion,
    inScale,
    inAlpha: blend,
    inOffsetXNorm: -dirVec.x * driftAmp * (1 - motion),
    inOffsetYNorm: -dirVec.y * driftAmp * (1 - motion),
    blurPx: Number((peak * k * 7.5).toFixed(2)),
  };
}

export interface GlitchSliceSpec {
  yNorm: number;
  hNorm: number;
  shiftXNorm: number;
  useIncoming: boolean;
  tintColor: string;
}

export interface GlitchTransitionParams {
  baseSource: 'prev' | 'next';
  burst: number;
  rgbOffsetNorm: number;
  scanlineAlpha: number;
  slices: GlitchSliceSpec[];
}

function deterministicHash(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function evaluateGlitchTransitionParams(
  rawT: number,
  intensityNorm: number
): GlitchTransitionParams {
  const t = clamp01(rawT);
  const k = clamp01(intensityNorm);
  const step = Math.floor(t * 18);
  const peak = Math.pow(bellCurve(t), 0.72);
  const burst = peak * (0.2 + 0.8 * k);

  const baseSource: 'prev' | 'next' =
    t < 0.34 ? 'prev' : t > 0.66 ? 'next' : step % 2 === 0 ? 'next' : 'prev';

  const sliceCount = 5 + Math.round(k * 7);
  const slices: GlitchSliceSpec[] = [];
  let cursorY = 0;

  for (let i = 0; i < sliceCount && cursorY < 1; i++) {
    const hRand = 0.04 + deterministicHash(step * 31 + i * 7 + 1) * 0.14;
    const hNorm = Math.min(1 - cursorY, hRand);
    const activeProb = deterministicHash(step * 17 + i * 13 + 3);
    const isGlitched = activeProb < 0.42 + k * 0.42;

    if (isGlitched && burst > 0.01) {
      const sign = deterministicHash(step * 19 + i * 29) >= 0.5 ? 1 : -1;
      const mag = (0.015 + deterministicHash(step * 23 + i * 11) * 0.13) * burst;
      const swapRoll = deterministicHash(step * 37 + i * 5);
      const useIncoming = baseSource === 'prev' ? swapRoll > 0.35 : swapRoll > 0.65;
      const tintIdx = i % 3;
      const tintAlpha = (0.12 + 0.24 * burst).toFixed(3);
      const tintColor =
        tintIdx === 0
          ? `rgba(168, 85, 247, ${tintAlpha})`
          : tintIdx === 1
            ? `rgba(34, 211, 238, ${tintAlpha})`
            : `rgba(244, 63, 94, ${tintAlpha})`;

      slices.push({
        yNorm: cursorY,
        hNorm,
        shiftXNorm: sign * mag,
        useIncoming,
        tintColor,
      });
    }
    cursorY += hNorm;
  }

  return {
    baseSource,
    burst,
    rgbOffsetNorm: 0.018 * burst,
    scanlineAlpha: Math.min(0.35, 0.06 + 0.25 * burst),
    slices,
  };
}

export interface FlashTransitionParams {
  showIncoming: boolean;
  flashAlpha: number;
  violetTintAlpha: number;
  bloomScale: number;
  radialGlowAlpha: number;
}

export function evaluateFlashTransitionParams(
  rawT: number,
  intensityNorm: number
): FlashTransitionParams {
  const t = clamp01(rawT);
  const k = clamp01(intensityNorm);
  const cutPoint = 0.42;
  const maxPeak = 0.28 + 0.72 * k;

  if (t < cutPoint) {
    const p = t / cutPoint;
    const ramp = p * p;
    return {
      showIncoming: false,
      flashAlpha: ramp * maxPeak,
      violetTintAlpha: ramp * 0.22 * k,
      bloomScale: 1 + ramp * 0.05 * k,
      radialGlowAlpha: ramp * 0.55 * k,
    };
  }

  const p = (t - cutPoint) / (1 - cutPoint);
  const decay = Math.pow(1 - easeOutCubic(p), 1.1);
  return {
    showIncoming: true,
    flashAlpha: decay * maxPeak,
    violetTintAlpha: decay * 0.28 * k,
    bloomScale: 1 + decay * 0.07 * k,
    radialGlowAlpha: decay * 0.6 * k,
  };
}

export interface BlurTransitionParams {
  prevAlpha: number;
  nextAlpha: number;
  blurPx: number;
  overscanScale: number;
}

export function evaluateBlurTransitionParams(
  rawT: number,
  intensityNorm: number
): BlurTransitionParams {
  const t = clamp01(rawT);
  const k = clamp01(intensityNorm);
  const blend = easeInOutCubic(t);
  const peak = bellCurve(t);
  const maxBlur = 4 + k * 28; // 4px .. 32px
  const blurPx = Number((peak * maxBlur).toFixed(2));
  const overscanScale = 1 + peak * (0.015 + 0.045 * k);

  return {
    prevAlpha: 1 - blend,
    nextAlpha: blend,
    blurPx,
    overscanScale,
  };
}

export function getTransitionShortLabel(type: TransitionType): string {
  switch (type) {
    case 'smooth_zoom':
      return 'ZOOM+';
    case 'zoom_whip':
      return 'WHIP';
    case 'glitch_cut':
      return 'GLITCH';
    case 'flash_impact':
      return 'FLASH';
    case 'blur_dissolve':
      return 'BLUR';
    case 'crossfade':
      return 'FADE';
    case 'slide_left':
      return 'SLIDE';
    case 'spin':
      return 'SPIN';
    case 'cinematic_wipe':
      return 'WIPE';
    default:
      return 'CUT';
  }
}
