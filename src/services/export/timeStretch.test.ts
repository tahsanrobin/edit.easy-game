import test from 'node:test';
import assert from 'node:assert/strict';
import { timeStretchPlanar } from './timeStretch.ts';

const SR = 48000;

function tone(freq: number, seconds: number, amp = 0.5): Float32Array {
  const n = Math.round(seconds * SR);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return x;
}

/** Fraction of energy not explained by a best-fit sine at `freq` (0 = pure tone). */
function residual(x: Float32Array, freq: number, from: number, to: number): number {
  let ss = 0, sc = 0, cc = 0, xs = 0, xc = 0, xx = 0;
  for (let i = from; i < to; i++) {
    const s = Math.sin((2 * Math.PI * freq * i) / SR);
    const c = Math.cos((2 * Math.PI * freq * i) / SR);
    ss += s * s; sc += s * c; cc += c * c; xs += x[i] * s; xc += x[i] * c; xx += x[i] * x[i];
  }
  const det = ss * cc - sc * sc;
  const a = (xs * cc - xc * sc) / det;
  const b = (xc * ss - xs * sc) / det;
  let err = 0;
  for (let i = from; i < to; i++) {
    const fit = a * Math.sin((2 * Math.PI * freq * i) / SR) + b * Math.cos((2 * Math.PI * freq * i) / SR);
    err += (x[i] - fit) ** 2;
  }
  return Math.sqrt(err / xx);
}

/** Dominant frequency by zero crossings over a stretch of samples. */
function zeroCrossingFreq(x: Float32Array, from: number, to: number): number {
  let crossings = 0;
  for (let i = from + 1; i < to; i++) if (x[i - 1] < 0 && x[i] >= 0) crossings++;
  return (crossings * SR) / (to - from);
}

for (const speed of [2, 0.5, 1.5, 0.75]) {
  test(`speed ${speed}: exact length, same pitch, clean, steady level`, () => {
    const outSec = 2;
    const input = tone(440, outSec * speed + 0.2);
    const [out] = timeStretchPlanar([input], speed, outSec * SR, SR);
    assert.equal(out.length, outSec * SR);
    const f = zeroCrossingFreq(out, 4800, out.length - 4800);
    assert.ok(Math.abs(f - 440) < 3, `pitch ${f.toFixed(1)} Hz`);
    const r = residual(out, 440, 4800, out.length - 4800);
    assert.ok(r < 0.05, `residual ${(r * 100).toFixed(2)}%`);
    // level stays within 1 dB of the input's
    let peak = 0;
    for (let i = 4800; i < out.length - 4800; i++) peak = Math.max(peak, Math.abs(out[i]));
    assert.ok(peak > 0.5 * 0.89 && peak < 0.5 * 1.12, `peak ${peak.toFixed(3)}`);
  });
}

test('speed 1 copies samples exactly from the start offset', () => {
  const input = tone(300, 1);
  const [out] = timeStretchPlanar([input], 1, 1000, SR, 500);
  for (let i = 0; i < 1000; i++) assert.equal(out[i], input[500 + i]);
});

test('stereo channels keep their own content', () => {
  const left = tone(440, 2.2);
  const right = tone(440, 2.2, 0.2);
  const [l, r] = timeStretchPlanar([left, right], 2, SR / 2, SR);
  let pl = 0, pr = 0;
  for (let i = 2400; i < l.length - 2400; i++) { pl = Math.max(pl, Math.abs(l[i])); pr = Math.max(pr, Math.abs(r[i])); }
  assert.ok(Math.abs(pl / pr - 2.5) < 0.2, `ratio ${(pl / pr).toFixed(2)}`);
});
