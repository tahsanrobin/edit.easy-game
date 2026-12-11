import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TEXT_LOOP_OPTIONS,
  TEXT_MOTION_DEFAULT_DURATION,
  TEXT_MOTION_OPTIONS,
  evaluateTextAnimation,
  loopMotionAt,
  motionAt,
} from './textAnimation.ts';
import type { TextOverlay } from '../types/editor.ts';

const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps;

test('new In/Out motions end exactly in place', () => {
  for (const type of ['spin', 'stamp', 'swing', 'flicker'] as const) {
    const p = motionAt(type, 1);
    assert.ok(near(p.alpha, 1) && near(p.scale, 1) && near(p.rotationDeg, 0) && p.dx === 0 && p.dy === 0, type);
    assert.ok(TEXT_MOTION_DEFAULT_DURATION[type] > 0);
  }
});

test('new motions start from their own look', () => {
  assert.equal(motionAt('spin', 0).rotationDeg, -360);
  assert.equal(motionAt('stamp', 0).scale, 2.4);
  assert.equal(motionAt('swing', 0).rotationDeg, 30);
  assert.equal(motionAt('flicker', 0).alpha, 0);
  assert.ok(motionAt('stamp', 0.75).scale < 1, 'stamp undershoots before settling');
});

test('loops: none and glow_pulse do not move the text', () => {
  for (const loop of ['none', 'glow_pulse'] as const) {
    assert.deepEqual(loopMotionAt(loop, 1.23), { alpha: 1, scale: 1, rotationDeg: 0, dx: 0, dy: 0 });
  }
});

test('loops move within their limits and repeat exactly', () => {
  assert.ok(near(loopMotionAt('float', 0.5).dy, 6));
  for (let i = 0; i < 200; i++) {
    const e = i * 0.037;
    const p = loopMotionAt('pulse', e).scale;
    assert.ok(p >= 0.94 - 1e-9 && p <= 1.06 + 1e-9);
    assert.ok(Math.abs(loopMotionAt('wiggle', e).rotationDeg) <= 6 + 1e-9);
    const s = loopMotionAt('shake', e);
    assert.ok(Math.abs(s.dx) <= 4 && Math.abs(s.dy) <= 4);
    assert.ok([0.25, 0.6, 1].includes(loopMotionAt('flicker', e).alpha));
    assert.deepEqual(loopMotionAt('flicker', e), loopMotionAt('flicker', e), 'same moment, same value');
  }
});

test('a loop combines with an entrance', () => {
  const overlay: TextOverlay = {
    id: 't',
    text: 'GG',
    startTime: 1,
    duration: 4,
    stylePreset: 'subtitle',
    color: '#fff',
    fontSize: 40,
    positionY: 'bottom',
    animationIn: { type: 'stamp' },
    loopAnimation: 'wiggle',
  };
  const s = evaluateTextAnimation(overlay, 1 + 2.25 / 1.4 / 4 + 1);
  assert.ok(Math.abs(s.rotationDeg) > 0, 'wiggle rotates after the entrance');
  assert.equal(evaluateTextAnimation(overlay, 1).scale > 2, true, 'stamp starts big');
});

test('picker lists have unique ids and include every new type', () => {
  const inIds = TEXT_MOTION_OPTIONS.map((o) => o.id);
  const loopIds = TEXT_LOOP_OPTIONS.map((o) => o.id);
  assert.equal(new Set(inIds).size, inIds.length);
  assert.equal(new Set(loopIds).size, loopIds.length);
  for (const id of ['spin', 'stamp', 'swing', 'flicker', 'typewriter', 'bounce'] as const) assert.ok(inIds.includes(id));
  for (const id of ['float', 'pulse', 'shake', 'wiggle', 'flicker', 'glow_pulse'] as const) assert.ok(loopIds.includes(id));
});
