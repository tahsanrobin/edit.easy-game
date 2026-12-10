import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTimecode } from './videoCompositor.ts';

test('timecode shows the real length, not one tenth less (regression: 11.7 s showed 00:11.6)', () => {
  assert.equal(formatTimecode(11.7), '00:11.7');
  assert.equal(formatTimecode(4 + 4 / 1.25 + 4.5), '00:11.7');
  assert.equal(formatTimecode(14.7), '00:14.7');
  assert.equal(formatTimecode(0.3), '00:00.3');
});

test('timecode still rounds down inside a tenth and handles minutes', () => {
  assert.equal(formatTimecode(11.66), '00:11.6');
  assert.equal(formatTimecode(0), '00:00.0');
  assert.equal(formatTimecode(-2), '00:00.0');
  assert.equal(formatTimecode(59.99), '00:59.9');
  assert.equal(formatTimecode(60), '01:00.0');
  assert.equal(formatTimecode(125.4), '02:05.4');
});
