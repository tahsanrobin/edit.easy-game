import test from 'node:test';
import assert from 'node:assert/strict';
import { impulseLatencyFrames } from './offlineAudioMixer.ts';

// The limiter's look-ahead delay is measured in the browser by sending an impulse through the
// master chain; this checks the part that finds where the impulse came out.
test('impulse latency is the position of the loudest sample', () => {
  const out = new Float32Array(4096);
  out[288] = 0.31; // Chromium's DynamicsCompressor look-ahead: 6 ms at 48 kHz
  out[289] = -0.12;
  out[600] = 0.05;
  assert.equal(impulseLatencyFrames(out), 288);
});

test('negative peaks count, and silence means no delay', () => {
  const out = new Float32Array(1000);
  out[40] = -0.5;
  assert.equal(impulseLatencyFrames(out), 40);
  assert.equal(impulseLatencyFrames(new Float32Array(1000)), 0);
  assert.equal(impulseLatencyFrames(new Float32Array([0, 0.00001, 0])), 0, 'below noise floor');
});
