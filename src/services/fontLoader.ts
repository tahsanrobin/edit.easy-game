/**
 * Makes sure the fonts texts use are loaded before they are drawn on a canvas. A canvas does not
 * wait for fonts: until a font has loaded it silently draws with the fallback font. The fonts
 * are bundled (src/fonts.ts), so loading is local and quick, but it still has to be asked for.
 */
import type { TextOverlay } from '../types/editor';
import { textOverlayFontCss } from './videoCompositor';

/** One entry per distinct font, with the characters it has to cover (for unicode-range subsets). */
export function textFontsToLoad(overlays: TextOverlay[]): Array<{ font: string; text: string }> {
  const byFont = new Map<string, Set<string>>();
  for (const overlay of overlays) {
    if (!overlay.text.trim()) continue;
    const font = textOverlayFontCss(overlay, 40);
    const chars = byFont.get(font) ?? new Set<string>();
    const text = overlay.stylePreset === 'manga' ? overlay.text.toUpperCase() : overlay.text;
    for (const ch of text) chars.add(ch);
    byFont.set(font, chars);
  }
  return [...byFont].map(([font, chars]) => ({ font, text: [...chars].join('') }));
}

/** Resolves when every font is loaded, or after timeoutMs (never rejects). */
export async function ensureTextFontsLoaded(overlays: TextOverlay[], timeoutMs = 3000): Promise<boolean> {
  if (typeof document === 'undefined' || !document.fonts) return false;
  const jobs = textFontsToLoad(overlays).map(({ font, text }) =>
    document.fonts.load(font, text).then(
      () => true,
      () => false
    )
  );
  if (jobs.length === 0) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const all = Promise.all(jobs).then((results) => results.every(Boolean));
  const result = await Promise.race([all, timeout]);
  if (timer) clearTimeout(timer);
  return result;
}
