/**
 * Fonts a text can use (Stage 4 part 2). Every font here is bundled by src/fonts.ts, so it works
 * offline. `weight` is the weight used normally; `boldWeight` the one used when the text style
 * has Bold on. Fonts with a single weight keep it for Bold rather than a faked bold.
 */
export type TextFontCategory = 'clean' | 'display' | 'gaming' | 'hand';

export interface TextFontDef {
  id: string;
  label: string;
  /** CSS font-family name, as registered by Fontsource. */
  family: string;
  fallback: string;
  category: TextFontCategory;
  weight: number;
  boldWeight?: number;
}

export const TEXT_FONTS: readonly TextFontDef[] = [
  { id: 'outfit', label: 'Outfit', family: 'Outfit', fallback: 'sans-serif', category: 'clean', weight: 700, boldWeight: 800 },
  { id: 'jakarta', label: 'Jakarta', family: 'Plus Jakarta Sans', fallback: 'sans-serif', category: 'clean', weight: 600, boldWeight: 800 },
  { id: 'mono', label: 'Mono', family: 'JetBrains Mono', fallback: 'monospace', category: 'clean', weight: 700, boldWeight: 800 },
  { id: 'bebas', label: 'Bebas Neue', family: 'Bebas Neue', fallback: 'sans-serif', category: 'display', weight: 400 },
  { id: 'anton', label: 'Anton', family: 'Anton', fallback: 'sans-serif', category: 'display', weight: 400 },
  { id: 'righteous', label: 'Righteous', family: 'Righteous', fallback: 'sans-serif', category: 'display', weight: 400 },
  { id: 'orbitron', label: 'Orbitron', family: 'Orbitron', fallback: 'sans-serif', category: 'gaming', weight: 700, boldWeight: 900 },
  { id: 'russo', label: 'Russo One', family: 'Russo One', fallback: 'sans-serif', category: 'gaming', weight: 400 },
  { id: 'blackops', label: 'Black Ops', family: 'Black Ops One', fallback: 'sans-serif', category: 'gaming', weight: 400 },
  { id: 'pixel', label: 'Pixel', family: 'Press Start 2P', fallback: 'monospace', category: 'gaming', weight: 400 },
  { id: 'bangers', label: 'Bangers', family: 'Bangers', fallback: 'sans-serif', category: 'hand', weight: 400 },
  { id: 'marker', label: 'Marker', family: 'Permanent Marker', fallback: 'sans-serif', category: 'hand', weight: 400 },
  { id: 'pacifico', label: 'Pacifico', family: 'Pacifico', fallback: 'cursive', category: 'hand', weight: 400 },
];

export function getTextFont(id: string | undefined): TextFontDef | undefined {
  return id ? TEXT_FONTS.find((f) => f.id === id) : undefined;
}

/** CSS / canvas font string for a picked font. */
export function textFontCss(font: TextFontDef, sizePx: number, bold: boolean): string {
  const weight = bold ? (font.boldWeight ?? font.weight) : font.weight;
  return `${weight} ${sizePx}px "${font.family}", ${font.fallback}`;
}
