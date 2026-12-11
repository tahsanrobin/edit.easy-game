import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLIP_FX_DEFAULT_AMOUNT,
  EFFECT_CATEGORIES,
  EFFECT_FAVORITES_STORAGE_KEY,
  EFFECT_REGISTRY,
  FILTER_DEFAULT_INTENSITY,
  clipPatchForEffect,
  filterEffects,
  getEffect,
  isEffectActiveOnClip,
  loadEffectFavorites,
  toggleEffectFavorite,
} from './effectRegistry.ts';
import { DEFAULT_ANIME_FX, FILTER_PRESETS, VFX_CATALOG } from '../data/presets.ts';
import type { VideoClip } from '../types/editor.ts';
import type { KeyValueStorage } from './appSettings.ts';

const clip = (patch: Partial<VideoClip> = {}) =>
  ({ id: 'c1', filter: 'none', filterIntensity: 0, animeFx: { ...DEFAULT_ANIME_FX }, ...patch }) as VideoClip;

function mem(initial: Record<string, string> = {}): KeyValueStorage {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

test('registry covers every existing effect once, with unique ids and known categories', () => {
  const ids = EFFECT_REGISTRY.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(EFFECT_REGISTRY.filter((e) => e.kind === 'layer').length, VFX_CATALOG.length);
  assert.equal(EFFECT_REGISTRY.filter((e) => e.kind === 'filter').length, FILTER_PRESETS.length - 1);
  assert.equal(EFFECT_REGISTRY.filter((e) => e.kind === 'clip').length, 9);
  const cats = new Set(EFFECT_CATEGORIES.map((c) => c.id));
  for (const e of EFFECT_REGISTRY) {
    assert.ok(e.categories.length > 0, e.id);
    for (const c of e.categories) assert.ok(cats.has(c), `${e.id} -> ${c}`);
  }
  // Every category has at least one effect, so no tab is empty.
  for (const c of EFFECT_CATEGORIES) assert.ok(filterEffects(EFFECT_REGISTRY, { tab: c.id }).length > 0, c.id);
});

test('search matches labels, keywords and category names, all words required', () => {
  const ids = (q: string) => filterEffects(EFFECT_REGISTRY, { query: q }).map((e) => e.id);
  assert.ok(ids('glitch').includes('layer:glitch'));
  assert.ok(ids('glitch').includes('clip:glitchFx'));
  assert.ok(ids('CHERRY').includes('clip:sakuraPetals'));
  assert.ok(ids('black white').includes('filter:midnight_noir'));
  assert.deepEqual(ids('zzzz'), []);
  assert.ok(filterEffects(EFFECT_REGISTRY, { tab: 'color', query: 'glitch' }).length === 0);
});

test('favourites tab, toggle and storage (unknown ids dropped)', () => {
  const s = mem();
  let favs = toggleEffectFavorite([], 'layer:glow', s);
  favs = toggleEffectFavorite(favs, 'filter:anime_cel', s);
  assert.deepEqual(loadEffectFavorites(s), ['layer:glow', 'filter:anime_cel']);
  assert.deepEqual(filterEffects(EFFECT_REGISTRY, { tab: 'favorites', favorites: favs }).map((e) => e.id), ['layer:glow', 'filter:anime_cel']);
  favs = toggleEffectFavorite(favs, 'layer:glow', s);
  assert.deepEqual(loadEffectFavorites(s), ['filter:anime_cel']);
  assert.deepEqual(loadEffectFavorites(mem({ [EFFECT_FAVORITES_STORAGE_KEY]: '["gone:x","layer:shake","layer:shake"]' })), ['layer:shake']);
  assert.deepEqual(loadEffectFavorites(mem({ [EFFECT_FAVORITES_STORAGE_KEY]: '{bad' })), []);
});

test('clip effects switch on with the default amount and off again', () => {
  const e = getEffect('clip:speedlines')!;
  const off = clip();
  assert.equal(isEffectActiveOnClip(e, off), false);
  const on = clip(clipPatchForEffect(e, off)!);
  assert.equal(on.animeFx.speedlines, CLIP_FX_DEFAULT_AMOUNT);
  assert.equal(on.animeFx.auraGlow, off.animeFx.auraGlow, 'other amounts untouched');
  assert.equal(isEffectActiveOnClip(e, on), true);
  assert.equal(clip(clipPatchForEffect(e, on)!).animeFx.speedlines, 0);
});

test('filters: pick sets a strength, keeps an existing one, and tapping again removes', () => {
  const e = getEffect('filter:anime_cel')!;
  const picked = clipPatchForEffect(e, clip())!;
  assert.deepEqual(picked, { filter: 'anime_cel', filterIntensity: FILTER_DEFAULT_INTENSITY });
  assert.equal(clipPatchForEffect(e, clip({ filter: 'retro_vhs', filterIntensity: 40 }))!.filterIntensity, 40);
  assert.deepEqual(clipPatchForEffect(e, clip({ filter: 'anime_cel', filterIntensity: 70 })), { filter: 'none' });
  assert.equal(clipPatchForEffect(getEffect('layer:glow')!, clip()), null);
});
