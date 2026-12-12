/**
 * The Transitions browser (Stage 5): every transition the app can already draw, grouped and
 * searchable, with favourites kept on this device. Nothing here draws anything; each entry is a
 * TRANSITION_PRESETS item that the compositor renders the same way in the preview and exports.
 */
import type { TransitionType, VideoClip } from '../types/editor';
import { TRANSITION_PRESETS } from '../data/presets';
import type { KeyValueStorage } from './appSettings';

export type TransitionCategoryId = 'smooth' | 'impact' | 'glitch' | 'motion';

export const TRANSITION_CATEGORIES: Array<{ id: TransitionCategoryId; label: string }> = [
  { id: 'smooth', label: 'Smooth' },
  { id: 'impact', label: 'Impact' },
  { id: 'glitch', label: 'Glitch' },
  { id: 'motion', label: 'Motion' },
];

export type TransitionPreset = (typeof TRANSITION_PRESETS)[number];

export interface TransitionEntry {
  id: TransitionType;
  label: string;
  description: string;
  categories: TransitionCategoryId[];
  keywords: string[];
  supportsDirection: boolean;
  preset: TransitionPreset;
}

const META: Record<TransitionType, { categories: TransitionCategoryId[]; keywords: string[] }> = {
  none: { categories: ['smooth', 'impact', 'glitch', 'motion'], keywords: ['cut', 'hard', 'instant', 'off', 'remove'] },
  crossfade: { categories: ['smooth'], keywords: ['fade', 'dissolve', 'blend', 'opacity', 'soft'] },
  smooth_zoom: { categories: ['smooth', 'motion'], keywords: ['zoom', 'dolly', 'push', 'soft'] },
  blur_dissolve: { categories: ['smooth'], keywords: ['blur', 'dissolve', 'focus', 'defocus', 'dreamy'] },
  flash_impact: { categories: ['impact'], keywords: ['flash', 'white', 'strobe', 'hit', 'beat'] },
  zoom_whip: { categories: ['impact', 'motion'], keywords: ['zoom', 'whip', 'punch', 'snap', 'fast'] },
  glitch_cut: { categories: ['glitch', 'impact'], keywords: ['glitch', 'rgb', 'digital', 'error', 'slice'] },
  slide_left: { categories: ['motion'], keywords: ['slide', 'push', 'swipe', 'pan', 'direction'] },
  spin: { categories: ['motion', 'impact'], keywords: ['spin', 'rotate', 'twist', 'whirl'] },
  cinematic_wipe: { categories: ['motion', 'smooth'], keywords: ['wipe', 'curtain', 'movie', 'reveal'] },
};

export const TRANSITION_REGISTRY: TransitionEntry[] = TRANSITION_PRESETS.map((p) => ({
  id: p.id,
  label: p.label,
  description: p.hint,
  categories: META[p.id]?.categories ?? ['smooth'],
  keywords: META[p.id]?.keywords ?? [],
  supportsDirection: !!p.supportsDirection,
  preset: p,
}));

export function getTransitionEntry(id: string): TransitionEntry | undefined {
  return TRANSITION_REGISTRY.find((e) => e.id === id);
}

export type TransitionTab = 'all' | 'favorites' | TransitionCategoryId;

/** Case-insensitive search over name, description, keywords and category names. */
export function filterTransitions(
  entries: TransitionEntry[],
  opts: { query?: string; tab?: TransitionTab; favorites?: readonly string[] }
): TransitionEntry[] {
  const tab = opts.tab ?? 'all';
  const favs = new Set(opts.favorites ?? []);
  const words = (opts.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => {
    if (tab === 'favorites' && !favs.has(e.id)) return false;
    if (tab !== 'all' && tab !== 'favorites' && !e.categories.includes(tab)) return false;
    if (words.length === 0) return true;
    const cats = e.categories.map((c) => TRANSITION_CATEGORIES.find((x) => x.id === c)?.label ?? c);
    const hay = [e.label, e.description, ...e.keywords, ...cats].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * The clip change for picking a transition on a cut. A first transition on a cut gets that
 * transition's own length and strength; changing type keeps the length and strength the user set.
 */
export function transitionPatchForPick(clip: VideoClip, id: TransitionType): Partial<VideoClip> {
  const preset = TRANSITION_PRESETS.find((p) => p.id === id);
  const patch: Partial<VideoClip> = { transitionIn: id };
  if (id !== 'none' && preset) {
    if (clip.transitionIn === 'none' && preset.defaultDuration) patch.transitionDuration = preset.defaultDuration;
    if (clip.transitionIntensity === undefined && preset.defaultIntensity !== undefined) {
      patch.transitionIntensity = preset.defaultIntensity;
    }
  }
  return patch;
}

// --- Favourites (kept on this device) ----------------------------------------------------

export const TRANSITION_FAVORITES_STORAGE_KEY = 'edit_easygame_transition_favorites_v1';

function browserStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadTransitionFavorites(storage: KeyValueStorage | null = browserStorage()): string[] {
  try {
    const raw = storage?.getItem(TRANSITION_FAVORITES_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((id): id is string => typeof id === 'string' && !!getTransitionEntry(id)))];
  } catch {
    return [];
  }
}

export function toggleTransitionFavorite(
  list: readonly string[],
  id: string,
  storage: KeyValueStorage | null = browserStorage()
): string[] {
  const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  try {
    storage?.setItem(TRANSITION_FAVORITES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the change still applies for this session.
  }
  return next;
}
