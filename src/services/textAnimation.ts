/**
 * Animated text engine (Phase 2A). Works out, for any moment, how a text overlay should look:
 * entrance, exit, a looping effect, and custom keyframes, combined into one state that
 * drawTextOverlay applies. Preview and both export engines draw text through drawTextOverlay,
 * so they all get exactly the same animation.
 *
 * Old projects: when only the original `animation` field is set, this produces exactly the numbers
 * the previous code did (fade, pop, slide_up, typewriter formulas are kept as they were), so old
 * projects look the same. The one intended change: glow_pulse now glows on every text style,
 * not only Neon.
 */
import type {
  KeyframeEasing,
  TextAnimationType,
  TextKeyframe,
  TextLoopAnimationType,
  TextMotionType,
  TextOverlay,
} from '../types/editor';
import { applyKeyframeEasing } from './keyframeEasing';

/** Default length (seconds) of each entrance/exit when none is given. */
export const TEXT_MOTION_DEFAULT_DURATION: Record<Exclude<TextMotionType, 'none' | 'typewriter'>, number> = {
  fade: 0.4,
  pop: 0.25,
  zoom: 0.35,
  slide_up: 0.32,
  slide_down: 0.32,
  slide_left: 0.32,
  slide_right: 0.32,
  rotate: 0.45,
  bounce: 0.6,
  spin: 0.6,
  stamp: 0.3,
  swing: 0.8,
  flicker: 0.6,
};

/** Choices for the In / Out pickers (an Out plays its In in reverse). */
export const TEXT_MOTION_OPTIONS: ReadonlyArray<{ id: TextMotionType; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'fade', label: 'Fade' },
  { id: 'pop', label: 'Pop' },
  { id: 'zoom', label: 'Zoom' },
  { id: 'stamp', label: 'Stamp' },
  { id: 'slide_up', label: 'Slide up' },
  { id: 'slide_down', label: 'Slide down' },
  { id: 'slide_left', label: 'Slide left' },
  { id: 'slide_right', label: 'Slide right' },
  { id: 'bounce', label: 'Bounce' },
  { id: 'rotate', label: 'Rotate' },
  { id: 'spin', label: 'Spin' },
  { id: 'swing', label: 'Swing' },
  { id: 'flicker', label: 'Flicker' },
  { id: 'typewriter', label: 'Typewriter' },
];

/** Choices for the Loop picker (runs the whole time the text is on screen). */
export const TEXT_LOOP_OPTIONS: ReadonlyArray<{ id: TextLoopAnimationType; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'glow_pulse', label: 'Glow pulse' },
  { id: 'float', label: 'Float' },
  { id: 'pulse', label: 'Pulse' },
  { id: 'shake', label: 'Shake' },
  { id: 'wiggle', label: 'Wiggle' },
  { id: 'flicker', label: 'Flicker' },
];

/** Loop strengths, in pixels of a 720-wide frame / degrees / fractions. */
export const TEXT_LOOP_FLOAT_REF_PX = 6;
export const TEXT_LOOP_PULSE_SCALE = 0.06;
export const TEXT_LOOP_SHAKE_REF_PX = 2;
export const TEXT_LOOP_WIGGLE_DEG = 6;

/** Flicker pattern for the In/Out flicker: mostly off early, settling on. */
const FLICKER_STEPS = [0, 0.8, 0, 0, 1, 0.2, 1, 0.5, 1, 1];

/** Repeatable 0..1 value per step (same every time, so preview and export match). */
function stepNoise(step: number): number {
  const x = Math.sin(step * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

/** Shortest divisor for progress, as in the original fade (avoids jumps on very short text). */
const MIN_PHASE_DIVISOR_SEC = 0.05;
/** Slide distances, in pixels of a 720-wide frame (scaled with the frame like the original). */
export const TEXT_SLIDE_VERTICAL_REF_PX = 36;
export const TEXT_SLIDE_HORIZONTAL_REF_PX = 60;
export const TEXT_BOUNCE_DROP_REF_PX = 60;
/** Glow blur of glow_pulse (original formula) and of a resting neon glow, before frame scaling. */
export const glowPulseBlur = (elapsedSec: number) => 16 + Math.sin(elapsedSec * 8) * 14;

export interface ResolvedTextPhase {
  type: TextMotionType;
  duration: number;
}

export interface ResolvedTextAnimation {
  entrance: ResolvedTextPhase;
  exit: ResolvedTextPhase;
  loop: TextLoopAnimationType;
}

export interface TextAnimationState {
  /** Multiplies the text's opacity (0..1). */
  alpha: number;
  /** Multiplies the text's size. */
  scale: number;
  rotationDeg: number;
  /** Offset in pixels of a 720-wide frame; multiply by width / 720. */
  offsetRefX: number;
  offsetRefY: number;
  /** Offset from keyframes, in % of frame width / height. */
  offsetPctX: number;
  offsetPctY: number;
  /** Characters to show (typewriter); null shows all. */
  visibleChars: number | null;
  /** Glow blur for a looping glow (before frame scaling); null when no loop glow. */
  glowBlurRef: number | null;
}

const NONE: ResolvedTextPhase = { type: 'none', duration: 0 };
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const finite = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Original typewriter reveal time: 60 ms per character, 0.3 s minimum, at most 70% of the text's time. */
export function typewriterDuration(text: string, overlayDuration: number): number {
  return Math.max(0.3, Math.min(overlayDuration * 0.7, text.length * 0.06));
}

function defaultPhaseDuration(type: TextMotionType, overlay: TextOverlay): number {
  if (type === 'none') return 0;
  if (type === 'typewriter') return typewriterDuration(overlay.text, overlay.duration);
  return TEXT_MOTION_DEFAULT_DURATION[type];
}

/** How the original single `animation` value maps onto entrance / exit / loop. */
function legacyParts(animation: TextAnimationType | undefined, overlay: TextOverlay): ResolvedTextAnimation {
  switch (animation) {
    case 'fade': {
      const d = Math.min(0.4, overlay.duration * 0.3);
      return { entrance: { type: 'fade', duration: d }, exit: { type: 'fade', duration: d }, loop: 'none' };
    }
    case 'pop':
      return { entrance: { type: 'pop', duration: 0.25 }, exit: NONE, loop: 'none' };
    case 'slide_up':
      return { entrance: { type: 'slide_up', duration: 0.32 }, exit: NONE, loop: 'none' };
    case 'typewriter':
      return {
        entrance: { type: 'typewriter', duration: typewriterDuration(overlay.text, overlay.duration) },
        exit: NONE,
        loop: 'none',
      };
    case 'glow_pulse':
      return { entrance: NONE, exit: NONE, loop: 'glow_pulse' };
    default:
      return { entrance: NONE, exit: NONE, loop: 'none' };
  }
}

/**
 * Entrance, exit and loop for an overlay. Each new field (animationIn / animationOut /
 * loopAnimation) overrides only its own part of the original `animation`. When both an entrance
 * and an exit are set and together are longer than the text, both are shortened in proportion so
 * they never overlap.
 */
export function resolveTextAnimation(overlay: TextOverlay): ResolvedTextAnimation {
  const legacy = legacyParts(overlay.animation, overlay);
  const explicit = (phase: TextOverlay['animationIn']): ResolvedTextPhase | null => {
    if (!phase) return null;
    const type = phase.type ?? 'none';
    if (type === 'none') return NONE;
    const d = finite(phase.duration, defaultPhaseDuration(type, overlay));
    return { type, duration: Math.max(0, d) };
  };
  let entrance = explicit(overlay.animationIn) ?? legacy.entrance;
  let exit = explicit(overlay.animationOut) ?? legacy.exit;
  const loop = overlay.loopAnimation ?? legacy.loop;

  const total = Math.max(0, overlay.duration);
  if (entrance.type !== 'none' && exit.type !== 'none' && entrance.duration + exit.duration > total) {
    const k = total / (entrance.duration + exit.duration);
    entrance = { ...entrance, duration: entrance.duration * k };
    exit = { ...exit, duration: exit.duration * k };
  }
  return { entrance, exit, loop };
}

interface MotionPart {
  alpha: number;
  scale: number;
  rotationDeg: number;
  dx: number;
  dy: number;
  revealRatio: number | null;
}

/** Standard "bounce" ease-out: lands at 1 with diminishing bounces. */
export function easeOutBounce(t: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  let x = clamp01(t);
  if (x < 1 / d1) return n1 * x * x;
  if (x < 2 / d1) return n1 * (x -= 1.5 / d1) * x + 0.75;
  if (x < 2.5 / d1) return n1 * (x -= 2.25 / d1) * x + 0.9375;
  return n1 * (x -= 2.625 / d1) * x + 0.984375;
}

/**
 * Look of one motion at progress p (0 = hidden/start, 1 = fully in place).
 * Exits use the same function with p counting down to 0 at the end of the text.
 */
export function motionAt(type: TextMotionType, p: number): MotionPart {
  const part: MotionPart = { alpha: 1, scale: 1, rotationDeg: 0, dx: 0, dy: 0, revealRatio: null };
  const t = clamp01(p);
  switch (type) {
    case 'fade':
      part.alpha = t;
      break;
    case 'pop':
      // Original curve: grows from 60% past full size (112%), then settles.
      part.scale = t < 0.7 ? 0.6 + (t / 0.7) * 0.52 : 1.12 - ((t - 0.7) / 0.3) * 0.12;
      break;
    case 'zoom': {
      const e = applyKeyframeEasing(t, 'ease_out');
      part.scale = 0.3 + 0.7 * e;
      part.alpha = e;
      break;
    }
    case 'slide_up':
    case 'slide_down':
    case 'slide_left':
    case 'slide_right': {
      // Original slide_up curve (cubic ease-out), applied in each direction.
      const e = 1 - Math.pow(1 - t, 3);
      const rest = 1 - e;
      if (type === 'slide_up') part.dy = rest * TEXT_SLIDE_VERTICAL_REF_PX;
      else if (type === 'slide_down') part.dy = -rest * TEXT_SLIDE_VERTICAL_REF_PX;
      else if (type === 'slide_left') part.dx = rest * TEXT_SLIDE_HORIZONTAL_REF_PX;
      else part.dx = -rest * TEXT_SLIDE_HORIZONTAL_REF_PX;
      part.alpha = e;
      break;
    }
    case 'rotate': {
      const e = 1 - Math.pow(1 - t, 3);
      part.rotationDeg = -(1 - e) * 90;
      part.scale = 0.6 + 0.4 * e;
      part.alpha = e;
      break;
    }
    case 'bounce':
      part.dy = -(1 - easeOutBounce(t)) * TEXT_BOUNCE_DROP_REF_PX;
      part.alpha = clamp01(t * 5);
      break;
    case 'typewriter':
      part.revealRatio = t;
      break;
    case 'spin': {
      const e = 1 - Math.pow(1 - t, 3);
      part.rotationDeg = -(1 - e) * 360;
      part.scale = 0.2 + 0.8 * e;
      part.alpha = clamp01(t * 3);
      break;
    }
    case 'stamp':
      // Slams down from big, slightly undershoots, then settles.
      part.scale = t < 0.75 ? 2.4 - (t / 0.75) * 1.46 : 0.94 + ((t - 0.75) / 0.25) * 0.06;
      part.alpha = clamp01(t * 4);
      break;
    case 'swing':
      // Damped pendulum around the text's centre.
      part.rotationDeg = 30 * (1 - t) * Math.cos(t * Math.PI * 3);
      part.alpha = clamp01(t * 4);
      break;
    case 'flicker':
      part.alpha = t >= 1 ? 1 : FLICKER_STEPS[Math.min(FLICKER_STEPS.length - 1, Math.floor(t * FLICKER_STEPS.length))];
      break;
    case 'none':
    default:
      break;
  }
  return part;
}

export interface EvaluatedTextKeyframes {
  positionX: number;
  positionY: number;
  scale: number;
  rotation: number;
  opacity: number;
  hasKeyframes: boolean;
}

const IDENTITY_KEYFRAMES: EvaluatedTextKeyframes = {
  positionX: 0,
  positionY: 0,
  scale: 100,
  rotation: 0,
  opacity: 100,
  hasKeyframes: false,
};

/** Keeps saved keyframes inside the same ranges as clip keyframes; bad values fall back to defaults. */
export function sanitizeTextKeyframe(k: TextKeyframe): TextKeyframe {
  const range = (v: unknown, lo: number, hi: number, fb: number) => Math.max(lo, Math.min(hi, finite(v, fb)));
  const easing: KeyframeEasing | undefined =
    k.easing === 'linear' || k.easing === 'ease_in' || k.easing === 'ease_out' || k.easing === 'ease_in_out'
      ? k.easing
      : undefined;
  return {
    id: k.id,
    time: Math.max(0, finite(k.time, 0)),
    positionX: range(k.positionX, -100, 100, 0),
    positionY: range(k.positionY, -100, 100, 0),
    scale: range(k.scale, 20, 250, 100),
    rotation: range(k.rotation, -180, 180, 0),
    opacity: range(k.opacity, 0, 100, 100),
    ...(easing ? { easing } : {}),
  };
}

/**
 * Text keyframes at `localTime` (seconds since the text started). Same rules as clip keyframes:
 * hold the first value before it and the last after it; between two keyframes use the later
 * keyframe's easing (then the earlier one's, then ease_out).
 */
export function evaluateTextKeyframes(
  keyframes: TextKeyframe[] | undefined,
  localTime: number
): EvaluatedTextKeyframes {
  if (!keyframes || keyframes.length === 0) return IDENTITY_KEYFRAMES;
  const sorted = keyframes.map(sanitizeTextKeyframe).sort((a, b) => a.time - b.time);
  const t = Math.max(0, finite(localTime, 0));
  const pick = (k: TextKeyframe): EvaluatedTextKeyframes => ({
    positionX: k.positionX,
    positionY: k.positionY,
    scale: k.scale,
    rotation: k.rotation,
    opacity: k.opacity,
    hasKeyframes: true,
  });
  if (sorted.length === 1 || t <= sorted[0].time) return pick(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (t >= last.time) return pick(last);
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
      };
    }
  }
  return pick(last);
}

/**
 * Progress through a phase: only inside its window (as the original fade did), otherwise fully
 * in place. Divides by at least 50 ms, like the original, so very short phases do not jump.
 */
export function phaseProgress(secondsIntoPhase: number, duration: number): number {
  if (!(duration > 0) || secondsIntoPhase >= duration) return 1;
  return secondsIntoPhase / Math.max(MIN_PHASE_DIVISOR_SEC, duration);
}

/**
 * Movement of a looping animation `elapsed` seconds after the text appeared. 'none' and
 * 'glow_pulse' return the neutral values (glow is handled separately), so older texts are unchanged.
 */
export function loopMotionAt(
  loop: TextLoopAnimationType,
  elapsed: number
): { alpha: number; scale: number; rotationDeg: number; dx: number; dy: number } {
  const out = { alpha: 1, scale: 1, rotationDeg: 0, dx: 0, dy: 0 };
  const e = Math.max(0, elapsed);
  switch (loop) {
    case 'float':
      out.dy = Math.sin(e * Math.PI) * TEXT_LOOP_FLOAT_REF_PX;
      break;
    case 'pulse':
      out.scale = 1 + TEXT_LOOP_PULSE_SCALE * Math.sin(e * Math.PI * 2 * 1.2);
      break;
    case 'shake':
      out.dx = (Math.sin(e * 47) + Math.sin(e * 31.7)) * TEXT_LOOP_SHAKE_REF_PX;
      out.dy = (Math.sin(e * 53.3) + Math.cos(e * 29.1)) * TEXT_LOOP_SHAKE_REF_PX;
      break;
    case 'wiggle':
      out.rotationDeg = Math.sin(e * Math.PI * 2 * 1.4) * TEXT_LOOP_WIGGLE_DEG;
      break;
    case 'flicker': {
      const n = stepNoise(Math.floor(e * 15));
      out.alpha = n < 0.12 ? 0.25 : n < 0.2 ? 0.6 : 1;
      break;
    }
    default:
      break;
  }
  return out;
}

/** Everything drawTextOverlay needs to animate `overlay` at timeline time `currentTime`. */
export function evaluateTextAnimation(overlay: TextOverlay, currentTime: number): TextAnimationState {
  const elapsed = Math.max(0, currentTime - overlay.startTime);
  const remaining = Math.max(0, overlay.startTime + overlay.duration - currentTime);
  const { entrance, exit, loop } = resolveTextAnimation(overlay);

  const inPart = motionAt(entrance.type, phaseProgress(elapsed, entrance.duration));
  const outPart = motionAt(exit.type, phaseProgress(remaining, exit.duration));
  const kf = evaluateTextKeyframes(overlay.keyframes, elapsed);

  let visibleChars: number | null = null;
  const ratios = [inPart.revealRatio, outPart.revealRatio].filter((r): r is number => r !== null);
  if (ratios.length > 0) {
    const len = overlay.text.length;
    visibleChars = Math.max(1, Math.ceil(len * Math.min(...ratios)));
  }

  // When no keyframes are set, the keyframe factors are exactly 1 / 0 so nothing changes.
  const kfAlpha = kf.hasKeyframes ? kf.opacity / 100 : 1;
  const kfScale = kf.hasKeyframes ? kf.scale / 100 : 1;
  const lp = loopMotionAt(loop, elapsed);
  return {
    alpha: inPart.alpha * outPart.alpha * kfAlpha * lp.alpha,
    scale: inPart.scale * outPart.scale * kfScale * lp.scale,
    rotationDeg: inPart.rotationDeg + outPart.rotationDeg + kf.rotation + lp.rotationDeg,
    offsetRefX: inPart.dx + outPart.dx + lp.dx,
    offsetRefY: inPart.dy + outPart.dy + lp.dy,
    offsetPctX: kf.positionX,
    offsetPctY: kf.positionY,
    visibleChars,
    glowBlurRef: loop === 'glow_pulse' ? glowPulseBlur(elapsed) : null,
  };
}
