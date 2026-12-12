import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRANSITION_PRESETS } from '../data/presets.ts';
import {
  TRANSITION_REGISTRY,
  TRANSITION_FAVORITES_STORAGE_KEY,
  filterTransitions,
  loadTransitionFavorites,
  toggleTransitionFavorite,
  transitionPatchForPick,
} from './transitionRegistry.ts';
import type { VideoClip } from '../types/editor.ts';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

test('every transition is in the browser, with at least one category', () => {
  assert.equal(TRANSITION_REGISTRY.length, TRANSITION_PRESETS.length);
  for (const e of TRANSITION_REGISTRY) assert.ok(e.categories.length > 0, e.id);
  assert.equal(new Set(TRANSITION_REGISTRY.map((e) => e.id)).size, TRANSITION_REGISTRY.length);
});

test('search and categories', () => {
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
  assert.deepEqual(ids(filterTransitions(TRANSITION_REGISTRY, { query: 'dissolve' })).sort(), ['blur_dissolve', 'crossfade', 'smooth_zoom'].sort());
  assert.ok(ids(filterTransitions(TRANSITION_REGISTRY, { tab: 'glitch' })).includes('glitch_cut'));
  assert.ok(!ids(filterTransitions(TRANSITION_REGISTRY, { tab: 'glitch' })).includes('crossfade'));
  assert.deepEqual(ids(filterTransitions(TRANSITION_REGISTRY, { query: 'ROTATE' })), ['spin']);
  assert.deepEqual(ids(filterTransitions(TRANSITION_REGISTRY, { tab: 'favorites', favorites: ['spin'] })), ['spin']);
  assert.equal(filterTransitions(TRANSITION_REGISTRY, { query: 'zzz' }).length, 0);
});

test('picking keeps the user\'s length and strength, first pick uses the defaults', () => {
  const fresh = { transitionIn: 'none', transitionDuration: 0.4 } as VideoClip;
  assert.deepEqual(transitionPatchForPick(fresh, 'glitch_cut'), { transitionIn: 'glitch_cut', transitionDuration: 0.35, transitionIntensity: 80 });
  const tuned = { transitionIn: 'crossfade', transitionDuration: 1.2, transitionIntensity: 40 } as VideoClip;
  assert.deepEqual(transitionPatchForPick(tuned, 'spin'), { transitionIn: 'spin' });
  assert.deepEqual(transitionPatchForPick(tuned, 'none'), { transitionIn: 'none' });
});

test('favourites persist and ignore unknown ids', () => {
  const s = memory();
  let favs = toggleTransitionFavorite([], 'spin', s);
  favs = toggleTransitionFavorite(favs, 'crossfade', s);
  assert.deepEqual(loadTransitionFavorites(s), ['spin', 'crossfade']);
  favs = toggleTransitionFavorite(favs, 'spin', s);
  assert.deepEqual(loadTransitionFavorites(s), ['crossfade']);
  s.setItem(TRANSITION_FAVORITES_STORAGE_KEY, JSON.stringify(['crossfade', 'gone', 'crossfade', 3]));
  assert.deepEqual(loadTransitionFavorites(s), ['crossfade']);
  s.setItem(TRANSITION_FAVORITES_STORAGE_KEY, '{bad');
  assert.deepEqual(loadTransitionFavorites(s), []);
});
