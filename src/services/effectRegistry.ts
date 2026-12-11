/**
 * One list of every effect the app can already draw, so the Effects Library can search,
 * group and favourite them in one place.
 *
 * Nothing here draws anything: each entry points at existing data that the compositor already
 * renders identically in the preview and in exports.
 *   - 'layer'  → a VfxLayer added on the FX track at the playhead (VfxEffectType)
 *   - 'clip'   → one of the clip's Anime FX amounts (AnimeEffectSettings field)
 *   - 'filter' → the clip's colour filter (FilterPresetId)
 */
import type { AnimeEffectSettings, FilterPresetId, VfxEffectType, VideoClip } from '../types/editor';
import { FILTER_PRESETS, VFX_CATALOG } from '../data/presets';
import type { KeyValueStorage } from './appSettings';

export type EffectCategoryId = 'light' | 'glitch' | 'motion' | 'anime' | 'particles' | 'cinematic' | 'color';

export const EFFECT_CATEGORIES: Array<{ id: EffectCategoryId; label: string }> = [
  { id: 'light', label: 'Glow & Light' },
  { id: 'glitch', label: 'Glitch' },
  { id: 'motion', label: 'Motion & Impact' },
  { id: 'anime', label: 'Anime' },
  { id: 'particles', label: 'Particles' },
  { id: 'cinematic', label: 'Cinematic' },
  { id: 'color', label: 'Color filters' },
];

export type ClipFxField = keyof AnimeEffectSettings;

interface BaseEntry {
  /** Stable id, e.g. "layer:glow", "clip:speedlines", "filter:anime_cel". Used for favourites. */
  id: string;
  label: string;
  description: string;
  categories: EffectCategoryId[];
  /** Extra search words. */
  keywords: string[];
  /** Accent colour for the card. */
  swatch: string;
}

export type EffectEntry =
  | (BaseEntry & { kind: 'layer'; vfxType: VfxEffectType })
  | (BaseEntry & { kind: 'clip'; field: ClipFxField })
  | (BaseEntry & { kind: 'filter'; filterId: FilterPresetId });

export type EffectKind = EffectEntry['kind'];

/** Amount used when a clip effect is switched on from the library (0 - 100). */
export const CLIP_FX_DEFAULT_AMOUNT = 60;
/** Filter strength used when a filter is picked and the clip had none. */
export const FILTER_DEFAULT_INTENSITY = 80;

const LAYER_META: Record<VfxEffectType, { categories: EffectCategoryId[]; keywords: string[]; swatch: string }> = {
  glow: { categories: ['light'], keywords: ['bloom', 'soft', 'light'], swatch: '#a78bfa' },
  neon: { categories: ['light'], keywords: ['border', 'aura', 'electric', 'purple'], swatch: '#c026d3' },
  glitch: { categories: ['glitch'], keywords: ['digital', 'scan', 'slice', 'error'], swatch: '#22d3ee' },
  rgb_split: { categories: ['glitch'], keywords: ['chromatic', 'prism', 'rgb', 'aberration'], swatch: '#f43f5e' },
  motion_blur: { categories: ['motion'], keywords: ['speed', 'trail', 'blur', 'fast'], swatch: '#818cf8' },
  shake: { categories: ['motion'], keywords: ['camera', 'impact', 'earthquake', 'hit'], swatch: '#f59e0b' },
  flash: { categories: ['light', 'motion'], keywords: ['strobe', 'beat', 'white', 'pulse'], swatch: '#fde047' },
  lightning: { categories: ['light', 'anime'], keywords: ['bolt', 'thunder', 'electric', 'arc'], swatch: '#7dd3fc' },
  particles: { categories: ['particles'], keywords: ['sparks', 'energy', 'dust', 'float'], swatch: '#e879f9' },
  cinematic: { categories: ['cinematic'], keywords: ['flare', 'anamorphic', 'bars', 'movie'], swatch: '#fb923c' },
};

const CLIP_FX: Array<{ field: ClipFxField; label: string; description: string; categories: EffectCategoryId[]; keywords: string[]; swatch: string }> = [
  { field: 'speedlines', label: 'Speedlines', description: 'Radial manga speed lines', categories: ['anime', 'motion'], keywords: ['manga', 'speed', 'lines', 'radial'], swatch: '#f8fafc' },
  { field: 'auraGlow', label: 'Aura Glow', description: 'Glowing power aura around the frame', categories: ['anime', 'light'], keywords: ['ki', 'power', 'aura', 'energy'], swatch: '#8b5cf6' },
  { field: 'chromaticSplit', label: 'Chromatic Split', description: 'Red and blue colour offset', categories: ['glitch'], keywords: ['rgb', 'aberration', 'prism'], swatch: '#ef4444' },
  { field: 'sakuraPetals', label: 'Sakura Petals', description: 'Falling cherry blossom petals', categories: ['anime', 'particles'], keywords: ['cherry', 'blossom', 'flowers', 'pink'], swatch: '#f9a8d4' },
  { field: 'impactFlash', label: 'Impact Flash', description: 'Bright hit flash on the clip', categories: ['anime', 'light', 'motion'], keywords: ['hit', 'punch', 'flash', 'white'], swatch: '#fef08a' },
  { field: 'halftone', label: 'Halftone', description: 'Comic-book dot pattern', categories: ['anime'], keywords: ['manga', 'comic', 'dots', 'print'], swatch: '#94a3b8' },
  { field: 'neonGlow', label: 'Neon Glow', description: 'Neon edge light on the clip', categories: ['light'], keywords: ['neon', 'edge', 'cyber'], swatch: '#d946ef' },
  { field: 'glitchFx', label: 'Clip Glitch', description: 'Digital glitch on the whole clip', categories: ['glitch'], keywords: ['digital', 'error', 'scan'], swatch: '#06b6d4' },
  { field: 'cinematicBars', label: 'Cinematic Bars', description: 'Black widescreen bars', categories: ['cinematic'], keywords: ['letterbox', 'movie', 'bars', 'widescreen'], swatch: '#525252' },
];

const FILTER_KEYWORDS: Partial<Record<FilterPresetId, string[]>> = {
  retro_vhs: ['vintage', 'old', 'tape'],
  midnight_noir: ['black', 'white', 'mono', 'grayscale'],
  sakura_pastel: ['pink', 'soft', 'pastel'],
  frost_aura: ['blue', 'cold', 'ice'],
  crimson_moon: ['red', 'dark'],
  sunset_ember: ['warm', 'orange'],
};

export const EFFECT_REGISTRY: EffectEntry[] = [
  ...VFX_CATALOG.map(
    (v): EffectEntry => ({
      id: `layer:${v.type}`,
      kind: 'layer',
      vfxType: v.type,
      label: v.label,
      description: v.hint,
      ...LAYER_META[v.type],
    })
  ),
  ...CLIP_FX.map((c): EffectEntry => ({ id: `clip:${c.field}`, kind: 'clip', ...c })),
  ...FILTER_PRESETS.filter((f) => f.id !== 'none').map(
    (f): EffectEntry => ({
      id: `filter:${f.id}`,
      kind: 'filter',
      filterId: f.id,
      label: f.label,
      description: 'Colour filter for the clip',
      categories: ['color'],
      keywords: ['filter', 'color', 'colour', 'look', ...(FILTER_KEYWORDS[f.id] ?? [])],
      swatch: f.swatch,
    })
  ),
];

export function getEffect(id: string): EffectEntry | undefined {
  return EFFECT_REGISTRY.find((e) => e.id === id);
}

export type EffectTab = 'all' | 'favorites' | EffectCategoryId;

/** Case-insensitive search over label, description, keywords and category names. */
export function filterEffects(
  entries: EffectEntry[],
  opts: { query?: string; tab?: EffectTab; favorites?: readonly string[] }
): EffectEntry[] {
  const tab = opts.tab ?? 'all';
  const favs = new Set(opts.favorites ?? []);
  const words = (opts.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => {
    if (tab === 'favorites' && !favs.has(e.id)) return false;
    if (tab !== 'all' && tab !== 'favorites' && !e.categories.includes(tab)) return false;
    if (words.length === 0) return true;
    const categoryLabels = e.categories.map((c) => EFFECT_CATEGORIES.find((x) => x.id === c)?.label ?? c);
    const haystack = [e.label, e.description, ...e.keywords, ...categoryLabels].join(' ').toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}

/** Whether a clip effect or filter is currently switched on for this clip. Layers are never "on". */
export function isEffectActiveOnClip(entry: EffectEntry, clip: VideoClip | null | undefined): boolean {
  if (!clip) return false;
  if (entry.kind === 'clip') return (clip.animeFx?.[entry.field] ?? 0) > 0;
  if (entry.kind === 'filter') return clip.filter === entry.filterId;
  return false;
}

/**
 * The clip change for tapping a clip effect or filter: switches it on (with a sensible amount),
 * or off again when it is already on. Returns null for layer effects, which are added instead.
 */
export function clipPatchForEffect(entry: EffectEntry, clip: VideoClip): Partial<VideoClip> | null {
  if (entry.kind === 'clip') {
    const current = clip.animeFx?.[entry.field] ?? 0;
    return { animeFx: { ...clip.animeFx, [entry.field]: current > 0 ? 0 : CLIP_FX_DEFAULT_AMOUNT } };
  }
  if (entry.kind === 'filter') {
    if (clip.filter === entry.filterId) return { filter: 'none' };
    return {
      filter: entry.filterId,
      filterIntensity: clip.filter === 'none' || !clip.filterIntensity ? FILTER_DEFAULT_INTENSITY : clip.filterIntensity,
    };
  }
  return null;
}

// --- Favourites (kept on this device) ----------------------------------------------------

export const EFFECT_FAVORITES_STORAGE_KEY = 'edit_easygame_effect_favorites_v1';

function browserStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadEffectFavorites(storage: KeyValueStorage | null = browserStorage()): string[] {
  try {
    const raw = storage?.getItem(EFFECT_FAVORITES_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    // Keep only ids that still exist, without duplicates.
    return [...new Set(parsed.filter((id): id is string => typeof id === 'string' && !!getEffect(id)))];
  } catch {
    return [];
  }
}

export function toggleEffectFavorite(
  list: readonly string[],
  id: string,
  storage: KeyValueStorage | null = browserStorage()
): string[] {
  const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  try {
    storage?.setItem(EFFECT_FAVORITES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the change still applies for this session.
  }
  return next;
}
