import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Diamond,
  Film,
  Layers,
  Link2,
  Lock,
  Magnet,
  Maximize2,
  Music,
  Package,
  Plus,
  Redo2,
  Scissors,
  Sparkles,
  Sticker,
  Type,
  Undo2,
  Unlink2,
  Unlock,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AudioClip,
  AudioTrackId,
  EditorToolTab,
  SelectedItem,
  StickerOverlay,
  TextOverlay,
  TextTrackId,
  TimelineTrackId,
  VfxLayer,
  VfxTrackId,
  VideoClip,
  VideoTrackId,
} from '../../types/editor';
import { computeClipSpans, formatTimecode } from '../../services/videoCompositor';
import {
  buildV1TransitionMarkers,
  getTransitionShortLabel,
} from '../../services/transitionEngine';
import {
  getActiveAudioWaveformBars,
  getAudioEffectiveDuration,
  getAudioOriginalDuration,
  getAudioSpeed,
  getAudioTrimEnd,
  getAudioTrimStart,
  isAudioClipAudible,
} from '../../services/audioWaveform';
import {
  collectSnapTargets,
  computeMagneticClipDragSnap,
  computeMagneticSnap,
  getGroupColor,
  getItemGroupId,
  getVisibleOptionalTracks,
  isTrackLocked,
  itemKey,
  OPTIONAL_EXTRA_TRACKS,
  type TimelineItemRef,
} from '../../services/timelineEngine';

interface TimelinePanelProps {
  clips: VideoClip[];
  vfxLayers?: VfxLayer[];
  textOverlays: TextOverlay[];
  audioClips: AudioClip[];
  stickerOverlays?: StickerOverlay[];
  selectedStickerId?: string | null;
  onSelectSticker?: (id: string, seekTime?: number) => void;
  lockedTracks?: TimelineTrackId[];
  extraTracks?: TimelineTrackId[];
  currentTime: number;
  totalDuration: number;
  selectedItem: SelectedItem;
  multiSelectedItems?: TimelineItemRef[];
  isMultiSelectMode?: boolean;
  snapEnabled?: boolean;
  rippleEnabled?: boolean;
  canUndo: boolean;
  canRedo?: boolean;
  onSeek: (time: number) => void;
  onSelectItem: (item: SelectedItem) => void;
  onToggleMultiSelectMode?: () => void;
  onToggleMultiSelectItem?: (item: TimelineItemRef) => void;
  onToggleTrackLock?: (track: TimelineTrackId) => void;
  onToggleExtraTrack?: (track: TimelineTrackId) => void;
  onToggleSnap?: () => void;
  onToggleRipple?: () => void;
  onGroupSelection?: () => void;
  onUngroupSelection?: () => void;
  onCreateNestedSequence?: () => void;
  onUnnestSequence?: (clipId: string) => void;
  onJumpCut?: (dir: 'prev' | 'next') => void;
  onSplitAtPlayhead: () => void;
  onAddMediaClick: () => void;
  onUndo: () => void;
  onRedo?: () => void;
  onTrimClip: (clipId: string, trimStart: number, trimEnd: number) => void;
  onTrimAudioClip?: (audioId: string, trimStart: number, trimEnd: number, startTime?: number) => void;
  onReorderVideoClip?: (clipId: string, dir: -1 | 1) => void;
  onMoveVideoStart?: (clipId: string, startTime: number) => void;
  onMoveVfxStart?: (id: string, startTime: number) => void;
  onMoveTextStart?: (id: string, startTime: number) => void;
  onMoveAudioStart?: (id: string, startTime: number) => void;
  onSeekToClipKeyframe?: (clipId: string, timelineTime: number) => void;
  activeTab?: EditorToolTab;
  onSelectTransitionCut?: (clipId: string, seekTime: number) => void;
  onTimelineGestureStart?: () => void;
  onTimelineGestureEnd?: () => void;
}

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  clips,
  vfxLayers = [],
  textOverlays,
  audioClips,
  stickerOverlays = [],
  selectedStickerId = null,
  onSelectSticker,
  lockedTracks = [],
  extraTracks = [],
  currentTime,
  totalDuration,
  selectedItem,
  multiSelectedItems = [],
  isMultiSelectMode = false,
  snapEnabled = true,
  rippleEnabled = false,
  canUndo,
  canRedo = false,
  onSeek,
  onSelectItem,
  onToggleMultiSelectMode,
  onToggleMultiSelectItem,
  onToggleTrackLock,
  onToggleExtraTrack,
  onToggleSnap,
  onToggleRipple,
  onGroupSelection,
  onUngroupSelection,
  onCreateNestedSequence,
  onUnnestSequence,
  onJumpCut,
  onSplitAtPlayhead,
  onAddMediaClick,
  onUndo,
  onRedo,
  onTrimClip,
  onTrimAudioClip,
  onReorderVideoClip,
  onMoveVideoStart,
  onMoveVfxStart,
  onMoveTextStart,
  onMoveAudioStart,
  onSeekToClipKeyframe,
  activeTab,
  onSelectTransitionCut,
  onTimelineGestureStart,
  onTimelineGestureEnd,
}) => {
  const [pxPerSec, setPxPerSec] = useState(48);
  const [snapGuideTime, setSnapGuideTime] = useState<number | null>(null);
  const [showTrackMenu, setShowTrackMenu] = useState(false);

  const trackAreaRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const pinchStateRef = useRef<{ initialDist: number; initialPx: number } | null>(null);
  const lastManualScrollAtRef = useRef(0);

  const pseudoProject = useMemo(
    () => ({
      id: 'tl',
      title: 'tl',
      updatedAt: 0,
      aspectRatio: '9:16' as const,
      coverImage: '',
      category: 'custom' as const,
      videoClips: clips,
      vfxLayers,
      textOverlays,
      audioClips,
      lockedTracks,
      extraTracks,
    }),
    [clips, vfxLayers, textOverlays, audioClips, lockedTracks, extraTracks]
  );

  const { showV4, showFX2, showT2, showA3 } = useMemo(
    () => getVisibleOptionalTracks(pseudoProject),
    [pseudoProject]
  );

  const v1Spans = computeClipSpans(clips, 'V1');
  const v2Spans = computeClipSpans(clips, 'V2');
  const v3Spans = computeClipSpans(clips, 'V3');
  const v4Spans = computeClipSpans(clips, 'V4');

  const fx1Layers = vfxLayers.filter((v) => (v.track ?? 'FX1') === 'FX1');
  const fx2Layers = vfxLayers.filter((v) => (v.track ?? 'FX1') === 'FX2');
  const t1Overlays = textOverlays.filter((t) => (t.track ?? 'T1') === 'T1');
  const t2Overlays = textOverlays.filter((t) => (t.track ?? 'T1') === 'T2');
  const a1Clips = audioClips.filter((a) => (a.track ?? 'A1') === 'A1');
  const a2Clips = audioClips.filter((a) => (a.track ?? 'A1') === 'A2');
  const a3Clips = audioClips.filter((a) => (a.track ?? 'A1') === 'A3');

  const maxAudioEnd = audioClips.reduce(
    (max, a) => Math.max(max, a.startTime + getAudioEffectiveDuration(a)),
    0
  );
  const maxTimelineSeek = Math.max(totalDuration, maxAudioEnd);
  const timelineLength = Math.max(maxTimelineSeek + 2, 10);
  const timelineWidth = Math.max(300, timelineLength * pxPerSec);

  const multiSelectedKeySet = useMemo(
    () => new Set(multiSelectedItems.map((item) => itemKey(item))),
    [multiSelectedItems]
  );

  const selectedGroupId = useMemo(() => {
    if (!selectedItem) return undefined;
    return getItemGroupId(pseudoProject, selectedItem);
  }, [pseudoProject, selectedItem]);

  const selectedSeqClip = useMemo(() => {
    if (selectedItem?.kind !== 'video') return null;
    const found = clips.find((c) => c.id === selectedItem.id);
    return found?.sourceType === 'sequence' ? found : null;
  }, [clips, selectedItem]);

  // Keep playhead comfortably in horizontal view without fighting active touch gestures
  useEffect(() => {
    if (performance.now() - lastManualScrollAtRef.current < 900) return;
    const scroller = scrollContainerRef.current;
    if (!scroller) return;
    const playheadX = currentTime * pxPerSec;
    const viewLeft = scroller.scrollLeft;
    const viewWidth = scroller.clientWidth;
    if (viewWidth <= 0) return;
    if (playheadX < viewLeft + 18 || playheadX > viewLeft + viewWidth - 28) {
      const targetScroll = Math.max(0, playheadX - viewWidth * 0.35);
      scroller.scrollTo({ left: targetScroll, behavior: 'auto' });
    }
  }, [currentTime, pxPerSec]);

  const handleFitZoom = () => {
    const scroller = scrollContainerRef.current;
    const viewW = scroller?.clientWidth ?? 340;
    const spanSec = Math.max(4, maxTimelineSeek + 1);
    const fitted = Math.round(Math.max(18, Math.min(140, (viewW - 32) / spanSec)));
    setPxPerSec(fitted);
  };

  // Two-finger pinch-to-zoom for Android mobile screens
  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    lastManualScrollAtRef.current = performance.now();
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStateRef.current = {
        initialDist: Math.hypot(dx, dy),
        initialPx: pxPerSec,
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchStateRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (pinchStateRef.current.initialDist > 12) {
        const ratio = dist / pinchStateRef.current.initialDist;
        const nextPx = Math.round(
          Math.max(18, Math.min(160, pinchStateRef.current.initialPx * ratio))
        );
        setPxPerSec(nextPx);
      }
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) {
      pinchStateRef.current = null;
    }
  };

  const handleItemClick = (e: React.MouseEvent, item: TimelineItemRef) => {
    if ((isMultiSelectMode || e.shiftKey) && onToggleMultiSelectItem) {
      e.stopPropagation();
      onToggleMultiSelectItem(item);
      return;
    }
    onSelectItem(item);
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const area = trackAreaRef.current;
    if (!area) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const snapTargets = collectSnapTargets(pseudoProject);

    const updateFromClientX = (clientX: number) => {
      const rect = area.getBoundingClientRect();
      const x = Math.max(0, Math.min(timelineWidth, clientX - rect.left));
      const rawTime = Math.min(maxTimelineSeek, Math.max(0, x / pxPerSec));
      const { snappedTime, snapGuideTime: guide } = computeMagneticSnap(
        rawTime,
        snapTargets,
        pxPerSec,
        snapEnabled,
        8
      );
      setSnapGuideTime(guide);
      onSeek(Math.min(maxTimelineSeek, snappedTime));
    };

    updateFromClientX(e.clientX);

    const handleMove = (moveEvt: PointerEvent) => {
      updateFromClientX(moveEvt.clientX);
    };
    const handleUp = () => {
      setSnapGuideTime(null);
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleTrimHandlePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    clip: VideoClip,
    edge: 'left' | 'right'
  ) => {
    e.stopPropagation();
    const track = clip.track ?? 'V1';
    if (isTrackLocked(lockedTracks, track)) return;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }
    onTimelineGestureStart?.();
    const startX = e.clientX;
    const initialTrimStart = clip.trimStart;
    const initialTrimEnd = clip.trimEnd;

    const handleMove = (moveEvt: PointerEvent) => {
      const deltaPx = moveEvt.clientX - startX;
      const deltaMediaSec = (deltaPx / pxPerSec) * clip.speed;
      if (edge === 'left') {
        const nextStart = Math.max(
          0,
          Math.min(initialTrimEnd - 0.25, initialTrimStart + deltaMediaSec)
        );
        onTrimClip(clip.id, Number(nextStart.toFixed(2)), initialTrimEnd);
      } else {
        const nextEnd = Math.min(
          clip.originalDuration,
          Math.max(initialTrimStart + 0.25, initialTrimEnd + deltaMediaSec)
        );
        onTrimClip(clip.id, initialTrimStart, Number(nextEnd.toFixed(2)));
      }
    };

    const handleUp = () => {
      onTimelineGestureEnd?.();
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleAudioTrimPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    aud: AudioClip,
    edge: 'left' | 'right'
  ) => {
    if (!onTrimAudioClip) return;
    const track = aud.track ?? 'A1';
    if (isTrackLocked(lockedTracks, track)) return;

    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }
    onTimelineGestureStart?.();
    const startX = e.clientX;
    const speed = getAudioSpeed(aud);
    const initialTrimStart = getAudioTrimStart(aud);
    const initialTrimEnd = getAudioTrimEnd(aud);
    const origDur = getAudioOriginalDuration(aud);
    const initialStart = aud.startTime;

    const handleMove = (moveEvt: PointerEvent) => {
      const deltaPx = moveEvt.clientX - startX;
      const deltaMediaSec = (deltaPx / pxPerSec) * speed;
      if (edge === 'left') {
        const nextStart = Math.max(
          0,
          Math.min(initialTrimEnd - 0.25, initialTrimStart + deltaMediaSec)
        );
        const clampedStart = Number(nextStart.toFixed(2));
        const nextTimelineStart = Math.max(
          0,
          Number((initialStart + (clampedStart - initialTrimStart) / speed).toFixed(2))
        );
        onTrimAudioClip(aud.id, clampedStart, initialTrimEnd, nextTimelineStart);
      } else {
        const nextEnd = Math.min(
          origDur,
          Math.max(initialTrimStart + 0.25, initialTrimEnd + deltaMediaSec)
        );
        onTrimAudioClip(aud.id, initialTrimStart, Number(nextEnd.toFixed(2)));
      }
    };

    const handleUp = () => {
      onTimelineGestureEnd?.();
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleHorizontalDragPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    itemId: string,
    track: TimelineTrackId,
    initialStart: number,
    itemDuration: number,
    maxStart: number,
    onMove: (nextStart: number) => void
  ) => {
    if (isTrackLocked(lockedTracks, track)) return;
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }
    onTimelineGestureStart?.();
    const startX = e.clientX;
    let moved = false;
    const snapTargets = collectSnapTargets(pseudoProject, {
      excludeIds: new Set([itemId]),
      playheadTime: currentTime,
    });

    const handleMove = (moveEvt: PointerEvent) => {
      const deltaPx = moveEvt.clientX - startX;
      if (Math.abs(deltaPx) > 4) moved = true;
      if (!moved) return;
      const rawStart = Math.max(
        0,
        Math.min(Math.max(0, maxStart), initialStart + deltaPx / pxPerSec)
      );
      const { snappedStart, snapGuideTime: guide } = computeMagneticClipDragSnap(
        rawStart,
        itemDuration,
        snapTargets,
        pxPerSec,
        snapEnabled,
        10
      );
      setSnapGuideTime(guide);
      onMove(Number(Math.min(Math.max(0, maxStart), snappedStart).toFixed(2)));
    };

    const handleUp = () => {
      setSnapGuideTime(null);
      onTimelineGestureEnd?.();
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleV1ReorderDragPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    clipId: string
  ) => {
    if (isTrackLocked(lockedTracks, 'V1')) return;
    if (!onReorderVideoClip || v1Spans.length < 2) return;
    const startX = e.clientX;
    let accumDx = 0;
    let lastX = startX;

    const handleMove = (moveEvt: PointerEvent) => {
      const dx = moveEvt.clientX - lastX;
      lastX = moveEvt.clientX;
      accumDx += dx;
      const threshold = 48;
      if (accumDx >= threshold) {
        accumDx = 0;
        onReorderVideoClip(clipId, 1);
      } else if (accumDx <= -threshold) {
        accumDx = 0;
        onReorderVideoClip(clipId, -1);
      }
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const renderTrackHeaderCell = (
    trackId: TimelineTrackId,
    heightClass: string,
    title: string,
    accentClass: string,
    icon: React.ReactNode
  ) => {
    const locked = isTrackLocked(lockedTracks, trackId);
    return (
      <div
        key={trackId}
        title={title}
        className={`${heightClass} rounded-md px-1 flex items-center justify-between gap-0.5 border transition-colors ${
          locked
            ? 'bg-rose-950/35 border-rose-500/35 text-rose-200'
            : accentClass
        }`}
      >
        <div className="flex items-center gap-0.5 text-[10px] font-mono-tabular font-semibold min-w-0">
          {icon}
          <span className="truncate">{trackId}</span>
        </div>
        {onToggleTrackLock && (
          <button
            type="button"
            aria-label={locked ? `Unlock ${trackId} track` : `Lock ${trackId} track`}
            title={locked ? `Unlock ${trackId}` : `Lock ${trackId}`}
            onClick={() => onToggleTrackLock(trackId)}
            className={`min-h-[24px] min-w-[24px] rounded flex items-center justify-center transition-colors ${
              locked
                ? 'bg-rose-500/25 text-rose-200 hover:bg-rose-500/40'
                : 'text-[#8f86ad] hover:text-white hover:bg-white/10'
            }`}
          >
            {locked ? <Lock className="w-2.5 h-2.5" /> : <Unlock className="w-2.5 h-2.5" />}
          </button>
        )}
      </div>
    );
  };

  const renderLockedRowVeil = (locked: boolean) =>
    locked ? (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(-45deg,rgba(244,63,94,0.08),rgba(244,63,94,0.08)_6px,transparent_6px,transparent_12px)] z-10"
      />
    ) : null;

  const renderVideoTrackRow = (
    trackId: VideoTrackId,
    spans: ReturnType<typeof computeClipSpans>,
    heightClass: string,
    emptyHint: string
  ) => {
    const locked = isTrackLocked(lockedTracks, trackId);
    const v1Markers = trackId === 'V1' ? buildV1TransitionMarkers(spans) : [];
    const markerByClipId = new Map(v1Markers.map((m) => [m.clipId, m]));
    return (
      <div
        className={`${heightClass} relative rounded-lg bg-[#110d1c] border ${
          locked ? 'border-rose-500/30 opacity-80' : 'border-white/6'
        } overflow-hidden`}
      >
        {renderLockedRowVeil(locked)}
        {spans.length === 0 ? (
          <div className="h-full px-3 flex items-center text-[10px] text-[#60577c]">
            <span>{locked ? `${trackId} locked` : emptyHint}</span>
          </div>
        ) : (
          spans.map((span) => {
            const refObj: TimelineItemRef = { kind: 'video', id: span.clip.id };
            const isSelected =
              selectedItem?.kind === 'video' && selectedItem.id === span.clip.id;
            const isMulti = multiSelectedKeySet.has(itemKey(refObj));
            const left = span.start * pxPerSec;
            const width = Math.max(40, span.duration * pxPerSec);
            const isOverlay = trackId !== 'V1';
            const isSeq = span.clip.sourceType === 'sequence';
            const transMarker = trackId === 'V1' ? markerByClipId.get(span.clip.id) : undefined;
            const transZonePx = transMarker?.isActive
              ? Math.min(width, Math.max(8, transMarker.effectiveDuration * pxPerSec))
              : 0;

            return (
              <div
                key={span.clip.id}
                onClick={(e) => handleItemClick(e, refObj)}
                onPointerDown={(e) => {
                  if (locked) return;
                  if (isOverlay && onMoveVideoStart) {
                    handleHorizontalDragPointerDown(
                      e,
                      span.clip.id,
                      trackId,
                      span.start,
                      span.duration,
                      Math.max(0, totalDuration + 8),
                      (nextStart) => onMoveVideoStart(span.clip.id, nextStart)
                    );
                  } else if (!isOverlay && onReorderVideoClip) {
                    handleV1ReorderDragPointerDown(e, span.clip.id);
                  }
                }}
                style={{ left: `${left}px`, width: `${width}px` }}
                className={`absolute top-0.5 bottom-0.5 rounded-lg overflow-hidden transition-shadow ${
                  locked
                    ? 'cursor-not-allowed'
                    : isOverlay
                      ? 'cursor-grab active:cursor-grabbing touch-none'
                      : 'cursor-pointer active:cursor-grabbing'
                } ${
                  isSelected
                    ? 'ring-2 ring-violet-400 shadow-[0_0_16px_rgba(168,85,247,0.45)] z-10'
                    : isMulti
                      ? 'ring-2 ring-fuchsia-400 shadow-[0_0_12px_rgba(232,121,249,0.4)] z-10'
                      : isSeq
                        ? 'border border-cyan-400/60 hover:border-cyan-300'
                        : 'border border-white/15 hover:border-violet-500/60'
                }`}
              >
                <img
                  src={span.clip.thumbnailUrl}
                  alt={span.clip.name}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover opacity-80 pointer-events-none"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-black/30 pointer-events-none" />

                {/* Shaded Transition Duration Span on V1 Entry */}
                {transZonePx > 0 && (
                  <div
                    style={{ width: `${transZonePx}px` }}
                    className="absolute left-0 top-0 bottom-0 bg-gradient-to-r from-violet-500/35 via-fuchsia-500/20 to-transparent border-r border-violet-300/45 pointer-events-none"
                  />
                )}

                <div className="absolute left-1 top-1 flex items-center gap-1 pointer-events-none">
                  {isSeq && (
                    <span className="px-1 py-0.5 rounded bg-cyan-500/85 text-[8px] font-bold uppercase text-[#061018]">
                      SEQ
                    </span>
                  )}
                  {span.clip.groupId && (
                    <span
                      title="Grouped clip"
                      style={{ backgroundColor: getGroupColor(span.clip.groupId) }}
                      className="px-1 py-0.5 rounded text-[8px] font-bold text-white inline-flex items-center gap-0.5"
                    >
                      <Link2 className="w-2 h-2" />
                    </span>
                  )}
                </div>

                {/* Keyframe Diamond Markers */}
                {(span.clip.keyframes?.length ?? 0) > 0 && (
                  <>
                    {span.clip.keyframes!.map((kf) => {
                      const clampedLocal = Math.max(0, Math.min(span.duration, kf.time));
                      const markerLeft = Math.max(
                        6,
                        Math.min(width - 6, clampedLocal * pxPerSec)
                      );
                      const kfTimelineTime = span.start + clampedLocal;
                      const isAtPlayhead = Math.abs(currentTime - kfTimelineTime) <= 0.08;
                      return (
                        <button
                          key={kf.id}
                          type="button"
                          title={`Keyframe at ${clampedLocal.toFixed(2)}s`}
                          aria-label={`Jump to keyframe at ${clampedLocal.toFixed(2)}s`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (onSeekToClipKeyframe) {
                              onSeekToClipKeyframe(span.clip.id, kfTimelineTime);
                            } else {
                              onSelectItem({ kind: 'video', id: span.clip.id });
                              onSeek(kfTimelineTime);
                            }
                          }}
                          style={{ left: `${markerLeft}px` }}
                          className={`absolute top-1.5 -translate-x-1/2 w-2.5 h-2.5 rotate-45 z-20 transition-transform hover:scale-125 focus:outline-none ${
                            isAtPlayhead
                              ? 'bg-amber-300 border border-white shadow-[0_0_8px_rgba(252,211,77,0.95)] scale-115'
                              : 'bg-violet-300 border border-[#08070d] shadow-[0_0_6px_rgba(168,85,247,0.85)]'
                          }`}
                        />
                      );
                    })}
                  </>
                )}

                <div className="absolute inset-x-3 bottom-0.5 flex items-center justify-between gap-1 pointer-events-none">
                  <span className="text-[10px] font-medium text-white truncate flex items-center gap-1">
                    <span className="truncate">{span.clip.name}</span>
                    {(span.clip.keyframes?.length ?? 0) > 0 && (
                      <span className="inline-flex items-center gap-0.5 text-[8px] font-mono-tabular text-amber-300 shrink-0">
                        <Diamond className="w-2 h-2 fill-current" />
                        {span.clip.keyframes!.length}
                      </span>
                    )}
                  </span>
                  <span className="text-[9px] font-mono-tabular text-violet-300 shrink-0">
                    {span.clip.sourceType === 'image'
                      ? `${span.duration.toFixed(1)}s`
                      : span.clip.speed !== 1
                        ? `${span.clip.speed}x`
                        : ''}
                  </span>
                </div>

                {isSelected && !locked && (
                  <>
                    <div
                      onPointerDown={(e) => handleTrimHandlePointerDown(e, span.clip, 'left')}
                      className="absolute left-0 top-0 bottom-0 w-7 sm:w-4 bg-violet-500 hover:bg-violet-400 cursor-ew-resize flex items-center justify-center touch-none z-20"
                      title="Drag edge to trim start"
                    >
                      <div className="w-0.5 h-4 bg-white rounded-full" />
                    </div>
                    <div
                      onPointerDown={(e) => handleTrimHandlePointerDown(e, span.clip, 'right')}
                      className="absolute right-0 top-0 bottom-0 w-7 sm:w-4 bg-violet-500 hover:bg-violet-400 cursor-ew-resize flex items-center justify-center touch-none z-20"
                      title="Drag edge to trim end / photo duration"
                    >
                      <div className="w-0.5 h-4 bg-white rounded-full" />
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}

        {/* Interactive Cut-Seam Transition Markers (V1) */}
        {trackId === 'V1' &&
          v1Markers.map((marker) => {
            const seamX = marker.cutTime * pxPerSec;
            const isFocusedCut =
              selectedItem?.kind === 'video' &&
              selectedItem.id === marker.clipId &&
              activeTab === 'transitions';
            const isInsideWindow =
              marker.isActive &&
              currentTime >= marker.cutTime &&
              currentTime <= marker.windowEnd;
            const targetSeek = marker.isActive
              ? Number((marker.cutTime + marker.effectiveDuration * 0.45).toFixed(2))
              : marker.cutTime;
            return (
              <button
                key={`trans_${marker.clipId}`}
                type="button"
                aria-label={
                  marker.isActive
                    ? `Edit ${marker.transitionIn} transition before ${marker.clipName}`
                    : `Add transition before ${marker.clipName}`
                }
                title={
                  marker.isActive
                    ? `${getTransitionShortLabel(marker.transitionIn)} · ${marker.transitionDuration.toFixed(2)}s · ${marker.transitionIntensity}% (Click to edit)`
                    : `Add transition before ${marker.clipName}`
                }
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (onSelectTransitionCut) {
                    onSelectTransitionCut(marker.clipId, targetSeek);
                  } else {
                    onSelectItem({ kind: 'video', id: marker.clipId });
                    onSeek(targetSeek);
                  }
                }}
                style={{ left: `${seamX}px` }}
                className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 h-5 px-1.5 rounded-md border flex items-center gap-0.5 text-[8px] font-bold uppercase tracking-tight transition-all shadow-md focus:outline-none ${
                  marker.isActive
                    ? isFocusedCut || isInsideWindow
                      ? 'bg-amber-400 border-white text-[#08070d] shadow-[0_0_12px_rgba(251,191,36,0.9)] scale-105'
                      : 'bg-violet-600/95 hover:bg-violet-500 border-violet-200/80 text-white shadow-[0_0_10px_rgba(139,92,246,0.75)]'
                    : isFocusedCut
                      ? 'bg-violet-600 border-white text-white'
                      : 'bg-[#171128]/95 hover:bg-violet-600/85 border-white/30 text-[#c7bfe3] hover:text-white'
                }`}
              >
                <ArrowLeftRight className="w-2.5 h-2.5 shrink-0" />
                {marker.isActive && (
                  <span className="leading-none">
                    {getTransitionShortLabel(marker.transitionIn)} {marker.transitionDuration.toFixed(1)}s
                  </span>
                )}
              </button>
            );
          })}
      </div>
    );
  };

  const renderVfxTrackRow = (trackId: VfxTrackId, list: VfxLayer[], emptyHint: string) => {
    const locked = isTrackLocked(lockedTracks, trackId);
    return (
      <div
        className={`h-7 relative rounded-lg bg-[#110d1c]/80 border ${
          locked ? 'border-rose-500/30 opacity-80' : 'border-white/6'
        } overflow-hidden`}
      >
        {renderLockedRowVeil(locked)}
        {list.length === 0 ? (
          <div className="h-full px-3 flex items-center gap-1.5 text-[10px] text-[#60577c]">
            <span>{locked ? `${trackId} locked` : emptyHint}</span>
          </div>
        ) : (
          list.map((fx) => {
            const refObj: TimelineItemRef = { kind: 'vfx', id: fx.id };
            const isSelected = selectedItem?.kind === 'vfx' && selectedItem.id === fx.id;
            const isMulti = multiSelectedKeySet.has(itemKey(refObj));
            const left = fx.startTime * pxPerSec;
            const width = Math.max(40, fx.duration * pxPerSec);
            return (
              <button
                key={fx.id}
                type="button"
                onClick={(e) => handleItemClick(e, refObj)}
                onPointerDown={(e) =>
                  !locked &&
                  onMoveVfxStart &&
                  handleHorizontalDragPointerDown(
                    e,
                    fx.id,
                    trackId,
                    fx.startTime,
                    fx.duration,
                    Math.max(0, totalDuration + 4),
                    (nextStart) => onMoveVfxStart(fx.id, nextStart)
                  )
                }
                style={{ left: `${left}px`, width: `${width}px` }}
                className={`absolute top-0.5 bottom-0.5 rounded-md px-2 flex items-center gap-1 text-left transition-colors ${
                  locked ? 'cursor-not-allowed' : 'touch-none cursor-grab active:cursor-grabbing'
                } ${!fx.enabled ? 'opacity-45' : ''} ${
                  isSelected
                    ? 'bg-purple-600/90 text-white ring-1 ring-white z-10'
                    : isMulti
                      ? 'bg-purple-700/90 text-white ring-2 ring-fuchsia-400 z-10'
                      : 'bg-purple-950/85 border border-purple-500/45 text-purple-100 hover:bg-purple-900/80'
                }`}
              >
                <Sparkles className="w-2.5 h-2.5 shrink-0" />
                {fx.groupId && (
                  <span
                    style={{ backgroundColor: getGroupColor(fx.groupId) }}
                    className="w-2 h-2 rounded-full shrink-0"
                  />
                )}
                <span className="text-[10px] font-medium truncate">{fx.name}</span>
              </button>
            );
          })
        )}
      </div>
    );
  };

  const renderTextTrackRow = (trackId: TextTrackId, list: TextOverlay[], emptyHint: string) => {
    const locked = isTrackLocked(lockedTracks, trackId);
    return (
      <div
        className={`h-8 relative rounded-lg bg-[#110d1c]/80 border ${
          locked ? 'border-rose-500/30 opacity-80' : 'border-white/6'
        } overflow-hidden`}
      >
        {renderLockedRowVeil(locked)}
        {list.length === 0 ? (
          <div className="h-full px-3 flex items-center gap-1.5 text-[10px] text-[#60577c]">
            <span>{locked ? `${trackId} locked` : emptyHint}</span>
          </div>
        ) : (
          list.map((txt) => {
            const refObj: TimelineItemRef = { kind: 'text', id: txt.id };
            const isSelected = selectedItem?.kind === 'text' && selectedItem.id === txt.id;
            const isMulti = multiSelectedKeySet.has(itemKey(refObj));
            const left = txt.startTime * pxPerSec;
            const width = Math.max(44, txt.duration * pxPerSec);
            return (
              <button
                key={txt.id}
                type="button"
                onClick={(e) => handleItemClick(e, refObj)}
                onPointerDown={(e) =>
                  !locked &&
                  onMoveTextStart &&
                  handleHorizontalDragPointerDown(
                    e,
                    txt.id,
                    trackId,
                    txt.startTime,
                    txt.duration,
                    Math.max(0, totalDuration + 2),
                    (nextStart) => onMoveTextStart(txt.id, nextStart)
                  )
                }
                style={{ left: `${left}px`, width: `${width}px` }}
                className={`absolute top-0.5 bottom-0.5 rounded-md px-2 flex items-center gap-1 text-left transition-colors ${
                  locked ? 'cursor-not-allowed' : 'touch-none cursor-grab active:cursor-grabbing'
                } ${
                  isSelected
                    ? 'bg-fuchsia-600/90 text-white ring-1 ring-white z-10'
                    : isMulti
                      ? 'bg-fuchsia-700/90 text-white ring-2 ring-amber-300 z-10'
                      : 'bg-fuchsia-950/80 border border-fuchsia-500/40 text-fuchsia-100 hover:bg-fuchsia-900/80'
                }`}
              >
                <Type className="w-3 h-3 shrink-0" />
                {txt.groupId && (
                  <span
                    style={{ backgroundColor: getGroupColor(txt.groupId) }}
                    className="w-2 h-2 rounded-full shrink-0"
                  />
                )}
                <span className="text-[10px] font-medium truncate">{txt.text}</span>
              </button>
            );
          })
        )}
      </div>
    );
  };

  const renderAudioTrackRow = (trackId: AudioTrackId, list: AudioClip[], emptyHint: string) => {
    const locked = isTrackLocked(lockedTracks, trackId);
    return (
      <div
        className={`h-8 relative rounded-lg bg-[#110d1c]/80 border ${
          locked ? 'border-rose-500/30 opacity-80' : 'border-white/6'
        } overflow-hidden`}
      >
        {renderLockedRowVeil(locked)}
        {list.length === 0 ? (
          <div className="h-full px-3 flex items-center gap-1.5 text-[10px] text-[#60577c]">
            <span>{locked ? `${trackId} locked` : emptyHint}</span>
          </div>
        ) : (
          list.map((aud) => {
            const refObj: TimelineItemRef = { kind: 'audio', id: aud.id };
            const isSelected = selectedItem?.kind === 'audio' && selectedItem.id === aud.id;
            const isMulti = multiSelectedKeySet.has(itemKey(refObj));
            const effectiveDur = getAudioEffectiveDuration(aud);
            const speed = getAudioSpeed(aud);
            const audible = isAudioClipAudible(aud, audioClips);
            const left = aud.startTime * pxPerSec;
            const width = Math.max(48, effectiveDur * pxPerSec);
            const barCount = Math.max(8, Math.min(72, Math.floor(width / 7)));
            const waveformBars = getActiveAudioWaveformBars(aud, barCount);

            return (
              <div
                key={aud.id}
                role="button"
                tabIndex={0}
                onClick={(e) => handleItemClick(e, refObj)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectItem(refObj);
                  }
                }}
                onPointerDown={(e) =>
                  !locked &&
                  onMoveAudioStart &&
                  handleHorizontalDragPointerDown(
                    e,
                    aud.id,
                    trackId,
                    aud.startTime,
                    effectiveDur,
                    Math.max(0, maxTimelineSeek + 4),
                    (nextStart) => onMoveAudioStart(aud.id, nextStart)
                  )
                }
                style={{ left: `${left}px`, width: `${width}px` }}
                className={`absolute top-0.5 bottom-0.5 rounded-md px-2 flex items-center justify-between gap-1 overflow-hidden transition-colors ${
                  locked ? 'cursor-not-allowed' : 'touch-none cursor-grab active:cursor-grabbing'
                } ${!audible ? 'opacity-45' : ''} ${
                  isSelected
                    ? 'bg-violet-700/85 text-white ring-1 ring-violet-300 z-10'
                    : isMulti
                      ? 'bg-violet-800/85 text-white ring-2 ring-fuchsia-400 z-10'
                      : trackId === 'A2'
                        ? 'bg-[#2a1647] border border-fuchsia-500/40 text-fuchsia-100 hover:bg-[#341c58]'
                        : trackId === 'A3'
                          ? 'bg-[#192045] border border-indigo-400/45 text-indigo-100 hover:bg-[#222c5c]'
                          : 'bg-[#21153d] border border-violet-500/40 text-violet-100 hover:bg-[#2a1b4e]'
                }`}
              >
                <div className="flex items-center gap-1 z-10 min-w-0 pointer-events-none">
                  {aud.muted ? (
                    <VolumeX className="w-3 h-3 shrink-0 text-rose-300" />
                  ) : (
                    <Music className="w-3 h-3 shrink-0 text-violet-300" />
                  )}
                  {aud.groupId && (
                    <span
                      style={{ backgroundColor: getGroupColor(aud.groupId) }}
                      className="w-2 h-2 rounded-full shrink-0"
                    />
                  )}
                  {aud.solo && (
                    <span className="px-1 py-[1px] rounded bg-amber-400 text-[#08070d] text-[8px] font-bold leading-none shrink-0">
                      S
                    </span>
                  )}
                  <span className="text-[10px] font-medium truncate">{aud.name}</span>
                </div>

                {speed !== 1 && (
                  <span className="z-10 text-[9px] font-mono-tabular text-violet-200/90 shrink-0 pointer-events-none">
                    {speed.toFixed(speed % 0.5 === 0 ? 1 : 2)}x
                  </span>
                )}

                <div
                  aria-hidden="true"
                  className="absolute inset-0 flex items-center justify-between gap-[2px] px-1 opacity-35 pointer-events-none"
                >
                  {waveformBars.length > 0 ? (
                    waveformBars.map((peak, idx) => (
                      <div
                        key={idx}
                        style={{ height: `${Math.round(Math.max(12, Math.min(92, peak * 92)))}%` }}
                        className="w-[2.5px] rounded-full bg-violet-200 shrink-0"
                      />
                    ))
                  ) : (
                    <div className="w-full h-[1.5px] rounded-full bg-violet-300/40" />
                  )}
                </div>

                {isSelected && onTrimAudioClip && !locked && (
                  <>
                    <div
                      onPointerDown={(e) => handleAudioTrimPointerDown(e, aud, 'left')}
                      className="absolute left-0 top-0 bottom-0 w-6 sm:w-4 bg-violet-400/90 hover:bg-violet-300 cursor-ew-resize flex items-center justify-center touch-none z-20"
                      title="Drag edge to trim audio start"
                    >
                      <div className="w-0.5 h-3.5 bg-[#08070d] rounded-full" />
                    </div>
                    <div
                      onPointerDown={(e) => handleAudioTrimPointerDown(e, aud, 'right')}
                      className="absolute right-0 top-0 bottom-0 w-6 sm:w-4 bg-violet-400/90 hover:bg-violet-300 cursor-ew-resize flex items-center justify-center touch-none z-20"
                      title="Drag edge to trim audio end"
                    >
                      <div className="w-0.5 h-3.5 bg-[#08070d] rounded-full" />
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>
    );
  };

  const ticksCount = Math.ceil(timelineLength);

  return (
    <div className="bg-[#0b0914] border-b border-white/10 flex flex-col select-none shrink-0 lg:shrink lg:flex-1 lg:min-h-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] relative">
      {/* Timeline Action Bar */}
      <div className="px-2.5 sm:px-3 py-1.5 border-b border-white/8 bg-[#0e0b1a]/80 flex items-center justify-between gap-1.5 overflow-x-auto studio-scroll">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onSplitAtPlayhead}
            disabled={clips.length === 0 && selectedItem?.kind !== 'audio'}
            className="min-h-[40px] px-2.5 sm:px-3 rounded-lg bg-[#161126] hover:bg-[#1f1836] active:scale-[0.98] border border-white/10 text-xs font-semibold text-white flex items-center gap-1 transition-all disabled:opacity-40 whitespace-nowrap"
          >
            <Scissors className="w-3.5 h-3.5 text-violet-400" />
            <span>Split</span>
          </button>

          <button
            type="button"
            onClick={onAddMediaClick}
            className="min-h-[40px] px-2.5 sm:px-3 rounded-lg bg-[#161126] hover:bg-[#1f1836] active:scale-[0.98] border border-white/10 text-xs font-semibold text-white flex items-center gap-1 transition-all whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5 text-violet-400" />
            <span className="hidden xs:inline sm:inline">Media</span>
          </button>

          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            aria-label="Undo last edit"
            className="min-h-[40px] min-w-[40px] px-2 rounded-lg bg-[#161126] hover:bg-[#1f1836] border border-white/10 text-xs font-medium text-[#c7bfe3] flex items-center justify-center gap-1 transition-colors disabled:opacity-35"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>

          {onRedo && (
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              aria-label="Redo edit"
              className="min-h-[40px] min-w-[40px] px-2 rounded-lg bg-[#161126] hover:bg-[#1f1836] border border-white/10 text-xs font-medium text-[#c7bfe3] flex items-center justify-center gap-1 transition-colors disabled:opacity-35"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Magnetic Snap & Ripple Toggles */}
          {onToggleSnap && (
            <button
              type="button"
              onClick={onToggleSnap}
              aria-pressed={snapEnabled}
              title="Toggle Magnetic Snapping"
              className={`min-h-[40px] px-2.5 rounded-lg border text-xs font-semibold flex items-center gap-1 transition-colors whitespace-nowrap ${
                snapEnabled
                  ? 'bg-violet-600/30 border-violet-400 text-white shadow-[0_0_12px_rgba(139,92,246,0.3)]'
                  : 'bg-[#161126] border-white/10 text-[#9d94ba] hover:text-white'
              }`}
            >
              <Magnet className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Snap</span>
            </button>
          )}

          {onToggleRipple && (
            <button
              type="button"
              onClick={onToggleRipple}
              aria-pressed={rippleEnabled}
              title="Toggle Ripple Editing (auto-shift downstream tracks on V1 trim/delete)"
              className={`min-h-[40px] px-2.5 rounded-lg border text-xs font-semibold flex items-center gap-1 transition-colors whitespace-nowrap ${
                rippleEnabled
                  ? 'bg-fuchsia-600/30 border-fuchsia-400 text-fuchsia-100 shadow-[0_0_12px_rgba(217,70,239,0.35)]'
                  : 'bg-[#161126] border-white/10 text-[#9d94ba] hover:text-white'
              }`}
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Ripple</span>
            </button>
          )}

          {/* Multi-Select, Group & Nested Sequence Controls */}
          {onToggleMultiSelectMode && (
            <button
              type="button"
              onClick={onToggleMultiSelectMode}
              aria-pressed={isMultiSelectMode}
              title="Multi-select clips to Group or Create Nested Sequence"
              className={`min-h-[40px] px-2.5 rounded-lg border text-xs font-semibold flex items-center gap-1 transition-colors whitespace-nowrap ${
                isMultiSelectMode
                  ? 'bg-amber-500/25 border-amber-400 text-amber-100'
                  : 'bg-[#161126] border-white/10 text-[#9d94ba] hover:text-white'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">
                {multiSelectedItems.length > 0 ? `Selected (${multiSelectedItems.length})` : 'Multi'}
              </span>
            </button>
          )}

          {onGroupSelection && multiSelectedItems.length >= 2 && (
            <button
              type="button"
              onClick={onGroupSelection}
              title="Group selected items so they move together"
              className="min-h-[40px] px-2.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-xs font-semibold text-white flex items-center gap-1 whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>Group ({multiSelectedItems.length})</span>
            </button>
          )}

          {onUngroupSelection && selectedGroupId && (
            <button
              type="button"
              onClick={onUngroupSelection}
              title="Ungroup linked clips"
              className="min-h-[40px] px-2.5 rounded-lg bg-[#161126] hover:bg-[#231b3d] border border-violet-500/40 text-xs font-semibold text-violet-200 flex items-center gap-1 whitespace-nowrap"
            >
              <Unlink2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Ungroup</span>
            </button>
          )}

          {onCreateNestedSequence && (multiSelectedItems.length >= 2 || selectedGroupId) && (
            <button
              type="button"
              onClick={onCreateNestedSequence}
              title="Pack selection into a Compound / Nested Sequence"
              className="min-h-[40px] px-2.5 rounded-lg bg-cyan-600/25 hover:bg-cyan-600/40 border border-cyan-400/50 text-xs font-semibold text-cyan-100 flex items-center gap-1 whitespace-nowrap"
            >
              <Package className="w-3.5 h-3.5" />
              <span>Nest</span>
            </button>
          )}

          {onUnnestSequence && selectedSeqClip && (
            <button
              type="button"
              onClick={() => onUnnestSequence(selectedSeqClip.id)}
              title="Expand Nested Sequence back into individual clips"
              className="min-h-[40px] px-2.5 rounded-lg bg-cyan-600/25 hover:bg-cyan-600/40 border border-cyan-400/50 text-xs font-semibold text-cyan-100 flex items-center gap-1 whitespace-nowrap"
            >
              <Package className="w-3.5 h-3.5" />
              <span>Break Apart</span>
            </button>
          )}

          {onToggleExtraTrack && (
            <button
              type="button"
              onClick={() => setShowTrackMenu((s) => !s)}
              className={`min-h-[40px] px-2.5 rounded-lg border text-xs font-semibold flex items-center gap-1 whitespace-nowrap ${
                showTrackMenu
                  ? 'bg-violet-600/30 border-violet-400 text-white'
                  : 'bg-[#161126] border-white/10 text-[#c7bfe3] hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-violet-400" />
              <span>+Tracks</span>
            </button>
          )}
        </div>

        {/* Right: Cut Navigation & Pinch/Button Zoom */}
        <div className="flex items-center gap-1 shrink-0">
          {onJumpCut && (
            <>
              <button
                type="button"
                aria-label="Jump to previous cut"
                title="Previous Cut / Edge"
                onClick={() => onJumpCut('prev')}
                className="min-h-[38px] min-w-[38px] rounded-lg hover:bg-white/6 flex items-center justify-center text-[#b5add1] hover:text-white"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="Jump to next cut"
                title="Next Cut / Edge"
                onClick={() => onJumpCut('next')}
                className="min-h-[38px] min-w-[38px] rounded-lg hover:bg-white/6 flex items-center justify-center text-[#b5add1] hover:text-white"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </>
          )}

          <button
            type="button"
            aria-label="Zoom out timeline"
            onClick={() => setPxPerSec((p) => Math.max(18, p - 12))}
            className="min-h-[38px] min-w-[38px] rounded-lg hover:bg-white/6 flex items-center justify-center text-[#9d94ba] hover:text-white"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleFitZoom}
            title="Fit full timeline in view"
            className="min-h-[34px] px-1.5 rounded-md hover:bg-white/6 text-[11px] font-mono-tabular text-[#b5add1] flex items-center gap-1"
          >
            <span>{Math.round((pxPerSec / 48) * 100)}%</span>
            <Maximize2 className="w-2.5 h-2.5 opacity-70" />
          </button>
          <button
            type="button"
            aria-label="Zoom in timeline"
            onClick={() => setPxPerSec((p) => Math.min(160, p + 12))}
            className="min-h-[38px] min-w-[38px] rounded-lg hover:bg-white/6 flex items-center justify-center text-[#9d94ba] hover:text-white"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Expandable Extra Track Toggles (V4, FX2, T2, A3) */}
      {showTrackMenu && onToggleExtraTrack && (
        <div className="px-3 py-2 border-b border-white/8 bg-[#120e21] flex items-center gap-2 overflow-x-auto studio-scroll">
          <span className="text-[11px] text-[#9d94ba] font-medium shrink-0">
            Extra Practical Tracks:
          </span>
          {OPTIONAL_EXTRA_TRACKS.map((trk) => {
            const visible =
              (trk === 'V4' && showV4) ||
              (trk === 'FX2' && showFX2) ||
              (trk === 'T2' && showT2) ||
              (trk === 'A3' && showA3);
            return (
              <button
                key={trk}
                type="button"
                onClick={() => onToggleExtraTrack(trk)}
                className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap ${
                  visible
                    ? 'bg-violet-600/35 border-violet-400 text-white'
                    : 'bg-[#08070d] border-white/10 text-[#9d94ba] hover:text-white'
                }`}
              >
                {visible ? `✓ ${trk}` : `+ ${trk}`}{' '}
                {trk === 'V4'
                  ? 'Overlay'
                  : trk === 'FX2'
                    ? 'VFX'
                    : trk === 'T2'
                      ? 'Text'
                      : 'Voice/Audio'}
              </button>
            );
          })}
        </div>
      )}

      {/* Multi-Track Scrollable Area */}
      <div className="flex min-w-0 max-h-[26dvh] sm:max-h-[268px] lg:max-h-none lg:flex-1 lg:min-h-0 overflow-y-auto studio-scroll">
        {/* Sticky Left Track Header Column with Lock Controls */}
        <div className="w-16 sm:w-[70px] shrink-0 bg-[#090710]/95 border-r border-white/8 flex flex-col pt-7 pb-2 px-1 gap-1.5 sticky left-0 z-10 backdrop-blur-sm">
          {showV4 &&
            renderTrackHeaderCell(
              'V4',
              'h-7',
              'Overlay Track V4',
              'bg-white/[0.03] border-white/10 text-violet-300/80',
              <Layers className="w-2.5 h-2.5 shrink-0" />
            )}
          {renderTrackHeaderCell(
            'V3',
            'h-7',
            'Overlay Track V3',
            'bg-white/[0.02] border-white/8 text-violet-300/75',
            <Layers className="w-2.5 h-2.5 shrink-0" />
          )}
          {renderTrackHeaderCell(
            'V2',
            'h-7',
            'Overlay Track V2',
            'bg-white/[0.02] border-white/8 text-violet-300/85',
            <Layers className="w-2.5 h-2.5 shrink-0" />
          )}
          {renderTrackHeaderCell(
            'V1',
            'h-11',
            'Main Video/Photo Track V1',
            'bg-violet-500/10 border-violet-500/25 text-violet-200',
            <Film className="w-3 h-3 text-violet-300 shrink-0" />
          )}
          {showFX2 &&
            renderTrackHeaderCell(
              'FX2',
              'h-7',
              'VFX Track FX2',
              'bg-purple-500/8 border-purple-500/20 text-purple-300',
              <Sparkles className="w-2.5 h-2.5 shrink-0" />
            )}
          {renderTrackHeaderCell(
            'FX1',
            'h-7',
            'Stackable VFX Track FX1',
            'bg-purple-500/8 border-purple-500/20 text-purple-300',
            <Sparkles className="w-2.5 h-2.5 shrink-0" />
          )}
          {showT2 &&
            renderTrackHeaderCell(
              'T2',
              'h-8',
              'Text Track T2',
              'bg-fuchsia-500/8 border-fuchsia-500/20 text-fuchsia-300',
              <Type className="w-2.5 h-2.5 shrink-0" />
            )}
          {renderTrackHeaderCell(
            'T1',
            'h-8',
            'Text & Subtitles Track T1',
            'bg-fuchsia-500/8 border-fuchsia-500/20 text-fuchsia-300',
            <Type className="w-2.5 h-2.5 shrink-0" />
          )}
          {stickerOverlays.length > 0 && (
            <div
              title="Tracked & Overlay Stickers"
              className="h-7 rounded-md border px-1.5 flex items-center justify-between gap-1 text-[9px] font-bold tracking-wide bg-amber-500/10 border-amber-400/25 text-amber-300"
            >
              <div className="flex items-center gap-1 min-w-0">
                <Sticker className="w-2.5 h-2.5 shrink-0" />
                <span className="truncate">STK</span>
              </div>
            </div>
          )}
          {renderTrackHeaderCell(
            'A1',
            'h-8',
            'Audio Track A1',
            'bg-violet-500/8 border-violet-500/20 text-violet-300',
            <Music className="w-2.5 h-2.5 shrink-0" />
          )}
          {renderTrackHeaderCell(
            'A2',
            'h-8',
            'Audio Track A2',
            'bg-fuchsia-500/8 border-fuchsia-500/20 text-fuchsia-300',
            <Music className="w-2.5 h-2.5 shrink-0" />
          )}
          {showA3 &&
            renderTrackHeaderCell(
              'A3',
              'h-8',
              'Audio Track A3 (Voice / Extra)',
              'bg-indigo-500/10 border-indigo-400/25 text-indigo-300',
              <Music className="w-2.5 h-2.5 shrink-0" />
            )}
        </div>

        {/* Scrollable Tracks with Pinch Zoom & Magnetic Snap Guide */}
        <div
          ref={scrollContainerRef}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          className="flex-1 overflow-x-auto studio-scroll px-3 pb-2 pt-0.5 touch-pan-x relative"
        >
          <div
            ref={trackAreaRef}
            style={{ width: `${timelineWidth}px` }}
            className="relative space-y-1.5"
          >
            {/* Time Ruler (Draggable scrubbing with optional snap) */}
            <div
              onPointerDown={handleRulerPointerDown}
              className="h-6 border-b border-white/8 relative cursor-ew-resize touch-none"
            >
              {Array.from({ length: ticksCount + 1 }).map((_, sec) => (
                <div
                  key={sec}
                  style={{ left: `${sec * pxPerSec}px` }}
                  className="absolute top-0 bottom-0 flex flex-col justify-end pointer-events-none"
                >
                  <span className="text-[10px] font-mono-tabular text-[#7c7399] -translate-x-1/2 mb-1">
                    {formatTimecode(sec).slice(0, 5)}
                  </span>
                  <div className="w-px h-1.5 bg-white/15" />
                </div>
              ))}
            </div>

            {showV4 && renderVideoTrackRow('V4', v4Spans, 'h-7', 'V4 top-left PiP overlay')}
            {renderVideoTrackRow('V3', v3Spans, 'h-7', 'V3 top overlay (assign in Trim)')}
            {renderVideoTrackRow('V2', v2Spans, 'h-7', 'V2 PiP overlay (assign in Trim)')}
            {renderVideoTrackRow('V1', v1Spans, 'h-11', 'Import photos or videos to begin')}

            {showFX2 && renderVfxTrackRow('FX2', fx2Layers, 'FX2 second effects layer')}
            {renderVfxTrackRow(
              'FX1',
              fx1Layers,
              'Tap VFX tab to stack Glow, Glitch, Shake & Lightning'
            )}

            {showT2 && renderTextTrackRow('T2', t2Overlays, 'T2 secondary captions / titles')}
            {renderTextTrackRow('T1', t1Overlays, 'Tap Text tool to add captions')}

            {stickerOverlays.length > 0 && (
              <div className="h-7 relative rounded-lg bg-[#110d1c]/80 border border-white/6 overflow-hidden">
                {stickerOverlays.map((stk) => {
                  const isSel = selectedStickerId === stk.id;
                  const left = Math.max(0, stk.startTime) * pxPerSec;
                  const width = Math.max(36, Math.max(0.4, stk.duration) * pxPerSec);
                  return (
                    <button
                      key={stk.id}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectSticker?.(stk.id, stk.startTime);
                      }}
                      style={{ left: `${left}px`, width: `${width}px` }}
                      className={`absolute top-0.5 bottom-0.5 rounded-md px-1.5 flex items-center gap-1 overflow-hidden transition-colors ${
                        isSel
                          ? 'bg-amber-500 text-[#08070d] ring-1 ring-white z-10'
                          : 'bg-amber-500/25 border border-amber-400/45 text-amber-100 hover:bg-amber-500/40'
                      }`}
                    >
                      <Sticker className="w-2.5 h-2.5 shrink-0" />
                      <span className="text-[10px] font-medium truncate">
                        {stk.label?.trim() || stk.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {renderAudioTrackRow('A1', a1Clips, 'A1 music track')}
            {renderAudioTrackRow('A2', a2Clips, 'A2 SFX / second audio track')}
            {showA3 && renderAudioTrackRow('A3', a3Clips, 'A3 voiceover / third audio track')}

            {/* Magnetic Snap Guide Line */}
            {snapGuideTime !== null && (
              <div
                aria-hidden="true"
                style={{ left: `${snapGuideTime * pxPerSec}px` }}
                className="absolute top-0 bottom-0 w-0.5 bg-fuchsia-400 shadow-[0_0_12px_rgba(232,121,249,0.95)] pointer-events-none z-20"
              />
            )}

            {/* Playhead Needle */}
            <div
              style={{ left: `${currentTime * pxPerSec}px` }}
              className="absolute top-0 bottom-0 w-0.5 bg-violet-300 shadow-[0_0_12px_rgba(192,132,252,0.95)] pointer-events-none z-20"
            >
              <div className="w-3.5 h-3.5 -ml-[6px] rounded-b-md bg-gradient-to-b from-violet-300 to-violet-500 shadow-[0_0_10px_rgba(168,85,247,0.9)]" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
