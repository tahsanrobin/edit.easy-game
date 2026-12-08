import {
  DEFAULT_COLOR_CURVES,
  DEFAULT_COLOR_GRADE,
  DEFAULT_COLOR_WHEELS,
  DEFAULT_HSL_BANDS,
} from '../data/presets';
import {
  analyzePixelBufferScopes,
  applyAdvancedColorGradePixelBuffer,
  buildComposedCurveTextureBytes,
  evaluateCurveLut,
  getDecodedLutBytes,
  hasActiveAdvancedGrade,
  parseCubeLut,
  wheelOffsetToRgbShift,
} from './colorGradingEngine';
import {
  addUserPresetToList,
  cloneColorGrade,
  loadUserPresets,
  saveUserPresets,
} from './presetStorage';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

function assertApprox(actual: number, expected: number, tol: number, msg: string): void {
  if (Math.abs(actual - expected) > tol) {
    throw new Error(`Assertion failed: ${msg} (expected ${expected}±${tol}, got ${actual})`);
  }
}

function runTest(name: string, fn: () => void): void {
  fn();
  console.log(`PASS ${name}`);
}

// ---------- Test 1: RGB Curves Evaluation & Composition ----------
runTest('evaluateCurveLut handles identity, S-curve contrast, and matte fade', () => {
  const identity = evaluateCurveLut([
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ]);
  assert(identity.length === 256, 'LUT length must be 256');
  assert(identity[0] === 0 && identity[128] === 128 && identity[255] === 255, 'Identity must map 1:1');

  const sCurve = evaluateCurveLut([
    { x: 0, y: 0 },
    { x: 0.25, y: 0.16 },
    { x: 0.75, y: 0.85 },
    { x: 1, y: 1 },
  ]);
  assert(sCurve[64] < 60, `S-curve must darken shadows (got ${sCurve[64]})`);
  assert(sCurve[192] > 200, `S-curve must brighten highlights (got ${sCurve[192]})`);

  const matte = evaluateCurveLut([
    { x: 0, y: 0.12 },
    { x: 1, y: 0.94 },
  ]);
  assertApprox(matte[0], Math.round(0.12 * 255), 2, 'Matte fade must lift black point');
  assertApprox(matte[255], Math.round(0.94 * 255), 2, 'Matte fade must lower white point');

  const composed = buildComposedCurveTextureBytes({
    rgb: [
      { x: 0, y: 0 },
      { x: 0.5, y: 0.65 },
      { x: 1, y: 1 },
    ],
    r: [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ],
    g: [
      { x: 0, y: 0 },
      { x: 1, y: 0.8 },
    ],
    b: [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ],
  });
  assert(composed.length === 256 * 4, 'Composed texture must be 256x4 RGBA');
  assert(composed[255 * 4 + 0] === 255, 'Red stays 255');
  assertApprox(composed[255 * 4 + 1], Math.round(0.8 * 255), 2, 'Green top pulled down to 80%');
});

// ---------- Test 2: 3-Way Color Wheels Selectivity ----------
runTest('3-way Color Wheels selectively shift Shadows, Midtones, and Highlights', () => {
  const shiftRight = wheelOffsetToRgbShift({ x: 1, y: 0, luma: 0 });
  assert(shiftRight[0] > 0.2 && shiftRight[2] < -0.1, '0° wheel offset must push warm red over cyan/blue');

  const rgba = new Uint8ClampedArray([
    24, 24, 24, 255, // Shadow pixel
    235, 235, 235, 255, // Highlight pixel
  ]);

  applyAdvancedColorGradePixelBuffer(rgba, {
    ...DEFAULT_COLOR_GRADE,
    colorWheels: {
      shadows: { x: 0.85, y: 0, luma: 0 },
      midtones: { x: 0, y: 0, luma: 0 },
      highlights: { x: 0, y: 0, luma: 0 },
    },
  });

  assert(rgba[0] > rgba[2] + 30, 'Shadows wheel should warm the shadow pixel strongly');
  assertApprox(rgba[4], 235, 4, 'Shadows wheel should leave highlight pixel essentially untouched');
});

// ---------- Test 3: Selective 6-Band HSL & Master Luminance ----------
runTest('Selective HSL bands adjust targeted hue while sparing neutral gray and other hues', () => {
  const rgba = new Uint8ClampedArray([
    220, 30, 30, 255, // Pure red
    30, 210, 40, 255, // Pure green
    120, 120, 120, 255, // Neutral gray
  ]);

  applyAdvancedColorGradePixelBuffer(rgba, {
    ...DEFAULT_COLOR_GRADE,
    hsl: {
      luminance: 0,
      bands: {
        ...DEFAULT_HSL_BANDS,
        reds: { hue: 55, saturation: 0, luminance: 0 },
      },
    },
  });

  // Red pixel shifted +55° -> green channel rises markedly into yellow/orange
  assert(rgba[1] > 160, `Red pixel should shift toward yellow/orange (G=${rgba[1]})`);
  // Green pixel (120°) is 120° away from Reds (0°), outside ±60° falloff
  assertApprox(rgba[4], 30, 3, 'Green pixel red channel unaffected');
  assertApprox(rgba[5], 210, 3, 'Green pixel green channel unaffected');
  // Neutral gray has saturation 0 -> unaffected by hue band
  assert(
    rgba[8] === 120 && rgba[9] === 120 && rgba[10] === 120,
    'Neutral gray unaffected by chromatic band'
  );
});

// ---------- Test 4: .cube LUT Parser, Validation & Compact Resampling ----------
runTest('parseCubeLut parses 3D/1D .cube LUTs, resamples >17^3, and rejects invalid LUTs', () => {
  // Valid 2x2x2 3D LUT inverting Red & Blue channels cleanly
  const swapRB = [
    'TITLE "Swap RB Test"',
    'DOMAIN_MIN 0.0 0.0 0.0',
    'DOMAIN_MAX 1.0 1.0 1.0',
    'LUT_3D_SIZE 2',
    '0 0 0',
    '0 0 1',
    '0 1 0',
    '0 1 1',
    '1 0 0',
    '1 0 1',
    '1 1 0',
    '1 1 1',
  ].join('\n');

  const res = parseCubeLut(swapRB, 'swap.cube');
  assert(res.ok, 'Valid 2x2x2 .cube must parse');
  if (!res.ok) return;
  assert(res.lut.name === 'Swap RB Test', 'TITLE should be extracted');
  assert(res.lut.size === 2, 'Size 2 stays size 2');

  const testPx = new Uint8ClampedArray([255, 40, 0, 255]);
  applyAdvancedColorGradePixelBuffer(testPx, {
    ...DEFAULT_COLOR_GRADE,
    lut: res.lut,
  });
  assert(testPx[0] <= 2 && testPx[2] >= 253, `LUT must swap R=255,B=0 -> R=${testPx[0]}, B=${testPx[2]}`);

  // Intensity blending at 50%
  const blendPx = new Uint8ClampedArray([255, 0, 0, 255]);
  applyAdvancedColorGradePixelBuffer(blendPx, {
    ...DEFAULT_COLOR_GRADE,
    lut: { ...res.lut, intensity: 50 },
  });
  assertApprox(blendPx[0], 128, 3, '50% LUT blend R');
  assertApprox(blendPx[2], 128, 3, '50% LUT blend B');

  // Oversized 18x18x18 LUT resamples down to compact 17x17x17
  const N = 18;
  const bigLines = [`LUT_3D_SIZE ${N}`];
  for (let b = 0; b < N; b++) {
    for (let g = 0; g < N; g++) {
      for (let r = 0; r < N; r++) {
        bigLines.push(`${(r / (N - 1)).toFixed(4)} ${(g / (N - 1)).toFixed(4)} ${(b / (N - 1)).toFixed(4)}`);
      }
    }
  }
  const bigRes = parseCubeLut(bigLines.join('\n'), 'big.cube');
  assert(bigRes.ok, '18^3 LUT should parse');
  if (bigRes.ok) {
    assert(bigRes.lut.originalSize === 18, 'Original size tracked');
    assert(bigRes.lut.size === 17, 'Resampled size capped at 17 for mobile quota safety');
    assert(getDecodedLutBytes(bigRes.lut).length === 17 * 17 * 17 * 3, 'Decoded LUT byte count exact');
  }

  // Valid 1D LUT
  const oneD = ['LUT_1D_SIZE 3', '0 0 0', '0.5 0.6 0.4', '1 1 1'].join('\n');
  assert(parseCubeLut(oneD, 'curve1d.cube').ok, 'Valid 1D .cube must parse');

  // Invalid cases
  assert(!parseCubeLut('0 0 0\n1 1 1', 'noheader.cube').ok, 'Missing size header must fail');
  assert(!parseCubeLut('LUT_3D_SIZE 2\n0 0 0\n1 1 1', 'short.cube').ok, 'Row count mismatch must fail');
  assert(!parseCubeLut('LUT_3D_SIZE 100\n0 0 0', 'huge.cube').ok, 'Unsupported size must fail');
  assert(!parseCubeLut('LUT_3D_SIZE 2\nbad row data', 'badrow.cube').ok, 'Malformed triplet must fail');
  assert(
    !parseCubeLut('LUT_3D_SIZE 2\nDOMAIN_MIN 1 1 1\nDOMAIN_MAX 0 0 0\n0 0 0', 'baddom.cube').ok,
    'Invalid domain must fail'
  );
});

// ---------- Test 5: Active Guard & Live Scopes Analysis ----------
runTest('hasActiveAdvancedGrade and analyzePixelBufferScopes work accurately', () => {
  assert(!hasActiveAdvancedGrade(DEFAULT_COLOR_GRADE), 'Default grade must bypass advanced pass');
  assert(
    !hasActiveAdvancedGrade({
      ...DEFAULT_COLOR_GRADE,
      curves: DEFAULT_COLOR_CURVES,
      colorWheels: DEFAULT_COLOR_WHEELS,
      hsl: { luminance: 0, bands: DEFAULT_HSL_BANDS },
      lut: null,
    }),
    'Identity Stage E settings must bypass advanced pass'
  );
  assert(
    hasActiveAdvancedGrade({
      ...DEFAULT_COLOR_GRADE,
      hsl: {
        luminance: 10,
        bands: DEFAULT_HSL_BANDS,
      },
    }),
    'Non-zero master luminance triggers advanced pass'
  );

  const scopes = analyzePixelBufferScopes(
    new Uint8ClampedArray([
      0, 0, 0, 255, // Shadow clipped
      255, 255, 255, 255, // Highlight clipped
      200, 50, 50, 255, // Strong red chroma
      50, 50, 200, 255, // Strong blue chroma
    ])
  );
  assert(scopes.pixelCount === 4, 'Pixel count matches');
  assertApprox(scopes.shadowClipPct, 25, 0.1, 'Shadow clip pct is 25%');
  assertApprox(scopes.highlightClipPct, 25, 0.1, 'Highlight clip pct is 25%');
  assert(scopes.red[200] === 1 && scopes.blue[200] === 1, 'Histogram bins accurate');
  let nonZeroVecCells = 0;
  for (let i = 0; i < scopes.vectorscopeGrid.length; i++) {
    if (scopes.vectorscopeGrid[i] > 0) nonZeroVecCells++;
  }
  assert(nonZeroVecCells >= 3, 'Vectorscope plots neutral center + red + blue chroma');
});

// ---------- Test 6: Backward-Compatible Custom Preset Persistence ----------
runTest('presetStorage preserves legacy presets and round-trips Stage E curves/wheels/HSL/LUT', () => {
  const memStore = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return memStore.size;
    },
    clear: () => memStore.clear(),
    key: (i: number) => Array.from(memStore.keys())[i] ?? null,
    getItem: (k: string) => memStore.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memStore.set(k, v);
    },
    removeItem: (k: string) => {
      memStore.delete(k);
    },
  };

  // Seed a legacy Stage C preset without curves/wheels/hsl/lut
  saveUserPresets([
    {
      id: 'legacy_1',
      name: 'Legacy Neon',
      createdAt: 1000,
      updatedAt: 1000,
      filter: 'shibuya_cyber',
      filterIntensity: 90,
      colorGrade: { ...DEFAULT_COLOR_GRADE, contrast: 25 },
      includeAnimeFx: false,
    },
  ]);

  const loadedLegacy = loadUserPresets();
  assert(loadedLegacy.length === 1 && loadedLegacy[0].name === 'Legacy Neon', 'Legacy preset loads cleanly');
  assert(loadedLegacy[0].colorGrade.contrast === 25, 'Legacy contrast preserved');

  const lutRes = parseCubeLut(
    ['LUT_3D_SIZE 2', '0 0 0', '0 0 1', '0 1 0', '0 1 1', '1 0 0', '1 0 1', '1 1 0', '1 1 1'].join('\n'),
    'test.cube'
  );
  assert(lutRes.ok, 'Test LUT valid');
  if (!lutRes.ok) return;

  const { nextList } = addUserPresetToList(loadedLegacy, {
    name: 'Pro Teal & Orange',
    filter: 'midnight_noir',
    filterIntensity: 75,
    includeAnimeFx: false,
    colorGrade: {
      ...DEFAULT_COLOR_GRADE,
      curves: {
        ...DEFAULT_COLOR_CURVES,
        rgb: [
          { x: 0, y: 0.05 },
          { x: 0.5, y: 0.54 },
          { x: 1, y: 0.98 },
        ],
      },
      colorWheels: {
        ...DEFAULT_COLOR_WHEELS,
        shadows: { x: -0.4, y: -0.2, luma: -0.05 },
      },
      hsl: {
        luminance: 6,
        bands: {
          ...DEFAULT_HSL_BANDS,
          blues: { hue: -10, saturation: 25, luminance: -5 },
        },
      },
      lut: lutRes.lut,
    },
  });

  assert(nextList.length === 2, 'New Stage E preset prepended');
  const reloaded = loadUserPresets();
  assert(reloaded.length === 2, 'Both legacy and Stage E presets persist');
  const pro = reloaded[0];
  assert(pro.colorGrade.curves?.rgb.length === 3, 'Curves persisted');
  assertApprox(pro.colorGrade.colorWheels?.shadows.x ?? 0, -0.4, 0.001, 'Shadows wheel persisted');
  assert(pro.colorGrade.hsl?.bands.blues.saturation === 25, 'HSL band persisted');
  assert(pro.colorGrade.lut?.size === 2, 'LUT persisted');

  // Deep clone isolation check
  const cloned = cloneColorGrade(pro.colorGrade);
  cloned.curves!.rgb[0].y = 0.99;
  assert(pro.colorGrade.curves!.rgb[0].y === 0.05, 'cloneColorGrade must deep-clone curve points');
});

console.log('ALL_COLOR_GRADING_ENGINE_TESTS_PASSED');
