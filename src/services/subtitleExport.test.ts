import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSrt, buildVtt, formatSubtitleTimestamp, subtitleFileName, textOverlaysToCues } from './subtitleExport.ts';
import { parseSubtitles } from './subtitleParser.ts';
import type { TextOverlay } from '../types/editor.ts';

const t = (patch: Partial<TextOverlay>): TextOverlay => ({
  id: Math.random().toString(36).slice(2),
  text: 'x',
  startTime: 0,
  duration: 1,
  stylePreset: 'subtitle',
  color: '#fff',
  fontSize: 34,
  positionY: 'bottom',
  ...patch,
});

test('timestamps', () => {
  assert.equal(formatSubtitleTimestamp(0), '00:00:00,000');
  assert.equal(formatSubtitleTimestamp(11.7), '00:00:11,700');
  assert.equal(formatSubtitleTimestamp(3725.0005), '01:02:05,001');
  assert.equal(formatSubtitleTimestamp(59.9996), '00:01:00,000');
  assert.equal(formatSubtitleTimestamp(1.5, '.'), '00:00:01.500');
  assert.equal(formatSubtitleTimestamp(-3), '00:00:00,000');
});

test('cues are sorted, cleaned, filtered by track and cut at the end', () => {
  const cues = textOverlaysToCues(
    [
      t({ text: 'second', startTime: 2, duration: 1 }),
      t({ text: '  first \n\n line two ', startTime: 0.5, duration: 1 }),
      t({ text: '   ', startTime: 1 }),
      t({ text: 'title', track: 'T2', startTime: 0, duration: 5 }),
      t({ text: 'late', startTime: 9.5, duration: 2 }),
    ],
    { track: 'T1', timelineEnd: 10 }
  );
  assert.deepEqual(
    cues.map((c) => [c.text, c.startTime, c.endTime]),
    [
      ['first\nline two', 0.5, 1.5],
      ['second', 2, 3],
      ['late', 9.5, 10],
    ]
  );
  assert.equal(textOverlaysToCues([t({ text: 'a', track: 'T2' }), t({ text: 'b' })]).length, 2, 'all tracks');
});

test('SRT and VTT import back exactly', () => {
  const cues = textOverlaysToCues([
    t({ text: 'GG clutch', startTime: 0.5, duration: 2.25 }),
    t({ text: 'Final form\nunlocked', startTime: 3, duration: 1.5 }),
  ]);
  const srt = buildSrt(cues);
  assert.ok(srt.startsWith('1\r\n00:00:00,500 --> 00:00:02,750\r\nGG clutch\r\n'));
  assert.deepEqual(parseSubtitles(srt), cues);
  const vtt = buildVtt(cues);
  assert.ok(vtt.startsWith('WEBVTT\n\n00:00:00.500 --> 00:00:02.750\n'));
  assert.deepEqual(parseSubtitles(vtt), cues);
});

test('file names', () => {
  assert.equal(subtitleFileName('Arena Clutch Sync!', 'srt'), 'Arena_Clutch_Sync_captions.srt');
  assert.equal(subtitleFileName('???', 'vtt'), 'edit_easygame_captions.vtt');
});
