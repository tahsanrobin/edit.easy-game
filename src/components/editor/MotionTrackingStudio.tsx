import React from 'react';
import {
  AlertTriangle,
  Crosshair,
  Link2,
  MapPin,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Square,
  Sticker,
  Target,
  Trash2,
  Unlink,
} from 'lucide-react';
import type {
  MotionTrackAlgorithm,
  MotionTrackAttachment,
  MotionTrackData,
  StickerOverlay,
  StickerPresetId,
  TextOverlay,
  VfxLayer,
  VideoClip,
} from '../../types/editor';
import { STICKER_PRESETS } from '../../data/presets';
import {
  evaluateMotionTrackPoint,
  sortMotionTrackPoints,
} from '../../services/motionTrackingEngine';
import { computeClipSpans, getClipDuration } from '../../services/videoCompositor';

interface MotionTrackingStudioProps {
  selectedClip: VideoClip | null;
  selectedClipStartTime: number;
  allClips: VideoClip[];
  motionTracks: MotionTrackData[];
  activeTrackId: string | null;
  isPickMode: boolean;
  trackingProgress: number | null;
  isTrackingRunning: boolean;
  isTrackingPaused: boolean;
  textOverlays: TextOverlay[];
  vfxLayers: VfxLayer[];
  stickerOverlays: StickerOverlay[];
  selectedStickerId: string | null;
  currentTime: number;
  totalDuration: number;
  onSeek: (time: number) => void;
  onSelectTrack: (trackId: string | null) => void;
  onCreateTrack: (clipId: string) => void;
  onUpdateTrack: (trackId: string, patch: Partial<MotionTrackData>) => void;
  onDeleteTrack: (trackId: string) => void;
  onTogglePickMode: () => void;
  onStartTracking: (trackId: string, fromPlayhead?: boolean) => void;
  onPauseTracking: () => void;
  onResumeTracking: () => void;
  onCancelTracking: () => void;
  onRestartTracking: (trackId: string) => void;
  onSetManualPoint: (trackId: string, clipLocalTime: number, x: number, y: number) => void;
  onDeleteTrackPoint: (trackId: string, clipLocalTime: number) => void;
  onSelectSticker: (id: string | null) => void;
  onAddSticker: (presetId: StickerPresetId, attachTrackId?: string) => void;
  onUpdateSticker: (id: string, patch: Partial<StickerOverlay>) => void;
  onDeleteSticker: (id: string) => void;
  onUpdateTextAttachment: (textId: string, attachment: MotionTrackAttachment | undefined) => void;
  onUpdateVfxAttachment: (vfxId: string, attachment: MotionTrackAttachment | undefined) => void;
  onUpdateClipAttachment: (clipId: string, attachment: MotionTrackAttachment | undefined) => void;
}

const STICKER_COLORS = ['#a855f7', '#fde047', '#f43f5e', '#38bdf8', '#ffffff', '#10b981'];

export const MotionTrackingStudio: React.FC<MotionTrackingStudioProps> = ({
  selectedClip,
  selectedClipStartTime,
  allClips,
  motionTracks,
  activeTrackId,
  isPickMode,
  trackingProgress,
  isTrackingRunning,
  isTrackingPaused,
  textOverlays,
  vfxLayers,
  stickerOverlays,
  selectedStickerId,
  currentTime,
  totalDuration,
  onSeek,
  onSelectTrack,
  onCreateTrack,
  onUpdateTrack,
  onDeleteTrack,
  onTogglePickMode,
  onStartTracking,
  onPauseTracking,
  onResumeTracking,
  onCancelTracking,
  onRestartTracking,
  onSetManualPoint,
  onDeleteTrackPoint,
  onSelectSticker,
  onAddSticker,
  onUpdateSticker,
  onDeleteSticker,
  onUpdateTextAttachment,
  onUpdateVfxAttachment,
  onUpdateClipAttachment,
}) => {
  const activeTrack =
    motionTracks.find((t) => t.id === activeTrackId) ??
    (selectedClip ? motionTracks.find((t) => t.clipId === selectedClip.id) : undefined) ??
    motionTracks[0] ??
    null;

  const targetClip = activeTrack
    ? allClips.find((c) => c.id === activeTrack.clipId) ?? selectedClip
    : selectedClip;

  const targetClipStartTime = targetClip
    ? computeClipSpans(allClips, targetClip.track ?? 'V1').find((s) => s.clip.id === targetClip.id)
        ?.start ?? selectedClipStartTime
    : selectedClipStartTime;

  const clipDur = targetClip ? getClipDuration(targetClip) : 0;
  const clipLocalTime = targetClip
    ? Number(Math.max(0, Math.min(clipDur, currentTime - targetClipStartTime)).toFixed(2))
    : 0;

  const evaluatedSample = activeTrack
    ? evaluateMotionTrackPoint(activeTrack, clipLocalTime, 0)
    : null;

  const sortedPoints = activeTrack ? sortMotionTrackPoints(activeTrack.points) : [];
  const selectedSticker =
    stickerOverlays.find((s) => s.id === selectedStickerId) ?? stickerOverlays[0] ?? null;

  const overlayTrackClips = allClips.filter((c) => (c.track ?? 'V1') !== 'V1');

  const statusBadgeClass = (status: MotionTrackData['status']) => {
    switch (status) {
      case 'tracking':
        return 'bg-violet-500/20 border-violet-400/50 text-violet-200';
      case 'paused':
        return 'bg-amber-500/20 border-amber-400/50 text-amber-200';
      case 'completed':
        return 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200';
      case 'failed':
        return 'bg-rose-500/20 border-rose-400/50 text-rose-200';
      case 'cancelled':
        return 'bg-white/10 border-white/20 text-[#c7bfe3]';
      default:
        return 'bg-[#08070d] border-white/15 text-[#9d94ba]';
    }
  };

  return (
    <div className="space-y-4">
      {/* Studio Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-sm font-semibold text-white">
            Motion Tracking Studio
          </h3>
          <p className="text-[11px] text-[#8f86ad]">
            Deterministic NCC / SAD point &amp; region tracking for overlays
          </p>
        </div>

        {selectedClip && selectedClip.sourceType !== 'sequence' && (
          <button
            type="button"
            disabled={isTrackingRunning}
            onClick={() => onCreateTrack(selectedClip.id)}
            className="min-h-[38px] px-3 rounded-xl bg-violet-600 hover:bg-violet-500 disabled:opacity-45 text-white text-xs font-semibold flex items-center gap-1.5 shadow-[0_0_16px_rgba(139,92,246,0.35)] shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Track</span>
          </button>
        )}
      </div>

      {/* Existing Track List */}
      {motionTracks.length === 0 ? (
        <div className="rounded-2xl bg-[#141022] border border-white/8 p-4 text-center space-y-2.5">
          <p className="text-xs text-[#9d94ba]">
            {selectedClip
              ? `Create a point track on "${selectedClip.name}" to follow moving subjects with text, stickers, or VFX.`
              : 'Select a video, photo, or scene clip on the timeline to start tracking a point.'}
          </p>
          {selectedClip && selectedClip.sourceType !== 'sequence' && (
            <button
              type="button"
              onClick={() => onCreateTrack(selectedClip.id)}
              className="min-h-[38px] px-4 rounded-xl bg-violet-600/25 hover:bg-violet-600/40 border border-violet-500/50 text-xs font-semibold text-violet-100 inline-flex items-center gap-1.5"
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>Create Point Track</span>
            </button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-1.5 overflow-x-auto studio-scroll pb-0.5">
          {motionTracks.map((trk) => {
            const isSel = activeTrack?.id === trk.id;
            const ownerName = allClips.find((c) => c.id === trk.clipId)?.name ?? 'Clip';
            return (
              <button
                key={trk.id}
                type="button"
                onClick={() => onSelectTrack(trk.id)}
                className={`min-h-[36px] px-2.5 py-1 rounded-xl border text-left shrink-0 transition-colors ${
                  isSel
                    ? 'bg-violet-600/30 border-violet-400 text-white'
                    : 'bg-[#141022] border-white/10 text-[#b5add1] hover:text-white'
                }`}
              >
                <div className="text-[11px] font-semibold flex items-center gap-1">
                  <Target className="w-3 h-3 text-violet-300" />
                  <span>{trk.name}</span>
                </div>
                <div className="text-[9px] text-[#8f86ad] truncate max-w-[110px]">
                  {ownerName} · {trk.algorithm.toUpperCase()}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Active Track Controls */}
      {activeTrack && (
        <div className="rounded-2xl bg-[#161126] border border-violet-500/40 p-3.5 space-y-3.5">
          {/* Name + Status + Delete */}
          <div className="flex items-center justify-between gap-2">
            <input
              type="text"
              aria-label="Motion track name"
              value={activeTrack.name}
              onChange={(e) => onUpdateTrack(activeTrack.id, { name: e.target.value })}
              className="min-w-0 flex-1 bg-[#08070d] border border-white/12 focus:border-violet-500 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white focus:outline-none"
            />
            <span
              className={`px-2 py-1 rounded-md border text-[10px] font-mono-tabular font-semibold uppercase shrink-0 ${statusBadgeClass(
                activeTrack.status
              )}`}
            >
              {isTrackingPaused ? 'paused' : activeTrack.status}
            </span>
            <button
              type="button"
              aria-label="Delete motion track"
              disabled={isTrackingRunning}
              onClick={() => onDeleteTrack(activeTrack.id)}
              className="min-h-[32px] min-w-[32px] rounded-lg bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 text-rose-300 flex items-center justify-center shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Honest Failure / Boundary Banner */}
          {activeTrack.failureReason && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/35 px-3 py-2 text-[11px] text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">Tracking Stopped: {activeTrack.failureReason}</div>
                <div className="text-[10px] text-rose-200/80">
                  Drag the target on the preview or adjust coordinates below, set a manual keyframe, then tap &ldquo;Resume Here&rdquo;.
                </div>
              </div>
            </div>
          )}

          {/* Algorithm Toggle & Preview Target Picker */}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <span className="block text-[10px] font-medium text-[#b5add1]">
                Matcher Algorithm
              </span>
              <div className="grid grid-cols-2 gap-1">
                {(['ncc', 'sad'] as MotionTrackAlgorithm[]).map((alg) => (
                  <button
                    key={alg}
                    type="button"
                    disabled={isTrackingRunning}
                    onClick={() => onUpdateTrack(activeTrack.id, { algorithm: alg })}
                    className={`min-h-[34px] rounded-lg text-[11px] font-semibold uppercase transition-colors ${
                      activeTrack.algorithm === alg
                        ? 'bg-violet-600 text-white'
                        : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
                    }`}
                  >
                    {alg}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <span className="block text-[10px] font-medium text-[#b5add1]">
                Target Point Selection
              </span>
              <button
                type="button"
                disabled={isTrackingRunning}
                onClick={onTogglePickMode}
                className={`w-full min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1.5 border transition-colors ${
                  isPickMode
                    ? 'bg-emerald-500/25 border-emerald-400 text-emerald-100'
                    : 'bg-[#08070d] border-violet-500/40 text-violet-200 hover:bg-[#1f1836]'
                }`}
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>{isPickMode ? 'Tap Preview Active' : 'Pick on Preview'}</span>
              </button>
            </div>
          </div>

          {/* Region Geometry Sliders */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-2.5 space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#d8d0f2]">Patch Size</span>
                <span className="font-mono-tabular text-violet-300">
                  {Math.round(activeTrack.region.patchRadiusNorm * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={4}
                max={18}
                step={1}
                disabled={isTrackingRunning}
                value={Math.round(activeTrack.region.patchRadiusNorm * 100)}
                onChange={(e) =>
                  onUpdateTrack(activeTrack.id, {
                    region: {
                      ...activeTrack.region,
                      patchRadiusNorm: Number(e.target.value) / 100,
                    },
                  })
                }
                className="w-full neon-range"
              />
            </div>

            <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-2.5 space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#d8d0f2]">Search Window</span>
                <span className="font-mono-tabular text-violet-300">
                  {Math.round(activeTrack.region.searchRadiusNorm * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={8}
                max={32}
                step={1}
                disabled={isTrackingRunning}
                value={Math.round(activeTrack.region.searchRadiusNorm * 100)}
                onChange={(e) =>
                  onUpdateTrack(activeTrack.id, {
                    region: {
                      ...activeTrack.region,
                      searchRadiusNorm: Number(e.target.value) / 100,
                    },
                  })
                }
                className="w-full neon-range"
              />
            </div>

            <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-2.5 space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#d8d0f2]">Sample Rate</span>
                <span className="font-mono-tabular text-violet-300">
                  {activeTrack.sampleFps} fps
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={30}
                step={1}
                disabled={isTrackingRunning}
                value={activeTrack.sampleFps}
                onChange={(e) =>
                  onUpdateTrack(activeTrack.id, { sampleFps: Number(e.target.value) })
                }
                className="w-full neon-range"
              />
            </div>

            <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-2.5 space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#d8d0f2]">Min Confidence</span>
                <span className="font-mono-tabular text-violet-300">
                  {Math.round(activeTrack.confidenceThreshold * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={25}
                max={90}
                step={5}
                disabled={isTrackingRunning}
                value={Math.round(activeTrack.confidenceThreshold * 100)}
                onChange={(e) =>
                  onUpdateTrack(activeTrack.id, {
                    confidenceThreshold: Number(e.target.value) / 100,
                  })
                }
                className="w-full neon-range"
              />
            </div>
          </div>

          {/* Progress Bar + Tracking Transport */}
          {(isTrackingRunning || trackingProgress !== null) && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#d8d0f2]">
                  {isTrackingPaused ? 'Tracking paused' : 'Tracking frames...'}
                </span>
                <span className="font-mono-tabular text-violet-300 font-semibold">
                  {trackingProgress ?? 0}% · {sortedPoints.length} pts
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-[#08070d] border border-white/10 overflow-hidden">
                <div
                  style={{ width: `${trackingProgress ?? 0}%` }}
                  className="h-full bg-gradient-to-r from-violet-600 to-fuchsia-500 transition-all duration-100"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {!isTrackingRunning ? (
              <>
                <button
                  type="button"
                  onClick={() => onStartTracking(activeTrack.id, false)}
                  className="min-h-[38px] px-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 col-span-2 sm:col-span-2"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Track Forward</span>
                </button>

                <button
                  type="button"
                  onClick={() => onStartTracking(activeTrack.id, true)}
                  className="min-h-[38px] px-2.5 rounded-xl bg-[#0e0b18] hover:bg-[#1f1836] border border-violet-500/40 text-violet-200 text-xs font-semibold flex items-center justify-center gap-1"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span>Resume Here</span>
                </button>

                <button
                  type="button"
                  onClick={() => onRestartTracking(activeTrack.id)}
                  className="min-h-[38px] px-2.5 rounded-xl bg-[#0e0b18] hover:bg-[#1f1836] border border-white/10 text-[#d8d0f2] text-xs font-semibold flex items-center justify-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restart</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={isTrackingPaused ? onResumeTracking : onPauseTracking}
                  className="min-h-[38px] px-3 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-100 text-xs font-semibold flex items-center justify-center gap-1.5 col-span-2"
                >
                  {isTrackingPaused ? (
                    <>
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <Pause className="w-3.5 h-3.5 fill-current" />
                      <span>Pause</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={onCancelTracking}
                  className="min-h-[38px] px-3 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-100 text-xs font-semibold flex items-center justify-center gap-1.5 col-span-2"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Cancel</span>
                </button>
              </>
            )}
          </div>

          {/* Manual Correction & Keyframe Scrub */}
          {evaluatedSample && (
            <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-semibold text-white">
                    Manual Correction @ {clipLocalTime.toFixed(2)}s
                  </div>
                  <div className="text-[10px] font-mono-tabular text-[#9d94ba]">
                    X {(evaluatedSample.x * 100).toFixed(1)}% · Y {(evaluatedSample.y * 100).toFixed(1)}% · Conf{' '}
                    {Math.round(evaluatedSample.confidence * 100)}%
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isTrackingRunning}
                  onClick={() =>
                    onSetManualPoint(
                      activeTrack.id,
                      clipLocalTime,
                      evaluatedSample.x,
                      evaluatedSample.y
                    )
                  }
                  className="min-h-[32px] px-2.5 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/50 text-[11px] font-semibold text-amber-100 disabled:opacity-40"
                >
                  + Set Manual Point
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <div className="flex justify-between text-[10px]">
                    <span className="text-[#b5add1]">Point X</span>
                    <span className="font-mono-tabular text-violet-300">
                      {(evaluatedSample.x * 100).toFixed(1)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={98}
                    step={0.5}
                    disabled={isTrackingRunning}
                    value={Number((evaluatedSample.x * 100).toFixed(1))}
                    onChange={(e) =>
                      onSetManualPoint(
                        activeTrack.id,
                        clipLocalTime,
                        Number(e.target.value) / 100,
                        evaluatedSample.y
                      )
                    }
                    className="w-full neon-range"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[10px]">
                    <span className="text-[#b5add1]">Point Y</span>
                    <span className="font-mono-tabular text-violet-300">
                      {(evaluatedSample.y * 100).toFixed(1)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={98}
                    step={0.5}
                    disabled={isTrackingRunning}
                    value={Number((evaluatedSample.y * 100).toFixed(1))}
                    onChange={(e) =>
                      onSetManualPoint(
                        activeTrack.id,
                        clipLocalTime,
                        evaluatedSample.x,
                        Number(e.target.value) / 100
                      )
                    }
                    className="w-full neon-range"
                  />
                </div>
              </div>

              {sortedPoints.length > 0 && (
                <div className="flex items-center gap-1.5 overflow-x-auto studio-scroll pt-1">
                  {sortedPoints.map((pt, idx) => {
                    const isHere = Math.abs(pt.time - clipLocalTime) <= 0.04;
                    return (
                      <div
                        key={`${pt.time}_${idx}`}
                        className={`inline-flex items-center rounded-lg border text-[10px] font-mono-tabular shrink-0 ${
                          pt.failed
                            ? 'bg-rose-500/20 border-rose-400/50 text-rose-200'
                            : pt.manual
                              ? 'bg-amber-500/20 border-amber-300/60 text-amber-100'
                              : isHere
                                ? 'bg-violet-600/35 border-violet-400 text-white'
                                : 'bg-[#08070d] border-white/10 text-[#c7bfe3]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSeek(targetClipStartTime + pt.time)}
                          className="px-2 py-1 hover:text-white"
                        >
                          {pt.time.toFixed(2)}s ·{' '}
                          {pt.failed ? 'FAIL' : pt.manual ? 'MAN' : `${Math.round(pt.confidence * 100)}%`}
                        </button>
                        {sortedPoints.length > 1 && (
                          <button
                            type="button"
                            aria-label={`Delete track point at ${pt.time.toFixed(2)}s`}
                            disabled={isTrackingRunning}
                            onClick={() => onDeleteTrackPoint(activeTrack.id, pt.time)}
                            className="pr-1.5 pl-0.5 py-1 text-rose-300/80 hover:text-rose-200"
                          >
                            ×
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tracked Stickers & Callouts */}
      <div className="rounded-2xl bg-[#141022] border border-white/8 p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sticker className="w-4 h-4 text-violet-300" />
            <h4 className="font-display text-xs font-semibold uppercase tracking-wider text-white">
              Stickers &amp; Tracked Callouts
            </h4>
          </div>
          <span className="text-[10px] font-mono-tabular text-[#8f86ad]">
            {stickerOverlays.length} active
          </span>
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {STICKER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => onAddSticker(preset.id, activeTrack?.id)}
              title={preset.hint}
              className="min-h-[44px] px-1.5 py-1.5 rounded-xl bg-[#0e0b18] hover:bg-[#1e1733] border border-white/10 hover:border-violet-400/50 text-center transition-colors"
            >
              <div className="text-[11px] font-semibold text-white truncate">{preset.label}</div>
              <div className="text-[9px] text-[#8f86ad] truncate">
                {activeTrack ? 'Follow' : '+ Add'}
              </div>
            </button>
          ))}
        </div>

        {stickerOverlays.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto studio-scroll pb-0.5">
            {stickerOverlays.map((stk) => {
              const isSel = selectedSticker?.id === stk.id;
              return (
                <button
                  key={stk.id}
                  type="button"
                  onClick={() => onSelectSticker(stk.id)}
                  className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-semibold shrink-0 flex items-center gap-1.5 ${
                    isSel
                      ? 'bg-violet-600/30 border-violet-400 text-white'
                      : 'bg-[#08070d] border-white/10 text-[#b5add1]'
                  }`}
                >
                  <span>{stk.label?.trim() || stk.name}</span>
                  <span className="text-[9px] font-mono-tabular opacity-75">
                    {stk.startTime.toFixed(1)}s
                  </span>
                  {stk.motionTrackAttachment && (
                    <Link2 className="w-3 h-3 text-emerald-300 shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        )}

        {selectedSticker && (
          <div className="rounded-xl bg-[#0e0b18] border border-violet-500/30 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white truncate">
                {selectedSticker.name}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onSeek(selectedSticker.startTime)}
                  className="min-h-[30px] px-2 rounded-lg bg-[#161126] hover:bg-violet-600/30 border border-white/10 text-[#d8d0f2] text-[11px] font-semibold"
                  title="Jump playhead to sticker start"
                >
                  Jump {selectedSticker.startTime.toFixed(1)}s
                </button>
                <button
                  type="button"
                  aria-label="Delete selected sticker"
                  onClick={() => onDeleteSticker(selectedSticker.id)}
                  className="min-h-[30px] px-2 rounded-lg bg-rose-500/15 text-rose-300 text-[11px] font-semibold flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Remove</span>
                </button>
              </div>
            </div>

            {selectedSticker.presetId === 'neon_badge' && (
              <input
                type="text"
                aria-label="Sticker badge label"
                value={selectedSticker.label ?? ''}
                placeholder="Badge label (e.g. TARGET LOCKED)"
                onChange={(e) => onUpdateSticker(selectedSticker.id, { label: e.target.value })}
                className="w-full min-h-[36px] px-2.5 rounded-lg bg-[#08070d] border border-white/15 text-xs text-white focus:border-violet-500 focus:outline-none"
              />
            )}

            {/* Track Attachment Selector */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#b5add1]">Follow Track</span>
              <select
                aria-label="Sticker motion track"
                value={selectedSticker.motionTrackAttachment?.trackId ?? ''}
                onChange={(e) => {
                  const val = e.target.value;
                  onUpdateSticker(selectedSticker.id, {
                    motionTrackAttachment: val
                      ? {
                          trackId: val,
                          offsetX: selectedSticker.motionTrackAttachment?.offsetX ?? 0,
                          offsetY: selectedSticker.motionTrackAttachment?.offsetY ?? 0,
                          smoothing: selectedSticker.motionTrackAttachment?.smoothing ?? 25,
                        }
                      : undefined,
                  });
                }}
                className="min-h-[32px] px-2 rounded-lg bg-[#08070d] border border-white/15 text-[11px] text-white focus:outline-none"
              >
                <option value="">None (Static)</option>
                {motionTracks.map((trk) => (
                  <option key={trk.id} value={trk.id}>
                    {trk.name}
                  </option>
                ))}
              </select>
            </div>

            {selectedSticker.presetId !== 'censor_blur' && (
              <div className="flex items-center gap-1.5">
                {STICKER_COLORS.map((col) => (
                  <button
                    key={col}
                    type="button"
                    aria-label={`Sticker color ${col}`}
                    style={{ backgroundColor: col }}
                    onClick={() => onUpdateSticker(selectedSticker.id, { color: col })}
                    className={`w-6 h-6 rounded-full border-2 ${
                      (selectedSticker.color ?? '#a855f7') === col
                        ? 'border-white scale-110'
                        : 'border-transparent'
                    }`}
                  />
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {selectedSticker.motionTrackAttachment ? (
                <>
                  <div className="space-y-0.5">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-[#b5add1]">Offset X</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedSticker.motionTrackAttachment.offsetX}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={1}
                      value={selectedSticker.motionTrackAttachment.offsetX}
                      onChange={(e) =>
                        onUpdateSticker(selectedSticker.id, {
                          motionTrackAttachment: {
                            ...selectedSticker.motionTrackAttachment!,
                            offsetX: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full neon-range"
                    />
                  </div>
                  <div className="space-y-0.5">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-[#b5add1]">Offset Y</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedSticker.motionTrackAttachment.offsetY}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={1}
                      value={selectedSticker.motionTrackAttachment.offsetY}
                      onChange={(e) =>
                        onUpdateSticker(selectedSticker.id, {
                          motionTrackAttachment: {
                            ...selectedSticker.motionTrackAttachment!,
                            offsetY: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full neon-range"
                    />
                  </div>
                  <div className="space-y-0.5 col-span-2">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-[#b5add1]">Smoothing</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedSticker.motionTrackAttachment.smoothing ?? 25}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={selectedSticker.motionTrackAttachment.smoothing ?? 25}
                      onChange={(e) =>
                        onUpdateSticker(selectedSticker.id, {
                          motionTrackAttachment: {
                            ...selectedSticker.motionTrackAttachment!,
                            smoothing: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full neon-range"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-0.5">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-[#b5add1]">Pos X</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedSticker.xPercent}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      value={selectedSticker.xPercent}
                      onChange={(e) =>
                        onUpdateSticker(selectedSticker.id, { xPercent: Number(e.target.value) })
                      }
                      className="w-full neon-range"
                    />
                  </div>
                  <div className="space-y-0.5">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-[#b5add1]">Pos Y</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedSticker.yPercent}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={95}
                      value={selectedSticker.yPercent}
                      onChange={(e) =>
                        onUpdateSticker(selectedSticker.id, { yPercent: Number(e.target.value) })
                      }
                      className="w-full neon-range"
                    />
                  </div>
                </>
              )}

              <div className="space-y-0.5">
                <div className="flex justify-between text-[10px]">
                  <span className="text-[#b5add1]">Scale</span>
                  <span className="font-mono-tabular text-violet-300">
                    {selectedSticker.scale}%
                  </span>
                </div>
                <input
                  type="range"
                  min={25}
                  max={220}
                  value={selectedSticker.scale}
                  onChange={(e) =>
                    onUpdateSticker(selectedSticker.id, { scale: Number(e.target.value) })
                  }
                  className="w-full neon-range"
                />
              </div>

              <div className="space-y-0.5">
                <div className="flex justify-between text-[10px]">
                  <span className="text-[#b5add1]">Opacity</span>
                  <span className="font-mono-tabular text-violet-300">
                    {Math.round(selectedSticker.opacity ?? 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={100}
                  step={1}
                  value={selectedSticker.opacity ?? 100}
                  onChange={(e) =>
                    onUpdateSticker(selectedSticker.id, { opacity: Number(e.target.value) })
                  }
                  className="w-full neon-range"
                />
              </div>

              <div className="space-y-0.5">
                <div className="flex justify-between text-[10px]">
                  <span className="text-[#b5add1]">Rotation</span>
                  <span className="font-mono-tabular text-violet-300">
                    {Math.round(selectedSticker.rotation ?? 0)}°
                  </span>
                </div>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={1}
                  value={selectedSticker.rotation ?? 0}
                  onChange={(e) =>
                    onUpdateSticker(selectedSticker.id, { rotation: Number(e.target.value) })
                  }
                  className="w-full neon-range"
                />
              </div>

              <div className="space-y-0.5">
                <div className="flex justify-between text-[10px]">
                  <span className="text-[#b5add1]">Start Time</span>
                  <span className="font-mono-tabular text-violet-300">
                    {selectedSticker.startTime.toFixed(1)}s
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, totalDuration)}
                  step={0.1}
                  value={selectedSticker.startTime}
                  onChange={(e) =>
                    onUpdateSticker(selectedSticker.id, { startTime: Number(e.target.value) })
                  }
                  className="w-full neon-range"
                />
              </div>

              <div className="space-y-0.5 col-span-2">
                <div className="flex justify-between text-[10px]">
                  <span className="text-[#b5add1]">Duration</span>
                  <span className="font-mono-tabular text-violet-300">
                    {selectedSticker.duration.toFixed(1)}s
                  </span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={Math.max(3, totalDuration + 2)}
                  step={0.1}
                  value={selectedSticker.duration}
                  onChange={(e) =>
                    onUpdateSticker(selectedSticker.id, { duration: Number(e.target.value) })
                  }
                  className="w-full neon-range"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Quick Attach Existing Text / VFX / Overlay Clips to Active Track */}
      {activeTrack && (textOverlays.length > 0 || vfxLayers.length > 0 || overlayTrackClips.length > 0) && (
        <div className="rounded-2xl bg-[#141022] border border-white/8 p-3.5 space-y-2.5">
          <h4 className="font-display text-xs font-semibold uppercase tracking-wider text-[#b5add1]">
            Attach Layers to &ldquo;{activeTrack.name}&rdquo;
          </h4>

          <div className="space-y-1.5">
            {textOverlays.map((txt) => {
              const attachedToThis = txt.motionTrackAttachment?.trackId === activeTrack.id;
              return (
                <div
                  key={txt.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[#0e0b18] border border-white/8 px-2.5 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-white truncate">
                      Text: {txt.text}
                    </div>
                    <div className="text-[10px] text-[#8f86ad]">
                      {txt.startTime.toFixed(1)}s – {(txt.startTime + txt.duration).toFixed(1)}s
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateTextAttachment(
                        txt.id,
                        attachedToThis
                          ? undefined
                          : { trackId: activeTrack.id, offsetX: 0, offsetY: -8, smoothing: 30 }
                      )
                    }
                    className={`min-h-[30px] px-2.5 rounded-lg text-[10px] font-semibold flex items-center gap-1 shrink-0 ${
                      attachedToThis
                        ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200'
                        : 'bg-violet-600/25 border border-violet-500/40 text-violet-100'
                    }`}
                  >
                    {attachedToThis ? (
                      <>
                        <Unlink className="w-3 h-3" />
                        <span>Detach</span>
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3 h-3" />
                        <span>Attach</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}

            {vfxLayers.map((fx) => {
              const attachedToThis = fx.motionTrackAttachment?.trackId === activeTrack.id;
              return (
                <div
                  key={fx.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[#0e0b18] border border-white/8 px-2.5 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-white truncate">
                      VFX: {fx.name}
                    </div>
                    <div className="text-[10px] text-[#8f86ad]">
                      {fx.startTime.toFixed(1)}s – {(fx.startTime + fx.duration).toFixed(1)}s
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateVfxAttachment(
                        fx.id,
                        attachedToThis
                          ? undefined
                          : { trackId: activeTrack.id, offsetX: 0, offsetY: 0, smoothing: 25 }
                      )
                    }
                    className={`min-h-[30px] px-2.5 rounded-lg text-[10px] font-semibold flex items-center gap-1 shrink-0 ${
                      attachedToThis
                        ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200'
                        : 'bg-violet-600/25 border border-violet-500/40 text-violet-100'
                    }`}
                  >
                    {attachedToThis ? (
                      <>
                        <Unlink className="w-3 h-3" />
                        <span>Detach</span>
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3 h-3" />
                        <span>Attach</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}

            {overlayTrackClips.map((ov) => {
              const attachedToThis = ov.motionTrackAttachment?.trackId === activeTrack.id;
              return (
                <div
                  key={ov.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[#0e0b18] border border-white/8 px-2.5 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-white truncate">
                      {ov.track ?? 'V2'} PiP: {ov.name}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateClipAttachment(
                        ov.id,
                        attachedToThis
                          ? undefined
                          : { trackId: activeTrack.id, offsetX: 0, offsetY: 0, smoothing: 30 }
                      )
                    }
                    className={`min-h-[30px] px-2.5 rounded-lg text-[10px] font-semibold flex items-center gap-1 shrink-0 ${
                      attachedToThis
                        ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200'
                        : 'bg-violet-600/25 border border-violet-500/40 text-violet-100'
                    }`}
                  >
                    {attachedToThis ? (
                      <>
                        <Unlink className="w-3 h-3" />
                        <span>Detach</span>
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3 h-3" />
                        <span>Attach</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
