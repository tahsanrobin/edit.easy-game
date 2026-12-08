import type { ClipMaskSettings, VideoClip } from '../types/editor';
import {
  CLIP_BLEND_MODES,
  DEFAULT_ANIME_FX,
  DEFAULT_CHROMA_KEY,
  DEFAULT_CLIP_MASK,
  POLYGON_MASK_PRESETS,
} from '../data/presets';
import {
  applyChromaKeyPixelBuffer,
  cloneChromaKey,
  cloneClipMask,
  evaluateMaskAlphaAtPoint,
  getClipBlendConfig,
  hasActiveChromaKey,
  hasActiveMask,
  normalizeClipBlendMode,
  parseHexColorRgb01,
  resolveCanvasCompositeOp,
  rgbToHexColor,
} from './compositingEngine';
import { evaluateClipMask } from './videoCompositor';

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

// ---------- Test 1: Chroma Key Green Screen, Custom Color Picker, Feather & Spill ----------
runTest('applyChromaKeyPixelBuffer removes green screen, preserves subject, and suppresses spill', () => {
  assertApprox(parseHexColorRgb01('#00ff00')[1], 1, 0.01, 'Green hex parse');
  assert(rgbToHexColor(0, 177, 64) === '#00b140', 'RGB to hex formatting');

  // 3x1 strip: [Pure chroma green, Green-spilled edge skin pixel, Clean crimson subject]
  const rgba = new Uint8ClampedArray([
    0, 177, 64, 255, // Key green (#00b140)
    110, 158, 95, 255, // Green spill fringe pixel
    210, 45, 60, 255, // Subject pixel
  ]);

  applyChromaKeyPixelBuffer(
    rgba,
    {
      enabled: true,
      keyColor: '#00b140',
      similarity: 42,
      smoothness: 20,
      edgeFeather: 0,
      spillSuppression: 90,
    },
    3,
    1
  );

  assert(rgba[3] === 0, `Green screen pixel should be transparent (got ${rgba[3]})`);
  assert(rgba[11] === 255, `Crimson subject should stay opaque (got ${rgba[11]})`);
  assert(
    rgba[5] < 158,
    `Spill suppression must pull down excess green on edge pixel (got G=${rgba[5]})`
  );
  assertApprox(rgba[8], 210, 2, 'Clean crimson red channel untouched');

  // Custom Blue Screen removal test
  const blueBuf = new Uint8ClampedArray([
    0, 71, 187, 255, // Blue screen (#0047bb)
    240, 200, 60, 255, // Yellow armor subject
  ]);
  applyChromaKeyPixelBuffer(
    blueBuf,
    {
      ...DEFAULT_CHROMA_KEY,
      enabled: true,
      keyColor: '#0047bb',
      similarity: 40,
      smoothness: 18,
    },
    2,
    1
  );
  assert(blueBuf[3] === 0, 'Custom blue screen pixel should key to transparent');
  assert(blueBuf[7] === 255, 'Yellow subject stays opaque under blue screen key');
});

// ---------- Test 2: Chroma Key Edge Feathering Across Matte Boundary ----------
runTest('applyChromaKeyPixelBuffer edgeFeather softens 3x3 matte transitions', () => {
  // 3x3 grid: left col green, middle col subject, right col subject
  const makeGrid = () =>
    new Uint8ClampedArray([
      0, 177, 64, 255,  220, 40, 50, 255,  220, 40, 50, 255,
      0, 177, 64, 255,  220, 40, 50, 255,  220, 40, 50, 255,
      0, 177, 64, 255,  220, 40, 50, 255,  220, 40, 50, 255,
    ]);

  const sharp = makeGrid();
  applyChromaKeyPixelBuffer(
    sharp,
    { ...DEFAULT_CHROMA_KEY, enabled: true, edgeFeather: 0 },
    3,
    3
  );

  const feathered = makeGrid();
  applyChromaKeyPixelBuffer(
    feathered,
    { ...DEFAULT_CHROMA_KEY, enabled: true, edgeFeather: 90 },
    3,
    3
  );

  const centerIdxAlphaSharp = sharp[4 * 4 + 3];
  const centerIdxAlphaFeathered = feathered[4 * 4 + 3];
  const farRightAlphaFeathered = feathered[5 * 4 + 3];

  assert(centerIdxAlphaSharp === 255, 'Unfeathered boundary pixel stays 255');
  assert(
    centerIdxAlphaFeathered < centerIdxAlphaSharp && centerIdxAlphaFeathered > 100,
    `Feathered boundary pixel should soften partially (got ${centerIdxAlphaFeathered})`
  );
  assert(
    farRightAlphaFeathered > centerIdxAlphaFeathered,
    'Interior subject pixel keeps higher alpha than boundary pixel'
  );
});

// ---------- Test 3: Circle, Rectangle, Polygon, Feather, Opacity & Invert Masking ----------
runTest('evaluateMaskAlphaAtPoint handles Circle, Rectangle, Polygon, Feather, Opacity, and Invert', () => {
  const circleMask: ClipMaskSettings = {
    ...DEFAULT_CLIP_MASK,
    shape: 'circle',
    centerX: 50,
    centerY: 50,
    width: 50,
    height: 50,
    feather: 0,
    opacity: 100,
    invert: false,
  };
  assertApprox(evaluateMaskAlphaAtPoint(0.5, 0.5, circleMask), 1, 0.01, 'Center of circle mask is opaque');
  assertApprox(evaluateMaskAlphaAtPoint(0.95, 0.95, circleMask), 0, 0.01, 'Outside corner of circle mask is 0');

  const invertedCircle: ClipMaskSettings = { ...circleMask, invert: true };
  assertApprox(evaluateMaskAlphaAtPoint(0.5, 0.5, invertedCircle), 0, 0.01, 'Inverted circle cuts out center');
  assertApprox(evaluateMaskAlphaAtPoint(0.95, 0.95, invertedCircle), 1, 0.01, 'Inverted circle keeps exterior');

  const rectMask: ClipMaskSettings = {
    ...DEFAULT_CLIP_MASK,
    shape: 'rectangle',
    centerX: 50,
    centerY: 50,
    width: 60,
    height: 40,
    cornerRadius: 0,
    feather: 0,
    opacity: 60,
    invert: false,
  };
  assertApprox(evaluateMaskAlphaAtPoint(0.5, 0.5, rectMask), 0.6, 0.02, 'Mask opacity scales alpha cleanly');
  assertApprox(evaluateMaskAlphaAtPoint(0.5, 0.9, rectMask), 0, 0.01, 'Outside rect vertically is 0');

  // Triangle polygon preset: top apex at (0.5, 0.06), bottom corners at (0.94, 0.9) & (0.06, 0.9)
  const polyMask: ClipMaskSettings = {
    ...DEFAULT_CLIP_MASK,
    shape: 'polygon',
    centerX: 50,
    centerY: 50,
    width: 100,
    height: 100,
    rotation: 0,
    feather: 0,
    opacity: 100,
    invert: false,
    polygonPoints: POLYGON_MASK_PRESETS[0].points.map((p) => ({ ...p })),
  };
  assertApprox(evaluateMaskAlphaAtPoint(0.5, 0.6, polyMask), 1, 0.02, 'Inside triangle polygon is opaque');
  assertApprox(evaluateMaskAlphaAtPoint(0.1, 0.1, polyMask), 0, 0.02, 'Top-left outside triangle is transparent');

  // Feathered edge produces soft intermediate coverage
  const softCircle: ClipMaskSettings = { ...circleMask, feather: 80 };
  const edgeCov = evaluateMaskAlphaAtPoint(0.75, 0.5, softCircle);
  assert(edgeCov > 0.1 && edgeCov < 0.9, `Feathered edge must produce smooth falloff (got ${edgeCov})`);
});

// ---------- Test 4: Keyframe-Based Mask Animation Interpolation ----------
runTest('evaluateClipMask interpolates mask position, size, rotation, feather, and opacity over keyframes', () => {
  const clip: VideoClip = {
    id: 'clip_mask_kf',
    name: 'Masked Clip',
    sourceType: 'procedural',
    proceduralSceneId: 'cyber_clutch',
    thumbnailUrl: '',
    originalDuration: 4,
    trimStart: 0,
    trimEnd: 4,
    speed: 1,
    filter: 'none',
    filterIntensity: 100,
    transitionIn: 'none',
    transitionDuration: 0.3,
    volume: 100,
    animeFx: { ...DEFAULT_ANIME_FX },
    mask: {
      ...DEFAULT_CLIP_MASK,
      shape: 'circle',
      centerX: 20,
      centerY: 50,
      width: 20,
      height: 20,
      rotation: 0,
      feather: 20,
      opacity: 50,
    },
    keyframes: [
      {
        id: 'kf_0',
        time: 0,
        positionX: 0,
        positionY: 0,
        scale: 100,
        rotation: 0,
        opacity: 100,
        easing: 'linear',
        maskCenterX: 20,
        maskCenterY: 50,
        maskWidth: 20,
        maskHeight: 20,
        maskRotation: 0,
        maskFeather: 20,
        maskOpacity: 50,
      },
      {
        id: 'kf_1',
        time: 2,
        positionX: 0,
        positionY: 0,
        scale: 100,
        rotation: 0,
        opacity: 100,
        easing: 'linear',
        maskCenterX: 80,
        maskCenterY: 50,
        maskWidth: 80,
        maskHeight: 80,
        maskRotation: 90,
        maskFeather: 0,
        maskOpacity: 100,
      },
    ],
  };

  const mid = evaluateClipMask(clip, 1);
  assert(mid !== null, 'Evaluated mask should be present');
  assertApprox(mid!.centerX, 50, 0.5, 'Midpoint maskCenterX');
  assertApprox(mid!.width, 50, 0.5, 'Midpoint maskWidth');
  assertApprox(mid!.rotation, 45, 0.5, 'Midpoint maskRotation');
  assertApprox(mid!.feather, 10, 0.5, 'Midpoint maskFeather');
  assertApprox(mid!.opacity, 75, 0.5, 'Midpoint maskOpacity');
});

// ---------- Test 5: Blend Modes (All 7 Modes + Intensity + Legacy Alias) ----------
runTest('Blend modes resolve all 7 Canvas GlobalCompositeOperations and clamp blendIntensity', () => {
  assert(CLIP_BLEND_MODES.length === 7, 'Must expose all 7 Phase 1 blend modes');
  assert(resolveCanvasCompositeOp('normal') === 'source-over', 'Normal maps to source-over');
  assert(resolveCanvasCompositeOp('screen') === 'screen', 'Screen maps cleanly');
  assert(resolveCanvasCompositeOp('multiply') === 'multiply', 'Multiply maps cleanly');
  assert(resolveCanvasCompositeOp('overlay') === 'overlay', 'Overlay maps cleanly');
  assert(resolveCanvasCompositeOp('add') === 'lighter', 'Add maps to Canvas lighter');
  assert(resolveCanvasCompositeOp('lighter') === 'lighter', 'Legacy lighter alias preserved');
  assert(resolveCanvasCompositeOp('darken') === 'darken', 'Darken maps cleanly');
  assert(resolveCanvasCompositeOp('lighten') === 'lighten', 'Lighten maps cleanly');
  assert(normalizeClipBlendMode('lighter') === 'add', 'Legacy lighter normalizes to add in UI');

  const cfg = getClipBlendConfig({ blendMode: 'overlay', blendIntensity: 65 });
  assert(cfg.compositeOp === 'overlay', 'Composite op resolved');
  assertApprox(cfg.intensityNorm, 0.65, 0.001, 'Intensity normalized to 0..1');

  const clamped = getClipBlendConfig({ blendMode: 'add', blendIntensity: 180 });
  assertApprox(clamped.intensityNorm, 1, 0.001, 'Intensity clamps max at 1');
});

// ---------- Test 6: Deep Clone & Guard Integrity ----------
runTest('cloneChromaKey and cloneClipMask isolate nested state across split and duplicate', () => {
  assert(!hasActiveChromaKey(DEFAULT_CHROMA_KEY), 'Disabled chroma key is inactive');
  assert(hasActiveChromaKey({ ...DEFAULT_CHROMA_KEY, enabled: true }), 'Enabled chroma key is active');
  assert(!hasActiveMask(DEFAULT_CLIP_MASK), 'None mask is inactive');
  assert(hasActiveMask({ ...DEFAULT_CLIP_MASK, shape: 'polygon' }), 'Polygon mask is active');

  const original: ClipMaskSettings = {
    ...DEFAULT_CLIP_MASK,
    shape: 'polygon',
    polygonPoints: [
      { x: 0.2, y: 0.2 },
      { x: 0.8, y: 0.2 },
      { x: 0.5, y: 0.8 },
    ],
  };
  const copy = cloneClipMask(original)!;
  copy.polygonPoints![0].x = 0.99;
  assertApprox(original.polygonPoints![0].x, 0.2, 0.001, 'Polygon points deep-cloned without shared ref');

  const ckCopy = cloneChromaKey({ ...DEFAULT_CHROMA_KEY, enabled: true })!;
  assert(ckCopy.enabled === true && ckCopy.keyColor === '#00b140', 'ChromaKey clone preserves values');
});
