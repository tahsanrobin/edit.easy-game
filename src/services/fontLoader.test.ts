import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textFontsToLoad } from './fontLoader.ts';
import { textOverlayFontCss } from './videoCompositor.ts';
import { TEXT_FONTS, getTextFont, textFontCss } from '../data/textFonts.ts';
import type { TextOverlay } from '../types/editor.ts';

const t = (patch: Partial<TextOverlay>): TextOverlay => ({
  id: 'x',
  text: 'gg',
  startTime: 0,
  duration: 2,
  stylePreset: 'subtitle',
  color: '#fff',
  fontSize: 40,
  positionY: 'bottom',
  ...patch,
});

test('preset fonts are unchanged without a style', () => {
  assert.equal(textOverlayFontCss(t({}), 40), '600 40px "Plus Jakarta Sans", sans-serif');
  assert.equal(textOverlayFontCss(t({ stylePreset: 'manga' }), 40), '800 40px "Outfit", sans-serif');
  assert.equal(textOverlayFontCss(t({ stylePreset: 'neon' }), 40), '700 40px "Outfit", sans-serif');
  assert.equal(textOverlayFontCss(t({ stylePreset: 'killfeed' }), 40), '700 32px "JetBrains Mono", monospace');
});

test('a picked font replaces the preset font; bold uses a real weight only', () => {
  assert.equal(textOverlayFontCss(t({ style: { font: 'bebas' } }), 40), '400 40px "Bebas Neue", sans-serif');
  assert.equal(textOverlayFontCss(t({ style: { font: 'bebas', bold: true } }), 40), '400 40px "Bebas Neue", sans-serif');
  assert.equal(textOverlayFontCss(t({ style: { font: 'orbitron', bold: true } }), 40), '900 40px "Orbitron", sans-serif');
  assert.equal(
    textOverlayFontCss(t({ stylePreset: 'killfeed', style: { font: 'pixel' } }), 40),
    '400 32px "Press Start 2P", monospace'
  );
  assert.equal(textOverlayFontCss(t({ style: { font: 'no-such-font' } }), 40), '600 40px "Plus Jakarta Sans", sans-serif');
});

test('fonts to load are grouped by font with their characters', () => {
  const list = textFontsToLoad([
    t({ text: 'ab' }),
    t({ text: 'bc' }),
    t({ text: 'hi', stylePreset: 'manga' }),
    t({ text: '   ' }),
  ]);
  assert.equal(list.length, 2);
  assert.deepEqual(list.find((f) => f.font.includes('Jakarta'))!.text.split('').sort(), ['a', 'b', 'c']);
  assert.equal(list.find((f) => f.font.includes('Outfit'))!.text, 'HI');
});

test('font list ids are unique and every font is bundled', async () => {
  const ids = TEXT_FONTS.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  const { readFileSync } = await import('node:fs');
  const bundled = readFileSync(new URL('../fonts.ts', import.meta.url), 'utf8');
  for (const f of TEXT_FONTS) {
    const pkg = f.family.toLowerCase().replace(/ /g, '-');
    const weights = new Set([f.weight, f.boldWeight ?? f.weight]);
    for (const w of weights) {
      assert.ok(bundled.includes(`@fontsource/${pkg}/${w}.css`), `${f.family} ${w} is imported in fonts.ts`);
    }
  }
  assert.equal(textFontCss(getTextFont('pacifico')!, 20, false), '400 20px "Pacifico", cursive');
});
