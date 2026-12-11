import React, { useEffect, useRef } from 'react';
import {
  Crosshair,
  Diamond,
  MoveHorizontal,
  Pause,
  Pipette,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AspectRatio,
  MotionTrackData,
  StickerOverlay,
  TextOverlay,
  VfxLayer,
  VideoClip,
} from '../../types/editor';
import {
  computeClipSpans,
  formatTimecode,
  getCanvasResolution,
  MediaCache,
  preloadProjectMedia,
  renderTimelineFrame,
} from '../../services/videoCompositor';
import { rgbToHexColor } from '../../services/compositingEngine';
import { TextTransformLayer } from './TextTransformLayer';
import { ensureTextFontsLoaded } from '../../services/fontLoader';
import {
  evaluateMotionTrackPoint,
  sortMotionTrackPoints,
} from '../../services/motionTrackingEngine';

export type GradeCompareMode = 'off' | 'split' | 'original';

interface VideoPreviewProps {
  aspectRatio: AspectRatio;
  clips: VideoClip[];
  vfxLayers?: VfxLayer[];
  textOverlays: TextOverlay[];
  motionTracks?: MotionTrackData[];
  stickerOverlays?: StickerOverlay[];
  showTrackingOverlay?: boolean;
  activeMotionTrack?: MotionTrackData | null;
  isTrackingPickMode?: boolean;
  onUpdateTrackingPoint?: (xNorm: number, yNorm: number, clipLocalTime: number) => void;
  onCancelTrackingPickMode?: () => void;
  currentTime: number;
  totalDuration: number;
  isPlaying: boolean;
  isMuted: boolean;
  mediaCache: MediaCache;
  gradeCompareMode?: GradeCompareMode;
  gradeCompareSplit?: number;
  onChangeGradeCompareSplit?: (ratio: number) => void;
  onPreviewFrameRendered?: (canvas: HTMLCanvasElement) => void;
  isEyedropperActive?: boolean;
  onPickPreviewColor?: (hex: string) => void;
  onCancelEyedropper?: () => void;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  /** Touch editing of text on the paused preview (optional). */
  selectedTextId?: string | null;
  editableTextIds?: ReadonlySet<string>;
  onSelectText?: (id: string, openTools: boolean) => void;
  onUpdateTextOverlay?: (id: string, patch: Partial<TextOverlay>) => void;
  onToggleMute: () => void;
  onChangeAspectRatio: (ratio: AspectRatio) => void;
}

export const VideoPreview: React.FC<VideoPreviewProps> = ({
  aspectRatio,
  clips,
  vfxLayers = [],
  textOverlays,
  motionTracks = [],
  stickerOverlays = [],
  showTrackingOverlay = false,
  activeMotionTrack = null,
  isTrackingPickMode = false,
  onUpdateTrackingPoint,
  onCancelTrackingPickMode,
  currentTime,
  totalDuration,
  isPlaying,
  isMuted,
  mediaCache,
  gradeCompareMode = 'off',
  gradeCompareSplit = 0.5,
  onChangeGradeCompareSplit,
  onPreviewFrameRendered,
  isEyedropperActive = false,
  onPickPreviewColor,
  onCancelEyedropper,
  onTogglePlay,
  onSeek,
  selectedTextId = null,
  editableTextIds,
  onSelectText,
  onUpdateTextOverlay,
  onToggleMute,
  onChangeAspectRatio,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const draggingSplitRef = useRef(false);
  const draggingTrackRef = useRef(false);
  const onPreviewFrameRenderedRef = useRef(onPreviewFrameRendered);
  onPreviewFrameRenderedRef.current = onPreviewFrameRendered;

  const drawFrameRef = useRef<() => void>(() => {});
  const pendingRedrawRafRef = useRef<number | null>(null);
  const { width, height } = getCanvasResolution(aspectRatio, 'preview');

  const drawFrame = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bypass = gradeCompareMode === 'original';

    renderTimelineFrame(
      ctx,
      width,
      height,
      currentTime,
      clips,
      textOverlays,
      mediaCache,
      isPlaying,
      isMuted,
      vfxLayers,
      {
        bypassColorGrade: bypass,
        bypassChromaKey: isEyedropperActive,
        motionTracks,
        stickerOverlays,
      }
    );

    // Notify live scopes (Histogram / Vectorscope) of the rendered frame before split-wipe overlay
    onPreviewFrameRenderedRef.current?.(canvas);

    if (gradeCompareMode === 'split') {
      const clampedSplit = Math.min(0.92, Math.max(0.08, gradeCompareSplit));
      const splitPx = Math.round(width * clampedSplit);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitPx, height);
      ctx.clip();
      renderTimelineFrame(
        ctx,
        width,
        height,
        currentTime,
        clips,
        textOverlays,
        mediaCache,
        false,
        true,
        vfxLayers,
        {
          bypassColorGrade: true,
          bypassChromaKey: isEyedropperActive,
          motionTracks,
          stickerOverlays,
        }
      );
      ctx.restore();
    }
  };
  drawFrameRef.current = drawFrame;

  const scheduleCanvasRedraw = () => {
    if (pendingRedrawRafRef.current !== null) return;
    pendingRedrawRafRef.current = requestAnimationFrame(() => {
      pendingRedrawRafRef.current = null;
      drawFrameRef.current();
    });
  };

  useEffect(() => {
    mediaCache.onMediaReady = () => {
      scheduleCanvasRedraw();
    };
    return () => {
      mediaCache.onMediaReady = undefined;
      if (pendingRedrawRafRef.current !== null) {
        cancelAnimationFrame(pendingRedrawRafRef.current);
        pendingRedrawRafRef.current = null;
      }
    };
  }, [mediaCache]);

  // A canvas draws with the fallback font until a font has loaded: load the texts' fonts and
  // redraw whenever any font finishes loading.
  useEffect(() => {
    void ensureTextFontsLoaded(textOverlays);
  }, [textOverlays]);
  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (!fonts) return;
    const onFontsLoaded = () => scheduleCanvasRedraw();
    fonts.addEventListener('loadingdone', onFontsLoaded);
    return () => fonts.removeEventListener('loadingdone', onFontsLoaded);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    preloadProjectMedia(clips, mediaCache).then(() => {
      if (!cancelled) scheduleCanvasRedraw();
    });
    return () => {
      cancelled = true;
    };
  }, [clips, mediaCache]);

  useEffect(() => {
    drawFrame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    width,
    height,
    currentTime,
    clips,
    vfxLayers,
    textOverlays,
    motionTracks,
    stickerOverlays,
    mediaCache,
    isPlaying,
    isMuted,
    gradeCompareMode,
    gradeCompareSplit,
    isEyedropperActive,
  ]);

  const aspectContainerClass =
    aspectRatio === '9:16'
      ? 'aspect-[9/16] h-[36dvh] max-h-[36dvh] lg:h-auto lg:max-h-[42vh]'
      : aspectRatio === '1:1'
        ? 'aspect-square h-[32dvh] max-h-[32dvh] lg:h-auto lg:max-h-[42vh]'
        : 'aspect-video w-full max-w-2xl max-h-[30dvh] lg:max-h-[42vh]';

  const hasActiveKeyframes = React.useMemo(() => {
    const allSpans = [
      ...computeClipSpans(clips, 'V1'),
      ...computeClipSpans(clips, 'V2'),
      ...computeClipSpans(clips, 'V3'),
      ...computeClipSpans(clips, 'V4'),
    ];
    return allSpans.some(
      (s) =>
        currentTime >= s.start &&
        currentTime <= s.end &&
        (s.clip.keyframes?.length ?? 0) > 0
    );
  }, [clips, currentTime]);

  const updateSplitFromClientX = (clientX: number) => {
    const stage = stageRef.current;
    if (!stage || !onChangeGradeCompareSplit) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    onChangeGradeCompareSplit(Math.min(0.92, Math.max(0.08, Number(ratio.toFixed(3)))));
  };

  const handleSampleCanvasAtPointer = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !onPickPreviewColor) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const px = Math.min(
      canvas.width - 1,
      Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * canvas.width))
    );
    const py = Math.min(
      canvas.height - 1,
      Math.max(0, Math.floor(((clientY - rect.top) / rect.height) * canvas.height))
    );
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const pixel = ctx.getImageData(px, py, 1, 1).data;
    onPickPreviewColor(rgbToHexColor(pixel[0], pixel[1], pixel[2]));
  };

  const activeTrackInfo = React.useMemo(() => {
    if (!activeMotionTrack || (!showTrackingOverlay && !isTrackingPickMode)) return null;
    const allSpans = [
      ...computeClipSpans(clips, 'V1'),
      ...computeClipSpans(clips, 'V2'),
      ...computeClipSpans(clips, 'V3'),
      ...computeClipSpans(clips, 'V4'),
    ];
    const span = allSpans.find((s) => s.clip.id === activeMotionTrack.clipId);
    if (!span) return null;
    const isInside = currentTime >= span.start - 0.05 && currentTime <= span.end + 0.05;
    if (!isInside && !isTrackingPickMode) return null;
    const clipLocalTime = Math.max(0, Math.min(span.duration, currentTime - span.start));
    const sample = evaluateMotionTrackPoint(activeMotionTrack, clipLocalTime, 0);
    const validPoints = sortMotionTrackPoints(activeMotionTrack.points.filter((p) => !p.failed));
    const failedPoints = activeMotionTrack.points.filter((p) => p.failed);
    return {
      span,
      clipLocalTime,
      sample,
      validPoints,
      failedPoints,
    };
  }, [activeMotionTrack, showTrackingOverlay, isTrackingPickMode, clips, currentTime]);

  const updateTrackPointFromPointer = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !onUpdateTrackingPoint || !activeTrackInfo) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xNorm = Math.max(0.02, Math.min(0.98, (clientX - rect.left) / rect.width));
    const yNorm = Math.max(0.02, Math.min(0.98, (clientY - rect.top) / rect.height));
    onUpdateTrackingPoint(xNorm, yNorm, activeTrackInfo.clipLocalTime);
  };

  const splitPct = Math.round(Math.min(0.92, Math.max(0.08, gradeCompareSplit)) * 100);
  // While a selected text is on screen, the big paused-play icon would cover it.
  const isSelectedTextOnScreen =
    selectedTextId !== null &&
    textOverlays.some(
      (t) => t.id === selectedTextId && currentTime >= t.startTime && currentTime <= t.startTime + t.duration
    );

  return (
    <div className="shrink-0 flex flex-col items-center justify-center bg-[#08070d] lg:bg-[#06050b] lg:border-b border-white/10 px-3 pt-1 sm:pt-3 pb-1.5 sm:pb-2.5 select-none">
      {/* Canvas Stage */}
      <div
        ref={stageRef}
        onClick={(e) => {
          if (isEyedropperActive) {
            e.stopPropagation();
            handleSampleCanvasAtPointer(e.clientX, e.clientY);
            return;
          }
          if (isTrackingPickMode && activeTrackInfo) {
            e.stopPropagation();
            updateTrackPointFromPointer(e.clientX, e.clientY);
            onCancelTrackingPickMode?.();
            return;
          }
          if (draggingSplitRef.current || draggingTrackRef.current) return;
          onTogglePlay();
        }}
        role="button"
        tabIndex={0}
        aria-label={
          isEyedropperActive
            ? 'Tap preview to sample Chroma Key color'
            : isTrackingPickMode
              ? 'Tap preview to place tracking point'
              : isPlaying
                ? 'Pause video preview'
                : 'Play video preview'
        }
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            onTogglePlay();
          }
        }}
        className={`relative rounded-lg overflow-hidden bg-black border shadow-[0_8px_32px_rgba(0,0,0,0.5)] flex items-center justify-center ${
          isEyedropperActive
            ? 'border-emerald-400/75 cursor-crosshair ring-2 ring-emerald-400/40'
            : isTrackingPickMode
              ? 'border-violet-400/90 cursor-crosshair ring-2 ring-violet-400/50'
              : 'border-white/[0.08] cursor-pointer'
        } ${aspectContainerClass}`}
      >
        <canvas
          ref={canvasRef}
          width={width}
          height={height}
          className="w-full h-full object-contain block"
        />

        {!isPlaying &&
          !isEyedropperActive &&
          !isTrackingPickMode &&
          gradeCompareMode !== 'split' &&
          editableTextIds &&
          onSelectText &&
          onUpdateTextOverlay && (
            <TextTransformLayer
              textOverlays={textOverlays}
              clips={clips}
              motionTracks={motionTracks}
              currentTime={currentTime}
              width={width}
              height={height}
              selectedTextId={selectedTextId}
              editableTextIds={editableTextIds}
              onSelectText={onSelectText}
              onUpdateText={onUpdateTextOverlay}
            />
          )}

        {isTrackingPickMode && !isEyedropperActive && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute top-2 left-2 right-2 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#08070d]/90 border border-violet-400/60 text-[11px] font-semibold text-violet-100 z-30"
          >
            <span className="flex items-center gap-1.5 truncate">
              <Crosshair className="w-3.5 h-3.5 text-violet-300 shrink-0" />
              <span>Tap on a textured edge or corner to set track target</span>
            </span>
            {onCancelTrackingPickMode && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCancelTrackingPickMode();
                }}
                className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] text-white shrink-0"
              >
                Done
              </button>
            )}
          </div>
        )}

        {/* Non-exported Motion Tracking Reticle & Trajectory HUD */}
        {activeTrackInfo && activeMotionTrack && !isEyedropperActive && (
          <div className="absolute inset-0 z-20 pointer-events-none">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              preserveAspectRatio="none"
              className="w-full h-full"
            >
              {activeTrackInfo.validPoints.length >= 2 && (
                <polyline
                  fill="none"
                  stroke="rgba(168, 85, 247, 0.85)"
                  strokeWidth={Math.max(2, width * 0.004)}
                  strokeDasharray="6 4"
                  points={activeTrackInfo.validPoints
                    .map((p) => `${(p.x * width).toFixed(1)},${(p.y * height).toFixed(1)}`)
                    .join(' ')}
                />
              )}
              {activeTrackInfo.validPoints.map((pt, idx) => (
                <circle
                  key={`vp_${idx}`}
                  cx={pt.x * width}
                  cy={pt.y * height}
                  r={pt.manual ? Math.max(4, width * 0.008) : Math.max(2.5, width * 0.0045)}
                  fill={pt.manual ? '#fbbf24' : '#c084fc'}
                  stroke="#08070d"
                  strokeWidth={1.5}
                />
              ))}
              {activeTrackInfo.failedPoints.map((pt, idx) => (
                <circle
                  key={`fp_${idx}`}
                  cx={pt.x * width}
                  cy={pt.y * height}
                  r={Math.max(4, width * 0.0075)}
                  fill="#f43f5e"
                  stroke="#08070d"
                  strokeWidth={1.5}
                />
              ))}
              {(() => {
                const minDim = Math.min(width, height);
                const patchR = activeMotionTrack.region.patchRadiusNorm * minDim;
                const searchR = activeMotionTrack.region.searchRadiusNorm * minDim;
                const cx = activeTrackInfo.sample.x * width;
                const cy = activeTrackInfo.sample.y * height;
                return (
                  <>
                    <rect
                      x={cx - searchR}
                      y={cy - searchR}
                      width={searchR * 2}
                      height={searchR * 2}
                      fill="rgba(56, 189, 248, 0.06)"
                      stroke="rgba(56, 189, 248, 0.7)"
                      strokeWidth={Math.max(1.5, width * 0.003)}
                      strokeDasharray="6 4"
                    />
                    <rect
                      x={cx - patchR}
                      y={cy - patchR}
                      width={patchR * 2}
                      height={patchR * 2}
                      fill="rgba(168, 85, 247, 0.1)"
                      stroke="#e879f9"
                      strokeWidth={Math.max(2, width * 0.004)}
                    />
                    <line
                      x1={cx - patchR * 0.45}
                      y1={cy}
                      x2={cx + patchR * 0.45}
                      y2={cy}
                      stroke="#ffffff"
                      strokeWidth={Math.max(1.5, width * 0.003)}
                    />
                    <line
                      x1={cx}
                      y1={cy - patchR * 0.45}
                      x2={cx}
                      y2={cy + patchR * 0.45}
                      stroke="#ffffff"
                      strokeWidth={Math.max(1.5, width * 0.003)}
                    />
                  </>
                );
              })()}
            </svg>

            {/* Draggable handle over the reticle */}
            <div
              role="button"
              tabIndex={0}
              aria-label="Drag to adjust motion tracking point"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => {
                e.stopPropagation();
                draggingTrackRef.current = true;
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                updateTrackPointFromPointer(e.clientX, e.clientY);
              }}
              onPointerMove={(e) => {
                if (!draggingTrackRef.current) return;
                e.stopPropagation();
                updateTrackPointFromPointer(e.clientX, e.clientY);
              }}
              onPointerUp={(e) => {
                e.stopPropagation();
                window.setTimeout(() => {
                  draggingTrackRef.current = false;
                }, 0);
              }}
              onPointerCancel={() => {
                draggingTrackRef.current = false;
              }}
              style={{
                left: `${activeTrackInfo.sample.x * 100}%`,
                top: `${activeTrackInfo.sample.y * 100}%`,
              }}
              className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 w-10 h-10 rounded-full border-2 border-fuchsia-300/90 bg-violet-600/20 touch-none cursor-grab active:cursor-grabbing flex items-center justify-center shadow-[0_0_16px_rgba(232,121,249,0.6)]"
            >
              <div className="w-2 h-2 rounded-full bg-white shadow" />
            </div>
          </div>
        )}

        {isEyedropperActive && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute top-2 left-2 right-2 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#08070d]/90 border border-emerald-400/50 text-[11px] font-semibold text-emerald-200 z-30"
          >
            <span className="flex items-center gap-1.5 truncate">
              <Pipette className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              <span>Tap anywhere on preview to pick key color</span>
            </span>
            {onCancelEyedropper && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCancelEyedropper();
                }}
                className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] text-white shrink-0"
              >
                Cancel
              </button>
            )}
          </div>
        )}

        {gradeCompareMode === 'original' && !isEyedropperActive && (
          <div className="pointer-events-none absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 border border-white/20 text-[10px] font-mono-tabular font-semibold tracking-wide text-[#e9d5ff]">
            BEFORE (ORIGINAL)
          </div>
        )}

        {gradeCompareMode === 'split' && (
          <>
            <div className="pointer-events-none absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 border border-white/20 text-[10px] font-mono-tabular font-semibold text-[#e9d5ff]">
              BEFORE
            </div>
            <div className="pointer-events-none absolute top-2 right-2 px-2 py-0.5 rounded bg-violet-700/80 border border-violet-400/50 text-[10px] font-mono-tabular font-semibold text-white">
              AFTER
            </div>
            <div
              role="slider"
              aria-label="Before and After wipe divider"
              aria-valuemin={8}
              aria-valuemax={92}
              aria-valuenow={splitPct}
              tabIndex={0}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => {
                e.stopPropagation();
                draggingSplitRef.current = true;
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                updateSplitFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (!draggingSplitRef.current) return;
                e.stopPropagation();
                updateSplitFromClientX(e.clientX);
              }}
              onPointerUp={(e) => {
                e.stopPropagation();
                draggingSplitRef.current = false;
              }}
              onPointerCancel={() => {
                draggingSplitRef.current = false;
              }}
              style={{ left: `${splitPct}%` }}
              className="absolute inset-y-0 -translate-x-1/2 w-8 flex items-center justify-center touch-none cursor-ew-resize z-20"
            >
              <div className="w-0.5 h-full bg-violet-400 shadow-[0_0_10px_rgba(168,85,247,0.9)]" />
              <span className="absolute w-8 h-8 rounded-full bg-[#110d1c] border-2 border-violet-400 text-white flex items-center justify-center shadow-[0_0_14px_rgba(139,92,246,0.75)]">
                <MoveHorizontal className="w-3.5 h-3.5" />
              </span>
            </div>
          </>
        )}

        {!isPlaying && gradeCompareMode !== 'split' && !isEyedropperActive && !isSelectedTextOnScreen && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/15">
            <div className="w-12 h-12 rounded-full bg-black/45 backdrop-blur-sm ring-1 ring-white/25 text-white flex items-center justify-center">
              <Play className="w-5 h-5 ml-0.5 fill-current" />
            </div>
          </div>
        )}
      </div>

      {/* Transport & Timecode Bar */}
      <div className="w-full max-w-3xl mt-2 sm:mt-2.5 flex items-center justify-between gap-1 sm:gap-2">
        {/* Left: Timecode */}
        <div className="flex items-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs font-mono-tabular text-[#c7bfe3] shrink-0">
          <span className="text-white font-semibold">{formatTimecode(currentTime)}</span>
          <span className="text-[#5a5277]">/</span>
          <span className="text-[#7d74a0]">{formatTimecode(totalDuration)}</span>
          {hasActiveKeyframes && (
            <span
              title="Keyframe animation active at playhead"
              className="hidden sm:inline-flex items-center gap-1 ml-1 px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-400/35 text-[10px] font-sans font-semibold text-violet-200"
            >
              <Diamond className="w-2.5 h-2.5 text-amber-300 fill-current" />
              Animated
            </span>
          )}
        </div>

        {/* Center: Playback Controls */}
        <div className="flex items-center gap-1 sm:gap-2">
          <button
            type="button"
            aria-label="Restart from beginning"
            onClick={() => onSeek(0)}
            className="hidden min-[400px]:flex min-h-[40px] min-w-[40px] rounded-full items-center justify-center text-[#b9b1d6] hover:text-white hover:bg-white/[0.06] transition-colors"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            type="button"
            aria-label="Step back 0.5 seconds"
            onClick={() => onSeek(Math.max(0, currentTime - 0.5))}
            className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#b9b1d6] hover:text-white hover:bg-white/[0.06] transition-colors"
          >
            <SkipBack className="w-4 h-4 fill-current" />
          </button>

          <button
            type="button"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            onClick={onTogglePlay}
            className="h-11 w-11 rounded-full bg-white hover:bg-[#ece8fa] active:scale-[0.96] text-[#0b0914] flex items-center justify-center transition-all"
          >
            {isPlaying ? <Pause className="w-[18px] h-[18px] fill-current" /> : <Play className="w-[18px] h-[18px] ml-0.5 fill-current" />}
          </button>

          <button
            type="button"
            aria-label="Step forward 0.5 seconds"
            onClick={() => onSeek(Math.min(totalDuration, currentTime + 0.5))}
            className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#b9b1d6] hover:text-white hover:bg-white/[0.06] transition-colors"
          >
            <SkipForward className="w-4 h-4 fill-current" />
          </button>
        </div>

        {/* Right: Aspect Ratio & Mute */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              const order: AspectRatio[] = ['9:16', '16:9', '1:1'];
              const next = order[(order.indexOf(aspectRatio) + 1) % order.length];
              onChangeAspectRatio(next);
            }}
            aria-label={`Canvas ratio ${aspectRatio}, tap to change`}
            className="min-h-[32px] px-2.5 rounded-md bg-white/[0.05] hover:bg-white/[0.09] text-[11px] font-mono-tabular font-medium text-[#d8d0f2] transition-colors whitespace-nowrap"
          >
            {aspectRatio}
          </button>

          <button
            type="button"
            aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}
            onClick={onToggleMute}
            className="min-h-[36px] min-w-[36px] rounded-md hover:bg-white/[0.07] flex items-center justify-center text-[#c7bfe3] transition-colors"
          >
            {isMuted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </div>
  );
};
