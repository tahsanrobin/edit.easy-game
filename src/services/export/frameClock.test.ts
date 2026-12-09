import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFrameCount,
  exportedDurationSec,
  frameDurationUs,
  frameTimeSec,
  frameTimestampUs,
} from './frameClock.ts';

test('frame count covers the whole duration, no extra frame from float noise', () => {
  assert.equal(computeFrameCount(10, 60), 600);
  assert.equal(computeFrameCount(10, 30), 300);
  assert.equal(computeFrameCount(10.000000001, 30), 300);
  assert.equal(computeFrameCount(11.7, 60), 702);
  assert.equal(computeFrameCount(11.71, 60), 703); // a partial last frame still counts
  assert.equal(computeFrameCount(0, 60), 0);
  assert.equal(computeFrameCount(Number.NaN, 60), 0);
});

test('timestamps come from the frame index, so they never drift', () => {
  assert.equal(frameTimestampUs(0, 60), 0);
  assert.equal(frameTimestampUs(1, 60), 16667);
  assert.equal(frameTimestampUs(60, 60), 1_000_000);
  // one hour at 60 fps: still exactly 3600 s, no accumulated rounding
  assert.equal(frameTimestampUs(216_000, 60), 3_600_000_000);
  assert.equal(frameTimeSec(90, 30), 3);
});

test('frame durations tile exactly with no gaps or overlaps', () => {
  for (const fps of [30, 60]) {
    let sum = 0;
    for (let i = 0; i < fps * 5; i++) {
      const d = frameDurationUs(i, fps);
      assert.ok(d === Math.floor(1e6 / fps) || d === Math.ceil(1e6 / fps), `fps ${fps} frame ${i}: ${d}`);
      assert.equal(frameTimestampUs(i, fps) + d, frameTimestampUs(i + 1, fps));
      sum += d;
    }
    assert.equal(sum, 5_000_000);
  }
  assert.equal(exportedDurationSec(600, 60), 10);
});
