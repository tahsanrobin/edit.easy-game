/**
 * Test helper: a fake 2D canvas context that records every drawing instruction as text, so two
 * versions of drawTextOverlay can be compared exactly. Numbers are rounded to 6 decimals so
 * harmless floating-point noise does not count as a difference. Not used by the app.
 */
import { createHash } from 'node:crypto';

const RECORDED_PROPS = [
  'globalAlpha',
  'font',
  'textAlign',
  'textBaseline',
  'fillStyle',
  'strokeStyle',
  'lineWidth',
  'shadowColor',
  'shadowBlur',
  'shadowOffsetX',
  'shadowOffsetY',
] as const;

const fmt = (v: unknown): string =>
  typeof v === 'number' ? String(Math.round(v * 1e6) / 1e6) : typeof v === 'string' ? JSON.stringify(v) : String(v);

export function createRecordingContext(): { ctx: CanvasRenderingContext2D; log: string[] } {
  const log: string[] = [];
  const state: Record<string, unknown> = {
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
  };
  const stack: Array<Record<string, unknown>> = [];
  const fontPx = () => Number(/(\d+(?:\.\d+)?)px/.exec(String(state.font))?.[1] ?? 10);
  const methods: Record<string, (...args: unknown[]) => unknown> = {
    save: () => {
      stack.push({ ...state });
      log.push('save()');
    },
    restore: () => {
      Object.assign(state, stack.pop() ?? {});
      log.push('restore()');
    },
    measureText: (text: unknown) => ({ width: String(text).length * fontPx() * 0.55 }),
  };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop in methods) return methods[prop];
      if (prop in state) return state[prop];
      return (...args: unknown[]) => {
        log.push(`${prop}(${args.map(fmt).join(',')})`);
      };
    },
    set(_t, prop: string, value: unknown) {
      if ((RECORDED_PROPS as readonly string[]).includes(prop)) log.push(`${prop}=${fmt(value)}`);
      state[prop] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, log };
}

export function hashLog(log: string[]): string {
  return createHash('sha256').update(log.join('\n')).digest('hex').slice(0, 20);
}

/** The matrix of old-style overlays and moments used for the legacy comparison. */
export const LEGACY_STYLES = ['subtitle', 'neon', 'manga', 'killfeed'] as const;
export const LEGACY_ANIMATIONS = [undefined, 'none', 'fade', 'pop', 'slide_up', 'typewriter', 'glow_pulse'] as const;
export const LEGACY_DURATIONS = [0.12, 2.5] as const;

export interface LegacyCase {
  key: string;
  style: (typeof LEGACY_STYLES)[number];
  animation: (typeof LEGACY_ANIMATIONS)[number];
  overlay: Record<string, unknown>;
  time: number;
  width: number;
  height: number;
}

export function legacyCases(): LegacyCase[] {
  const cases: LegacyCase[] = [];
  LEGACY_STYLES.forEach((style, si) => {
    for (const animation of LEGACY_ANIMATIONS) {
      for (const duration of LEGACY_DURATIONS) {
        const start = 1.5;
        const rel = [0, 0.01, 0.04, 0.1, 0.2, 0.3, duration / 2, duration - 0.3, duration - 0.04, duration].filter(
          (r) => r >= 0 && r <= duration
        );
        const [width, height] = si % 2 === 0 ? [1280, 720] : [1080, 1920];
        const overlay: Record<string, unknown> = {
          id: `t_${style}`,
          text: si === 2 ? 'Final form unlocked beyond the limit' : 'GG clutch',
          startTime: start,
          duration,
          stylePreset: style,
          color: '#f0abfc',
          fontSize: 34 + si * 6,
          positionY: (['top', 'center', 'bottom', 'bottom'] as const)[si],
          ...(si === 3 ? { xPercent: 30, yPercent: 70, textAlign: 'left' } : {}),
          ...(animation === undefined ? {} : { animation }),
        };
        for (const r of [...new Set(rel)]) {
          cases.push({
            key: `${style}|${animation ?? 'unset'}|${duration}|${Math.round(r * 1000) / 1000}`,
            style,
            animation,
            overlay,
            time: start + r,
            width,
            height,
          });
        }
      }
    }
  });
  return cases;
}
