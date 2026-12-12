import type {
  ColorCurvesSettings,
  ColorGradingSettings,
  ColorLutData,
  ColorWheelValue,
  ColorWheelsSettings,
  CurvePoint,
  HslBandSettings,
  HslColorBandId,
} from '../types/editor';
import {
  DEFAULT_COLOR_CURVES,
  DEFAULT_COLOR_WHEELS,
  DEFAULT_HSL_BANDS,
} from '../data/presets';

export const HSL_BAND_ORDER: HslColorBandId[] = [
  'reds',
  'yellows',
  'greens',
  'cyans',
  'blues',
  'magentas',
];

export const HSL_BAND_META: Record<
  HslColorBandId,
  { label: string; centerDeg: number; swatch: string }
> = {
  reds: { label: 'Reds', centerDeg: 0, swatch: '#ef4444' },
  yellows: { label: 'Yellows', centerDeg: 60, swatch: '#eab308' },
  greens: { label: 'Greens', centerDeg: 120, swatch: '#22c55e' },
  cyans: { label: 'Cyans', centerDeg: 180, swatch: '#06b6d4' },
  blues: { label: 'Blues', centerDeg: 240, swatch: '#3b82f6' },
  magentas: { label: 'Magentas', centerDeg: 300, swatch: '#d946ef' },
};

const COMPACT_LUT_MAX_SIZE = 17;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function isIdentityCurve(points?: CurvePoint[]): boolean {
  if (!points || points.length === 0) return true;
  if (points.length === 2) {
    return (
      Math.abs(points[0].x) < 0.005 &&
      Math.abs(points[0].y) < 0.005 &&
      Math.abs(points[1].x - 1) < 0.005 &&
      Math.abs(points[1].y - 1) < 0.005
    );
  }
  return points.every((p) => Math.abs(p.x - p.y) < 0.005);
}

export function hasActiveAdvancedGrade(grade?: ColorGradingSettings): boolean {
  if (!grade) return false;

  if (grade.curves) {
    if (
      !isIdentityCurve(grade.curves.rgb) ||
      !isIdentityCurve(grade.curves.r) ||
      !isIdentityCurve(grade.curves.g) ||
      !isIdentityCurve(grade.curves.b)
    ) {
      return true;
    }
  }

  if (grade.colorWheels) {
    const { shadows, midtones, highlights } = grade.colorWheels;
    const wheels = [shadows, midtones, highlights];
    for (const w of wheels) {
      if (w && (Math.abs(w.x) > 0.01 || Math.abs(w.y) > 0.01 || Math.abs(w.luma) > 0.01)) {
        return true;
      }
    }
  }

  if (grade.hsl) {
    if (Math.abs(grade.hsl.luminance ?? 0) > 0.5) return true;
    for (const band of HSL_BAND_ORDER) {
      const adj = grade.hsl.bands?.[band];
      if (
        adj &&
        (Math.abs(adj.hue) > 0.5 ||
          Math.abs(adj.saturation) > 0.5 ||
          Math.abs(adj.luminance) > 0.5)
      ) {
        return true;
      }
    }
  }

  if (grade.lut && grade.lut.tableBase64 && grade.lut.intensity > 0) {
    return true;
  }

  return false;
}

/**
 * Evaluates a set of control points using Fritsch-Carlson monotone cubic Hermite
 * interpolation into a 256-entry lookup table (0..255).
 */
export function evaluateCurveLut(points?: CurvePoint[]): Uint8Array {
  const lut = new Uint8Array(256);
  const raw =
    points && points.length >= 2
      ? [...points]
      : [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
        ];

  const sorted = raw
    .map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) }))
    .sort((a, b) => a.x - b.x);

  // Deduplicate nearly-identical x positions cleanly
  const pts: CurvePoint[] = [];
  for (const p of sorted) {
    if (pts.length > 0 && Math.abs(p.x - pts[pts.length - 1].x) < 0.002) {
      pts[pts.length - 1] = p;
    } else {
      pts.push(p);
    }
  }
  if (pts.length === 1) {
    for (let i = 0; i < 256; i++) lut[i] = clamp255(pts[0].y * 255);
    return lut;
  }

  const n = pts.length;
  const dx = new Float64Array(n - 1);
  const dy = new Float64Array(n - 1);
  const slopes = new Float64Array(n - 1);

  for (let i = 0; i < n - 1; i++) {
    dx[i] = Math.max(0.0001, pts[i + 1].x - pts[i].x);
    dy[i] = pts[i + 1].y - pts[i].y;
    slopes[i] = dy[i] / dx[i];
  }

  const tangents = new Float64Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / slopes[i - 1] + w2 / slopes[i]);
    }
  }

  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slopes[i]) < 1e-6) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / slopes[i];
      const b = tangents[i + 1] / slopes[i];
      const mag = a * a + b * b;
      if (mag > 9) {
        const tau = 3 / Math.sqrt(mag);
        tangents[i] = tau * a * slopes[i];
        tangents[i + 1] = tau * b * slopes[i];
      }
    }
  }

  let seg = 0;
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    if (x <= pts[0].x) {
      lut[i] = clamp255(pts[0].y * 255);
      continue;
    }
    if (x >= pts[n - 1].x) {
      lut[i] = clamp255(pts[n - 1].y * 255);
      continue;
    }
    while (seg < n - 2 && x > pts[seg + 1].x) {
      seg++;
    }
    const h = dx[seg];
    const t = (x - pts[seg].x) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const y =
      h00 * pts[seg].y +
      h10 * h * tangents[seg] +
      h01 * pts[seg + 1].y +
      h11 * h * tangents[seg + 1];
    lut[i] = clamp255(clamp01(y) * 255);
  }

  return lut;
}

export function buildComposedCurveTextureBytes(curves?: ColorCurvesSettings): Uint8Array {
  const out = new Uint8Array(256 * 4);
  const src = curves ?? DEFAULT_COLOR_CURVES;
  const master = evaluateCurveLut(src.rgb);
  const rLut = evaluateCurveLut(src.r);
  const gLut = evaluateCurveLut(src.g);
  const bLut = evaluateCurveLut(src.b);

  for (let i = 0; i < 256; i++) {
    const m = master[i];
    out[i * 4 + 0] = rLut[m];
    out[i * 4 + 1] = gLut[m];
    out[i * 4 + 2] = bLut[m];
    out[i * 4 + 3] = 255;
  }
  return out;
}

export function hslToRgb01(hDeg: number, s: number, l: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const sat = clamp01(s);
  const lum = clamp01(l);
  if (sat === 0) return [lum, lum, lum];

  const q = lum < 0.5 ? lum * (1 + sat) : lum + sat - lum * sat;
  const p = 2 * lum - q;
  const hue2rgb = (tIn: number) => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [hue2rgb(h + 1 / 3), hue2rgb(h), hue2rgb(h - 1 / 3)];
}

export function rgb01ToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  return [h * 60, s, l];
}

/**
 * Shared polar-to-RGB tint conversion used identically by both the interactive
 * ColorWheel UI canvas and the preview/export color pipeline.
 */
export function wheelCoordsToHueDeg(x: number, y: number): number {
  const rad = Math.atan2(y, x);
  return ((rad * 180) / Math.PI + 360) % 360;
}

export function wheelOffsetToRgbShift(
  wheel: ColorWheelValue,
  strength = 0.28
): [number, number, number] {
  const mag = Math.min(1, Math.hypot(wheel.x, wheel.y));
  const lumaShift = (wheel.luma ?? 0) * 0.35;
  if (mag < 0.005) {
    return [lumaShift, lumaShift, lumaShift];
  }
  const hueDeg = wheelCoordsToHueDeg(wheel.x, wheel.y);
  const [tr, tg, tb] = hslToRgb01(hueDeg, 1, 0.5);
  // Zero-mean RGB chromatic vector centered around neutral gray (0.5)
  const dr = (tr - 0.5) * mag * strength * 2 + lumaShift;
  const dg = (tg - 0.5) * mag * strength * 2 + lumaShift;
  const db = (tb - 0.5) * mag * strength * 2 + lumaShift;
  return [dr, dg, db];
}

function encodeBytesBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function decodeBytesBase64(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

const decodedLutCache = new Map<string, Uint8Array>();

export function getDecodedLutBytes(lut: ColorLutData): Uint8Array {
  const key = `${lut.id}:${lut.size}:${lut.tableBase64.slice(0, 24)}`;
  let bytes = decodedLutCache.get(key);
  if (!bytes) {
    bytes = decodeBytesBase64(lut.tableBase64);
    if (decodedLutCache.size > 16) {
      const firstKey = decodedLutCache.keys().next().value;
      if (firstKey) decodedLutCache.delete(firstKey);
    }
    decodedLutCache.set(key, bytes);
  }
  return bytes;
}

function sample3DTableFloat(
  table: Float32Array,
  size: number,
  r: number,
  g: number,
  b: number
): [number, number, number] {
  const maxIdx = size - 1;
  const rx = clamp01(r) * maxIdx;
  const gx = clamp01(g) * maxIdx;
  const bx = clamp01(b) * maxIdx;

  const r0 = Math.floor(rx);
  const g0 = Math.floor(gx);
  const b0 = Math.floor(bx);
  const r1 = Math.min(maxIdx, r0 + 1);
  const g1 = Math.min(maxIdx, g0 + 1);
  const b1 = Math.min(maxIdx, b0 + 1);

  const fr = rx - r0;
  const fg = gx - g0;
  const fb = bx - b0;

  const at = (ri: number, gi: number, bi: number) => {
    const idx = ((bi * size + gi) * size + ri) * 3;
    return [table[idx], table[idx + 1], table[idx + 2]] as const;
  };

  const c000 = at(r0, g0, b0);
  const c100 = at(r1, g0, b0);
  const c010 = at(r0, g1, b0);
  const c110 = at(r1, g1, b0);
  const c001 = at(r0, g0, b1);
  const c101 = at(r1, g0, b1);
  const c011 = at(r0, g1, b1);
  const c111 = at(r1, g1, b1);

  const out: [number, number, number] = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = c000[ch] + (c100[ch] - c000[ch]) * fr;
    const c10 = c010[ch] + (c110[ch] - c010[ch]) * fr;
    const c01 = c001[ch] + (c101[ch] - c001[ch]) * fr;
    const c11 = c011[ch] + (c111[ch] - c011[ch]) * fr;
    const c0 = c00 + (c10 - c00) * fg;
    const c1 = c01 + (c11 - c01) * fg;
    out[ch] = clamp01(c0 + (c1 - c0) * fb);
  }
  return out;
}

export type ParseCubeLutResult =
  | { ok: true; lut: ColorLutData }
  | { ok: false; error: string };

/**
 * Parses and validates standard `.cube` 3D (and 1D) LUT files.
 * Resamples large cubes (>17^3) down to compact 17^3 Uint8 RGB triplets
 * so Android memory & localStorage quota stay safe across saves.
 */
export function parseCubeLut(rawText: string, fileName = 'Custom.cube'): ParseCubeLutResult {
  if (!rawText || typeof rawText !== 'string') {
    return { ok: false, error: 'Empty .cube file.' };
  }

  let title = fileName.replace(/\.cube$/i, '').trim() || 'Custom LUT';
  let size3d: number | null = null;
  let size1d: number | null = null;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const entries: number[] = [];

  const lines = rawText.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const stripped = lines[lineIdx].replace(/#.*$/, '').trim();
    if (!stripped) continue;

    if (stripped.toUpperCase().startsWith('TITLE')) {
      const m = stripped.match(/^TITLE\s+"?(.+?)"?\s*$/i);
      if (m && m[1]) title = m[1].trim();
      continue;
    }

    if (stripped.toUpperCase().startsWith('LUT_3D_SIZE')) {
      const val = Number(stripped.split(/\s+/)[1]);
      if (!Number.isInteger(val) || val < 2 || val > 65) {
        return {
          ok: false,
          error: `Unsupported LUT_3D_SIZE (${stripped.split(/\s+/)[1] ?? '?'}). Expected 2–65.`,
        };
      }
      size3d = val;
      continue;
    }

    if (stripped.toUpperCase().startsWith('LUT_1D_SIZE')) {
      const val = Number(stripped.split(/\s+/)[1]);
      if (!Number.isInteger(val) || val < 2 || val > 4096) {
        return {
          ok: false,
          error: `Unsupported LUT_1D_SIZE (${stripped.split(/\s+/)[1] ?? '?'}).`,
        };
      }
      size1d = val;
      continue;
    }

    if (stripped.toUpperCase().startsWith('DOMAIN_MIN')) {
      const parts = stripped.split(/\s+/).slice(1).map(Number);
      if (parts.length !== 3 || parts.some((v) => !Number.isFinite(v))) {
        return { ok: false, error: `Invalid DOMAIN_MIN on line ${lineIdx + 1}.` };
      }
      domainMin = [parts[0], parts[1], parts[2]];
      continue;
    }

    if (stripped.toUpperCase().startsWith('DOMAIN_MAX')) {
      const parts = stripped.split(/\s+/).slice(1).map(Number);
      if (parts.length !== 3 || parts.some((v) => !Number.isFinite(v))) {
        return { ok: false, error: `Invalid DOMAIN_MAX on line ${lineIdx + 1}.` };
      }
      domainMax = [parts[0], parts[1], parts[2]];
      continue;
    }

    if (/^[A-Z_]+/i.test(stripped)) {
      // Ignore optional metadata lines like LUT_3D_INPUT_RANGE
      continue;
    }

    const cols = stripped.split(/\s+/).map(Number);
    if (cols.length !== 3 || cols.some((v) => !Number.isFinite(v))) {
      return {
        ok: false,
        error: `Malformed RGB triplet on line ${lineIdx + 1}. Expected 3 numbers.`,
      };
    }
    entries.push(cols[0], cols[1], cols[2]);
  }

  for (let c = 0; c < 3; c++) {
    if (domainMax[c] <= domainMin[c]) {
      return { ok: false, error: 'Invalid LUT domain: DOMAIN_MAX must exceed DOMAIN_MIN.' };
    }
  }

  if (size3d !== null) {
    const expectedTriplets = size3d * size3d * size3d;
    const actualTriplets = entries.length / 3;
    if (actualTriplets !== expectedTriplets) {
      return {
        ok: false,
        error: `LUT data count mismatch: expected ${expectedTriplets} rows for ${size3d}×${size3d}×${size3d}, got ${actualTriplets}.`,
      };
    }

    const targetSize = Math.min(size3d, COMPACT_LUT_MAX_SIZE);
    const srcFloat = new Float32Array(entries);
    const packedBytes = new Uint8Array(targetSize * targetSize * targetSize * 3);

    if (targetSize === size3d) {
      for (let i = 0; i < packedBytes.length; i++) {
        packedBytes[i] = clamp255(clamp01(srcFloat[i]) * 255);
      }
    } else {
      const denom = Math.max(1, targetSize - 1);
      for (let b = 0; b < targetSize; b++) {
        const nb = b / denom;
        for (let g = 0; g < targetSize; g++) {
          const ng = g / denom;
          for (let r = 0; r < targetSize; r++) {
            const nr = r / denom;
            const [sr, sg, sb] = sample3DTableFloat(srcFloat, size3d, nr, ng, nb);
            const outIdx = ((b * targetSize + g) * targetSize + r) * 3;
            packedBytes[outIdx + 0] = clamp255(sr * 255);
            packedBytes[outIdx + 1] = clamp255(sg * 255);
            packedBytes[outIdx + 2] = clamp255(sb * 255);
          }
        }
      }
    }

    return {
      ok: true,
      lut: {
        id: `lut_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: title,
        size: targetSize,
        originalSize: size3d,
        intensity: 100,
        domainMin,
        domainMax,
        tableBase64: encodeBytesBase64(packedBytes),
      },
    };
  }

  if (size1d !== null) {
    const actualTriplets = entries.length / 3;
    if (actualTriplets !== size1d) {
      return {
        ok: false,
        error: `1D LUT data count mismatch: expected ${size1d} rows, got ${actualTriplets}.`,
      };
    }
    const targetSize = COMPACT_LUT_MAX_SIZE;
    const packedBytes = new Uint8Array(targetSize * targetSize * targetSize * 3);
    const sample1d = (v: number, ch: number) => {
      const pos = clamp01(v) * (size1d! - 1);
      const i0 = Math.floor(pos);
      const i1 = Math.min(size1d! - 1, i0 + 1);
      const frac = pos - i0;
      const v0 = entries[i0 * 3 + ch];
      const v1 = entries[i1 * 3 + ch];
      return clamp255(clamp01(v0 + (v1 - v0) * frac) * 255);
    };
    const denom = targetSize - 1;
    for (let b = 0; b < targetSize; b++) {
      for (let g = 0; g < targetSize; g++) {
        for (let r = 0; r < targetSize; r++) {
          const outIdx = ((b * targetSize + g) * targetSize + r) * 3;
          packedBytes[outIdx + 0] = sample1d(r / denom, 0);
          packedBytes[outIdx + 1] = sample1d(g / denom, 1);
          packedBytes[outIdx + 2] = sample1d(b / denom, 2);
        }
      }
    }
    return {
      ok: true,
      lut: {
        id: `lut_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: title,
        size: targetSize,
        originalSize: size1d,
        intensity: 100,
        domainMin,
        domainMax,
        tableBase64: encodeBytesBase64(packedBytes),
      },
    };
  }

  return {
    ok: false,
    error: 'Missing LUT_3D_SIZE or LUT_1D_SIZE header in .cube file.',
  };
}

/**
 * Software reference implementation of Stage E grading (Curves + 3-Way Wheels + HSL + 3D LUT).
 * Runs directly on RGBA Uint8ClampedArray buffers for headless testing and non-WebGL fallback.
 */
export function applyAdvancedColorGradePixelBuffer(
  rgba: Uint8ClampedArray,
  grade: ColorGradingSettings
): void {
  if (!hasActiveAdvancedGrade(grade)) return;

  const curveBytes = grade.curves ? buildComposedCurveTextureBytes(grade.curves) : null;

  const wheels: ColorWheelsSettings = grade.colorWheels ?? DEFAULT_COLOR_WHEELS;
  const shadowShift = wheelOffsetToRgbShift(wheels.shadows);
  const midShift = wheelOffsetToRgbShift(wheels.midtones);
  const highShift = wheelOffsetToRgbShift(wheels.highlights);
  const hasWheels =
    Math.abs(shadowShift[0]) > 0.001 ||
    Math.abs(shadowShift[1]) > 0.001 ||
    Math.abs(shadowShift[2]) > 0.001 ||
    Math.abs(midShift[0]) > 0.001 ||
    Math.abs(midShift[1]) > 0.001 ||
    Math.abs(midShift[2]) > 0.001 ||
    Math.abs(highShift[0]) > 0.001 ||
    Math.abs(highShift[1]) > 0.001 ||
    Math.abs(highShift[2]) > 0.001;

  const masterLumDelta = (grade.hsl?.luminance ?? 0) / 100 * 0.35;
  const bands: HslBandSettings = grade.hsl?.bands ?? DEFAULT_HSL_BANDS;
  const hasBands = HSL_BAND_ORDER.some((b) => {
    const a = bands[b];
    return a && (Math.abs(a.hue) > 0.5 || Math.abs(a.saturation) > 0.5 || Math.abs(a.luminance) > 0.5);
  });
  const hasHsl = Math.abs(masterLumDelta) > 0.001 || hasBands;

  const lutData = grade.lut && grade.lut.intensity > 0 ? grade.lut : null;
  const lutBytes = lutData ? getDecodedLutBytes(lutData) : null;
  const lutSize = lutData ? lutData.size : 0;
  const lutMix = lutData ? clamp01(lutData.intensity / 100) : 0;
  const dMin = lutData?.domainMin ?? [0, 0, 0];
  const dMax = lutData?.domainMax ?? [1, 1, 1];

  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = clamp01((x - e0) / (e1 - e0));
    return t * t * (3 - 2 * t);
  };

  for (let i = 0; i < rgba.length; i += 4) {
    let r = rgba[i];
    let g = rgba[i + 1];
    let b = rgba[i + 2];

    // 1. RGB Curves
    if (curveBytes) {
      r = curveBytes[r * 4 + 0];
      g = curveBytes[g * 4 + 1];
      b = curveBytes[b * 4 + 2];
    }

    let rf = r / 255;
    let gf = g / 255;
    let bf = b / 255;

    // 2. Color Wheels (Shadows / Midtones / Highlights)
    if (hasWheels) {
      const luma = 0.2126 * rf + 0.7152 * gf + 0.0722 * bf;
      const wShadow = 1 - smoothstep(0.0, 0.55, luma);
      const wHigh = smoothstep(0.45, 1.0, luma);
      const wMid = Math.max(0, 1 - wShadow - wHigh);
      rf = clamp01(rf + shadowShift[0] * wShadow + midShift[0] * wMid + highShift[0] * wHigh);
      gf = clamp01(gf + shadowShift[1] * wShadow + midShift[1] * wMid + highShift[1] * wHigh);
      bf = clamp01(bf + shadowShift[2] * wShadow + midShift[2] * wMid + highShift[2] * wHigh);
    }

    // 3. Selective HSL + Master Luminance
    if (hasHsl) {
      let [h, s, l] = rgb01ToHsl(rf, gf, bf);
      let dH = 0;
      let dS = 0;
      let dL = masterLumDelta;

      if (hasBands && s > 0.02) {
        const chromaWeight = smoothstep(0.02, 0.16, s);
        for (let bi = 0; bi < HSL_BAND_ORDER.length; bi++) {
          const bandId = HSL_BAND_ORDER[bi];
          const adj = bands[bandId];
          if (!adj) continue;
          const center = bi * 60;
          let diff = Math.abs(h - center);
          if (diff > 180) diff = 360 - diff;
          if (diff < 60) {
            const w = (1 - diff / 60) * chromaWeight;
            dH += adj.hue * w;
            dS += (adj.saturation / 100) * w;
            dL += (adj.luminance / 100) * 0.35 * w;
          }
        }
      }

      h = (h + dH + 360) % 360;
      s = clamp01(s * (1 + dS));
      l = clamp01(l + dL);
      [rf, gf, bf] = hslToRgb01(h, s, l);
    }

    // 4. 3D LUT trilinear lookup
    if (lutBytes && lutSize >= 2 && lutMix > 0) {
      const nr = clamp01((rf - dMin[0]) / Math.max(0.0001, dMax[0] - dMin[0])) * (lutSize - 1);
      const ng = clamp01((gf - dMin[1]) / Math.max(0.0001, dMax[1] - dMin[1])) * (lutSize - 1);
      const nb = clamp01((bf - dMin[2]) / Math.max(0.0001, dMax[2] - dMin[2])) * (lutSize - 1);

      const r0 = Math.floor(nr);
      const g0 = Math.floor(ng);
      const b0 = Math.floor(nb);
      const r1 = Math.min(lutSize - 1, r0 + 1);
      const g1 = Math.min(lutSize - 1, g0 + 1);
      const b1 = Math.min(lutSize - 1, b0 + 1);
      const fr = nr - r0;
      const fg = ng - g0;
      const fb = nb - b0;

      const sampleCh = (ch: number) => {
        const at = (ri: number, gi: number, bi: number) =>
          lutBytes[((bi * lutSize + gi) * lutSize + ri) * 3 + ch] / 255;
        const c00 = at(r0, g0, b0) + (at(r1, g0, b0) - at(r0, g0, b0)) * fr;
        const c10 = at(r0, g1, b0) + (at(r1, g1, b0) - at(r0, g1, b0)) * fr;
        const c01 = at(r0, g0, b1) + (at(r1, g0, b1) - at(r0, g0, b1)) * fr;
        const c11 = at(r0, g1, b1) + (at(r1, g1, b1) - at(r0, g1, b1)) * fr;
        const c0 = c00 + (c10 - c00) * fg;
        const c1 = c01 + (c11 - c01) * fg;
        return c0 + (c1 - c0) * fb;
      };

      const lr = sampleCh(0);
      const lg = sampleCh(1);
      const lb = sampleCh(2);
      rf = rf + (lr - rf) * lutMix;
      gf = gf + (lg - gf) * lutMix;
      bf = bf + (lb - bf) * lutMix;
    }

    rgba[i] = clamp255(rf * 255);
    rgba[i + 1] = clamp255(gf * 255);
    rgba[i + 2] = clamp255(bf * 255);
  }
}

// ---------- GPU WebGL Singleton Accelerator ----------

const VERTEX_SHADER = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D u_image;
uniform sampler2D u_curveTex;
uniform sampler2D u_lutTex;

uniform vec3 u_shadowShift;
uniform vec3 u_midShift;
uniform vec3 u_highShift;
uniform float u_masterLum;
uniform vec3 u_bandHsl[6];
uniform float u_hasCurves;
uniform float u_hasWheels;
uniform float u_hasHsl;
uniform float u_lutSize;
uniform float u_lutMix;
uniform vec3 u_lutDomainMin;
uniform vec3 u_lutDomainMax;

varying vec2 v_uv;

vec3 rgb2hsl(vec3 c) {
  float maxC = max(max(c.r, c.g), c.b);
  float minC = min(min(c.r, c.g), c.b);
  float l = (maxC + minC) * 0.5;
  if (maxC == minC) {
    return vec3(0.0, 0.0, l);
  }
  float d = maxC - minC;
  float s = l > 0.5 ? d / (2.0 - maxC - minC) : d / (maxC + minC);
  float h = 0.0;
  if (maxC == c.r) {
    h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
  } else if (maxC == c.g) {
    h = (c.b - c.r) / d + 2.0;
  } else {
    h = (c.r - c.g) / d + 4.0;
  }
  return vec3(h * 60.0, s, l);
}

float hue2rgb(float p, float q, float tIn) {
  float t = tIn;
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}

vec3 hsl2rgb(float hDeg, float s, float l) {
  float sat = clamp(s, 0.0, 1.0);
  float lum = clamp(l, 0.0, 1.0);
  if (sat <= 0.0001) return vec3(lum);
  float h = mod(mod(hDeg, 360.0) + 360.0, 360.0) / 360.0;
  float q = lum < 0.5 ? lum * (1.0 + sat) : lum + sat - lum * sat;
  float p = 2.0 * lum - q;
  return vec3(
    hue2rgb(p, q, h + 1.0 / 3.0),
    hue2rgb(p, q, h),
    hue2rgb(p, q, h - 1.0 / 3.0)
  );
}

vec3 samplePacked3DLut(vec3 col, float N) {
  vec3 norm = clamp((col - u_lutDomainMin) / max(vec3(0.0001), u_lutDomainMax - u_lutDomainMin), 0.0, 1.0);
  float maxIdx = N - 1.0;
  float bCoord = norm.b * maxIdx;
  float b0 = floor(bCoord);
  float b1 = min(maxIdx, b0 + 1.0);
  float fb = bCoord - b0;

  float sliceW = 1.0 / N;
  float uOffset = (0.5 + norm.r * maxIdx) / (N * N);
  float vCoord = (0.5 + norm.g * maxIdx) / N;

  vec3 s0 = texture2D(u_lutTex, vec2(b0 * sliceW + uOffset, vCoord)).rgb;
  vec3 s1 = texture2D(u_lutTex, vec2(b1 * sliceW + uOffset, vCoord)).rgb;
  return mix(s0, s1, fb);
}

void main() {
  vec4 tex = texture2D(u_image, v_uv);
  vec3 col = tex.rgb;

  if (u_hasCurves > 0.5) {
    col.r = texture2D(u_curveTex, vec2(col.r, 0.5)).r;
    col.g = texture2D(u_curveTex, vec2(col.g, 0.5)).g;
    col.b = texture2D(u_curveTex, vec2(col.b, 0.5)).b;
  }

  if (u_hasWheels > 0.5) {
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float wShadow = 1.0 - smoothstep(0.0, 0.55, luma);
    float wHigh = smoothstep(0.45, 1.0, luma);
    float wMid = max(0.0, 1.0 - wShadow - wHigh);
    col = clamp(col + u_shadowShift * wShadow + u_midShift * wMid + u_highShift * wHigh, 0.0, 1.0);
  }

  if (u_hasHsl > 0.5) {
    vec3 hsl = rgb2hsl(col);
    float dH = 0.0;
    float dS = 0.0;
    float dL = u_masterLum;
    float chromaW = smoothstep(0.02, 0.16, hsl.y);
    for (int i = 0; i < 6; i++) {
      float center = float(i) * 60.0;
      float diff = abs(hsl.x - center);
      if (diff > 180.0) diff = 360.0 - diff;
      if (diff < 60.0) {
        float w = (1.0 - diff / 60.0) * chromaW;
        dH += u_bandHsl[i].x * w;
        dS += u_bandHsl[i].y * w;
        dL += u_bandHsl[i].z * w;
      }
    }
    col = hsl2rgb(hsl.x + dH, clamp(hsl.y * (1.0 + dS), 0.0, 1.0), clamp(hsl.z + dL, 0.0, 1.0));
  }

  if (u_lutMix > 0.001 && u_lutSize >= 2.0) {
    vec3 lutCol = samplePacked3DLut(col, u_lutSize);
    col = mix(col, lutCol, u_lutMix);
  }

  gl_FragColor = vec4(col, tex.a);
}
`;

interface GlGraderState {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  srcTex: WebGLTexture;
  curveTex: WebGLTexture;
  lutTex: WebGLTexture;
  lastCurveSig: string;
  lastLutSig: string;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

let glState: GlGraderState | null | undefined;
let scratch2dCanvas: HTMLCanvasElement | null = null;
let scopeAnalysisCanvas: HTMLCanvasElement | null = null;
/** Picture sample the scopes read: 128 columns for the waveform, 160 rows so its traces are solid. */
const SCOPE_SAMPLE_W = 128;
const SCOPE_SAMPLE_H = 160;

export function getReusableGradingBufferCanvas(
  width: number,
  height: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!scratch2dCanvas) {
    scratch2dCanvas = document.createElement('canvas');
  }
  if (scratch2dCanvas.width !== width || scratch2dCanvas.height !== height) {
    scratch2dCanvas.width = Math.max(1, width);
    scratch2dCanvas.height = Math.max(1, height);
  }
  return scratch2dCanvas;
}

function initGlGrader(): GlGraderState | null {
  if (glState !== undefined) return glState;
  if (typeof document === 'undefined') {
    glState = null;
    return null;
  }

  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      glState = null;
      return null;
    }

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      glState = null;
      return null;
    }

    const program = gl.createProgram();
    if (!program) {
      glState = null;
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      glState = null;
      return null;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    const posLoc = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const createTex = (filter: number) => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      return tex;
    };

    const srcTex = createTex(gl.LINEAR);
    const curveTex = createTex(gl.LINEAR);
    const lutTex = createTex(gl.LINEAR);

    // Seed 1x1 fallback LUT texture
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGB,
      1,
      1,
      0,
      gl.RGB,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0])
    );

    const names = [
      'u_image',
      'u_curveTex',
      'u_lutTex',
      'u_shadowShift',
      'u_midShift',
      'u_highShift',
      'u_masterLum',
      'u_bandHsl',
      'u_hasCurves',
      'u_hasWheels',
      'u_hasHsl',
      'u_lutSize',
      'u_lutMix',
      'u_lutDomainMin',
      'u_lutDomainMax',
    ];
    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    for (const n of names) uniforms[n] = gl.getUniformLocation(program, n);

    glState = {
      canvas,
      gl,
      program,
      srcTex,
      curveTex,
      lutTex,
      lastCurveSig: '',
      lastLutSig: '',
      uniforms,
    };
    return glState;
  } catch {
    glState = null;
    return null;
  }
}

/**
 * Applies Stage E grading (Curves, Color Wheels, HSL, 3D LUT) directly to a
 * 2D canvas using a pooled GPU WebGL fragment shader, falling back cleanly to
 * the software pixel buffer on headless or WebGL-disabled runtimes.
 */
export function applyAdvancedColorGradeToCanvas(
  sourceCanvas: HTMLCanvasElement,
  grade: ColorGradingSettings
): void {
  if (!hasActiveAdvancedGrade(grade)) return;
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  if (width <= 0 || height <= 0) return;

  const ctx = sourceCanvas.getContext('2d');
  if (!ctx) return;

  const state = initGlGrader();
  if (!state) {
    const img = ctx.getImageData(0, 0, width, height);
    applyAdvancedColorGradePixelBuffer(img.data, grade);
    ctx.putImageData(img, 0, 0);
    return;
  }

  const { gl, program, uniforms } = state;
  if (state.canvas.width !== width || state.canvas.height !== height) {
    state.canvas.width = width;
    state.canvas.height = height;
  }

  gl.viewport(0, 0, width, height);
  gl.useProgram(program);

  // Source texture (flip Y so canvas top-left maps cleanly)
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, state.srcTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
  gl.uniform1i(uniforms.u_image, 0);

  // Curve LUT texture (256x1 RGBA)
  const hasCurves = Boolean(
    grade.curves &&
      (!isIdentityCurve(grade.curves.rgb) ||
        !isIdentityCurve(grade.curves.r) ||
        !isIdentityCurve(grade.curves.g) ||
        !isIdentityCurve(grade.curves.b))
  );
  gl.uniform1f(uniforms.u_hasCurves, hasCurves ? 1 : 0);
  if (hasCurves) {
    const curveSig = JSON.stringify(grade.curves);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, state.curveTex);
    if (curveSig !== state.lastCurveSig) {
      state.lastCurveSig = curveSig;
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      const bytes = buildComposedCurveTextureBytes(grade.curves);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    }
    gl.uniform1i(uniforms.u_curveTex, 1);
  }

  // 3-Way Color Wheels
  const wheels = grade.colorWheels ?? DEFAULT_COLOR_WHEELS;
  const sShift = wheelOffsetToRgbShift(wheels.shadows);
  const mShift = wheelOffsetToRgbShift(wheels.midtones);
  const hShift = wheelOffsetToRgbShift(wheels.highlights);
  const hasWheels =
    Math.abs(sShift[0]) > 0.001 ||
    Math.abs(sShift[1]) > 0.001 ||
    Math.abs(sShift[2]) > 0.001 ||
    Math.abs(mShift[0]) > 0.001 ||
    Math.abs(mShift[1]) > 0.001 ||
    Math.abs(mShift[2]) > 0.001 ||
    Math.abs(hShift[0]) > 0.001 ||
    Math.abs(hShift[1]) > 0.001 ||
    Math.abs(hShift[2]) > 0.001;
  gl.uniform1f(uniforms.u_hasWheels, hasWheels ? 1 : 0);
  gl.uniform3f(uniforms.u_shadowShift, sShift[0], sShift[1], sShift[2]);
  gl.uniform3f(uniforms.u_midShift, mShift[0], mShift[1], mShift[2]);
  gl.uniform3f(uniforms.u_highShift, hShift[0], hShift[1], hShift[2]);

  // HSL + 6 Selective Bands
  const masterLum = ((grade.hsl?.luminance ?? 0) / 100) * 0.35;
  const bands = grade.hsl?.bands ?? DEFAULT_HSL_BANDS;
  const bandArr = new Float32Array(18);
  let hasBands = false;
  for (let i = 0; i < HSL_BAND_ORDER.length; i++) {
    const a = bands[HSL_BAND_ORDER[i]];
    const h = a?.hue ?? 0;
    const s = (a?.saturation ?? 0) / 100;
    const l = ((a?.luminance ?? 0) / 100) * 0.35;
    if (Math.abs(h) > 0.5 || Math.abs(s) > 0.005 || Math.abs(l) > 0.001) hasBands = true;
    bandArr[i * 3 + 0] = h;
    bandArr[i * 3 + 1] = s;
    bandArr[i * 3 + 2] = l;
  }
  gl.uniform1f(uniforms.u_hasHsl, Math.abs(masterLum) > 0.001 || hasBands ? 1 : 0);
  gl.uniform1f(uniforms.u_masterLum, masterLum);
  gl.uniform3fv(uniforms.u_bandHsl, bandArr);

  // Packed 3D LUT texture (N*N wide by N tall)
  const lut = grade.lut && grade.lut.intensity > 0 ? grade.lut : null;
  if (lut && lut.size >= 2) {
    const lutSig = `${lut.id}:${lut.size}`;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, state.lutTex);
    if (lutSig !== state.lastLutSig) {
      state.lastLutSig = lutSig;
      const bytes = getDecodedLutBytes(lut);
      const N = lut.size;
      // Repack B slices horizontally into a (N*N) x N 2D RGB texture
      const packed2d = new Uint8Array(N * N * N * 3);
      for (let g = 0; g < N; g++) {
        for (let b = 0; b < N; b++) {
          for (let r = 0; r < N; r++) {
            const srcIdx = ((b * N + g) * N + r) * 3;
            const dstX = b * N + r;
            const dstIdx = (g * (N * N) + dstX) * 3;
            packed2d[dstIdx + 0] = bytes[srcIdx + 0];
            packed2d[dstIdx + 1] = bytes[srcIdx + 1];
            packed2d[dstIdx + 2] = bytes[srcIdx + 2];
          }
        }
      }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, N * N, N, 0, gl.RGB, gl.UNSIGNED_BYTE, packed2d);
    }
    gl.uniform1i(uniforms.u_lutTex, 2);
    gl.uniform1f(uniforms.u_lutSize, lut.size);
    gl.uniform1f(uniforms.u_lutMix, clamp01(lut.intensity / 100));
    gl.uniform3f(uniforms.u_lutDomainMin, lut.domainMin[0], lut.domainMin[1], lut.domainMin[2]);
    gl.uniform3f(uniforms.u_lutDomainMax, lut.domainMax[0], lut.domainMax[1], lut.domainMax[2]);
  } else {
    gl.uniform1f(uniforms.u_lutSize, 0);
    gl.uniform1f(uniforms.u_lutMix, 0);
  }

  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(state.canvas, 0, 0, width, height);
  ctx.restore();
}

export interface ColorScopesAnalysis {
  luma: Uint32Array;
  red: Uint32Array;
  green: Uint32Array;
  blue: Uint32Array;
  vectorscopeGrid: Uint16Array; // 64x64 density grid
  vectorscopeMax: number;
  histogramMax: number;
  pixelCount: number;
  shadowClipPct: number;
  highlightClipPct: number;
  /**
   * Waveform / RGB parade: for each picture column (left to right), how many pixels sit at each
   * brightness level. Index = column * WAVEFORM_LEVELS + level (level 0 = black).
   */
  waveformColumns: number;
  waveLuma: Uint16Array;
  waveRed: Uint16Array;
  waveGreen: Uint16Array;
  waveBlue: Uint16Array;
  /** Highest count in any waveform cell (for brightness scaling). */
  waveformMax: number;
}

/** Brightness levels per waveform column. */
export const WAVEFORM_LEVELS = 64;

export function analyzePixelBufferScopes(rgba: Uint8ClampedArray, width?: number): ColorScopesAnalysis {
  const luma = new Uint32Array(256);
  const totalPixels = Math.floor(rgba.length / 4);
  const columns = Math.max(1, Math.min(totalPixels, Math.round(width ?? Math.sqrt(totalPixels)) || 1));
  const waveLuma = new Uint16Array(columns * WAVEFORM_LEVELS);
  const waveRed = new Uint16Array(columns * WAVEFORM_LEVELS);
  const waveGreen = new Uint16Array(columns * WAVEFORM_LEVELS);
  const waveBlue = new Uint16Array(columns * WAVEFORM_LEVELS);
  const levelOf = (v: number) => (v * WAVEFORM_LEVELS) >> 8; // 0..255 -> 0..63
  const bump = (arr: Uint16Array, idx: number) => {
    if (arr[idx] < 65535) arr[idx]++;
  };
  const red = new Uint32Array(256);
  const green = new Uint32Array(256);
  const blue = new Uint32Array(256);
  const vectorscopeGrid = new Uint16Array(64 * 64);

  let shadowClip = 0;
  let highlightClip = 0;
  const pixelCount = Math.floor(rgba.length / 4);

  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];

    red[r]++;
    green[g]++;
    blue[b]++;

    const y = Math.min(255, Math.max(0, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)));
    luma[y]++;

    if (y <= 4) shadowClip++;
    if (y >= 251) highlightClip++;

    const col = ((i >> 2) % columns) * WAVEFORM_LEVELS;
    bump(waveLuma, col + levelOf(y));
    bump(waveRed, col + levelOf(r));
    bump(waveGreen, col + levelOf(g));
    bump(waveBlue, col + levelOf(b));
    // Rec.601 Cb / Cr (-0.5..0.5) mapped onto 64x64 vectorscope grid
    const rf = r / 255;
    const gf = g / 255;
    const bf = b / 255;
    const cb = -0.168736 * rf - 0.331264 * gf + 0.5 * bf;
    const cr = 0.5 * rf - 0.418688 * gf - 0.081312 * bf;
    const gx = Math.min(63, Math.max(0, Math.round((cb + 0.5) * 63)));
    const gy = Math.min(63, Math.max(0, Math.round((0.5 - cr) * 63)));
    const cell = gy * 64 + gx;
    if (vectorscopeGrid[cell] < 65535) vectorscopeGrid[cell]++;
  }

  let histogramMax = 1;
  // Skip extreme 0 & 255 spikes slightly if solid black bars skew height, still capture peaks
  for (let i = 2; i <= 253; i++) {
    if (luma[i] > histogramMax) histogramMax = luma[i];
    if (red[i] > histogramMax) histogramMax = red[i];
    if (green[i] > histogramMax) histogramMax = green[i];
    if (blue[i] > histogramMax) histogramMax = blue[i];
  }

  let vectorscopeMax = 1;
  for (let i = 0; i < vectorscopeGrid.length; i++) {
    if (vectorscopeGrid[i] > vectorscopeMax) vectorscopeMax = vectorscopeGrid[i];
  }

  let waveformMax = 1;
  for (let i = 0; i < waveLuma.length; i++) {
    const m = Math.max(waveLuma[i], waveRed[i], waveGreen[i], waveBlue[i]);
    if (m > waveformMax) waveformMax = m;
  }

  return {
    waveformColumns: columns,
    waveLuma,
    waveRed,
    waveGreen,
    waveBlue,
    waveformMax,
    luma,
    red,
    green,
    blue,
    vectorscopeGrid,
    vectorscopeMax,
    histogramMax,
    pixelCount,
    shadowClipPct: pixelCount > 0 ? (shadowClip / pixelCount) * 100 : 0,
    highlightClipPct: pixelCount > 0 ? (highlightClip / pixelCount) * 100 : 0,
  };
}

export function analyzeCanvasScopes(sourceCanvas: HTMLCanvasElement): ColorScopesAnalysis | null {
  if (typeof document === 'undefined') return null;
  if (sourceCanvas.width <= 0 || sourceCanvas.height <= 0) return null;

  if (!scopeAnalysisCanvas) {
    scopeAnalysisCanvas = document.createElement('canvas');
    scopeAnalysisCanvas.width = SCOPE_SAMPLE_W;
    scopeAnalysisCanvas.height = SCOPE_SAMPLE_H;
  }
  const ctx = scopeAnalysisCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.clearRect(0, 0, SCOPE_SAMPLE_W, SCOPE_SAMPLE_H);
  ctx.drawImage(sourceCanvas, 0, 0, SCOPE_SAMPLE_W, SCOPE_SAMPLE_H);
  const data = ctx.getImageData(0, 0, SCOPE_SAMPLE_W, SCOPE_SAMPLE_H).data;
  return analyzePixelBufferScopes(data, SCOPE_SAMPLE_W);
}
