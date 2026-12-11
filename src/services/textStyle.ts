/**
 * Per-text styling (Stage 4, part 1): outline, drop shadow, glow, background box, spacing,
 * rotation and bold. Every field of TextStyleSettings is optional and a text without `style`
 * is drawn exactly as before. The compositor uses resolveTextStyle(); the editor uses the
 * limits, defaults and helpers here so both agree on ranges.
 */
import type { TextStylePreset, TextStyleSettings } from '../types/editor';
import { getTextFont, type TextFontDef } from '../data/textFonts';

export const TEXT_STYLE_LIMITS = {
  outlineWidth: { min: 0, max: 12 },
  shadow: { min: 0, max: 100 },
  glow: { min: 0, max: 100 },
  backgroundOpacity: { min: 0, max: 100 },
  letterSpacing: { min: -5, max: 30 },
  lineHeight: { min: 80, max: 200 },
  rotation: { min: -180, max: 180 },
} as const;

export const TEXT_STYLE_COLORS = ['#000000', '#ffffff', '#a855f7', '#f472b6', '#fde047', '#38bdf8'] as const;

export const DEFAULT_OUTLINE_COLOR = '#000000';
export const DEFAULT_SHADOW_COLOR = '#000000';
export const DEFAULT_GLOW_COLOR = '#a855f7';

/** The box each preset already draws behind its text (opacity 0 = no box). */
export function presetBackground(preset: TextStylePreset): { color: string; opacity: number } {
  if (preset === 'subtitle') return { color: '#08070d', opacity: 72 };
  if (preset === 'killfeed') return { color: '#0e0b18', opacity: 86 };
  return { color: '#08070d', opacity: 0 };
}

export interface ResolvedTextStyle {
  bold: boolean;
  outlineWidth: number;
  outlineColor: string;
  shadow: number;
  shadowColor: string;
  glow: number;
  glowColor: string;
  /** null = keep the preset's own box. */
  background: { color: string; opacity: number } | null;
  letterSpacing: number;
  lineHeight: number;
  rotation: number;
  /** Picked font, or null for the preset's own font (also when the id is unknown). */
  font: TextFontDef | null;
}

const HEX = /^#[0-9a-f]{6}$/i;

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value);
}

function num(value: unknown, key: keyof typeof TEXT_STYLE_LIMITS, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const { min, max } = TEXT_STYLE_LIMITS[key];
  return Math.min(max, Math.max(min, value));
}

/**
 * Clean values for drawing. Returns null when the text has no style, so the compositor can
 * skip every extra step and draw the preset exactly as before.
 */
export function resolveTextStyle(
  style: TextStyleSettings | undefined,
  preset: TextStylePreset
): ResolvedTextStyle | null {
  if (!style || typeof style !== 'object') return null;
  const hasBg = style.backgroundOpacity !== undefined || style.backgroundColor !== undefined;
  const presetBg = presetBackground(preset);
  return {
    bold: style.bold === true,
    outlineWidth: num(style.outlineWidth, 'outlineWidth', 0),
    outlineColor: isHexColor(style.outlineColor) ? style.outlineColor : DEFAULT_OUTLINE_COLOR,
    shadow: num(style.shadow, 'shadow', 0),
    shadowColor: isHexColor(style.shadowColor) ? style.shadowColor : DEFAULT_SHADOW_COLOR,
    glow: num(style.glow, 'glow', 0),
    glowColor: isHexColor(style.glowColor) ? style.glowColor : DEFAULT_GLOW_COLOR,
    background: hasBg
      ? {
          color: isHexColor(style.backgroundColor) ? style.backgroundColor : presetBg.color,
          opacity: num(style.backgroundOpacity, 'backgroundOpacity', presetBg.opacity),
        }
      : null,
    letterSpacing: num(style.letterSpacing, 'letterSpacing', 0),
    lineHeight: num(style.lineHeight, 'lineHeight', 100),
    rotation: num(style.rotation, 'rotation', 0),
    font: getTextFont(style.font) ?? null,
  };
}

/** Merge a change into a text's style; returns undefined when nothing custom is left. */
export function patchTextStyle(
  current: TextStyleSettings | undefined,
  patch: Partial<TextStyleSettings>
): TextStyleSettings | undefined {
  const next: Record<string, unknown> = { ...(current ?? {}), ...patch };
  for (const key of Object.keys(next)) {
    if (next[key] === undefined) delete next[key];
  }
  return Object.keys(next).length > 0 ? (next as TextStyleSettings) : undefined;
}

/** Shadow strength (0-100) to canvas blur and offset, in reference pixels. */
export function shadowGeometry(strength: number): { blur: number; offset: number } {
  return { blur: strength * 0.3, offset: strength * 0.12 };
}

/** Glow strength (0-100) to canvas blur, in reference pixels. */
export function glowBlur(strength: number): number {
  return strength * 0.5;
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = isHexColor(hex) ? hex : '#000000';
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 1000) / 1000;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}
