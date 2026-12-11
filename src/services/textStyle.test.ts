import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hexToRgba,
  patchTextStyle,
  presetBackground,
  resolveTextStyle,
} from './textStyle.ts';
import { drawTextOverlay } from './videoCompositor.ts';
import { createRecordingContext } from './textOverlayRecorder.testutil.ts';
import type { TextOverlay } from '../types/editor.ts';

test('no style means no changes for the compositor', () => {
  assert.equal(resolveTextStyle(undefined, 'subtitle'), null);
});

test('values are clamped and bad colours fall back to defaults', () => {
  const s = resolveTextStyle(
    { outlineWidth: 99, shadow: -5, glow: 40, glowColor: 'red', letterSpacing: -50, lineHeight: 500, rotation: 270 },
    'neon'
  )!;
  assert.equal(s.outlineWidth, 12);
  assert.equal(s.shadow, 0);
  assert.equal(s.glow, 40);
  assert.equal(s.glowColor, '#a855f7');
  assert.equal(s.letterSpacing, -5);
  assert.equal(s.lineHeight, 200);
  assert.equal(s.rotation, 180);
  assert.equal(s.background, null, 'no background fields keeps the preset box');
});

test('background override starts from the preset box', () => {
  assert.deepEqual(resolveTextStyle({ backgroundOpacity: 0 }, 'subtitle')!.background, { color: '#08070d', opacity: 0 });
  assert.deepEqual(resolveTextStyle({ backgroundColor: '#ff0000' }, 'killfeed')!.background, {
    color: '#ff0000',
    opacity: presetBackground('killfeed').opacity,
  });
  assert.equal(presetBackground('manga').opacity, 0);
});

test('patchTextStyle drops cleared fields and returns undefined when empty', () => {
  const a = patchTextStyle(undefined, { glow: 30 });
  assert.deepEqual(a, { glow: 30 });
  const b = patchTextStyle(a, { glow: undefined });
  assert.equal(b, undefined);
  assert.deepEqual(patchTextStyle({ bold: true }, { rotation: 15 }), { bold: true, rotation: 15 });
});

const baseText = (patch: Partial<TextOverlay>): TextOverlay => ({
  id: 't1',
  text: 'GG clutch',
  startTime: 0,
  duration: 3,
  stylePreset: 'subtitle',
  color: '#ffffff',
  fontSize: 40,
  positionY: 'bottom',
  ...patch,
});

const draw = (overlay: TextOverlay) => {
  const { ctx, log } = createRecordingContext();
  drawTextOverlay(ctx, overlay, 1.5, 720, 1280);
  return log;
};

test('style options change the drawing; no style draws the preset', () => {
  const plain = draw(baseText({}));
  assert.ok(plain.some((l) => l.startsWith('roundRect(')), 'subtitle preset box');
  assert.ok(!plain.some((l) => l.startsWith('strokeText(')));

  const styled = draw(
    baseText({ style: { outlineWidth: 4, outlineColor: '#ff0000', shadow: 50, glow: 40, rotation: 15, bold: true, backgroundOpacity: 0 } })
  );
  assert.ok(styled.includes('strokeStyle="#ff0000"'), 'outline colour');
  assert.ok(styled.includes('lineWidth=8'), 'outline width 4 ref px at 720 wide -> 8 px stroke');
  assert.ok(styled.some((l) => l.startsWith('rotate(0.261799')), 'rotation 15 deg');
  assert.ok(styled.includes('shadowOffsetX=6'), 'shadow 50 -> 6 px offset');
  assert.ok(styled.includes('shadowBlur=20'), 'glow 40 -> 20 px blur');
  assert.ok(styled.some((l) => l.startsWith('font="800 ')), 'bold');
  assert.ok(!styled.some((l) => l.startsWith('roundRect(')), 'background opacity 0 removes the box');

  const neonBox = draw(baseText({ stylePreset: 'neon', style: { backgroundOpacity: 50, backgroundColor: '#ff0000' } }));
  assert.ok(neonBox.includes('fillStyle="rgba(255, 0, 0, 0.5)"'), 'neon can get a box');
});

test('manga outline replaces its own stroke instead of adding a second one', () => {
  const log = draw(baseText({ stylePreset: 'manga', style: { outlineWidth: 5, outlineColor: '#38bdf8' } }));
  assert.equal(log.filter((l) => l.startsWith('strokeText(')).length, 1);
  assert.ok(log.includes('strokeStyle="#38bdf8"'));
});

test('hexToRgba', () => {
  assert.equal(hexToRgba('#08070d', 0.72), 'rgba(8, 7, 13, 0.72)');
  assert.equal(hexToRgba('nope', 2), 'rgba(0, 0, 0, 1)');
});
