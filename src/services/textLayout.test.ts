import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawTextOverlay, getTextOverlayLayout } from './videoCompositor.ts';
import { createRecordingContext } from './textOverlayRecorder.testutil.ts';
import type { TextOverlay, TextStylePreset } from '../types/editor.ts';

const make = (preset: TextStylePreset, patch: Partial<TextOverlay> = {}): TextOverlay => ({
  id: 't',
  text: 'Final form unlocked beyond the limit',
  startTime: 0,
  duration: 4,
  stylePreset: preset,
  color: '#ffffff',
  fontSize: 40,
  positionY: 'bottom',
  ...patch,
});

for (const preset of ['subtitle', 'neon', 'manga', 'killfeed'] as const) {
  for (const extra of [{}, { textAlign: 'left', xPercent: 20, yPercent: 30 }, { style: { lineHeight: 160, rotation: 20 } }] as const) {
    test(`layout matches drawing: ${preset} ${JSON.stringify(extra)}`, () => {
      const overlay = make(preset, extra as Partial<TextOverlay>);
      const { ctx, log } = createRecordingContext();
      drawTextOverlay(ctx, overlay, 2, 720, 1280);
      const layout = getTextOverlayLayout(createRecordingContext().ctx, overlay, 2, 720, 1280)!;

      const translate = log.find((l) => l.startsWith('translate('))!;
      const [tx, ty] = translate.slice(10, -1).split(',').map(Number);
      assert.ok(Math.abs(tx - layout.x) < 0.01 && Math.abs(ty - layout.y) < 0.01, 'same anchor');

      const ys = log
        .filter((l) => l.startsWith('fillText('))
        .map((l) => Number(l.slice(0, -1).split(',').at(-1)));
      assert.ok(ys.length > 0);
      for (const ly of ys) assert.ok(ly > layout.top && ly < layout.bottom, `line y ${ly} inside box`);

      const rotate = log.find((l) => l.startsWith('rotate('));
      const expectedDeg = (extra as { style?: { rotation?: number } }).style?.rotation ?? 0;
      assert.equal(layout.rotationDeg, expectedDeg);
      if (expectedDeg) assert.ok(rotate, 'drawing rotates too');
      assert.ok(layout.right - layout.left > 0);
    });
  }
}

test('base position is what dragging changes', () => {
  const l = getTextOverlayLayout(createRecordingContext().ctx, make('subtitle', { positionY: 'top' }), 2, 720, 1280)!;
  assert.equal(l.baseXPercent, 50);
  assert.equal(l.baseYPercent, 16);
  assert.equal(l.attached, false);
});
