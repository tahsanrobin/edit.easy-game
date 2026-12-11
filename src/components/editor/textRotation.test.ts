import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDegrees, snapRotation } from './TextTransformLayer.tsx';

test('angles wrap into -180..180', () => {
  assert.equal(normalizeDegrees(190), -170);
  assert.equal(normalizeDegrees(-190), 170);
  assert.equal(normalizeDegrees(540), 180);
  assert.equal(normalizeDegrees(-180), 180);
  assert.equal(normalizeDegrees(45), 45);
});

test('rotation snaps to right angles when close, else whole degrees', () => {
  assert.equal(snapRotation(3.2), 0);
  assert.equal(snapRotation(-3.9), 0);
  assert.equal(snapRotation(87), 90);
  assert.equal(snapRotation(-93), -90);
  assert.equal(snapRotation(178), 180);
  assert.equal(snapRotation(-178), 180);
  assert.equal(snapRotation(27.6), 28);
  assert.equal(snapRotation(370), 10);
  assert.equal(snapRotation(362), 0);
});
