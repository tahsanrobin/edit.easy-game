import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Circle,
  Diamond,
  EyeOff,
  Hexagon,
  Layers,
  Pipette,
  Plus,
  RotateCcw,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  ChromaKeySettings,
  ClipBlendMode,
  ClipKeyframe,
  ClipMaskSettings,
  ClipMaskShape,
  MaskPoint,
  VideoClip,
} from '../../types/editor';
import {
  CLIP_BLEND_MODES,
  DEFAULT_CHROMA_KEY,
  DEFAULT_CLIP_MASK,
  POLYGON_MASK_PRESETS,
} from '../../data/presets';
import {
  cloneChromaKey,
  cloneClipMask,
  normalizeClipBlendMode,
} from '../../services/compositingEngine';
import {
  evaluateClipKeyframes,
  evaluateClipMask,
  getClipDuration,
} from '../../services/videoCompositor';

export type CompositingStudioSection = 'chroma' | 'mask' | 'blend';

interface VfxCompositingStudioProps {
  section: CompositingStudioSection;
  selectedClip: VideoClip | null;
  selectedClipStartTime: number;
  currentTime: number;
  isEyedropperActive?: boolean;
  onToggleEyedropper?: () => void;
  onSeek: (time: number) => void;
  onUpdateClip: (clipId: string, patch: Partial<VideoClip>) => void;
  onUpsertKeyframe: (clipId: string, keyframe: ClipKeyframe) => void;
  onDeleteKeyframe: (clipId: string, keyframeId: string) => void;
}

const CHROMA_PRESET_COLORS = [
  { label: 'Chroma Green', hex: '#00b140' },
  { label: 'Pure Green', hex: '#00ff00' },
  { label: 'Blue Screen', hex: '#0047bb' },
  { label: 'Cyan Key', hex: '#00a8b5' },
  { label: 'Magenta', hex: '#d946ef' },
];

const BLEND_DESCRIPTIONS: Record<string, string> = {
  normal: 'Standard opaque layer compositing',
  screen: 'Brightens highlights & drops pure blacks',
  multiply: 'Darkens using clip luminance for shadows',
  overlay: 'Boosts contrast by mixing darks & lights',
  add: 'Additive glow for sparks, lasers & energy aura',
  darken: 'Keeps the darker pixel at each coordinate',
  lighten: 'Keeps the brighter pixel at each coordinate',
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export const VfxCompositingStudio: React.FC<VfxCompositingStudioProps> = ({
  section,
  selectedClip,
  selectedClipStartTime,
  currentTime,
  isEyedropperActive = false,
  onToggleEyedropper,
  onSeek,
  onUpdateClip,
  onUpsertKeyframe,
  onDeleteKeyframe,
}) => {
  const polySvgRef = useRef<SVGSVGElement>(null);
  const draggingVertexRef = useRef<number | null>(null);
  const [selectedVertexIdx, setSelectedVertexIdx] = useState(0);

  const clipDur = selectedClip ? getClipDuration(selectedClip) : 0;
  const clipLocalTime = useMemo(() => {
    if (!selectedClip) return 0;
    const raw = currentTime - selectedClipStartTime;
    return Number(clamp(raw, 0, clipDur).toFixed(2));
  }, [selectedClip, currentTime, selectedClipStartTime, clipDur]);

  if (!selectedClip) {
    return (
      <div className="rounded-2xl bg-[#141022] border border-white/8 p-5 text-center space-y-1.5">
        <p className="text-xs font-semibold text-white">No Video Clip Selected</p>
        <p className="text-[11px] text-[#8f86ad]">
          Select a clip on tracks V1–V4 in the timeline to configure Chroma Key, Masking, or Blend Modes.
        </p>
      </div>
    );
  }

  // ---------- Resolved Chroma Key ----------
  const chromaKey: ChromaKeySettings = {
    ...DEFAULT_CHROMA_KEY,
    ...(selectedClip.chromaKey ?? {}),
  };

  const updateChromaKey = (patch: Partial<ChromaKeySettings>) => {
    const next: ChromaKeySettings = {
      ...chromaKey,
      ...patch,
    };
    onUpdateClip(selectedClip.id, { chromaKey: cloneChromaKey(next) });
  };

  // ---------- Resolved Mask & Mask Keyframes ----------
  const baseMask: ClipMaskSettings = {
    ...DEFAULT_CLIP_MASK,
    ...(selectedClip.mask ?? {}),
    polygonPoints:
      selectedClip.mask?.polygonPoints && selectedClip.mask.polygonPoints.length >= 3
        ? selectedClip.mask.polygonPoints.map((p) => ({ ...p }))
        : DEFAULT_CLIP_MASK.polygonPoints!.map((p) => ({ ...p })),
  };

  const liveEvaluatedMask = evaluateClipMask(selectedClip, clipLocalTime) ?? baseMask;
  const sortedKeyframes = [...(selectedClip.keyframes ?? [])].sort((a, b) => a.time - b.time);
  const activeKf =
    sortedKeyframes.find((kf) => Math.abs(kf.time - clipLocalTime) <= 0.08) ?? null;

  const updateMask = (patch: Partial<ClipMaskSettings>, alsoUpdateKeyframe = true) => {
    const nextMask: ClipMaskSettings = {
      ...baseMask,
      ...patch,
    };
    onUpdateClip(selectedClip.id, { mask: cloneClipMask(nextMask) });

    // If the playhead is currently parked on a keyframe (or mask keyframes exist and user scrubs a mask param), keep active keyframe synced
    if (alsoUpdateKeyframe && activeKf) {
      onUpsertKeyframe(selectedClip.id, {
        ...activeKf,
        maskCenterX: Math.round(nextMask.centerX),
        maskCenterY: Math.round(nextMask.centerY),
        maskWidth: Math.round(nextMask.width),
        maskHeight: Math.round(nextMask.height),
        maskRotation: Math.round(nextMask.rotation),
        maskFeather: Math.round(nextMask.feather),
        maskOpacity: Math.round(nextMask.opacity),
      });
    }
  };

  const commitMaskKeyframeAtPlayhead = (overrideMask?: Partial<ClipMaskSettings>) => {
    const transform = evaluateClipKeyframes(selectedClip, clipLocalTime);
    const m = {
      centerX: overrideMask?.centerX ?? liveEvaluatedMask.centerX,
      centerY: overrideMask?.centerY ?? liveEvaluatedMask.centerY,
      width: overrideMask?.width ?? liveEvaluatedMask.width,
      height: overrideMask?.height ?? liveEvaluatedMask.height,
      rotation: overrideMask?.rotation ?? liveEvaluatedMask.rotation,
      feather: overrideMask?.feather ?? liveEvaluatedMask.feather,
      opacity: overrideMask?.opacity ?? liveEvaluatedMask.opacity,
    };
    const kf: ClipKeyframe = {
      id: activeKf?.id ?? `kf_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      time: activeKf ? activeKf.time : clipLocalTime,
      positionX: activeKf?.positionX ?? Number(transform.positionX.toFixed(0)),
      positionY: activeKf?.positionY ?? Number(transform.positionY.toFixed(0)),
      scale: activeKf?.scale ?? Number(transform.scale.toFixed(0)),
      rotation: activeKf?.rotation ?? Number(transform.rotation.toFixed(0)),
      opacity: activeKf?.opacity ?? Number(transform.opacity.toFixed(0)),
      easing: activeKf?.easing ?? 'ease_out',
      maskCenterX: Number(m.centerX.toFixed(1)),
      maskCenterY: Number(m.centerY.toFixed(1)),
      maskWidth: Number(m.width.toFixed(1)),
      maskHeight: Number(m.height.toFixed(1)),
      maskRotation: Number(m.rotation.toFixed(1)),
      maskFeather: Number(m.feather.toFixed(1)),
      maskOpacity: Number(m.opacity.toFixed(1)),
    };
    onUpsertKeyframe(selectedClip.id, kf);
  };

  const applyMaskPresetAnimation = (preset: 'iris_open' | 'reveal_wipe' | 'rotate_sweep') => {
    const dur = Math.max(0.5, Number(clipDur.toFixed(2)));
    const ts = Date.now();
    const baseShape: ClipMaskShape =
      baseMask.shape === 'none'
        ? preset === 'iris_open'
          ? 'circle'
          : 'rectangle'
        : baseMask.shape;

    let k0: ClipKeyframe;
    let k1: ClipKeyframe;

    if (preset === 'iris_open') {
      k0 = {
        id: `kf_${ts}_m0`,
        time: 0,
        positionX: 0,
        positionY: 0,
        scale: 100,
        rotation: 0,
        opacity: 100,
        easing: 'ease_out',
        maskCenterX: 50,
        maskCenterY: 50,
        maskWidth: 10,
        maskHeight: 10,
        maskRotation: 0,
        maskFeather: 16,
        maskOpacity: 100,
      };
      k1 = {
        ...k0,
        id: `kf_${ts}_m1`,
        time: dur,
        maskWidth: 120,
        maskHeight: 120,
        maskFeather: 6,
      };
    } else if (preset === 'reveal_wipe') {
      k0 = {
        id: `kf_${ts}_m0`,
        time: 0,
        positionX: 0,
        positionY: 0,
        scale: 100,
        rotation: 0,
        opacity: 100,
        easing: 'ease_in_out',
        maskCenterX: 0,
        maskCenterY: 50,
        maskWidth: 12,
        maskHeight: 110,
        maskRotation: 0,
        maskFeather: 14,
        maskOpacity: 100,
      };
      k1 = {
        ...k0,
        id: `kf_${ts}_m1`,
        time: dur,
        maskCenterX: 50,
        maskWidth: 115,
        maskFeather: 4,
      };
    } else {
      k0 = {
        id: `kf_${ts}_m0`,
        time: 0,
        positionX: 0,
        positionY: 0,
        scale: 100,
        rotation: 0,
        opacity: 100,
        easing: 'ease_in_out',
        maskCenterX: 50,
        maskCenterY: 50,
        maskWidth: 55,
        maskHeight: 55,
        maskRotation: -45,
        maskFeather: 10,
        maskOpacity: 100,
      };
      k1 = {
        ...k0,
        id: `kf_${ts}_m1`,
        time: dur,
        maskWidth: 85,
        maskHeight: 85,
        maskRotation: 45,
      };
    }

    onUpdateClip(selectedClip.id, {
      mask: cloneClipMask({
        ...baseMask,
        shape: baseShape,
      }),
      keyframes: [k0, k1],
    });
  };

  // ---------- Interactive Polygon Point Dragging ----------
  const updatePolygonPointFromPointer = (idx: number, clientX: number, clientY: number) => {
    const svg = polySvgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = clamp((clientX - rect.left) / rect.width, 0.03, 0.97);
    const ny = clamp((clientY - rect.top) / rect.height, 0.03, 0.97);
    const nextPts = (baseMask.polygonPoints ?? DEFAULT_CLIP_MASK.polygonPoints!).map((pt, i) =>
      i === idx
        ? { x: Number(nx.toFixed(3)), y: Number(ny.toFixed(3)) }
        : pt
    );
    updateMask({ polygonPoints: nextPts }, false);
  };

  const handleAddPolygonVertex = () => {
    const pts = baseMask.polygonPoints ?? DEFAULT_CLIP_MASK.polygonPoints!;
    if (pts.length >= 12) return;
    const curIdx = clamp(selectedVertexIdx, 0, pts.length - 1);
    const nextIdx = (curIdx + 1) % pts.length;
    const mid: MaskPoint = {
      x: Number(((pts[curIdx].x + pts[nextIdx].x) * 0.5).toFixed(3)),
      y: Number(((pts[curIdx].y + pts[nextIdx].y) * 0.5).toFixed(3)),
    };
    const nextPts = [...pts.slice(0, curIdx + 1), mid, ...pts.slice(curIdx + 1)];
    setSelectedVertexIdx(curIdx + 1);
    updateMask({ polygonPoints: nextPts }, false);
  };

  const handleRemovePolygonVertex = () => {
    const pts = baseMask.polygonPoints ?? DEFAULT_CLIP_MASK.polygonPoints!;
    if (pts.length <= 3) return;
    const removeIdx = clamp(selectedVertexIdx, 0, pts.length - 1);
    const nextPts = pts.filter((_, i) => i !== removeIdx);
    setSelectedVertexIdx(Math.max(0, removeIdx - 1));
    updateMask({ polygonPoints: nextPts }, false);
  };

  // ---------- Section 1: Chroma Key Studio ----------
  if (section === 'chroma') {
    return (
      <div className="space-y-3.5">
        <div className="rounded-2xl bg-[#161126] border border-violet-500/40 p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="font-display text-sm font-semibold text-white">Chroma Key Studio</h4>
              <p className="text-[11px] text-[#9d94ba]">
                Green/blue screen removal with spill suppression &amp; edge feather
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => updateChromaKey({ enabled: !chromaKey.enabled })}
                className={`min-h-[36px] px-3 rounded-xl text-xs font-semibold transition-all ${
                  chromaKey.enabled
                    ? 'bg-emerald-500/20 border border-emerald-400/60 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.28)]'
                    : 'bg-[#08070d] border border-white/15 text-[#c7bfe3]'
                }`}
              >
                {chromaKey.enabled ? 'Key Active' : 'Enable Key'}
              </button>
              <button
                type="button"
                aria-label="Reset chroma key"
                onClick={() =>
                  onUpdateClip(selectedClip.id, {
                    chromaKey: cloneChromaKey(DEFAULT_CHROMA_KEY),
                  })
                }
                className="min-h-[36px] min-w-[36px] rounded-xl bg-[#08070d] border border-white/10 text-[#9d94ba] hover:text-white flex items-center justify-center"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Color Picker, Presets & Eyedropper */}
          <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#d8d0f2]">Key Screen Color</span>
              <span className="font-mono-tabular text-[11px] text-violet-300 uppercase">
                {chromaKey.keyColor}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label
                className="min-h-[38px] px-2.5 rounded-xl bg-[#161126] border border-white/15 flex items-center gap-2 cursor-pointer"
                title="Custom screen color picker"
              >
                <span
                  className="w-5 h-5 rounded-md border border-white/40 shrink-0"
                  style={{ backgroundColor: chromaKey.keyColor }}
                />
                <span className="text-[11px] font-semibold text-white">Pick Hex</span>
                <input
                  type="color"
                  aria-label="Chroma key custom color"
                  value={chromaKey.keyColor}
                  onChange={(e) =>
                    updateChromaKey({ enabled: true, keyColor: e.target.value })
                  }
                  className="sr-only"
                />
              </label>

              {onToggleEyedropper && (
                <button
                  type="button"
                  onClick={onToggleEyedropper}
                  className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition-all ${
                    isEyedropperActive
                      ? 'bg-emerald-500/25 border-emerald-400 text-emerald-100 shadow-[0_0_12px_rgba(16,185,129,0.35)]'
                      : 'bg-[#161126] hover:bg-[#221a3b] border-violet-500/35 text-violet-200'
                  }`}
                >
                  <Pipette className="w-3.5 h-3.5" />
                  <span>{isEyedropperActive ? 'Tap Preview Now...' : 'Eyedropper'}</span>
                </button>
              )}

              <div className="flex items-center gap-1.5 ml-auto">
                {CHROMA_PRESET_COLORS.map((preset) => {
                  const selected =
                    chromaKey.keyColor.toLowerCase() === preset.hex.toLowerCase();
                  return (
                    <button
                      key={preset.hex}
                      type="button"
                      title={preset.label}
                      aria-label={preset.label}
                      onClick={() => updateChromaKey({ enabled: true, keyColor: preset.hex })}
                      style={{ backgroundColor: preset.hex }}
                      className={`w-7 h-7 rounded-full border-2 transition-transform ${
                        selected ? 'border-white scale-110' : 'border-white/25'
                      }`}
                    />
                  );
                })}
              </div>
            </div>
          </div>

          {/* Chroma Key Matte Sliders */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {(
              [
                { key: 'similarity', label: 'Similarity' },
                { key: 'smoothness', label: 'Smoothness' },
                { key: 'edgeFeather', label: 'Edge Feather' },
                { key: 'spillSuppression', label: 'Spill Suppression' },
              ] as const
            ).map((ctrl) => (
              <div
                key={ctrl.key}
                className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1"
              >
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#d8d0f2] font-medium">{ctrl.label}</span>
                  <span className="font-mono-tabular text-violet-300">
                    {chromaKey[ctrl.key]}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={chromaKey[ctrl.key]}
                  onChange={(e) =>
                    updateChromaKey({ enabled: true, [ctrl.key]: Number(e.target.value) })
                  }
                  className="w-full neon-range"
                />
              </div>
            ))}
          </div>

          <div className="text-[11px] text-[#9d94ba] bg-[#0b0815] rounded-xl px-3 py-2 border border-white/6">
            {chromaKey.enabled
              ? `Live GPU Chroma matte active on ${selectedClip.track ?? 'V1'} (${selectedClip.name}). Place overlay clips on V2–V4 above a background scene for instant green-screen compositing.`
              : 'Enable Key or adjust any slider above to remove solid screen backgrounds in real time.'}
          </div>
        </div>
      </div>
    );
  }

  // ---------- Section 2: Masking Studio ----------
  if (section === 'mask') {
    const maskKeyframes = sortedKeyframes.filter(
      (k) => k.maskCenterX !== undefined || k.maskWidth !== undefined || k.maskRotation !== undefined
    );
    const prevKf = [...sortedKeyframes].reverse().find((k) => k.time < clipLocalTime - 0.08);
    const nextKf = sortedKeyframes.find((k) => k.time > clipLocalTime + 0.08);
    const pts = baseMask.polygonPoints ?? DEFAULT_CLIP_MASK.polygonPoints!;
    const polyPointsAttr = pts.map((p) => `${(p.x * 200).toFixed(1)},${(p.y * 120).toFixed(1)}`).join(' ');

    return (
      <div className="space-y-3.5">
        <div className="rounded-2xl bg-[#161126] border border-violet-500/40 p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="font-display text-sm font-semibold text-white">Masking Studio</h4>
              <p className="text-[11px] text-[#9d94ba]">
                Circle, rectangle &amp; custom polygon cutouts with keyframed animation
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                onUpdateClip(selectedClip.id, { mask: cloneClipMask(DEFAULT_CLIP_MASK) })
              }
              className="min-h-[34px] px-2.5 rounded-lg bg-[#08070d] border border-white/10 text-[11px] font-semibold text-[#c7bfe3] hover:text-white flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset</span>
            </button>
          </div>

          {/* Shape Selector */}
          <div className="grid grid-cols-4 gap-1.5">
            {(
              [
                { id: 'none', label: 'None', icon: EyeOff },
                { id: 'circle', label: 'Circle', icon: Circle },
                { id: 'rectangle', label: 'Rect', icon: Square },
                { id: 'polygon', label: 'Polygon', icon: Hexagon },
              ] as Array<{ id: ClipMaskShape; label: string; icon: React.ComponentType<{ className?: string }> }>
            ).map((item) => {
              const Icon = item.icon;
              const active = baseMask.shape === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => updateMask({ shape: item.id }, false)}
                  className={`min-h-[42px] px-2 rounded-xl border text-xs font-semibold flex flex-col items-center justify-center gap-1 transition-all ${
                    active
                      ? 'bg-violet-600 text-white border-violet-400 shadow-[0_0_14px_rgba(139,92,246,0.45)]'
                      : 'bg-[#0b0815] border-white/10 text-[#b5add1] hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="text-[11px]">{item.label}</span>
                </button>
              );
            })}
          </div>

          {baseMask.shape !== 'none' && (
            <>
              {/* Invert Toggle + Active Summary */}
              <div className="flex items-center justify-between gap-2 rounded-xl bg-[#0e0b18] border border-white/8 px-3 py-2">
                <span className="text-xs font-medium text-[#d8d0f2]">Invert Mask Cutout</span>
                <button
                  type="button"
                  onClick={() => updateMask({ invert: !baseMask.invert }, false)}
                  className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                    baseMask.invert
                      ? 'bg-violet-600 text-white'
                      : 'bg-[#161126] border border-white/12 text-[#b5add1]'
                  }`}
                >
                  {baseMask.invert ? 'Inverted' : 'Normal'}
                </button>
              </div>

              {/* Custom Polygon Editor */}
              {baseMask.shape === 'polygon' && (
                <div className="rounded-xl bg-[#0e0b18] border border-violet-500/30 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">
                      Custom Polygon Points ({pts.length})
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={pts.length >= 12}
                        onClick={handleAddPolygonVertex}
                        className="min-h-[30px] px-2 rounded-lg bg-violet-600/25 border border-violet-500/45 text-[11px] font-semibold text-violet-100 disabled:opacity-40 flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Add Pt</span>
                      </button>
                      <button
                        type="button"
                        disabled={pts.length <= 3}
                        onClick={handleRemovePolygonVertex}
                        className="min-h-[30px] px-2 rounded-lg bg-rose-500/15 border border-rose-500/35 text-[11px] font-semibold text-rose-200 disabled:opacity-40 flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Del</span>
                      </button>
                    </div>
                  </div>

                  {/* Quick Polygon Presets */}
                  <div className="grid grid-cols-5 gap-1">
                    {POLYGON_MASK_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setSelectedVertexIdx(0);
                          updateMask(
                            { polygonPoints: preset.points.map((p) => ({ ...p })) },
                            false
                          );
                        }}
                        className="min-h-[32px] rounded-lg bg-[#161126] hover:bg-[#231b3d] border border-white/10 text-[10px] font-semibold text-[#d8d0f2]"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  {/* Interactive Touch Polygon Editor Canvas */}
                  <div className="rounded-xl bg-[#08070d] border border-white/10 p-1.5">
                    <svg
                      ref={polySvgRef}
                      viewBox="0 0 200 120"
                      className="w-full h-36 touch-none select-none rounded-lg"
                      onPointerMove={(e) => {
                        if (draggingVertexRef.current === null) return;
                        e.preventDefault();
                        updatePolygonPointFromPointer(
                          draggingVertexRef.current,
                          e.clientX,
                          e.clientY
                        );
                      }}
                      onPointerUp={() => {
                        draggingVertexRef.current = null;
                      }}
                      onPointerCancel={() => {
                        draggingVertexRef.current = null;
                      }}
                    >
                      {/* Subtle grid */}
                      <line x1="100" y1="0" x2="100" y2="120" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
                      <line x1="0" y1="60" x2="200" y2="60" stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
                      <polygon
                        points={polyPointsAttr}
                        fill="rgba(139, 92, 246, 0.25)"
                        stroke="#a855f7"
                        strokeWidth="2"
                      />
                      {pts.map((pt, idx) => {
                        const cx = pt.x * 200;
                        const cy = pt.y * 120;
                        const isSel = selectedVertexIdx === idx;
                        return (
                          <g
                            key={idx}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              draggingVertexRef.current = idx;
                              setSelectedVertexIdx(idx);
                              (e.currentTarget as SVGGElement).setPointerCapture(e.pointerId);
                            }}
                            className="cursor-grab active:cursor-grabbing"
                          >
                            <circle cx={cx} cy={cy} r={12} fill="transparent" />
                            <circle
                              cx={cx}
                              cy={cy}
                              r={isSel ? 5.5 : 4.2}
                              fill={isSel ? '#fde047' : '#e9d5ff'}
                              stroke="#141022"
                              strokeWidth="1.5"
                            />
                          </g>
                        );
                      })}
                    </svg>
                    <p className="text-[10px] text-center text-[#8f86ad] mt-1">
                      Drag vertices to sculpt custom polygon cutout
                    </p>
                  </div>
                </div>
              )}

              {/* Mask Geometry & Edge Sliders */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#d8d0f2]">Position X</span>
                    <span className="font-mono-tabular text-violet-300">
                      {Math.round(liveEvaluatedMask.centerX)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(liveEvaluatedMask.centerX)}
                    onChange={(e) => updateMask({ centerX: Number(e.target.value) })}
                    className="w-full neon-range"
                  />
                </div>

                <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#d8d0f2]">Position Y</span>
                    <span className="font-mono-tabular text-violet-300">
                      {Math.round(liveEvaluatedMask.centerY)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(liveEvaluatedMask.centerY)}
                    onChange={(e) => updateMask({ centerY: Number(e.target.value) })}
                    className="w-full neon-range"
                  />
                </div>

                <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#d8d0f2]">Width</span>
                    <span className="font-mono-tabular text-violet-300">
                      {Math.round(liveEvaluatedMask.width)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={150}
                    value={Math.round(liveEvaluatedMask.width)}
                    onChange={(e) => updateMask({ width: Number(e.target.value) })}
                    className="w-full neon-range"
                  />
                </div>

                <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#d8d0f2]">Height</span>
                    <span className="font-mono-tabular text-violet-300">
                      {Math.round(liveEvaluatedMask.height)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={150}
                    value={Math.round(liveEvaluatedMask.height)}
                    onChange={(e) => updateMask({ height: Number(e.target.value) })}
                    className="w-full neon-range"
                  />
                </div>

                <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#d8d0f2]">Rotation</span>
                    <span className="font-mono-tabular text-violet-300">
                      {Math.round(liveEvaluatedMask.rotation)}°
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    value={Math.round(liveEvaluatedMask.rotation)}
                    onChange={(e) => updateMask({ rotation: Number(e.target.value) })}
                    className="w-full neon-range"
                  />
                </div>

                {baseMask.shape === 'rectangle' && (
                  <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#d8d0f2]">Corner Radius</span>
                      <span className="font-mono-tabular text-violet-300">
                        {Math.round(baseMask.cornerRadius)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={50}
                      value={Math.round(baseMask.cornerRadius)}
                      onChange={(e) =>
                        updateMask({ cornerRadius: Number(e.target.value) }, false)
                      }
                      className="w-full neon-range"
                    />
                  </div>
                )}

                <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#d8d0f2]">Feather</span>
                    <span className="font-mono-tabular text-violet-300">
                      {Math.round(liveEvaluatedMask.feather)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(liveEvaluatedMask.feather)}
                    onChange={(e) => updateMask({ feather: Number(e.target.value) })}
                    className="w-full neon-range"
                  />
                </div>

                <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#d8d0f2]">Mask Opacity</span>
                    <span className="font-mono-tabular text-violet-300">
                      {Math.round(liveEvaluatedMask.opacity)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(liveEvaluatedMask.opacity)}
                    onChange={(e) => updateMask({ opacity: Number(e.target.value) })}
                    className="w-full neon-range"
                  />
                </div>
              </div>

              {/* Keyframe Mask Animation Bar */}
              <div className="rounded-xl bg-[#0e0b18] border border-violet-500/30 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">
                      Mask Keyframe Animation
                    </div>
                    <div className="text-[10px] font-mono-tabular text-violet-300">
                      Clip {clipLocalTime.toFixed(2)}s / {clipDur.toFixed(2)}s ·{' '}
                      {maskKeyframes.length} mask KF
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={!prevKf}
                      aria-label="Previous keyframe"
                      onClick={() => prevKf && onSeek(selectedClipStartTime + prevKf.time)}
                      className="min-h-[34px] min-w-[32px] rounded-lg bg-[#161126] border border-white/10 flex items-center justify-center text-[#c7bfe3] disabled:opacity-35"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => commitMaskKeyframeAtPlayhead()}
                      className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 ${
                        activeKf
                          ? 'bg-amber-400/20 border border-amber-300/60 text-amber-200'
                          : 'bg-violet-600 hover:bg-violet-500 text-white'
                      }`}
                    >
                      <Diamond className="w-3 h-3 fill-current" />
                      <span>{activeKf ? 'Update Mask KF' : '+ Keyframe Mask'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={!nextKf}
                      aria-label="Next keyframe"
                      onClick={() => nextKf && onSeek(selectedClipStartTime + nextKf.time)}
                      className="min-h-[34px] min-w-[32px] rounded-lg bg-[#161126] border border-white/10 flex items-center justify-center text-[#c7bfe3] disabled:opacity-35"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {sortedKeyframes.length > 0 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto studio-scroll pb-0.5">
                    {sortedKeyframes.map((kf, idx) => {
                      const isCurrent = activeKf?.id === kf.id;
                      return (
                        <div
                          key={kf.id}
                          className={`inline-flex items-center rounded-lg border text-[10px] font-mono-tabular shrink-0 ${
                            isCurrent
                              ? 'bg-violet-600/30 border-amber-300/70 text-white'
                              : 'bg-[#161126] border-white/10 text-[#c7bfe3]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onSeek(selectedClipStartTime + kf.time)}
                            className="px-2 py-1 flex items-center gap-1 hover:text-white"
                          >
                            <Diamond
                              className={`w-2.5 h-2.5 fill-current ${
                                isCurrent ? 'text-amber-300' : 'text-violet-400'
                              }`}
                            />
                            <span>
                              #{idx + 1} · {kf.time.toFixed(2)}s
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete keyframe ${idx + 1}`}
                            onClick={() => onDeleteKeyframe(selectedClip.id, kf.id)}
                            className="pr-1.5 pl-0.5 py-1 text-rose-300/80 hover:text-rose-200"
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => applyMaskPresetAnimation('iris_open')}
                    className="min-h-[34px] rounded-lg bg-[#161126] hover:bg-[#221a3b] border border-violet-500/30 text-[11px] font-semibold text-violet-100"
                  >
                    Iris Open
                  </button>
                  <button
                    type="button"
                    onClick={() => applyMaskPresetAnimation('reveal_wipe')}
                    className="min-h-[34px] rounded-lg bg-[#161126] hover:bg-[#221a3b] border border-violet-500/30 text-[11px] font-semibold text-violet-100"
                  >
                    Reveal Wipe
                  </button>
                  <button
                    type="button"
                    onClick={() => applyMaskPresetAnimation('rotate_sweep')}
                    className="min-h-[34px] rounded-lg bg-[#161126] hover:bg-[#221a3b] border border-violet-500/30 text-[11px] font-semibold text-violet-100"
                  >
                    Rotate Sweep
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  // ---------- Section 3: Blend Modes ----------
  const activeBlend = normalizeClipBlendMode(selectedClip.blendMode);
  const blendIntensity = selectedClip.blendIntensity ?? 100;
  const clipOpacity = selectedClip.opacity ?? 100;

  return (
    <div className="space-y-3.5">
      <div className="rounded-2xl bg-[#161126] border border-violet-500/40 p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="font-display text-sm font-semibold text-white flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-violet-300" />
              <span>Layer Blend Modes</span>
            </h4>
            <p className="text-[11px] text-[#9d94ba]">
              Composite {selectedClip.track ?? 'V1'} overlays smoothly across preview &amp; export
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onUpdateClip(selectedClip.id, {
                blendMode: 'normal',
                blendIntensity: 100,
              })
            }
            className="min-h-[34px] px-2.5 rounded-lg bg-[#08070d] border border-white/10 text-[11px] font-semibold text-[#c7bfe3] hover:text-white flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
          {CLIP_BLEND_MODES.map((bm) => {
            const active = activeBlend === bm.id;
            return (
              <button
                key={bm.id}
                type="button"
                onClick={() =>
                  onUpdateClip(selectedClip.id, { blendMode: bm.id as ClipBlendMode })
                }
                className={`min-h-[40px] px-2.5 rounded-xl border text-xs font-semibold transition-all ${
                  active
                    ? 'bg-violet-600 text-white border-violet-400 shadow-[0_0_14px_rgba(139,92,246,0.45)]'
                    : 'bg-[#0b0815] border-white/10 text-[#c7bfe3] hover:text-white'
                }`}
              >
                {bm.label}
              </button>
            );
          })}
        </div>

        <div className="text-[11px] text-[#a79ec4] bg-[#0e0b18] border border-white/8 rounded-xl px-3 py-2">
          <span className="text-violet-300 font-semibold capitalize">{activeBlend}:</span>{' '}
          {BLEND_DESCRIPTIONS[activeBlend] ?? 'Custom composite blend mode'}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-[#d8d0f2] font-medium">Blend Intensity</span>
              <span className="font-mono-tabular text-violet-300">{blendIntensity}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={blendIntensity}
              onChange={(e) =>
                onUpdateClip(selectedClip.id, { blendIntensity: Number(e.target.value) })
              }
              className="w-full neon-range"
            />
          </div>

          <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
            <div className="flex justify-between text-[11px]">
              <span className="text-[#d8d0f2] font-medium">Clip Opacity</span>
              <span className="font-mono-tabular text-violet-300">{clipOpacity}%</span>
            </div>
            <input
              type="range"
              min={10}
              max={100}
              value={clipOpacity}
              onChange={(e) =>
                onUpdateClip(selectedClip.id, { opacity: Number(e.target.value) })
              }
              className="w-full neon-range"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
