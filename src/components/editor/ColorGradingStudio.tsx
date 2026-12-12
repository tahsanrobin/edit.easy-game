import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Columns2,
  Eye,
  FileCode2,
  Pencil,
  RotateCcw,
  Save,
  Sliders,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AnimeEffectSettings,
  ColorCurvesSettings,
  ColorGradingSettings,
  ColorLutData,
  ColorWheelValue,
  ColorWheelsSettings,
  CurveChannelId,
  CurvePoint,
  FilterPresetId,
  HslColorBandId,
  UserPreset,
  VideoClip,
} from '../../types/editor';
import {
  ANIME_COLOR_GRADE_PRESETS,
  DEFAULT_COLOR_CURVES,
  DEFAULT_COLOR_GRADE,
  DEFAULT_COLOR_WHEELS,
  DEFAULT_HSL_BANDS,
  FILTER_PRESETS,
} from '../../data/presets';
import {
  applyAdvancedColorGradePixelBuffer,
  evaluateCurveLut,
  hasActiveAdvancedGrade,
  HSL_BAND_META,
  HSL_BAND_ORDER,
  hslToRgb01,
  parseCubeLut,
  wheelCoordsToHueDeg,
  WAVEFORM_LEVELS,
  type ColorScopesAnalysis,
} from '../../services/colorGradingEngine';
import type { GradeCompareMode } from './VideoPreview';

export const COLOR_GRADE_CONTROLS: Array<{
  key:
    | 'brightness'
    | 'contrast'
    | 'saturation'
    | 'exposure'
    | 'temperature'
    | 'tint'
    | 'highlights'
    | 'shadows'
    | 'sharpness'
    | 'hue'
    | 'fade'
    | 'vignette'
    | 'grain';
  label: string;
  min: number;
  max: number;
  unit?: string;
}> = [
  { key: 'brightness', label: 'Brightness', min: -100, max: 100 },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
  { key: 'exposure', label: 'Exposure', min: -100, max: 100 },
  { key: 'temperature', label: 'Temperature', min: -100, max: 100 },
  { key: 'tint', label: 'Tint', min: -100, max: 100 },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100 },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100 },
  { key: 'sharpness', label: 'Sharpness', min: 0, max: 100 },
  { key: 'hue', label: 'Hue', min: -180, max: 180, unit: '°' },
  { key: 'fade', label: 'Fade', min: 0, max: 100 },
  { key: 'vignette', label: 'Vignette', min: 0, max: 100 },
  { key: 'grain', label: 'Film grain', min: 0, max: 100 },
];

type StudioSection = 'looks' | 'basic' | 'curves' | 'wheels' | 'hsl' | 'lut';

interface ColorGradingStudioProps {
  selectedClip: VideoClip | null;
  scopes: ColorScopesAnalysis | null;
  gradeCompareMode: GradeCompareMode;
  onChangeGradeCompareMode: (mode: GradeCompareMode) => void;
  userPresets: UserPreset[];
  onUpdateClip: (clipId: string, patch: Partial<VideoClip>) => void;
  onApplyFilterToAll: (filter: FilterPresetId, intensity: number) => void;
  onApplyColorGradeToAll: (grade: ColorGradingSettings) => void;
  onApplyLookToClip: (
    clipId: string,
    look: {
      filter: FilterPresetId;
      filterIntensity: number;
      colorGrade: ColorGradingSettings;
      animeFx?: AnimeEffectSettings;
    },
    label?: string
  ) => void;
  onApplyLookToAll: (
    look: {
      filter: FilterPresetId;
      filterIntensity: number;
      colorGrade: ColorGradingSettings;
      animeFx?: AnimeEffectSettings;
    },
    label?: string
  ) => void;
  onSaveUserPreset: (input: Omit<UserPreset, 'id' | 'createdAt' | 'updatedAt'>) => void;
  onRenameUserPreset: (id: string, name: string) => void;
  onDeleteUserPreset: (id: string) => void;
}

// ---------- Live Scopes Renderer (Histogram, Vectorscope, Waveform, RGB Parade) ----------

type ScopeView = 'both' | 'histogram' | 'vectorscope' | 'waveform' | 'parade';

const WAVE_W = 288;
const WAVE_H = 128;

/**
 * Waveform (one brightness trace per picture column, left to right) or RGB parade (the red,
 * green and blue traces side by side). Brighter dots = more pixels at that brightness.
 */
function drawWaveformScope(ctx: CanvasRenderingContext2D, scopes: ColorScopesAnalysis, parade: boolean) {
  const img = ctx.createImageData(WAVE_W, WAVE_H);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = 8;
    d[i + 1] = 7;
    d[i + 2] = 13;
    d[i + 3] = 255;
  }
  const cols = scopes.waveformColumns;
  const plot = (bins: Uint16Array, x0: number, width: number, rgb: [number, number, number]) => {
    // Scale by the typical busy cell, not the single busiest one (black bars or a flat sky would
    // otherwise dim everything else).
    let sum = 0;
    let lit = 0;
    for (let i = 0; i < bins.length; i++) {
      if (bins[i]) {
        sum += bins[i];
        lit++;
      }
    }
    const ref = Math.max(1, (lit ? sum / lit : 1) * 2.5);    for (let x = 0; x < width; x++) {
      const col = Math.min(cols - 1, Math.floor((x / width) * cols));
      for (let level = 0; level < WAVEFORM_LEVELS; level++) {
        const count = bins[col * WAVEFORM_LEVELS + level];
        if (!count) continue;
        // Gentle curve: busy levels glow, a few stray pixels stay faint (no speckle).
        const k = Math.min(1, 0.12 + Math.pow(count / ref, 0.6) * 0.95);
        const yTop = Math.round(WAVE_H - ((level + 1) / WAVEFORM_LEVELS) * WAVE_H);
        const yBottom = Math.round(WAVE_H - (level / WAVEFORM_LEVELS) * WAVE_H);
        for (let y = yTop; y < yBottom; y++) {
          const p = (y * WAVE_W + x0 + x) * 4;
          d[p] = Math.min(255, d[p] + rgb[0] * k);
          d[p + 1] = Math.min(255, d[p + 1] + rgb[1] * k);
          d[p + 2] = Math.min(255, d[p + 2] + rgb[2] * k);
        }
      }
    }
  };
  if (parade) {
    const third = Math.floor(WAVE_W / 3);
    plot(scopes.waveRed, 0, third - 2, [251, 90, 110]);
    plot(scopes.waveGreen, third + 1, third - 2, [52, 211, 120]);
    plot(scopes.waveBlue, third * 2 + 2, third - 2, [80, 150, 255]);
  } else {
    plot(scopes.waveLuma, 0, WAVE_W, [205, 190, 255]);
  }
  ctx.putImageData(img, 0, 0);

  // Guide lines at 0 / 25 / 50 / 75 / 100 % brightness.
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1;
  ctx.font = '600 8px "JetBrains Mono", monospace';
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.textBaseline = 'top';
  for (const pct of [0, 25, 50, 75, 100]) {
    const y = Math.round(WAVE_H - (pct / 100) * (WAVE_H - 1)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(WAVE_W, y);
    ctx.stroke();
    if (pct > 0 && pct < 100) ctx.fillText(String(pct), 2, y + 1);
  }
  if (parade) {
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    for (const x of [Math.floor(WAVE_W / 3), Math.floor((WAVE_W * 2) / 3)]) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, WAVE_H);
      ctx.stroke();
    }
  }
}

const LiveScopesPanel: React.FC<{
  scopes: ColorScopesAnalysis | null;
  activeCurves?: ColorCurvesSettings;
}> = ({ scopes }) => {
  const histCanvasRef = useRef<HTMLCanvasElement>(null);
  const vecCanvasRef = useRef<HTMLCanvasElement>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement>(null);
  const [scopeView, setScopeView] = useState<ScopeView>('both');

  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas || !scopes || (scopeView !== 'waveform' && scopeView !== 'parade')) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawWaveformScope(ctx, scopes, scopeView === 'parade');
  }, [scopes, scopeView]);

  useEffect(() => {
    const canvas = histCanvasRef.current;
    if (!canvas || !scopes) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#08070d';
    ctx.fillRect(0, 0, w, h);

    // Reference grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const gx = (w * i) / 4;
      const gy = (h * i) / 4;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    const maxVal = Math.max(4, scopes.histogramMax);
    const drawChannel = (bins: Uint32Array, stroke: string, fill: string) => {
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * w;
        const norm = Math.min(1, Math.sqrt(bins[i] / maxVal));
        const y = h - norm * (h - 6);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    };

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    drawChannel(scopes.red, 'rgba(251, 113, 133, 0.85)', 'rgba(251, 113, 133, 0.22)');
    drawChannel(scopes.green, 'rgba(52, 211, 153, 0.85)', 'rgba(52, 211, 153, 0.20)');
    drawChannel(scopes.blue, 'rgba(96, 165, 250, 0.85)', 'rgba(96, 165, 250, 0.22)');
    ctx.restore();

    // Crisp luminance trace on top
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * w;
      const norm = Math.min(1, Math.sqrt(scopes.luma[i] / maxVal));
      const y = h - norm * (h - 6);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(244, 241, 255, 0.82)';
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }, [scopes, scopeView]);

  useEffect(() => {
    const canvas = vecCanvasRef.current;
    if (!canvas || !scopes) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) * 0.44;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#08070d';
    ctx.fillRect(0, 0, w, h);

    // Graticule rings and axes
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    for (const frac of [0.38, 0.75, 1]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * frac, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx - r, cy);
    ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
    ctx.stroke();

    // Skin-tone indicator line (~123 deg in Cb/Cr space: negative Cb, positive Cr -> upper-left)
    const skinAngle = (-123 * Math.PI) / 180;
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.4)';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(skinAngle) * r, cy + Math.sin(skinAngle) * r);
    ctx.stroke();
    ctx.restore();

    // Target boxes (R, Yl, G, Cy, B, Mg) in Rec.601 Cb/Cr space
    const targets: Array<{ label: string; cb: number; cr: number; color: string }> = [
      { label: 'R', cb: -0.169, cr: 0.5, color: '#ef4444' },
      { label: 'Yl', cb: -0.5, cr: 0.081, color: '#eab308' },
      { label: 'G', cb: -0.331, cr: -0.419, color: '#22c55e' },
      { label: 'Cy', cb: 0.169, cr: -0.5, color: '#06b6d4' },
      { label: 'B', cb: 0.5, cr: -0.081, color: '#3b82f6' },
      { label: 'Mg', cb: 0.331, cr: 0.419, color: '#d946ef' },
    ];
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of targets) {
      const tx = cx + t.cb * 2 * r * 0.88;
      const ty = cy - t.cr * 2 * r * 0.88;
      ctx.strokeStyle = t.color;
      ctx.strokeRect(tx - 4, ty - 4, 8, 8);
      ctx.fillStyle = t.color;
      ctx.fillText(t.label, tx * 1.07 - cx * 0.07, ty * 1.07 - cy * 0.07);
    }

    // Plot chroma density points
    const maxDensity = Math.max(2, scopes.vectorscopeMax);
    for (let gy = 0; gy < 64; gy++) {
      for (let gx = 0; gx < 64; gx++) {
        const count = scopes.vectorscopeGrid[gy * 64 + gx];
        if (count === 0) continue;
        const cb = gx / 63 - 0.5;
        const cr = 0.5 - gy / 63;
        const px = cx + cb * 2 * r;
        const py = cy - cr * 2 * r;
        const intensity = Math.min(1, Math.pow(count / maxDensity, 0.42));
        const hue = ((Math.atan2(-cr, cb) * 180) / Math.PI + 360) % 360;
        const [crgb, ggb, bgb] = hslToRgb01(hue, 0.85, 0.58 + intensity * 0.3);
        ctx.fillStyle = `rgba(${Math.round(crgb * 255)}, ${Math.round(ggb * 255)}, ${Math.round(
          bgb * 255
        )}, ${0.25 + intensity * 0.75})`;
        ctx.fillRect(px - 1, py - 1, 2.2, 2.2);
      }
    }
  }, [scopes, scopeView]);

  return (
    <div className="rounded-2xl bg-[#141022] border border-white/10 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-white whitespace-nowrap">Live Scopes</span>
          {scopes && (
            <span className="text-[10px] font-mono-tabular text-[#8f86ad] truncate">
              Shad {scopes.shadowClipPct.toFixed(0)}% · High {scopes.highlightClipPct.toFixed(0)}%
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {(
            [
              { id: 'both', label: 'Both' },
              { id: 'histogram', label: 'Hist' },
              { id: 'vectorscope', label: 'Vec' },
              { id: 'waveform', label: 'Wave' },
              { id: 'parade', label: 'Parade' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setScopeView(mode.id)}
              className={`min-h-[28px] px-2 rounded-lg text-[10px] font-semibold transition-colors whitespace-nowrap ${
                scopeView === mode.id
                  ? 'bg-violet-600 text-white'
                  : 'bg-[#08070d] border border-white/10 text-[#9d94ba] hover:text-white'
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>
      </div>

      <div
        className={`grid gap-2.5 ${
          scopeView === 'both' ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
        }`}
      >
        {(scopeView === 'both' || scopeView === 'histogram') && (
          <div className="rounded-xl bg-[#08070d] border border-white/8 p-2 space-y-1">
            <div className="flex items-center justify-between text-[10px] text-[#9d94ba]">
              <span>RGB Histogram</span>
              <span className="font-mono-tabular">0 — 255</span>
            </div>
            <canvas
              ref={histCanvasRef}
              width={256}
              height={96}
              className="w-full h-24 rounded-lg block"
            />
          </div>
        )}

        {(scopeView === 'both' || scopeView === 'vectorscope') && (
          <div className="rounded-xl bg-[#08070d] border border-white/8 p-2 space-y-1 flex flex-col items-center">
            <div className="w-full flex items-center justify-between text-[10px] text-[#9d94ba]">
              <span>Vectorscope</span>
              <span className="font-mono-tabular">Chroma UV</span>
            </div>
            <canvas
              ref={vecCanvasRef}
              width={140}
              height={140}
              className="w-28 h-28 rounded-full block"
            />
          </div>
        )}

        {(scopeView === 'waveform' || scopeView === 'parade') && (
          <div className="rounded-xl bg-[#08070d] border border-white/8 p-2 space-y-1">
            <div className="flex items-center justify-between text-[10px] text-[#9d94ba]">
              <span>{scopeView === 'parade' ? 'RGB Parade' : 'Waveform'}</span>
              <span className="font-mono-tabular">{scopeView === 'parade' ? 'R · G · B' : 'left → right'}</span>
            </div>
            <canvas
              ref={waveCanvasRef}
              width={WAVE_W}
              height={WAVE_H}
              role="img"
              aria-label={
                scopeView === 'parade'
                  ? 'RGB parade: red, green and blue brightness across the picture'
                  : 'Waveform: brightness across the picture from left to right'
              }
              className="w-full h-32 rounded-lg block"
            />
          </div>
        )}
      </div>
    </div>
  );
};

// ---------- Interactive RGB Curves Editor ----------

const RgbCurvesEditor: React.FC<{
  curves: ColorCurvesSettings;
  onChange: (next: ColorCurvesSettings) => void;
}> = ({ curves, onChange }) => {
  const [channel, setChannel] = useState<CurveChannelId>('rgb');
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const padRef = useRef<SVGSVGElement>(null);
  const draggingIdxRef = useRef<number | null>(null);

  const channelMeta: Record<
    CurveChannelId,
    { label: string; stroke: string; glow: string }
  > = {
    rgb: { label: 'RGB', stroke: '#f4f1ff', glow: 'rgba(192,132,252,0.45)' },
    r: { label: 'Red', stroke: '#fb7185', glow: 'rgba(251,113,133,0.45)' },
    g: { label: 'Green', stroke: '#34d399', glow: 'rgba(52,211,153,0.45)' },
    b: { label: 'Blue', stroke: '#60a5fa', glow: 'rgba(96,165,250,0.45)' },
  };

  const points = useMemo(
    () => [...(curves[channel] ?? DEFAULT_COLOR_CURVES[channel])].sort((a, b) => a.x - b.x),
    [curves, channel]
  );

  const svgPath = useMemo(() => {
    const lut = evaluateCurveLut(points);
    const cmds: string[] = [];
    for (let i = 0; i < 256; i += 4) {
      const px = (i / 255) * 200;
      const py = 200 - (lut[i] / 255) * 200;
      cmds.push(`${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`);
    }
    const lastY = 200 - (lut[255] / 255) * 200;
    cmds.push(`L200.0,${lastY.toFixed(1)}`);
    return cmds.join(' ');
  }, [points]);

  const toNormalizedCoords = (clientX: number, clientY: number): CurvePoint => {
    const el = padRef.current;
    if (!el) return { x: 0.5, y: 0.5 };
    const rect = el.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.min(1, Math.max(0, 1 - (clientY - rect.top) / Math.max(1, rect.height)));
    return { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) };
  };

  const updatePoints = (nextPts: CurvePoint[]) => {
    const sorted = [...nextPts].sort((a, b) => a.x - b.x);
    onChange({
      ...curves,
      [channel]: sorted,
    });
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.preventDefault();
    const svg = e.currentTarget;
    svg.setPointerCapture(e.pointerId);
    const pos = toNormalizedCoords(e.clientX, e.clientY);

    // Hit-test existing control points with generous mobile finger radius
    let hitIdx = -1;
    let bestDist = 0.09;
    points.forEach((p, idx) => {
      const d = Math.hypot(p.x - pos.x, p.y - pos.y);
      if (d < bestDist) {
        bestDist = d;
        hitIdx = idx;
      }
    });

    if (hitIdx >= 0) {
      draggingIdxRef.current = hitIdx;
      setSelectedIdx(hitIdx);
      return;
    }

    if (points.length >= 10) {
      return;
    }

    const inserted = [...points, pos].sort((a, b) => a.x - b.x);
    const newIdx = inserted.findIndex((p) => p === pos);
    draggingIdxRef.current = newIdx;
    setSelectedIdx(newIdx);
    updatePoints(inserted);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const idx = draggingIdxRef.current;
    if (idx === null || idx < 0 || idx >= points.length) return;
    const pos = toNormalizedCoords(e.clientX, e.clientY);

    const next = [...points];
    const isFirst = idx === 0;
    const isLast = idx === next.length - 1;
    const minX = isFirst ? 0 : next[idx - 1].x + 0.03;
    const maxX = isLast ? 1 : next[idx + 1].x - 0.03;

    next[idx] = {
      x: isFirst ? 0 : isLast ? 1 : Math.min(maxX, Math.max(minX, pos.x)),
      y: pos.y,
    };
    updatePoints(next);
  };

  const handlePointerUp = () => {
    draggingIdxRef.current = null;
  };

  const removeSelectedPoint = () => {
    if (selectedIdx === null || selectedIdx <= 0 || selectedIdx >= points.length - 1) return;
    const next = points.filter((_, idx) => idx !== selectedIdx);
    setSelectedIdx(null);
    updatePoints(next);
  };

  return (
    <div className="rounded-2xl bg-[#141022] border border-white/10 p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {(['rgb', 'r', 'g', 'b'] as CurveChannelId[]).map((ch) => (
            <button
              key={ch}
              type="button"
              onClick={() => {
                setChannel(ch);
                setSelectedIdx(null);
              }}
              className={`min-h-[34px] px-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                channel === ch
                  ? 'bg-violet-600 text-white'
                  : 'bg-[#08070d] border border-white/10 text-[#b5add1] hover:text-white'
              }`}
            >
              {channelMeta[ch].label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          {selectedIdx !== null && selectedIdx > 0 && selectedIdx < points.length - 1 && (
            <button
              type="button"
              onClick={removeSelectedPoint}
              className="min-h-[32px] px-2 rounded-lg bg-rose-500/15 border border-rose-500/35 text-[11px] font-semibold text-rose-200 whitespace-nowrap"
            >
              Remove Pt
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setSelectedIdx(null);
              onChange({
                ...curves,
                [channel]: [
                  { x: 0, y: 0 },
                  { x: 1, y: 1 },
                ],
              });
            }}
            className="min-h-[32px] px-2 rounded-lg bg-white/6 hover:bg-white/10 text-[11px] font-semibold text-[#c7bfe3] flex items-center gap-1 whitespace-nowrap"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Curve Canvas */}
      <div className="flex justify-center">
        <svg
          ref={padRef}
          viewBox="0 0 200 200"
          role="application"
          aria-label={`${channelMeta[channel].label} tone curve`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="w-full max-w-[260px] aspect-square rounded-xl bg-[#08070d] border border-white/12 touch-none select-none cursor-crosshair"
        >
          {/* 4x4 Grid */}
          {[50, 100, 150].map((pos) => (
            <g key={pos} stroke="rgba(255,255,255,0.08)" strokeWidth="1">
              <line x1={pos} y1={0} x2={pos} y2={200} />
              <line x1={0} y1={pos} x2={200} y2={pos} />
            </g>
          ))}
          {/* Diagonal baseline */}
          <line
            x1={0}
            y1={200}
            x2={200}
            y2={0}
            stroke="rgba(255,255,255,0.16)"
            strokeDasharray="4 4"
            strokeWidth="1"
          />
          {/* Spline */}
          <path
            d={svgPath}
            fill="none"
            stroke={channelMeta[channel].stroke}
            strokeWidth="2.5"
            style={{ filter: `drop-shadow(0 0 6px ${channelMeta[channel].glow})` }}
          />
          {/* Control Points */}
          {points.map((p, idx) => {
            const cx = p.x * 200;
            const cy = 200 - p.y * 200;
            const isSel = selectedIdx === idx;
            return (
              <g key={`${idx}_${p.x}`}>
                <circle cx={cx} cy={cy} r={12} fill="transparent" />
                <circle
                  cx={cx}
                  cy={cy}
                  r={isSel ? 6 : 4.5}
                  fill={isSel ? '#a855f7' : '#08070d'}
                  stroke={channelMeta[channel].stroke}
                  strokeWidth={2}
                />
              </g>
            );
          })}
        </svg>
      </div>

      {/* Curve Presets */}
      <div className="grid grid-cols-4 gap-1.5">
        {(
          [
            {
              label: 'S-Curve',
              pts: [
                { x: 0, y: 0 },
                { x: 0.25, y: 0.19 },
                { x: 0.75, y: 0.82 },
                { x: 1, y: 1 },
              ],
            },
            {
              label: 'Matte Fade',
              pts: [
                { x: 0, y: 0.12 },
                { x: 0.3, y: 0.34 },
                { x: 0.8, y: 0.84 },
                { x: 1, y: 0.96 },
              ],
            },
            {
              label: 'Punch',
              pts: [
                { x: 0, y: 0 },
                { x: 0.22, y: 0.14 },
                { x: 0.72, y: 0.86 },
                { x: 1, y: 1 },
              ],
            },
            {
              label: 'Linear',
              pts: [
                { x: 0, y: 0 },
                { x: 1, y: 1 },
              ],
            },
          ] as const
        ).map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => {
              setSelectedIdx(null);
              updatePoints(preset.pts.map((p) => ({ x: p.x, y: p.y })));
            }}
            className="min-h-[34px] rounded-lg bg-[#08070d] hover:bg-violet-600/25 border border-white/10 text-[11px] font-semibold text-[#d8d0f2] whitespace-nowrap"
          >
            {preset.label}
          </button>
        ))}
      </div>

      <p className="text-[11px] text-[#8f86ad]">
        Tap anywhere on the curve to add points; drag knobs to sculpt tonal contrast.
      </p>
    </div>
  );
};

// ---------- Interactive 3-Way Color Wheel ----------

const SingleColorWheel: React.FC<{
  title: string;
  value: ColorWheelValue;
  onChange: (next: ColorWheelValue) => void;
}> = ({ title, value, onChange }) => {
  const wheelCanvasRef = useRef<HTMLCanvasElement>(null);
  const draggingRef = useRef(false);

  // Paint the circular chromatic spectrum wheel once
  useEffect(() => {
    const canvas = wheelCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = canvas.width;
    const half = size / 2;
    const radius = half - 3;
    const img = ctx.createImageData(size, size);
    const data = img.data;

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const dx = (px - half) / radius;
        const dy = (py - half) / radius;
        const dist = Math.hypot(dx, dy);
        const idx = (py * size + px) * 4;
        if (dist > 1) {
          data[idx + 3] = 0;
          continue;
        }
        const hue = wheelCoordsToHueDeg(dx, dy);
        const sat = Math.min(1, dist);
        const [r, g, b] = hslToRgb01(hue, sat * 0.92, 0.5);
        data[idx + 0] = Math.round(r * 255);
        data[idx + 1] = Math.round(g * 255);
        data[idx + 2] = Math.round(b * 255);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Subtle concentric ring & center crosshair
    ctx.strokeStyle = 'rgba(8, 7, 13, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(half, half, radius * 0.5, 0, Math.PI * 2);
    ctx.moveTo(half - 8, half);
    ctx.lineTo(half + 8, half);
    ctx.moveTo(half, half - 8);
    ctx.lineTo(half, half + 8);
    ctx.stroke();
  }, []);

  const updateFromPointer = (clientX: number, clientY: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const maxR = Math.max(10, rect.width / 2 - 6);
    let dx = (clientX - cx) / maxR;
    let dy = (clientY - cy) / maxR;
    const dist = Math.hypot(dx, dy);
    if (dist > 1) {
      dx /= dist;
      dy /= dist;
    }
    onChange({
      ...value,
      x: Number(dx.toFixed(3)),
      y: Number(dy.toFixed(3)),
    });
  };

  const puckLeftPct = 50 + value.x * 44;
  const puckTopPct = 50 + value.y * 44;

  return (
    <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-3 space-y-2.5 flex flex-col items-center">
      <div className="w-full flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-white">{title}</span>
        <button
          type="button"
          onClick={() => onChange({ x: 0, y: 0, luma: 0 })}
          className="text-[10px] font-semibold text-[#9d94ba] hover:text-white px-2 py-1 rounded bg-white/5"
        >
          Reset
        </button>
      </div>

      <div
        role="slider"
        aria-label={`${title} color wheel`}
        aria-valuetext={`X ${value.x.toFixed(2)}, Y ${value.y.toFixed(2)}`}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromPointer(e.clientX, e.clientY, e.currentTarget);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          updateFromPointer(e.clientX, e.clientY, e.currentTarget);
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
        className="relative w-32 h-32 sm:w-28 sm:h-28 lg:w-32 lg:h-32 rounded-full border border-white/15 touch-none select-none cursor-grab active:cursor-grabbing shrink-0"
      >
        <canvas ref={wheelCanvasRef} width={144} height={144} className="w-full h-full rounded-full block" />
        <span
          style={{ left: `${puckLeftPct}%`, top: `${puckTopPct}%` }}
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white/90 border-2 border-[#08070d] shadow-[0_0_10px_rgba(0,0,0,0.85)]"
        />
      </div>

      <div className="w-full space-y-1">
        <div className="flex justify-between text-[10px]">
          <span className="text-[#b5add1]">Luma</span>
          <span className="font-mono-tabular text-violet-300">
            {value.luma > 0 ? `+${Math.round(value.luma * 100)}` : Math.round(value.luma * 100)}
          </span>
        </div>
        <input
          type="range"
          min={-100}
          max={100}
          value={Math.round(value.luma * 100)}
          onChange={(e) => onChange({ ...value, luma: Number(e.target.value) / 100 })}
          className="w-full neon-range"
        />
      </div>
    </div>
  );
};

// ---------- Compact LUT Gradient Preview Strip ----------

const LutPreviewStrip: React.FC<{ lut: ColorLutData }> = ({ lut }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const img = ctx.createImageData(w, h);
    const data = img.data;

    // Render split Top=Original Spectrum, Bottom=LUT Graded Spectrum
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const hue = (x / w) * 360;
        const sat = 0.85;
        const lum = 0.25 + (y / h) * 0.5;
        const [r, g, b] = hslToRgb01(hue, sat, lum);
        const idx = (y * w + x) * 4;
        data[idx + 0] = Math.round(r * 255);
        data[idx + 1] = Math.round(g * 255);
        data[idx + 2] = Math.round(b * 255);
        data[idx + 3] = 255;
      }
    }

    // Apply LUT only to the bottom half of the preview strip so users see Before vs After LUT
    const halfOffset = Math.floor(h / 2) * w * 4;
    const bottomSlice = data.subarray(halfOffset);
    applyAdvancedColorGradePixelBuffer(bottomSlice, {
      ...DEFAULT_COLOR_GRADE,
      lut,
    });

    ctx.putImageData(img, 0, 0);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillRect(0, Math.floor(h / 2), w, 1);
  }, [lut]);

  return (
    <div className="space-y-1">
      <div className="flex justify-between text-[10px] text-[#8f86ad]">
        <span>Top: Original</span>
        <span>Bottom: {lut.name}</span>
      </div>
      <canvas
        ref={canvasRef}
        width={180}
        height={40}
        className="w-full h-10 rounded-lg border border-white/10 block"
      />
    </div>
  );
};

// ---------- Main Color Grading Studio Component ----------

export const ColorGradingStudio: React.FC<ColorGradingStudioProps> = ({
  selectedClip,
  scopes,
  gradeCompareMode,
  onChangeGradeCompareMode,
  userPresets,
  onUpdateClip,
  onApplyFilterToAll,
  onApplyColorGradeToAll,
  onApplyLookToClip,
  onApplyLookToAll,
  onSaveUserPreset,
  onRenameUserPreset,
  onDeleteUserPreset,
}) => {
  const lutInputRef = useRef<HTMLInputElement>(null);
  const [section, setSection] = useState<StudioSection>('looks');
  const [showScopes, setShowScopes] = useState(true);
  const [gradeCategory, setGradeCategory] = useState<
    'All' | 'Neon' | 'Cel' | 'Moody' | 'Warm' | 'Retro'
  >('All');
  const [activeWheelTab, setActiveWheelTab] = useState<'all' | 'shadows' | 'midtones' | 'highlights'>('all');
  const [selectedHslBand, setSelectedHslBand] = useState<HslColorBandId>('reds');
  const [lutError, setLutError] = useState<string | null>(null);
  const [newPresetName, setNewPresetName] = useState('');
  const [includeAnimeFxInPreset, setIncludeAnimeFxInPreset] = useState(true);
  const [renamingPresetId, setRenamingPresetId] = useState<string | null>(null);
  const [renamePresetValue, setRenamePresetValue] = useState('');

  if (!selectedClip) {
    return (
      <div className="space-y-3">
        <h3 className="font-display text-sm font-semibold text-white">Color Grading Studio</h3>
        <p className="text-xs text-[#8f86ad]">
          Select a video or photo clip on the timeline to open curves, color wheels, HSL, LUTs, and scopes.
        </p>
      </div>
    );
  }

  const grade: ColorGradingSettings = selectedClip.colorGrade ?? DEFAULT_COLOR_GRADE;
  const curves: ColorCurvesSettings = grade.curves ?? DEFAULT_COLOR_CURVES;
  const wheels: ColorWheelsSettings = grade.colorWheels ?? DEFAULT_COLOR_WHEELS;
  const hsl = grade.hsl ?? { luminance: 0, bands: DEFAULT_HSL_BANDS };
  const currentBandAdj = hsl.bands[selectedHslBand] ?? { hue: 0, saturation: 0, luminance: 0 };

  const commitGrade = (patch: Partial<ColorGradingSettings>) => {
    onUpdateClip(selectedClip.id, {
      colorGrade: {
        ...grade,
        ...patch,
      },
    });
  };

  const handleCubeFileSelected = async (file: File) => {
    setLutError(null);
    if (file.size > 12 * 1024 * 1024) {
      setLutError('LUT file exceeds 12 MB limit.');
      return;
    }
    try {
      const text = await file.text();
      const parsed = parseCubeLut(text, file.name);
      if (!parsed.ok) {
        setLutError(parsed.error);
        return;
      }
      commitGrade({ lut: parsed.lut });
    } catch {
      setLutError('Could not read the selected .cube LUT file.');
    }
  };

  const handleResetAllGrading = () => {
    setLutError(null);
    onUpdateClip(selectedClip.id, {
      filter: 'none',
      filterIntensity: 100,
      colorGrade: { ...DEFAULT_COLOR_GRADE },
    });
  };

  const SECTION_TABS: Array<{ id: StudioSection; label: string }> = [
    { id: 'looks', label: 'Looks' },
    { id: 'basic', label: 'Sliders' },
    { id: 'curves', label: 'Curves' },
    { id: 'wheels', label: 'Wheels' },
    { id: 'hsl', label: 'HSL' },
    { id: 'lut', label: 'LUT' },
  ];

  const isAdvancedActive = hasActiveAdvancedGrade(grade);

  return (
    <div className="space-y-3.5">
      <input
        ref={lutInputRef}
        type="file"
        accept=".cube,text/plain"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            handleCubeFileSelected(f);
            e.target.value = '';
          }
        }}
      />

      {/* Studio Header + Before/After Comparison Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-sm font-semibold text-white">Color Grading Studio</h3>
          <div className="text-[11px] text-[#8f86ad]">
            Clip: {selectedClip.name}
            {isAdvancedActive ? ' · Pro Grade Active' : ''}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowScopes((s) => !s)}
            className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap ${
              showScopes
                ? 'bg-violet-600/25 border-violet-400/50 text-violet-100'
                : 'bg-[#141022] border-white/10 text-[#9d94ba] hover:text-white'
            }`}
          >
            Scopes
          </button>
          <button
            type="button"
            onClick={handleResetAllGrading}
            className="min-h-[34px] px-2.5 rounded-lg bg-white/6 hover:bg-white/10 text-[11px] font-semibold text-[#c7bfe3] flex items-center gap-1 whitespace-nowrap"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset All</span>
          </button>
        </div>
      </div>

      {/* Before / After Comparison Selector */}
      <div className="rounded-xl bg-[#141022] border border-white/10 p-2 flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-[#c7bfe3] whitespace-nowrap pl-1">
          Compare
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onChangeGradeCompareMode('off')}
            className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap ${
              gradeCompareMode === 'off'
                ? 'bg-violet-600 text-white'
                : 'bg-[#08070d] border border-white/10 text-[#9d94ba] hover:text-white'
            }`}
          >
            Graded
          </button>
          <button
            type="button"
            onClick={() =>
              onChangeGradeCompareMode(gradeCompareMode === 'split' ? 'off' : 'split')
            }
            className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap ${
              gradeCompareMode === 'split'
                ? 'bg-violet-600 text-white'
                : 'bg-[#08070d] border border-white/10 text-[#9d94ba] hover:text-white'
            }`}
          >
            <Columns2 className="w-3 h-3" />
            <span>Split Wipe</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onChangeGradeCompareMode(gradeCompareMode === 'original' ? 'off' : 'original')
            }
            className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap ${
              gradeCompareMode === 'original'
                ? 'bg-amber-500/25 border border-amber-400/50 text-amber-100'
                : 'bg-[#08070d] border border-white/10 text-[#9d94ba] hover:text-white'
            }`}
          >
            <Eye className="w-3 h-3" />
            <span>Before</span>
          </button>
        </div>
      </div>

      {/* Live Histogram + Vectorscope */}
      {showScopes && <LiveScopesPanel scopes={scopes} activeCurves={curves} />}

      {/* Studio Sub-Navigation */}
      <div className="flex items-center gap-1 p-1 rounded-xl bg-[#08070d] border border-white/10 overflow-x-auto studio-scroll">
        {SECTION_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSection(tab.id)}
            className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex-1 ${
              section === tab.id
                ? 'bg-violet-600 text-white shadow-[0_0_12px_rgba(139,92,246,0.4)]'
                : 'text-[#9d94ba] hover:text-white hover:bg-white/5'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* SECTION 1: LOOKS (12 Filters + 10 Anime Presets + Custom Saved Presets) */}
      {section === 'looks' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">Filter Presets</span>
            <button
              type="button"
              onClick={() =>
                onApplyFilterToAll(selectedClip.filter, selectedClip.filterIntensity)
              }
              className="text-xs font-semibold text-violet-300 hover:text-violet-200 min-h-[32px] px-2"
            >
              Apply Filter to All
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2">
            {FILTER_PRESETS.map((f) => {
              const active = selectedClip.filter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onUpdateClip(selectedClip.id, { filter: f.id })}
                  className={`min-h-[48px] p-2 rounded-xl border text-left flex items-center gap-2 transition-all ${
                    active
                      ? 'bg-violet-600/20 border-violet-400 text-white'
                      : 'bg-[#141022] border-white/8 text-[#c7bfe3] hover:border-white/25'
                  }`}
                >
                  <span
                    style={{ backgroundColor: f.swatch }}
                    className="w-5 h-5 rounded-md shrink-0 border border-white/20"
                  />
                  <span className="text-xs font-semibold truncate">{f.label}</span>
                </button>
              );
            })}
          </div>

          {selectedClip.filter !== 'none' && (
            <div className="rounded-2xl bg-[#141022] border border-white/8 p-3.5 space-y-1.5">
              <div className="flex justify-between text-xs">
                <span className="text-[#b5add1]">Filter Intensity</span>
                <span className="font-mono-tabular text-violet-300">
                  {selectedClip.filterIntensity}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={selectedClip.filterIntensity}
                onChange={(e) =>
                  onUpdateClip(selectedClip.id, {
                    filterIntensity: Number(e.target.value),
                  })
                }
                className="w-full neon-range"
              />
            </div>
          )}

          {/* 10 Anime Color-Grading Presets */}
          <div className="rounded-2xl bg-[#141022] border border-violet-500/30 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <span className="text-xs font-semibold text-white block">
                  Anime Color-Grading Presets
                </span>
                <span className="text-[10px] text-[#8f86ad]">
                  1-tap curated anime &amp; AMV grades
                </span>
              </div>
              <span className="text-[10px] font-mono-tabular text-violet-300">
                {ANIME_COLOR_GRADE_PRESETS.length} looks
              </span>
            </div>

            <div className="flex items-center gap-1 overflow-x-auto studio-scroll pb-0.5">
              {(['All', 'Neon', 'Cel', 'Moody', 'Warm', 'Retro'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setGradeCategory(cat)}
                  className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-semibold transition-colors shrink-0 ${
                    gradeCategory === cat
                      ? 'bg-violet-600 text-white'
                      : 'bg-[#08070d] border border-white/10 text-[#9d94ba] hover:text-white'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
              {ANIME_COLOR_GRADE_PRESETS.filter(
                (p) => gradeCategory === 'All' || p.category === gradeCategory
              ).map((preset) => (
                <div
                  key={preset.id}
                  className="rounded-xl bg-[#0e0b18] border border-white/8 hover:border-violet-500/45 p-2.5 flex items-center justify-between gap-2.5 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() =>
                      onApplyLookToClip(
                        selectedClip.id,
                        {
                          filter: preset.filter,
                          filterIntensity: preset.filterIntensity,
                          colorGrade: preset.colorGrade,
                        },
                        preset.title
                      )
                    }
                    className="flex-1 min-w-0 flex items-center gap-2.5 text-left"
                  >
                    <span
                      style={{ backgroundColor: preset.swatch }}
                      className="w-6 h-6 rounded-lg shrink-0 border border-white/20 shadow-[0_0_10px_rgba(139,92,246,0.3)]"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs">
                        <span className="font-semibold text-white truncate">{preset.title}</span>
                        <span className="text-[10px] text-[#8f86ad] shrink-0">
                          · {preset.category}
                        </span>
                      </div>
                      <p className="text-[10px] text-[#8f86ad] truncate">{preset.description}</p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onApplyLookToAll(
                        {
                          filter: preset.filter,
                          filterIntensity: preset.filterIntensity,
                          colorGrade: preset.colorGrade,
                        },
                        preset.title
                      )
                    }
                    title={`Apply ${preset.title} to all clips`}
                    className="min-h-[32px] px-2.5 rounded-lg bg-[#19132b] hover:bg-violet-600/30 border border-white/10 text-[10px] font-semibold text-violet-200 shrink-0"
                  >
                    All
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Custom User Presets (Save / Rename / Load / Delete — including Stage E grade) */}
          <div className="rounded-2xl bg-[#161126] border border-violet-500/35 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <span className="text-xs font-semibold text-white block">My Saved Presets</span>
                <span className="text-[10px] text-[#8f86ad]">
                  Saves Sliders, Curves, Wheels, HSL &amp; LUT locally
                </span>
              </div>
              <span className="text-[10px] font-mono-tabular text-violet-300">
                {userPresets.length} saved
              </span>
            </div>

            <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-2.5 space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label="New custom preset name"
                  placeholder="Name your preset (e.g. Purple AMV)"
                  value={newPresetName}
                  onChange={(e) => setNewPresetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      onSaveUserPreset({
                        name: newPresetName.trim() || `Custom Look ${userPresets.length + 1}`,
                        filter: selectedClip.filter,
                        filterIntensity: selectedClip.filterIntensity,
                        colorGrade: grade,
                        animeFx: includeAnimeFxInPreset ? selectedClip.animeFx : undefined,
                        includeAnimeFx: includeAnimeFxInPreset,
                      });
                      setNewPresetName('');
                    }
                  }}
                  className="flex-1 min-w-0 min-h-[38px] px-2.5 rounded-lg bg-[#08070d] border border-white/15 focus:border-violet-500 text-xs text-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    onSaveUserPreset({
                      name: newPresetName.trim() || `Custom Look ${userPresets.length + 1}`,
                      filter: selectedClip.filter,
                      filterIntensity: selectedClip.filterIntensity,
                      colorGrade: grade,
                      animeFx: includeAnimeFxInPreset ? selectedClip.animeFx : undefined,
                      includeAnimeFx: includeAnimeFxInPreset,
                    });
                    setNewPresetName('');
                  }}
                  className="min-h-[38px] px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-xs font-semibold text-white flex items-center gap-1.5 shrink-0"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save</span>
                </button>
              </div>

              <label className="inline-flex items-center gap-2 text-[11px] text-[#c7bfe3] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeAnimeFxInPreset}
                  onChange={(e) => setIncludeAnimeFxInPreset(e.target.checked)}
                  className="accent-violet-500 rounded"
                />
                <span>Also save Clip Anime FX (speedlines, aura, neon glow)</span>
              </label>
            </div>

            {userPresets.length === 0 ? (
              <p className="text-[11px] text-[#8f86ad]">
                No custom presets yet. Adjust sliders, curves, wheels, or LUTs and tap Save.
              </p>
            ) : (
              <div className="space-y-1.5">
                {userPresets.map((preset) => {
                  const swatchColor =
                    FILTER_PRESETS.find((f) => f.id === preset.filter)?.swatch ?? '#8b5cf6';
                  const isEditing = renamingPresetId === preset.id;
                  const hasProGrade = hasActiveAdvancedGrade(preset.colorGrade);
                  return (
                    <div
                      key={preset.id}
                      className="rounded-xl bg-[#0e0b18] border border-white/8 p-2.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span
                            style={{ backgroundColor: swatchColor }}
                            className="w-4 h-4 rounded-md shrink-0 border border-white/20"
                          />
                          {isEditing ? (
                            <div className="flex items-center gap-1 flex-1 min-w-0">
                              <input
                                type="text"
                                autoFocus
                                aria-label="Rename custom preset"
                                value={renamePresetValue}
                                onChange={(e) => setRenamePresetValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && renamePresetValue.trim()) {
                                    onRenameUserPreset(preset.id, renamePresetValue.trim());
                                    setRenamingPresetId(null);
                                  }
                                  if (e.key === 'Escape') {
                                    setRenamingPresetId(null);
                                  }
                                }}
                                className="flex-1 min-w-0 px-2 py-1 rounded bg-[#08070d] border border-violet-500 text-xs text-white focus:outline-none"
                              />
                              <button
                                type="button"
                                aria-label="Save preset name"
                                onClick={() => {
                                  if (renamePresetValue.trim()) {
                                    onRenameUserPreset(preset.id, renamePresetValue.trim());
                                  }
                                  setRenamingPresetId(null);
                                }}
                                className="min-h-[30px] min-w-[30px] rounded bg-emerald-600/80 text-white flex items-center justify-center"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Cancel rename"
                                onClick={() => setRenamingPresetId(null)}
                                className="min-h-[30px] min-w-[30px] rounded bg-white/10 text-[#c7bfe3] flex items-center justify-center"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-semibold text-white truncate">
                                {preset.name}
                              </div>
                              <div className="text-[10px] text-[#8f86ad] truncate">
                                {FILTER_PRESETS.find((f) => f.id === preset.filter)?.label ??
                                  preset.filter}{' '}
                                · {hasProGrade ? 'Pro Studio Grade' : 'Basic Grade'}
                                {preset.includeAnimeFx && preset.animeFx ? ' · FX' : ''}
                              </div>
                            </div>
                          )}
                        </div>

                        {!isEditing && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                onApplyLookToClip(
                                  selectedClip.id,
                                  {
                                    filter: preset.filter,
                                    filterIntensity: preset.filterIntensity,
                                    colorGrade: preset.colorGrade,
                                    animeFx: preset.includeAnimeFx ? preset.animeFx : undefined,
                                  },
                                  preset.name
                                )
                              }
                              className="min-h-[32px] px-2.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-[11px] font-semibold text-white"
                            >
                              Load
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onApplyLookToAll(
                                  {
                                    filter: preset.filter,
                                    filterIntensity: preset.filterIntensity,
                                    colorGrade: preset.colorGrade,
                                    animeFx: preset.includeAnimeFx ? preset.animeFx : undefined,
                                  },
                                  preset.name
                                )
                              }
                              className="min-h-[32px] px-2 rounded-lg bg-[#19132b] hover:bg-violet-600/30 border border-white/10 text-[10px] font-semibold text-violet-200"
                            >
                              All
                            </button>
                            <button
                              type="button"
                              aria-label={`Rename ${preset.name}`}
                              onClick={() => {
                                setRenamingPresetId(preset.id);
                                setRenamePresetValue(preset.name);
                              }}
                              className="min-h-[32px] min-w-[32px] rounded-lg bg-white/5 hover:bg-white/10 text-[#c7bfe3] flex items-center justify-center"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${preset.name}`}
                              onClick={() => onDeleteUserPreset(preset.id)}
                              className="min-h-[32px] min-w-[32px] rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 flex items-center justify-center"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SECTION 2: 12 CLASSIC COLOR GRADING SLIDERS */}
      {section === 'basic' && (
        <div className="rounded-2xl bg-[#141022] border border-white/8 p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-violet-400" />
              <span>12 Pro Color Sliders</span>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onApplyColorGradeToAll(grade)}
                className="text-[11px] font-semibold text-violet-300 hover:text-violet-200 px-2 py-1 rounded-lg bg-violet-500/10"
              >
                Apply All
              </button>
              <button
                type="button"
                onClick={() =>
                  commitGrade({
                    ...DEFAULT_COLOR_GRADE,
                    curves: grade.curves,
                    colorWheels: grade.colorWheels,
                    hsl: grade.hsl,
                    lut: grade.lut,
                  })
                }
                className="text-[11px] font-semibold text-[#9d94ba] hover:text-white flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Sliders</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {COLOR_GRADE_CONTROLS.map((ctrl) => {
              const val = grade[ctrl.key] ?? 0;
              return (
                <div
                  key={ctrl.key}
                  className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1"
                >
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#d8d0f2] font-medium">{ctrl.label}</span>
                    <span className="font-mono-tabular text-violet-300">
                      {val > 0 && ctrl.min < 0 ? `+${val}` : val}
                      {ctrl.unit ?? ''}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={ctrl.min}
                    max={ctrl.max}
                    value={val}
                    onChange={(e) => commitGrade({ [ctrl.key]: Number(e.target.value) })}
                    className="w-full neon-range"
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SECTION 3: RGB CURVES */}
      {section === 'curves' && (
        <div className="space-y-2.5">
          <RgbCurvesEditor
            curves={curves}
            onChange={(nextCurves) => commitGrade({ curves: nextCurves })}
          />
          <button
            type="button"
            onClick={() => onApplyColorGradeToAll(grade)}
            className="w-full min-h-[38px] rounded-xl bg-violet-600/20 hover:bg-violet-600/30 border border-violet-500/35 text-xs font-semibold text-violet-200"
          >
            Apply Full Color Grade to All Clips
          </button>
        </div>
      )}

      {/* SECTION 4: 3-WAY COLOR WHEELS */}
      {section === 'wheels' && (
        <div className="rounded-2xl bg-[#141022] border border-white/10 p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">3-Way Color Wheels</span>
            <button
              type="button"
              onClick={() => commitGrade({ colorWheels: DEFAULT_COLOR_WHEELS })}
              className="text-[11px] font-semibold text-[#9d94ba] hover:text-white flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset Wheels</span>
            </button>
          </div>

          <div className="flex items-center gap-1 overflow-x-auto studio-scroll">
            {(
              [
                { id: 'all', label: 'All 3' },
                { id: 'shadows', label: 'Shadows' },
                { id: 'midtones', label: 'Midtones' },
                { id: 'highlights', label: 'Highlights' },
              ] as const
            ).map((wt) => (
              <button
                key={wt.id}
                type="button"
                onClick={() => setActiveWheelTab(wt.id)}
                className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  activeWheelTab === wt.id
                    ? 'bg-violet-600 text-white'
                    : 'bg-[#08070d] border border-white/10 text-[#9d94ba] hover:text-white'
                }`}
              >
                {wt.label}
              </button>
            ))}
          </div>

          <div
            className={`grid gap-2.5 ${
              activeWheelTab === 'all'
                ? 'grid-cols-1 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3'
                : 'grid-cols-1'
            }`}
          >
            {(activeWheelTab === 'all' || activeWheelTab === 'shadows') && (
              <SingleColorWheel
                title="Shadows"
                value={wheels.shadows}
                onChange={(next) =>
                  commitGrade({ colorWheels: { ...wheels, shadows: next } })
                }
              />
            )}
            {(activeWheelTab === 'all' || activeWheelTab === 'midtones') && (
              <SingleColorWheel
                title="Midtones"
                value={wheels.midtones}
                onChange={(next) =>
                  commitGrade({ colorWheels: { ...wheels, midtones: next } })
                }
              />
            )}
            {(activeWheelTab === 'all' || activeWheelTab === 'highlights') && (
              <SingleColorWheel
                title="Highlights"
                value={wheels.highlights}
                onChange={(next) =>
                  commitGrade({ colorWheels: { ...wheels, highlights: next } })
                }
              />
            )}
          </div>
        </div>
      )}

      {/* SECTION 5: MASTER + SELECTIVE 6-BAND HSL */}
      {section === 'hsl' && (
        <div className="rounded-2xl bg-[#141022] border border-white/10 p-3.5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">HSL Color Mixer</span>
            <button
              type="button"
              onClick={() =>
                commitGrade({
                  hue: 0,
                  saturation: 0,
                  hsl: { luminance: 0, bands: DEFAULT_HSL_BANDS },
                })
              }
              className="text-[11px] font-semibold text-[#9d94ba] hover:text-white flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset HSL</span>
            </button>
          </div>

          {/* Master HSL */}
          <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-3 space-y-2.5">
            <span className="text-[11px] font-semibold text-[#c7bfe3] block">Master HSL</span>
            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#d8d0f2]">Master Hue</span>
                <span className="font-mono-tabular text-violet-300">
                  {grade.hue > 0 ? `+${grade.hue}°` : `${grade.hue}°`}
                </span>
              </div>
              <input
                type="range"
                min={-180}
                max={180}
                value={grade.hue}
                onChange={(e) => commitGrade({ hue: Number(e.target.value) })}
                className="w-full neon-range"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#d8d0f2]">Master Saturation</span>
                <span className="font-mono-tabular text-violet-300">
                  {grade.saturation > 0 ? `+${grade.saturation}` : grade.saturation}
                </span>
              </div>
              <input
                type="range"
                min={-100}
                max={100}
                value={grade.saturation}
                onChange={(e) => commitGrade({ saturation: Number(e.target.value) })}
                className="w-full neon-range"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#d8d0f2]">Master Luminance</span>
                <span className="font-mono-tabular text-violet-300">
                  {hsl.luminance > 0 ? `+${hsl.luminance}` : hsl.luminance}
                </span>
              </div>
              <input
                type="range"
                min={-100}
                max={100}
                value={hsl.luminance}
                onChange={(e) =>
                  commitGrade({
                    hsl: { ...hsl, luminance: Number(e.target.value) },
                  })
                }
                className="w-full neon-range"
              />
            </div>
          </div>

          {/* 6 Selective Color Range Bands */}
          <div className="space-y-2.5">
            <span className="text-[11px] font-semibold text-[#c7bfe3] block">
              Selective Color Channels
            </span>
            <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-3 gap-1.5">
              {HSL_BAND_ORDER.map((bandId) => {
                const meta = HSL_BAND_META[bandId];
                const adj = hsl.bands[bandId];
                const active = selectedHslBand === bandId;
                const modified =
                  Math.abs(adj.hue) > 0 ||
                  Math.abs(adj.saturation) > 0 ||
                  Math.abs(adj.luminance) > 0;
                return (
                  <button
                    key={bandId}
                    type="button"
                    onClick={() => setSelectedHslBand(bandId)}
                    className={`min-h-[36px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                      active
                        ? 'bg-violet-600/25 border-violet-400 text-white'
                        : 'bg-[#08070d] border-white/10 text-[#b5add1] hover:text-white'
                    }`}
                  >
                    <span
                      style={{ backgroundColor: meta.swatch }}
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                    />
                    <span className="truncate">{meta.label}</span>
                    {modified && <span className="text-violet-300">*</span>}
                  </button>
                );
              })}
            </div>

            <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-3 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-white">
                  {HSL_BAND_META[selectedHslBand].label} Range
                </span>
                <button
                  type="button"
                  onClick={() =>
                    commitGrade({
                      hsl: {
                        ...hsl,
                        bands: {
                          ...hsl.bands,
                          [selectedHslBand]: { hue: 0, saturation: 0, luminance: 0 },
                        },
                      },
                    })
                  }
                  className="text-[11px] font-semibold text-[#9d94ba] hover:text-white"
                >
                  Reset Band
                </button>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#d8d0f2]">Hue Shift</span>
                  <span className="font-mono-tabular text-violet-300">
                    {currentBandAdj.hue > 0 ? `+${currentBandAdj.hue}°` : `${currentBandAdj.hue}°`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-60}
                  max={60}
                  value={currentBandAdj.hue}
                  onChange={(e) =>
                    commitGrade({
                      hsl: {
                        ...hsl,
                        bands: {
                          ...hsl.bands,
                          [selectedHslBand]: { ...currentBandAdj, hue: Number(e.target.value) },
                        },
                      },
                    })
                  }
                  className="w-full neon-range"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#d8d0f2]">Saturation</span>
                  <span className="font-mono-tabular text-violet-300">
                    {currentBandAdj.saturation > 0
                      ? `+${currentBandAdj.saturation}`
                      : currentBandAdj.saturation}
                  </span>
                </div>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  value={currentBandAdj.saturation}
                  onChange={(e) =>
                    commitGrade({
                      hsl: {
                        ...hsl,
                        bands: {
                          ...hsl.bands,
                          [selectedHslBand]: {
                            ...currentBandAdj,
                            saturation: Number(e.target.value),
                          },
                        },
                      },
                    })
                  }
                  className="w-full neon-range"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#d8d0f2]">Luminance</span>
                  <span className="font-mono-tabular text-violet-300">
                    {currentBandAdj.luminance > 0
                      ? `+${currentBandAdj.luminance}`
                      : currentBandAdj.luminance}
                  </span>
                </div>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  value={currentBandAdj.luminance}
                  onChange={(e) =>
                    commitGrade({
                      hsl: {
                        ...hsl,
                        bands: {
                          ...hsl.bands,
                          [selectedHslBand]: {
                            ...currentBandAdj,
                            luminance: Number(e.target.value),
                          },
                        },
                      },
                    })
                  }
                  className="w-full neon-range"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 6: 3D LUT IMPORT (.cube) WITH VALIDATION & PREVIEW */}
      {section === 'lut' && (
        <div className="rounded-2xl bg-[#141022] border border-white/10 p-3.5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="text-xs font-semibold text-white block">3D LUT (.cube)</span>
              <span className="text-[10px] text-[#8f86ad]">
                Standard Adobe/DaVinci .cube validated &amp; GPU-accelerated
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => lutInputRef.current?.click()}
            className="w-full min-h-[46px] rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.35)] transition-colors"
          >
            <Upload className="w-4 h-4" />
            <span>{grade.lut ? 'Replace .cube LUT File' : 'Import .cube LUT File'}</span>
          </button>

          {lutError && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/40 p-2.5 flex items-start gap-2 text-xs text-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{lutError}</span>
            </div>
          )}

          {grade.lut ? (
            <div className="rounded-xl bg-[#0e0b18] border border-violet-500/35 p-3 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileCode2 className="w-4 h-4 text-violet-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white truncate">
                      {grade.lut.name}
                    </div>
                    <div className="text-[10px] font-mono-tabular text-[#8f86ad]">
                      {grade.lut.originalSize}³ parsed · {grade.lut.size}³ active
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => commitGrade({ lut: null })}
                  className="min-h-[30px] px-2.5 rounded-lg bg-rose-500/12 hover:bg-rose-500/20 border border-rose-500/30 text-[11px] font-semibold text-rose-200 shrink-0"
                >
                  Remove
                </button>
              </div>

              <LutPreviewStrip lut={grade.lut} />

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#d8d0f2]">LUT Intensity</span>
                  <span className="font-mono-tabular text-violet-300">
                    {grade.lut.intensity}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={grade.lut.intensity}
                  onChange={(e) =>
                    commitGrade({
                      lut: grade.lut
                        ? { ...grade.lut, intensity: Number(e.target.value) }
                        : null,
                    })
                  }
                  className="w-full neon-range"
                />
              </div>

              <button
                type="button"
                onClick={() => onApplyColorGradeToAll(grade)}
                className="w-full min-h-[36px] rounded-lg bg-[#19132b] hover:bg-violet-600/30 border border-white/10 text-[11px] font-semibold text-violet-200"
              >
                Apply Grade + LUT to All Clips
              </button>
            </div>
          ) : (
            <p className="text-[11px] text-[#8f86ad]">
              Import any `.cube` 1D or 3D LUT from your device. Oversized cubes (33³ / 65³) are safely compacted for mobile GPU rendering and export.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
