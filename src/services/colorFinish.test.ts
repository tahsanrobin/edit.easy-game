import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GRAIN_TILE_COUNT,
  GRAIN_TILE_SIZE,
  buildGrainTileBytes,
  grainAlpha,
  grainFrameIndex,
  grainFramePlacement,
  needsColorFinish,
  seededRandom,
  sharpenLayers,
  sharpenRadiusPx,
  grainSpeckPx,
} from './colorFinish.ts';

test('grain is repeatable: the same frame always gets the same grain', () => {
  assert.deepEqual(buildGrainTileBytes(2), buildGrainTileBytes(2));
  assert.notDeepEqual(buildGrainTileBytes(1), buildGrainTileBytes(2));
  assert.deepEqual(grainFramePlacement(37), grainFramePlacement(37));
  const a = seededRandom(5);
  const b = seededRandom(5);
  for (let i = 0; i < 20; i++) assert.equal(a(), b());
});

test('grain noise is centred on middle grey (no brightness shift) and opaque', () => {
  const px = buildGrainTileBytes(0);
  assert.equal(px.length, GRAIN_TILE_SIZE * GRAIN_TILE_SIZE * 4);
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) {
    assert.equal(px[i], px[i + 1]);
    assert.equal(px[i], px[i + 2]);
    assert.equal(px[i + 3], 255);
    sum += px[i];
  }
  const mean = sum / (px.length / 4);
  assert.ok(Math.abs(mean - 128) < 2, `mean ${mean}`);
});

test('grain changes 24 times a second and cycles patterns and shifts', () => {
  assert.equal(grainFrameIndex(0), 0);
  assert.equal(grainFrameIndex(1 / 24 - 0.0001), 0);
  assert.equal(grainFrameIndex(1), 24);
  assert.equal(grainFrameIndex(-3), 0);
  const tiles = new Set<number>();
  const shifts = new Set<string>();
  for (let f = 0; f < 48; f++) {
    const p = grainFramePlacement(f);
    tiles.add(p.tile);
    shifts.add(`${p.offsetX},${p.offsetY}`);
    assert.ok(p.offsetX >= 0 && p.offsetX < GRAIN_TILE_SIZE && p.offsetY >= 0 && p.offsetY < GRAIN_TILE_SIZE);
  }
  assert.equal(tiles.size, GRAIN_TILE_COUNT);
  assert.ok(shifts.size > 40);
});

test('strength curves and when the finish runs', () => {
  assert.equal(sharpenLayers(0), 0);
  assert.ok(sharpenLayers(1) < 0.05, 'no jump at the bottom of the slider');
  assert.equal(sharpenLayers(100), 3.5);
  assert.equal(sharpenLayers(250), 3.5);
  assert.equal(grainAlpha(0), 0);
  assert.ok(grainAlpha(100) <= 0.7);
  assert.ok(sharpenRadiusPx(2160) > sharpenRadiusPx(720));
  assert.equal(sharpenRadiusPx(100), 0.7);
  assert.ok(Math.abs(grainSpeckPx(1440) / grainSpeckPx(720) - 2) < 1e-9, 'same look at any resolution');
  assert.equal(needsColorFinish(undefined), false);
  assert.equal(needsColorFinish({ sharpness: 0 }), false, 'older projects without grain');
  assert.equal(needsColorFinish({ sharpness: 0, grain: 20 }), true);
  assert.equal(needsColorFinish({ sharpness: 40 }), true);
});
