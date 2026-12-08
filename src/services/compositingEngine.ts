import type {
  ChromaKeySettings,
  ClipBlendMode,
  ClipMaskSettings,
  MaskPoint,
  VideoClip,
} from '../types/editor';
import { CLIP_BLEND_MODES, DEFAULT_CHROMA_KEY, DEFAULT_CLIP_MASK } from '../data/presets';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (Math.abs(edge1 - edge0) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function parseHexColorRgb01(hex?: string): [number, number, number] {
  if (!hex || typeof hex !== 'string') return [0, 0.694, 0.251];
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    const r = parseInt(clean[0] + clean[0], 16) / 255;
    const g = parseInt(clean[1] + clean[1], 16) / 255;
    const b = parseInt(clean[2] + clean[2], 16) / 255;
    return [r, g, b];
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return [r, g, b];
  }
  return [0, 0.694, 0.251];
}

export function rgbToHexColor(r: number, g: number, b: number): string {
  const hexByte = (v: number) => clamp255(v).toString(16).padStart(2, '0');
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
}

// ---------- Blend Modes Helper ----------

export function resolveCanvasCompositeOp(mode?: ClipBlendMode): GlobalCompositeOperation {
  if (!mode || mode === 'normal') return 'source-over';
  if (mode === 'lighter' || mode === 'add') return 'lighter';
  const match = CLIP_BLEND_MODES.find((b) => b.id === mode);
  return match ? match.compositeOp : 'source-over';
}

export function normalizeClipBlendMode(mode?: ClipBlendMode): ClipBlendMode {
  if (mode === 'lighter') return 'add';
  return mode ?? 'normal';
}

export function getClipBlendConfig(clip: Pick<VideoClip, 'blendMode' | 'blendIntensity'>): {
  blendMode: ClipBlendMode;
  compositeOp: GlobalCompositeOperation;
  intensityNorm: number;
} {
  const blendMode = clip.blendMode ?? 'normal';
  const compositeOp = resolveCanvasCompositeOp(blendMode);
  const rawIntensity = clip.blendIntensity ?? 100;
  const intensityNorm = clamp01(rawIntensity / 100);
  return { blendMode, compositeOp, intensityNorm };
}

// ---------- Active Feature Guards ----------

export function hasActiveChromaKey(chromaKey?: ChromaKeySettings | null): boolean {
  return Boolean(chromaKey && chromaKey.enabled);
}

export function hasActiveMask(mask?: ClipMaskSettings | null): boolean {
  return Boolean(mask && mask.shape !== 'none');
}

export function cloneChromaKey(ck?: ChromaKeySettings | null): ChromaKeySettings | undefined {
  if (!ck) return undefined;
  return {
    ...DEFAULT_CHROMA_KEY,
    ...ck,
  };
}

export function cloneClipMask(mask?: ClipMaskSettings | null): ClipMaskSettings | undefined {
  if (!mask) return undefined;
  return {
    ...DEFAULT_CLIP_MASK,
    ...mask,
    polygonPoints: mask.polygonPoints?.map((p) => ({ x: p.x, y: p.y })),
  };
}

// ---------- YCbCr Chroma Key Math (Shared between WebGL & CPU) ----------

function rgb01ToCbCr(r: number, g: number, b: number): [number, number] {
  const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
  return [cb, cr];
}

function computeRawChromaMatteAlpha(
  r: number,
  g: number,
  b: number,
  keyR: number,
  keyG: number,
  keyB: number,
  keyCb: number,
  keyCr: number,
  simRadius: number,
  smoothSpan: number
): number {
  const [cb, cr] = rgb01ToCbCr(r, g, b);
  const chromaDist = Math.hypot(cb - keyCb, cr - keyCr);
  // Blend slight RGB distance in so dark/bright whites aren't falsely keyed if key chroma is faint
  const rgbDist = Math.hypot(r - keyR, g - keyG, b - keyB) * 0.25;
  const dist = chromaDist + rgbDist;
  return smoothstep(simRadius, simRadius + smoothSpan, dist);
}

/**
 * Software reference implementation of Chroma Key + Edge Feather + Spill Suppression.
 * Works identically on Node test buffers and non-WebGL browsers.
 */
export function applyChromaKeyPixelBuffer(
  rgba: Uint8ClampedArray,
  settings: ChromaKeySettings,
  width = 0,
  height = 0
): void {
  if (!settings.enabled) return;

  const [keyR, keyG, keyB] = parseHexColorRgb01(settings.keyColor);
  const [keyCb, keyCr] = rgb01ToCbCr(keyR, keyG, keyB);
  const simRadius = 0.03 + clamp01(settings.similarity / 100) * 0.42;
  const smoothSpan = 0.02 + clamp01(settings.smoothness / 100) * 0.32;
  const spillAmount = clamp01(settings.spillSuppression / 100);
  const featherNorm = clamp01(settings.edgeFeather / 100);

  const pxCount = Math.floor(rgba.length / 4);
  const rawAlphas = new Float32Array(pxCount);

  // Dominant key channel determines which opponent channel clamps spill cleanly
  const dominant: 'g' | 'b' | 'r' =
    keyG >= keyR && keyG >= keyB ? 'g' : keyB >= keyR && keyB >= keyG ? 'b' : 'r';

  for (let p = 0; p < pxCount; p++) {
    const i = p * 4;
    let rf = rgba[i] / 255;
    let gf = rgba[i + 1] / 255;
    let bf = rgba[i + 2] / 255;
    const origA = rgba[i + 3] / 255;

    const matteAlpha = computeRawChromaMatteAlpha(
      rf,
      gf,
      bf,
      keyR,
      keyG,
      keyB,
      keyCb,
      keyCr,
      simRadius,
      smoothSpan
    );
    rawAlphas[p] = origA * matteAlpha;

    // Spill suppression: pull excess key-dominant channel down toward average of the other two
    if (spillAmount > 0.005 && matteAlpha > 0.01) {
      const [cb, cr] = rgb01ToCbCr(rf, gf, bf);
      const spillZone = 1 - smoothstep(simRadius, simRadius + smoothSpan * 2.2 + 0.14, Math.hypot(cb - keyCb, cr - keyCr));
      const despillMix = clamp01(spillAmount * Math.max(spillZone, (1 - matteAlpha) * 0.9));
      if (despillMix > 0.001) {
        if (dominant === 'g') {
          const avg = (rf + bf) * 0.5;
          if (gf > avg) gf = gf + (avg - gf) * despillMix;
        } else if (dominant === 'b') {
          const avg = (rf + gf) * 0.5;
          if (bf > avg) bf = bf + (avg - bf) * despillMix;
        } else {
          const avg = (gf + bf) * 0.5;
          if (rf > avg) rf = rf + (avg - rf) * despillMix;
        }
        rgba[i] = clamp255(rf * 255);
        rgba[i + 1] = clamp255(gf * 255);
        rgba[i + 2] = clamp255(bf * 255);
      }
    }
  }

  // Edge feathering on alpha channel when dimensions are provided
  if (featherNorm > 0.02 && width > 1 && height > 1 && width * height === pxCount) {
    const blend = featherNorm * 0.85;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            sum += rawAlphas[ny * width + nx];
            count++;
          }
        }
        const blurred = sum / Math.max(1, count);
        const center = rawAlphas[idx];
        // Feather softens matte edge inward/outward smoothly without turning solid interior hazy
        const finalAlpha = Math.min(center, center + (blurred - center) * blend);
        rgba[idx * 4 + 3] = clamp255(finalAlpha * 255);
      }
    }
  } else {
    for (let p = 0; p < pxCount; p++) {
      rgba[p * 4 + 3] = clamp255(rawAlphas[p] * 255);
    }
  }
}

// ---------- Pooled WebGL Chroma Key Accelerator ----------

const CHROMA_VS = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const CHROMA_FS = `
precision mediump float;
uniform sampler2D u_image;
uniform vec3 u_keyRgb;
uniform vec2 u_keyCbCr;
uniform float u_simRadius;
uniform float u_smoothSpan;
uniform float u_featherMix;
uniform float u_spillAmount;
uniform float u_dominantChannel;
uniform vec2 u_texel;
varying vec2 v_uv;

vec2 toCbCr(vec3 c) {
  float cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
  float cr = 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
  return vec2(cb, cr);
}

float sampleKeyAlpha(vec2 uv) {
  vec4 tex = texture2D(u_image, clamp(uv, 0.0, 1.0));
  vec2 cbcr = toCbCr(tex.rgb);
  float cDist = length(cbcr - u_keyCbCr);
  float rDist = length(tex.rgb - u_keyRgb) * 0.25;
  return tex.a * smoothstep(u_simRadius, u_simRadius + u_smoothSpan, cDist + rDist);
}

void main() {
  vec4 tex = texture2D(u_image, v_uv);
  vec3 col = tex.rgb;
  vec2 cbcr = toCbCr(col);
  float cDist = length(cbcr - u_keyCbCr);
  float rDist = length(col - u_keyRgb) * 0.25;
  float a0 = tex.a * smoothstep(u_simRadius, u_simRadius + u_smoothSpan, cDist + rDist);

  float finalAlpha = a0;
  if (u_featherMix > 0.01) {
    float stepScale = 1.0 + u_featherMix * 2.5;
    vec2 dx = vec2(u_texel.x * stepScale, 0.0);
    vec2 dy = vec2(0.0, u_texel.y * stepScale);
    float sum =
      a0 +
      sampleKeyAlpha(v_uv - dx) +
      sampleKeyAlpha(v_uv + dx) +
      sampleKeyAlpha(v_uv - dy) +
      sampleKeyAlpha(v_uv + dy) +
      sampleKeyAlpha(v_uv - dx - dy) +
      sampleKeyAlpha(v_uv + dx - dy) +
      sampleKeyAlpha(v_uv - dx + dy) +
      sampleKeyAlpha(v_uv + dx + dy);
    float avg = sum / 9.0;
    finalAlpha = min(a0, mix(a0, avg, u_featherMix));
  }

  if (u_spillAmount > 0.005 && finalAlpha > 0.01) {
    float spillZone = 1.0 - smoothstep(u_simRadius, u_simRadius + u_smoothSpan * 2.2 + 0.14, cDist);
    float despillMix = clamp(u_spillAmount * max(spillZone, (1.0 - finalAlpha) * 0.9), 0.0, 1.0);
    if (u_dominantChannel < 0.5) {
      float avg = (col.g + col.b) * 0.5;
      if (col.r > avg) col.r = mix(col.r, avg, despillMix);
    } else if (u_dominantChannel < 1.5) {
      float avg = (col.r + col.b) * 0.5;
      if (col.g > avg) col.g = mix(col.g, avg, despillMix);
    } else {
      float avg = (col.r + col.g) * 0.5;
      if (col.b > avg) col.b = mix(col.b, avg, despillMix);
    }
  }

  gl_FragColor = vec4(col, finalAlpha);
}
`;

interface GlChromaState {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  srcTex: WebGLTexture;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

let glChromaState: GlChromaState | null | undefined;

function initGlChromaKeyer(): GlChromaState | null {
  if (glChromaState !== undefined) return glChromaState;
  if (typeof document === 'undefined') {
    glChromaState = null;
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
      glChromaState = null;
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

    const vs = compile(gl.VERTEX_SHADER, CHROMA_VS);
    const fs = compile(gl.FRAGMENT_SHADER, CHROMA_FS);
    if (!vs || !fs) {
      glChromaState = null;
      return null;
    }
    const program = gl.createProgram();
    if (!program) {
      glChromaState = null;
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      glChromaState = null;
      return null;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const posLoc = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const srcTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const names = [
      'u_image',
      'u_keyRgb',
      'u_keyCbCr',
      'u_simRadius',
      'u_smoothSpan',
      'u_featherMix',
      'u_spillAmount',
      'u_dominantChannel',
      'u_texel',
    ];
    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    for (const n of names) uniforms[n] = gl.getUniformLocation(program, n);

    glChromaState = { canvas, gl, program, srcTex, uniforms };
    return glChromaState;
  } catch {
    glChromaState = null;
    return null;
  }
}

export function applyChromaKeyToCanvas(
  sourceCanvas: HTMLCanvasElement,
  settings?: ChromaKeySettings | null
): void {
  if (!settings || !settings.enabled) return;
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  if (width <= 0 || height <= 0) return;

  const ctx = sourceCanvas.getContext('2d');
  if (!ctx) return;

  const glState = initGlChromaKeyer();
  if (!glState) {
    const img = ctx.getImageData(0, 0, width, height);
    applyChromaKeyPixelBuffer(img.data, settings, width, height);
    ctx.putImageData(img, 0, 0);
    return;
  }

  const { gl, program, uniforms } = glState;
  if (glState.canvas.width !== width || glState.canvas.height !== height) {
    glState.canvas.width = width;
    glState.canvas.height = height;
  }

  const [keyR, keyG, keyB] = parseHexColorRgb01(settings.keyColor);
  const [keyCb, keyCr] = rgb01ToCbCr(keyR, keyG, keyB);
  const simRadius = 0.03 + clamp01(settings.similarity / 100) * 0.42;
  const smoothSpan = 0.02 + clamp01(settings.smoothness / 100) * 0.32;
  const featherMix = clamp01(settings.edgeFeather / 100) * 0.85;
  const spillAmount = clamp01(settings.spillSuppression / 100);
  const dominant = keyG >= keyR && keyG >= keyB ? 1 : keyB >= keyR && keyB >= keyG ? 2 : 0;

  gl.viewport(0, 0, width, height);
  gl.useProgram(program);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, glState.srcTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);

  gl.uniform1i(uniforms.u_image, 0);
  gl.uniform3f(uniforms.u_keyRgb, keyR, keyG, keyB);
  gl.uniform2f(uniforms.u_keyCbCr, keyCb, keyCr);
  gl.uniform1f(uniforms.u_simRadius, simRadius);
  gl.uniform1f(uniforms.u_smoothSpan, smoothSpan);
  gl.uniform1f(uniforms.u_featherMix, featherMix);
  gl.uniform1f(uniforms.u_spillAmount, spillAmount);
  gl.uniform1f(uniforms.u_dominantChannel, dominant);
  gl.uniform2f(uniforms.u_texel, 1 / width, 1 / height);

  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(glState.canvas, 0, 0, width, height);
  ctx.restore();
}

// ---------- Masking Engine (Circle, Rectangle, Polygon + Feather + Invert) ----------

const scratchPool = new Map<string, HTMLCanvasElement>();

export function getReusableCompositingCanvas(
  slot: string,
  width: number,
  height: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  let canvas = scratchPool.get(slot);
  if (!canvas) {
    canvas = document.createElement('canvas');
    scratchPool.set(slot, canvas);
  }
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  if (canvas.width !== safeW || canvas.height !== safeH) {
    canvas.width = safeW;
    canvas.height = safeH;
  }
  return canvas;
}

function pointToSegmentDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = clamp01(((px - ax) * vx + (py - ay) * vy) / lenSq);
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
}

function isPointInPolygon(px: number, py: number, pts: MaskPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Deterministic normalized point-in-mask evaluator (coordinates nx, ny in 0..1).
 * Used for regression verification of circle, rectangle, polygon, rotation, feather, invert, and opacity.
 */
export function evaluateMaskAlphaAtPoint(
  nx: number,
  ny: number,
  mask?: ClipMaskSettings | null
): number {
  if (!mask || mask.shape === 'none') return 1;

  const cx = clamp01(mask.centerX / 100);
  const cy = clamp01(mask.centerY / 100);
  const halfW = Math.max(0.025, (mask.width / 100) * 0.5);
  const halfH = Math.max(0.025, (mask.height / 100) * 0.5);
  const rad = (-mask.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  // Transform point into local mask space centered at (0,0) with half-extents (halfW, halfH)
  const dx = nx - cx;
  const dy = ny - cy;
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;

  // Signed distance inside/outside mask normalized to min half-extent (negative = inside)
  let signedDist = 1;
  const scaleRef = Math.min(halfW, halfH);

  if (mask.shape === 'circle') {
    const rx = lx / halfW;
    const ry = ly / halfH;
    signedDist = (Math.hypot(rx, ry) - 1) * scaleRef;
  } else if (mask.shape === 'rectangle') {
    const corner = Math.min(scaleRef, (clamp01(mask.cornerRadius / 50) * scaleRef));
    const qx = Math.abs(lx) - (halfW - corner);
    const qy = Math.abs(ly) - (halfH - corner);
    const outDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
    const inDist = Math.min(Math.max(qx, qy), 0);
    signedDist = outDist + inDist - corner;
  } else if (mask.shape === 'polygon') {
    const ptsRaw =
      mask.polygonPoints && mask.polygonPoints.length >= 3
        ? mask.polygonPoints
        : DEFAULT_CLIP_MASK.polygonPoints!;
    // Convert normalized polygon points (0..1 within mask box) into local coordinates
    const polyPts = ptsRaw.map((p) => ({
      x: (p.x - 0.5) * halfW * 2,
      y: (p.y - 0.5) * halfH * 2,
    }));
    const inside = isPointInPolygon(lx, ly, polyPts);
    let minEdgeDist = Infinity;
    for (let i = 0; i < polyPts.length; i++) {
      const a = polyPts[i];
      const b = polyPts[(i + 1) % polyPts.length];
      minEdgeDist = Math.min(minEdgeDist, pointToSegmentDist(lx, ly, a.x, a.y, b.x, b.y));
    }
    signedDist = inside ? -minEdgeDist : minEdgeDist;
  }

  const featherWidth = Math.max(0.002, (clamp01(mask.feather / 100) * 0.25));
  let shapeCov = 1 - smoothstep(-featherWidth * 0.5, featherWidth * 0.5, signedDist);
  const op = clamp01(mask.opacity / 100);

  if (mask.invert) {
    shapeCov = 1 - shapeCov * op;
    return clamp01(shapeCov);
  }
  return clamp01(shapeCov * op);
}

/**
 * Applies a feathered Circle, Rectangle, or Polygon mask directly onto `targetCanvas`
 * using a pooled 2D mask buffer (`ctx.filter = blur(...)` + `destination-in` / `destination-out`).
 */
export function applyMaskToCanvas(
  targetCanvas: HTMLCanvasElement,
  mask?: ClipMaskSettings | null
): void {
  if (!mask || mask.shape === 'none') return;
  const width = targetCanvas.width;
  const height = targetCanvas.height;
  if (width <= 0 || height <= 0) return;

  const targetCtx = targetCanvas.getContext('2d');
  if (!targetCtx) return;

  const maskCanvas = getReusableCompositingCanvas('mask_matte', width, height);
  const maskCtx = maskCanvas?.getContext('2d');
  if (!maskCanvas || !maskCtx) return;

  const cx = (mask.centerX / 100) * width;
  const cy = (mask.centerY / 100) * height;
  const boxW = Math.max(4, (mask.width / 100) * width);
  const boxH = Math.max(4, (mask.height / 100) * height);
  const rad = (mask.rotation * Math.PI) / 180;
  const featherPx = Math.max(0, (mask.feather / 100) * Math.min(width, height) * 0.085);
  const maskOpacity = clamp01(mask.opacity / 100);

  maskCtx.save();
  maskCtx.setTransform(1, 0, 0, 1, 0, 0);
  maskCtx.clearRect(0, 0, width, height);

  if ('filter' in maskCtx && featherPx > 0.3) {
    maskCtx.filter = `blur(${featherPx.toFixed(1)}px)`;
  }

  maskCtx.translate(cx, cy);
  if (Math.abs(rad) > 0.0001) {
    maskCtx.rotate(rad);
  }

  maskCtx.fillStyle = `rgba(255, 255, 255, ${maskOpacity.toFixed(3)})`;
  maskCtx.beginPath();

  if (mask.shape === 'circle') {
    maskCtx.ellipse(0, 0, boxW / 2, boxH / 2, 0, 0, Math.PI * 2);
  } else if (mask.shape === 'rectangle') {
    const cornerPx = (clamp01(mask.cornerRadius / 50) * Math.min(boxW, boxH)) / 2;
    maskCtx.roundRect(-boxW / 2, -boxH / 2, boxW, boxH, cornerPx);
  } else if (mask.shape === 'polygon') {
    const pts =
      mask.polygonPoints && mask.polygonPoints.length >= 3
        ? mask.polygonPoints
        : DEFAULT_CLIP_MASK.polygonPoints!;
    pts.forEach((pt, idx) => {
      const px = (pt.x - 0.5) * boxW;
      const py = (pt.y - 0.5) * boxH;
      if (idx === 0) maskCtx.moveTo(px, py);
      else maskCtx.lineTo(px, py);
    });
    maskCtx.closePath();
  }

  maskCtx.fill();
  maskCtx.restore();

  targetCtx.save();
  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  targetCtx.globalCompositeOperation = mask.invert ? 'destination-out' : 'destination-in';
  targetCtx.drawImage(maskCanvas, 0, 0, width, height);
  targetCtx.restore();
}
