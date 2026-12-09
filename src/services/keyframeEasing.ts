import type { KeyframeEasing } from '../types/editor';

/**
 * Easing curve shared by clip keyframes and text keyframes/animations.
 * Moved here unchanged from videoCompositor.ts so text animation can reuse it without a circular
 * import; clip keyframes use exactly the same function as before.
 */
export function applyKeyframeEasing(rawT: number, easing: KeyframeEasing = 'ease_out'): number {
  const t = Math.max(0, Math.min(1, rawT));
  switch (easing) {
    case 'linear':
      return t;
    case 'ease_in':
      return t * t;
    case 'ease_in_out':
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    case 'ease_out':
    default:
      return 1 - (1 - t) * (1 - t);
  }
}
