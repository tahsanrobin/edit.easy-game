import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzePixelBufferScopes, WAVEFORM_LEVELS } from './colorGradingEngine.ts';

/** 8 x 4 picture: left half dark red (120, 0, 0), right half light grey (230, 230, 230). */
function picture(): Uint8ClampedArray {
  const w = 8;
  const h = 4;
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const left = x < w / 2;
      px[i] = left ? 120 : 230;
      px[i + 1] = left ? 0 : 230;
      px[i + 2] = left ? 0 : 230;
      px[i + 3] = 255;
    }
  }
  return px;
}

const level = (v: number) => (v * WAVEFORM_LEVELS) >> 8;
const at = (arr: Uint16Array, col: number, lvl: number) => arr[col * WAVEFORM_LEVELS + lvl];

test('waveform puts each column at its real brightness, left to right', () => {
  const s = analyzePixelBufferScopes(picture(), 8);
  assert.equal(s.waveformColumns, 8);
  assert.equal(s.waveLuma.length, 8 * WAVEFORM_LEVELS);
  const darkRedLuma = Math.round(0.2126 * 120);
  for (let col = 0; col < 8; col++) {
    const left = col < 4;
    // 4 rows land in exactly one level per column.
    assert.equal(at(s.waveLuma, col, level(left ? darkRedLuma : 230)), 4, `luma col ${col}`);
    assert.equal(at(s.waveRed, col, level(left ? 120 : 230)), 4, `red col ${col}`);
    assert.equal(at(s.waveGreen, col, level(left ? 0 : 230)), 4, `green col ${col}`);
    assert.equal(at(s.waveBlue, col, level(left ? 0 : 230)), 4, `blue col ${col}`);
  }
  const total = s.waveLuma.reduce((a, b) => a + b, 0);
  assert.equal(total, 32, 'every pixel counted once');
  assert.equal(s.waveformMax, 4);
});

test('without a width the picture is treated as square (older callers)', () => {
  const px = new Uint8ClampedArray(16 * 4).fill(255);
  const s = analyzePixelBufferScopes(px);
  assert.equal(s.waveformColumns, 4);
  assert.equal(at(s.waveLuma, 3, WAVEFORM_LEVELS - 1), 4);
});
