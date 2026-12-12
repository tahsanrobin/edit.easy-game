/**
 * Finishing touches for a clip's picture (Stage 5): real sharpening and film grain.
 *
 * Both run on the GPU through ordinary canvas drawing (no per-pixel JavaScript), so they stay
 * fast on phones, and both are drawn by the shared compositor, so the preview and exports match.
 * Grain is random-looking but repeatable: the same frame always gets the same grain.
 */

/** Grain changes 24 times a second, like film. */
export const GRAIN_FPS = 24;
/** Distinct grain patterns cycled through (each is shifted per frame as well). */
export const GRAIN_TILE_COUNT = 6;
export const GRAIN_TILE_SIZE = 128;

/** Small, fast, repeatable random numbers (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Grain frame number for a clip time. */
export function grainFrameIndex(time: number): number {
  return Math.max(0, Math.floor((Number.isFinite(time) ? time : 0) * GRAIN_FPS));
}

/** Which pattern and shift a grain frame uses. */
export function grainFramePlacement(frame: number): { tile: number; offsetX: number; offsetY: number } {
  const rnd = seededRandom(frame * 7919 + 17);
  return {
    tile: frame % GRAIN_TILE_COUNT,
    offsetX: Math.floor(rnd() * GRAIN_TILE_SIZE),
    offsetY: Math.floor(rnd() * GRAIN_TILE_SIZE),
  };
}

/**
 * Grey noise around middle grey (128), RGBA. Middle grey leaves the picture unchanged in
 * "overlay" blending, so only the noise shows. Roughly bell-shaped (sum of three randoms).
 */
export function buildGrainTileBytes(tile: number, size = GRAIN_TILE_SIZE): Uint8ClampedArray<ArrayBuffer> {
  const rnd = seededRandom(0x9e3779b1 ^ (tile * 2654435761));
  const out = new Uint8ClampedArray(new ArrayBuffer(size * size * 4));
  for (let i = 0; i < size * size; i++) {
    const n = (rnd() + rnd() + rnd()) / 3 - 0.5; // -0.5 .. 0.5, centred
    const v = Math.round(128 + n * 2 * 110);
    out[i * 4] = v;
    out[i * 4 + 1] = v;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Size of one grain speck in pixels: the same look at every export resolution. */
export function grainSpeckPx(height: number): number {
  return Math.max(1, height / 720) * 1.35;
}

/** Blur radius (px) the sharpening compares against: fine detail, scaled to the resolution. */
export function sharpenRadiusPx(height: number): number {
  return Math.max(0.7, (height / 720) * 1.1);
}

/**
 * How many high-pass layers a Sharpness value (0 - 100) lays on: 0 = none, 100 = 3.5.
 * Each layer adds roughly half a step of unsharp-mask strength, so 100 is about 1.75.
 */
export function sharpenLayers(sharpness: number): number {
  const a = Math.max(0, Math.min(100, Number.isFinite(sharpness) ? sharpness : 0)) / 100;
  return a * 3.5;
}

/** Grain opacity for a Film grain value (0 - 100). */
export function grainAlpha(grain: number): number {
  const a = Math.max(0, Math.min(100, Number.isFinite(grain) ? grain : 0)) / 100;
  return a * 0.7;
}

export function needsColorFinish(grade: { sharpness?: number; grain?: number } | undefined | null): boolean {
  return !!grade && ((grade.sharpness ?? 0) > 0.5 || (grade.grain ?? 0) > 0.5);
}

// --- Drawing (browser / WebView only) -----------------------------------------------------

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type AnyCtx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function makeCanvas(w: number, h: number): AnyCanvas | null {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  return null;
}

const reusable = new Map<string, AnyCanvas>();
function reusableCanvas(key: string, w: number, h: number): { canvas: AnyCanvas; ctx: AnyCtx } | null {
  let c = reusable.get(key) ?? null;
  if (!c) {
    c = makeCanvas(w, h);
    if (!c) return null;
    reusable.set(key, c);
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const ctx = c.getContext('2d') as AnyCtx | null;
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
  ctx.clearRect(0, 0, w, h);
  return { canvas: c, ctx };
}

/**
 * Real sharpening (high-pass / unsharp mask), all GPU drawing:
 *   1. copy the picture with its edge pixels stretched outward, so the blur has no dark rim;
 *   2. high-pass = half the picture + half its blurred negative (middle grey where flat);
 *   3. lay the high-pass over the picture in "overlay" mode, with extra contrast for strength.
 */
export function applySharpenToCanvas(canvas: AnyCanvas, sharpness: number): void {
  if (sharpenLayers(sharpness) <= 0.001) return;
  const w = canvas.width;
  const h = canvas.height;
  if (w < 4 || h < 4) return;
  const r = sharpenRadiusPx(h);
  const pad = Math.ceil(r * 3) + 2;

  const padded = reusableCanvas('sharpen_pad', w + pad * 2, h + pad * 2);
  const hp = reusableCanvas('sharpen_hp', w, h);
  const ctx = canvas.getContext('2d') as AnyCtx | null;
  if (!padded || !hp || !ctx || !('filter' in hp.ctx)) return;

  // 1. Edge-extended copy.
  const p = padded.ctx;
  p.drawImage(canvas, pad, pad);
  p.drawImage(canvas, 0, 0, w, 1, pad, 0, w, pad); // top
  p.drawImage(canvas, 0, h - 1, w, 1, pad, pad + h, w, pad); // bottom
  p.drawImage(padded.canvas, pad, 0, 1, h + pad * 2, 0, 0, pad, h + pad * 2); // left
  p.drawImage(padded.canvas, pad + w - 1, 0, 1, h + pad * 2, pad + w, 0, pad, h + pad * 2); // right

  // 2. High-pass.
  const q = hp.ctx;
  q.drawImage(canvas, 0, 0);
  q.globalAlpha = 0.5;
  q.filter = `blur(${r.toFixed(2)}px) invert(1)`;
  q.drawImage(padded.canvas, -pad, -pad);
  q.filter = 'none';
  q.globalAlpha = 1;
  // Keep the picture's own transparency (cropped or masked areas stay empty).
  q.globalCompositeOperation = 'destination-in';
  q.drawImage(canvas, 0, 0);
  q.globalCompositeOperation = 'source-over';

  // 3. Lay the high-pass over the picture in "overlay" mode: each full layer adds about half a
  //    step of edge contrast; the last one is partly see-through for in-between strengths.
  //    (A flat area's high-pass is 127 or 128, which overlay leaves exactly unchanged, so
  //    sharpening never shifts the picture's brightness.)
  const layers = sharpenLayers(sharpness);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'overlay';
  for (let done = 0; done < layers - 0.001; done += 1) {
    ctx.globalAlpha = Math.min(1, layers - done);
    ctx.drawImage(hp.canvas, 0, 0);
  }
  ctx.restore();
}
const grainTiles: Array<AnyCanvas | null> = [];
function grainTile(index: number): AnyCanvas | null {
  if (grainTiles[index] !== undefined) return grainTiles[index];
  const c = makeCanvas(GRAIN_TILE_SIZE, GRAIN_TILE_SIZE);
  const ctx = c?.getContext('2d') as AnyCtx | null;
  if (!c || !ctx || typeof ImageData === 'undefined') {
    grainTiles[index] = null;
    return null;
  }
  ctx.putImageData(new ImageData(buildGrainTileBytes(index), GRAIN_TILE_SIZE, GRAIN_TILE_SIZE), 0, 0);
  grainTiles[index] = c;
  return c;
}

/** Film grain for a clip time, laid over the picture in "overlay" mode (keeps transparency). */
export function applyFilmGrainToCanvas(canvas: AnyCanvas, grain: number, time: number): void {
  const alpha = grainAlpha(grain);
  if (alpha <= 0.001) return;
  const w = canvas.width;
  const h = canvas.height;
  const { tile, offsetX, offsetY } = grainFramePlacement(grainFrameIndex(time));
  const tileCanvas = grainTile(tile);
  const layer = reusableCanvas('grain_layer', w, h);
  const ctx = canvas.getContext('2d') as AnyCtx | null;
  if (!tileCanvas || !layer || !ctx) return;

  const g = layer.ctx;
  const pattern = g.createPattern(tileCanvas as CanvasImageSource, 'repeat');
  if (!pattern) return;
  const speck = grainSpeckPx(h);
  g.save();
  g.imageSmoothingEnabled = true;
  g.scale(speck, speck);
  g.translate(-offsetX, -offsetY);
  g.fillStyle = pattern;
  g.fillRect(offsetX, offsetY, w / speck + 1, h / speck + 1);
  g.restore();
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(canvas, 0, 0);
  g.globalCompositeOperation = 'source-over';

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = alpha;
  ctx.drawImage(layer.canvas, 0, 0);
  ctx.restore();
}
