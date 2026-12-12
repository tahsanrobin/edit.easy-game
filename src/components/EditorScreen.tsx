import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Crosshair,
  Diamond,
  Download,
  Gauge,
  Link2,
  Music,
  Palette,
  Save,
  Scissors,
  Sliders,
  Sparkles,
  Type,
  X,
} from 'lucide-react';
import type {
  AnimeEffectSettings,
  AudioClip,
  AudioTrackId,
  BuiltinTrackId,
  ClipKeyframe,
  ColorGradingSettings,
  EditorToolTab,
  FilterPresetId,
  MotionTrackAttachment,
  MotionTrackData,
  Project,
  SelectedItem,
  StickerOverlay,
  StickerPresetId,
  TextOverlay,
  TimelineTrackId,
  TransitionDirection,
  TransitionType,
  UserPreset,
  VfxEffectType,
  VfxLayer,
  VideoClip,
} from '../types/editor';
import {
  BUILTIN_AUDIO_TRACKS,
  DEFAULT_CHROMA_KEY,
  STICKER_PRESETS,
} from '../data/presets';
import {
  computeClipSpans,
  disposeMediaCache,
  disposeTrackingVideoCache,
  getCanvasResolution,
  getClipDuration,
  getTotalTimelineDuration,
  MediaCache,
  renderClipAnalysisFrame,
  splitClipKeyframes,
} from '../services/videoCompositor';
import { audioEngine } from '../services/audioEngine';
import {
  calculateEffectiveTimelineEnd,
  computeBuiltinTrackWaveformPeaks,
  decodeAudioPeaksFromUrl,
  getAudioEffectiveDuration,
  getAudioOriginalDuration,
  getAudioSpeed,
  getAudioTrimEnd,
  getAudioTrimStart,
  splitAudioClipAtTime,
} from '../services/audioWaveform';
import {
  assignGroupToItems,
  collectGroupMembers,
  collectTimelineCutPoints,
  createNestedSequenceFromItems,
  deleteAudioClipWithRipple,
  deleteVideoClipWithRipple,
  findAdjacentCutPoint,
  finishGestureUndoSnapshot,
  getItemGroupId,
  getItemTrackId,
  hasLockedMemberInGroup,
  isTrackLocked,
  itemKey,
  moveGroupedItemsByDelta,
  pushUndoSnapshot,
  resolveProjectTimeline,
  shiftDownstreamUnlockedTracks,
  stepRedoHistory,
  stepUndoHistory,
  toggleTrackLock,
  ungroupItems,
  unnestSequenceClip,
  type TimelineItemRef,
} from '../services/timelineEngine';
import {
  extractAudioFile,
  extractMediaClipFromFile,
  describeSkippedImports,
  isUnsupportedMediaError,
  getProjectMediaIssues,
} from '../services/projectStorage';
import { cloneColorGrade } from '../services/presetStorage';
import {
  analyzeCanvasScopes,
  type ColorScopesAnalysis,
} from '../services/colorGradingEngine';
import { cloneChromaKey, cloneClipMask } from '../services/compositingEngine';
import {
  cloneMotionTrackAttachment,
  createDefaultMotionTrack,
  deleteTrackPointAtTime,
  duplicateClipMotionTracks,
  runClipMotionTrackingSession,
  splitClipMotionTracks,
  truncateTrackPointsAfter,
  upsertManualTrackPoint,
  type TrackingSessionController,
} from '../services/motionTrackingEngine';
import { applyTransitionToAllV1Cuts } from '../services/transitionEngine';
import { buildFreezeFrame, FREEZE_DURATION } from '../services/clipEditTools';
import { VideoPreview, type GradeCompareMode } from './editor/VideoPreview';
import { TimelinePanel } from './editor/TimelinePanel';
import { ToolInspector } from './editor/ToolInspector';
import { ExportModal, type ExportCompleteInfo } from './editor/ExportModal';
import { EffectsLibrary } from './editor/EffectsLibrary';
import { TransitionsLibrary } from './editor/TransitionsLibrary';
import { AnimatePresence } from 'motion/react';
import { loadEffectFavorites, toggleEffectFavorite } from '../services/effectRegistry';
import { loadTransitionFavorites, toggleTransitionFavorite } from '../services/transitionRegistry';
import { applyEffectDraft, buildVfxLayer, type EffectDraft } from '../services/effectPreview';
import { buildSrt, subtitleFileName, textOverlaysToCues } from '../services/subtitleExport';
import { saveUserFile } from '../services/export/saveFile';

const MOBILE_TOOLS: Array<{ id: EditorToolTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'trim', label: 'Edit', icon: Scissors },
  { id: 'audio', label: 'Audio', icon: Music },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'anime', label: 'Effects', icon: Sparkles },
  { id: 'filters', label: 'Filters', icon: Palette },
  { id: 'speed', label: 'Speed', icon: Gauge },
  { id: 'transitions', label: 'Transitions', icon: Sliders },
  { id: 'motion', label: 'Animate', icon: Diamond },
  { id: 'tracking', label: 'Track', icon: Crosshair },
];

interface EditorScreenProps {
  project: Project;
  userPresets: UserPreset[];
  onSaveUserPreset: (input: Omit<UserPreset, 'id' | 'createdAt' | 'updatedAt'>) => void;
  onRenameUserPreset: (id: string, name: string) => void;
  onDeleteUserPreset: (id: string) => void;
  onUpdateProject: (updated: Project) => void;
  onSaveProjectNow: (proj: Project) => void;
  onTrackingActiveChange?: (active: boolean) => void;
  storageNotice?: string | null;
  onDismissStorageNotice?: () => void;
  onBackHome: () => void;
  onOpenDeviceTest: () => void;
  /** Starting values for the Export panel, from Settings. */
  exportDefaults?: {
    quality: '480p' | '720p' | '1080p';
    fps: 30 | 60;
    bitrateQuality: 'data_saver' | 'balanced' | 'high';
  };
  onExportComplete?: (info: ExportCompleteInfo) => void;
}

/** How many edits Undo can step back through. */
const UNDO_HISTORY_LIMIT = 50;
/** Rapid changes from the same text field/slider (typing, arrow keys) within this window form one undo step. */
const UNDO_COALESCE_MS = 1000;
const COALESCING_INPUT_TYPES = new Set(['range', 'text', 'number', 'color', 'search', 'url', 'email']);

function isCoalescingControl(target: EventTarget | null): boolean {
  if (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement) return true;
  return (
    typeof HTMLInputElement !== 'undefined' &&
    target instanceof HTMLInputElement &&
    COALESCING_INPUT_TYPES.has(target.type)
  );
}

export const EditorScreen: React.FC<EditorScreenProps> = ({
  project,
  userPresets,
  onSaveUserPreset,
  onRenameUserPreset,
  onDeleteUserPreset,
  onUpdateProject,
  onSaveProjectNow,
  onTrackingActiveChange,
  storageNotice,
  onDismissStorageNotice,
  onBackHome,
  onOpenDeviceTest,
  exportDefaults,
  onExportComplete,
}) => {
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [activeTab, setActiveTab] = useState<EditorToolTab>('trim');
  // Phones: the tool panel is a bottom sheet opened from the bottom tool bar.
  const [isToolSheetOpen, setIsToolSheetOpen] = useState(false);
  const openToolSheet = (tab: EditorToolTab) => {
    setActiveTab(tab);
    setIsToolSheetOpen(true);
  };
  const [selectedItem, setSelectedItem] = useState<SelectedItem>(
    project.videoClips[0] ? { kind: 'video', id: project.videoClips[0].id } : null
  );
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isEffectsLibraryOpen, setIsEffectsLibraryOpen] = useState(false);
  const [effectFavorites, setEffectFavorites] = useState<string[]>(() => loadEffectFavorites());
  const [isTransitionsLibraryOpen, setIsTransitionsLibraryOpen] = useState(false);
  const [transitionFavorites, setTransitionFavorites] = useState<string[]>(() => loadTransitionFavorites());
  // Effect being tried in the Effects Library: drawn by the preview only, never saved.
  const [effectDraft, setEffectDraft] = useState<EffectDraft | null>(null);
  const [undoStack, setUndoStack] = useState<Project[]>([]);
  const [redoStack, setRedoStack] = useState<Project[]>([]);
  const [justSaved, setJustSaved] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [rippleEnabled, setRippleEnabled] = useState(false);
  const [isMultiSelectMode, setIsMultiSelectMode] = useState(false);
  const [multiSelectedItems, setMultiSelectedItems] = useState<TimelineItemRef[]>([]);
  const [gradeCompareMode, setGradeCompareMode] = useState<GradeCompareMode>('off');
  const [gradeCompareSplit, setGradeCompareSplit] = useState(0.5);
  const [liveScopes, setLiveScopes] = useState<ColorScopesAnalysis | null>(null);
  const [isChromaEyedropperActive, setIsChromaEyedropperActive] = useState(false);
  const [activeTrackId, setActiveTrackId] = useState<string | null>(
    project.motionTracks?.[0]?.id ?? null
  );
  const [selectedStickerId, setSelectedStickerId] = useState<string | null>(
    project.stickerOverlays?.[0]?.id ?? null
  );
  const [isTrackingPickMode, setIsTrackingPickMode] = useState(false);
  const [trackingProgress, setTrackingProgress] = useState<number | null>(null);
  const [isTrackingRunning, setIsTrackingRunning] = useState(false);
  const [isTrackingPaused, setIsTrackingPaused] = useState(false);

  const resolvedTimeline = useMemo(() => resolveProjectTimeline(project), [project]);
  const previewTimeline = useMemo(() => applyEffectDraft(resolvedTimeline, effectDraft), [resolvedTimeline, effectDraft]);

  const mediaFileInputRef = useRef<HTMLInputElement>(null);
  const relinkFileInputRef = useRef<HTMLInputElement>(null);
  const relinkTargetRef = useRef<{ kind: 'video' | 'audio'; id: string } | null>(null);
  const mediaCacheRef = useRef<MediaCache>({
    videos: new Map(),
    images: new Map(),
  });
  const trackingSessionRef = useRef<TrackingSessionController | null>(null);
  const latestTrackedTrackRef = useRef<MotionTrackData | null>(null);
  const lastTrackCommitAtRef = useRef(0);
  const onTrackingActiveChangeRef = useRef(onTrackingActiveChange);
  const currentTimeRef = useRef(currentTime);
  const audioClipsRef = useRef(resolvedTimeline.audioClips);
  const projectRef = useRef(project);
  const gestureUndoSnapshotRef = useRef<Project | null>(null);
  // Slider drag in progress: the project as it was when the finger/mouse went down.
  const controlGestureSnapshotRef = useRef<Project | null>(null);
  // Most recent native input event (captured before React handles it) and last undo source.
  const lastInputEventRef = useRef<{ target: EventTarget | null; at: number }>({ target: null, at: 0 });
  const lastUndoSourceRef = useRef<{ target: EventTarget | null; at: number }>({ target: null, at: 0 });
  const decodingWaveformIdsRef = useRef(new Set<string>());
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastScopeSampleRef = useRef(0);
  const activeTabRef = useRef(activeTab);
  const isPlayingRef = useRef(isPlaying);
  currentTimeRef.current = currentTime;
  audioClipsRef.current = resolvedTimeline.audioClips;
  projectRef.current = project;
  activeTabRef.current = activeTab;
  isPlayingRef.current = isPlaying;
  onTrackingActiveChangeRef.current = onTrackingActiveChange;

  const vfxLayers = useMemo(() => project.vfxLayers ?? [], [project.vfxLayers]);
  const motionTracks = useMemo(() => project.motionTracks ?? [], [project.motionTracks]);
  const stickerOverlays = useMemo(() => project.stickerOverlays ?? [], [project.stickerOverlays]);
  const lockedTracks = useMemo(() => project.lockedTracks ?? [], [project.lockedTracks]);

  const showToast = (msg: string, durationMs?: number) => {
    setToastMsg(msg);
    // Longer messages (e.g. skipped-file warnings) stay up long enough to read.
    const ms = durationMs ?? (msg.length > 60 ? 6500 : 2400);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, ms);
  };

  const guardTrackUnlocked = (track: TimelineTrackId): boolean => {
    if (isTrackLocked(project.lockedTracks, track)) {
      showToast(`Track ${track} is locked`);
      return false;
    }
    return true;
  };

  const totalDuration = useMemo(
    () =>
      getTotalTimelineDuration(
        resolvedTimeline.videoClips,
        resolvedTimeline.vfxLayers,
        resolvedTimeline.stickerOverlays
      ),
    [resolvedTimeline.videoClips, resolvedTimeline.vfxLayers, resolvedTimeline.stickerOverlays]
  );

  const mediaIssues = useMemo(() => getProjectMediaIssues(project), [project]);
  const [dismissedLargeBanner, setDismissedLargeBanner] = useState(false);

  const effectiveDuration = useMemo(
    () => calculateEffectiveTimelineEnd(totalDuration, resolvedTimeline.audioClips),
    [totalDuration, resolvedTimeline.audioClips]
  );

  const maxTimelineEnd = useMemo(() => {
    const maxAudioEnd = resolvedTimeline.audioClips.reduce(
      (max, a) => Math.max(max, a.startTime + getAudioEffectiveDuration(a)),
      0
    );
    return Math.max(totalDuration, maxAudioEnd);
  }, [totalDuration, resolvedTimeline.audioClips]);

  useEffect(() => {
    audioEngine.setMuted(isMuted);
  }, [isMuted]);

  useEffect(() => {
    if (!isPlaying && maxTimelineEnd > 0 && currentTime > maxTimelineEnd) {
      setCurrentTime(maxTimelineEnd);
    } else if (maxTimelineEnd === 0 && currentTime !== 0) {
      setCurrentTime(0);
    }
  }, [maxTimelineEnd, isPlaying, currentTime]);

  useEffect(() => {
    const cache = mediaCacheRef.current;
    return () => {
      trackingSessionRef.current?.cancel();
      trackingSessionRef.current = null;
      latestTrackedTrackRef.current = null;
      onTrackingActiveChangeRef.current?.(false);
      disposeTrackingVideoCache(cache);
      audioEngine.disposeAll();
      disposeMediaCache(cache);
    };
  }, []);

  useEffect(() => {
    trackingSessionRef.current?.cancel();
    trackingSessionRef.current = null;
    latestTrackedTrackRef.current = null;
    onTrackingActiveChangeRef.current?.(false);
    disposeTrackingVideoCache(mediaCacheRef.current);
    setGradeCompareMode('off');
    setLiveScopes(null);
    setIsChromaEyedropperActive(false);
    setIsTrackingPickMode(false);
    setIsTrackingRunning(false);
    setIsTrackingPaused(false);
    setTrackingProgress(null);
    setActiveTrackId(project.motionTracks?.[0]?.id ?? null);
    setSelectedStickerId(project.stickerOverlays?.[0]?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  useEffect(() => {
    if (activeTab !== 'anime') {
      setIsChromaEyedropperActive(false);
    }
    if (activeTab !== 'tracking') {
      setIsTrackingPickMode(false);
    }
  }, [activeTab]);

  useEffect(() => {
    if (activeTab === 'filters' && previewCanvasRef.current) {
      lastScopeSampleRef.current = performance.now();
      setLiveScopes(analyzeCanvasScopes(previewCanvasRef.current));
    }
  }, [activeTab]);

  const handlePreviewFrameRendered = (canvas: HTMLCanvasElement) => {
    previewCanvasRef.current = canvas;
    if (activeTabRef.current !== 'filters') return;
    const now = performance.now();
    if (isPlayingRef.current && now - lastScopeSampleRef.current < 320) {
      return;
    }
    lastScopeSampleRef.current = now;
    setLiveScopes(analyzeCanvasScopes(canvas));
  };

  // Backfill real decoded waveforms for existing saved audio clips that lack peaks
  useEffect(() => {
    let cancelled = false;
    const candidates = project.audioClips.filter(
      (a) =>
        a.sourceType === 'file' &&
        Boolean(a.srcUrl) &&
        (!a.waveformPeaks || a.waveformPeaks.length === 0) &&
        !decodingWaveformIdsRef.current.has(a.id)
    );
    if (candidates.length === 0) return;

    for (const clip of candidates) {
      decodingWaveformIdsRef.current.add(clip.id);
      if (!clip.srcUrl) continue;
      decodeAudioPeaksFromUrl(clip.srcUrl, 72)
        .then(({ peaks, duration: decodedDuration }) => {
          if (cancelled || peaks.length === 0) return;
          const latest = projectRef.current;
          if (!latest.audioClips.some((c) => c.id === clip.id)) return;
          onUpdateProject({
            ...latest,
            audioClips: latest.audioClips.map((c) => {
              if (c.id !== clip.id) return c;
              const origDur =
                c.originalDuration ??
                (decodedDuration && decodedDuration > c.duration ? Number(decodedDuration.toFixed(2)) : undefined);
              return {
                ...c,
                originalDuration: origDur ?? c.originalDuration,
                waveformPeaks: peaks,
              };
            }),
          });
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [project.audioClips, onUpdateProject]);

  useEffect(() => {
    if (!isPlaying) {
      audioEngine.syncPlayback(false, currentTimeRef.current, audioClipsRef.current);
      return;
    }

    let rafId = 0;
    let lastWall = performance.now();
    const targetPlaybackEnd =
      effectiveDuration > 0 ? effectiveDuration : maxTimelineEnd;
    let localTime = currentTimeRef.current >= targetPlaybackEnd ? 0 : currentTimeRef.current;
    const playbackLimit =
      targetPlaybackEnd > 0 && localTime < targetPlaybackEnd
        ? targetPlaybackEnd
        : maxTimelineEnd;

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastWall) / 1000);
      lastWall = now;
      localTime += dt;

      if (localTime >= playbackLimit) {
        setCurrentTime(0);
        setIsPlaying(false);
        audioEngine.stopAll();
        return;
      }

      setCurrentTime(localTime);
      audioEngine.syncPlayback(true, localTime, audioClipsRef.current);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      audioEngine.stopAll();
    };
  }, [isPlaying, totalDuration, effectiveDuration, maxTimelineEnd]);

  const commitChange = (updater: (prev: Project) => Project, recordUndo = true) => {
    const current = projectRef.current;
    if (recordUndo && !controlGestureSnapshotRef.current) {
      // While a slider is being dragged, the undo step is recorded once on release instead.
      // Otherwise merge rapid changes from the same text field/slider into one undo step.
      const now = performance.now();
      const lastInput = lastInputEventRef.current;
      const source =
        isCoalescingControl(lastInput.target) && now - lastInput.at < 100 ? lastInput.target : null;
      const lastUndo = lastUndoSourceRef.current;
      const coalesce = source !== null && lastUndo.target === source && now - lastUndo.at < UNDO_COALESCE_MS;
      if (!coalesce) {
        setUndoStack((stack) => pushUndoSnapshot(stack, current, UNDO_HISTORY_LIMIT));
        setRedoStack([]);
      }
      lastUndoSourceRef.current = { target: source, at: now };
    }
    const next = {
      ...updater(current),
      updatedAt: Date.now(),
    };
    projectRef.current = next;
    onUpdateProject(next);
  };

  // One undo step per slider drag: snapshot on pointer down, record it on release if anything changed.
  useEffect(() => {
    const onInput = (e: Event) => {
      lastInputEventRef.current = { target: e.target, at: performance.now() };
    };
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target;
      const isGestureControl =
        (t instanceof HTMLInputElement && t.type === 'range') ||
        (t instanceof Element && t.closest('[data-undo-gesture]') !== null);
      if (isGestureControl && !controlGestureSnapshotRef.current) {
        controlGestureSnapshotRef.current = projectRef.current;
      }
    };
    const onPointerEnd = () => {
      const before = controlGestureSnapshotRef.current;
      if (!before) return;
      controlGestureSnapshotRef.current = null;
      lastUndoSourceRef.current = { target: null, at: 0 };
      if (before !== projectRef.current) {
        setUndoStack((stack) => pushUndoSnapshot(stack, before, UNDO_HISTORY_LIMIT));
        setRedoStack([]);
      }
    };
    window.addEventListener('input', onInput, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerEnd, true);
    window.addEventListener('pointercancel', onPointerEnd, true);
    return () => {
      window.removeEventListener('input', onInput, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerEnd, true);
      window.removeEventListener('pointercancel', onPointerEnd, true);
    };
  }, []);

  const handleTimelineGestureStart = () => {
    if (!gestureUndoSnapshotRef.current) {
      gestureUndoSnapshotRef.current = projectRef.current;
    }
  };

  const handleTimelineGestureEnd = () => {
    const before = gestureUndoSnapshotRef.current;
    gestureUndoSnapshotRef.current = null;
    if (!before || before === projectRef.current) return;
    setUndoStack(
      (stack) =>
        finishGestureUndoSnapshot(before, projectRef.current, stack, redoStack, UNDO_HISTORY_LIMIT).undoStack
    );
    setRedoStack([]);
  };

  const handleManualSave = () => {
    const saved = { ...project, updatedAt: Date.now() };
    onSaveProjectNow(saved);
    setJustSaved(true);
    showToast('Project saved');
    window.setTimeout(() => setJustSaved(false), 1800);
  };

  const handleUndo = () => {
    const res = stepUndoHistory(projectRef.current, undoStack, redoStack, UNDO_HISTORY_LIMIT);
    if (!res.nextProject) return;
    lastUndoSourceRef.current = { target: null, at: 0 };
    setUndoStack(res.undoStack);
    setRedoStack(res.redoStack);
    projectRef.current = res.nextProject;
    onUpdateProject(res.nextProject);
  };

  const handleRedo = () => {
    const res = stepRedoHistory(projectRef.current, undoStack, redoStack, UNDO_HISTORY_LIMIT);
    if (!res.nextProject) return;
    lastUndoSourceRef.current = { target: null, at: 0 };
    setUndoStack(res.undoStack);
    setRedoStack(res.redoStack);
    projectRef.current = res.nextProject;
    onUpdateProject(res.nextProject);
  };

  const selectedClip = useMemo(() => {
    if (selectedItem?.kind === 'video') {
      return project.videoClips.find((c) => c.id === selectedItem.id) ?? null;
    }
    return project.videoClips[0] ?? null;
  }, [project.videoClips, selectedItem]);

  const selectedVfx = useMemo(() => {
    if (selectedItem?.kind === 'vfx') {
      return vfxLayers.find((v) => v.id === selectedItem.id) ?? null;
    }
    return vfxLayers[0] ?? null;
  }, [vfxLayers, selectedItem]);

  const selectedText = useMemo(() => {
    if (selectedItem?.kind === 'text') {
      return project.textOverlays.find((t) => t.id === selectedItem.id) ?? null;
    }
    return null;
  }, [project.textOverlays, selectedItem]);

  const selectedAudio = useMemo(() => {
    if (selectedItem?.kind === 'audio') {
      return project.audioClips.find((a) => a.id === selectedItem.id) ?? null;
    }
    return null;
  }, [project.audioClips, selectedItem]);

  const selectedClipStartTime = useMemo(() => {
    if (!selectedClip) return 0;
    const spans = computeClipSpans(project.videoClips, selectedClip.track ?? 'V1');
    const span = spans.find((s) => s.clip.id === selectedClip.id);
    return span ? span.start : 0;
  }, [project.videoClips, selectedClip]);

  const activeMotionTrack = useMemo(() => {
    const tracks = project.motionTracks ?? [];
    return (
      tracks.find((t) => t.id === activeTrackId) ??
      (selectedClip ? tracks.find((t) => t.clipId === selectedClip.id) : undefined) ??
      tracks[0] ??
      null
    );
  }, [project.motionTracks, activeTrackId, selectedClip]);

  useEffect(() => {
    setIsChromaEyedropperActive(false);
    setIsTrackingPickMode(false);
  }, [selectedClip?.id]);

  const handlePickChromaColor = (hex: string) => {
    setIsChromaEyedropperActive(false);
    if (!selectedClip) return;
    if (!guardTrackUnlocked(selectedClip.track ?? 'V1')) return;
    const baseCk = cloneChromaKey(selectedClip.chromaKey) ?? { ...DEFAULT_CHROMA_KEY };
    handleUpdateClip(selectedClip.id, {
      chromaKey: {
        ...baseCk,
        enabled: true,
        keyColor: hex,
      },
    });
    showToast(`Picked key color ${hex.toUpperCase()}`);
  };

  const handleSelectItem = (item: SelectedItem) => {
    setSelectedItem(item);
    if (item?.kind === 'vfx') setActiveTab('anime');
    if (item?.kind === 'text') setActiveTab('text');
    if (item?.kind === 'audio') setActiveTab('audio');
  };

  const handleToggleTrackLock = (track: TimelineTrackId) => {
    const nextLocked = toggleTrackLock(project.lockedTracks, track);
    commitChange((prev) => ({
      ...prev,
      lockedTracks: nextLocked,
    }));
    showToast(nextLocked.includes(track) ? `Locked ${track}` : `Unlocked ${track}`);
  };

  const handleToggleExtraTrack = (track: TimelineTrackId) => {
    commitChange((prev) => {
      const current = new Set<TimelineTrackId>(prev.extraTracks ?? []);
      if (current.has(track)) {
        current.delete(track);
      } else {
        current.add(track);
      }
      return { ...prev, extraTracks: Array.from(current) };
    }, false);
  };

  const handleToggleMultiSelectMode = () => {
    setIsMultiSelectMode((prevMode) => {
      if (prevMode) {
        setMultiSelectedItems([]);
        return false;
      }
      setMultiSelectedItems(selectedItem ? [selectedItem] : []);
      return true;
    });
  };

  const handleToggleMultiSelectItem = (item: TimelineItemRef) => {
    setSelectedItem(item);
    setMultiSelectedItems((prev) => {
      const targetKey = itemKey(item);
      const exists = prev.some((i) => itemKey(i) === targetKey);
      return exists ? prev.filter((i) => itemKey(i) !== targetKey) : [...prev, item];
    });
  };

  const handleGroupSelection = () => {
    if (multiSelectedItems.length < 2) {
      showToast('Select at least 2 clips to group');
      return;
    }
    for (const item of multiSelectedItems) {
      const trk = getItemTrackId(project, item);
      if (trk && !guardTrackUnlocked(trk)) return;
    }
    commitChange((prev) => assignGroupToItems(prev, multiSelectedItems));
    setIsMultiSelectMode(false);
    setMultiSelectedItems([]);
    showToast(`Grouped ${multiSelectedItems.length} clips`);
  };

  const handleUngroupSelection = (groupIdOverride?: string) => {
    const targetGroupId =
      groupIdOverride ?? (selectedItem ? getItemGroupId(project, selectedItem) : undefined);
    if (!targetGroupId) return;
    const lockedTrk = hasLockedMemberInGroup(project, targetGroupId);
    if (lockedTrk) {
      showToast(`Unlock ${lockedTrk} to ungroup`);
      return;
    }
    commitChange((prev) => ungroupItems(prev, targetGroupId));
    showToast('Clip group unlinked');
  };

  const handleCreateNestedSequence = () => {
    let itemsToPack = multiSelectedItems;
    if (itemsToPack.length < 2 && selectedItem) {
      const gid = getItemGroupId(project, selectedItem);
      if (gid) itemsToPack = collectGroupMembers(project, gid);
    }
    if (itemsToPack.length < 2) {
      showToast('Select 2+ clips or a group to nest');
      return;
    }
    for (const item of itemsToPack) {
      const trk = getItemTrackId(project, item);
      if (trk && !guardTrackUnlocked(trk)) return;
    }
    const seqCount = (project.nestedSequences?.length ?? 0) + 1;
    const res = createNestedSequenceFromItems(project, itemsToPack, `Sequence ${seqCount}`);
    if (!res) {
      showToast('Cannot nest already-nested sequences');
      return;
    }
    commitChange(() => res.nextProject);
    setSelectedItem({ kind: 'video', id: res.sequenceClipId });
    setIsMultiSelectMode(false);
    setMultiSelectedItems([]);
    showToast(`Created Sequence ${seqCount}`);
  };

  const handleUnnestSequence = (clipId: string) => {
    const clip = project.videoClips.find((c) => c.id === clipId);
    if (!clip || !guardTrackUnlocked(clip.track ?? 'V1')) return;
    const res = unnestSequenceClip(project, clipId);
    if (!res) return;
    commitChange(() => res.nextProject);
    if (res.firstRestoredItem) setSelectedItem(res.firstRestoredItem);
    showToast('Sequence broken apart into clips');
  };

  const handleJumpCut = (dir: 'prev' | 'next') => {
    setIsPlaying(false);
    const cuts = collectTimelineCutPoints(project);
    const target = findAdjacentCutPoint(cuts, currentTime, dir);
    setCurrentTime(Math.min(maxTimelineEnd, Math.max(0, target)));
  };

  const handleUpdateClip = (clipId: string, patch: Partial<VideoClip>) => {
    const target = project.videoClips.find((c) => c.id === clipId);
    if (!target) return;
    if (!guardTrackUnlocked(target.track ?? 'V1')) return;
    if (patch.track && !guardTrackUnlocked(patch.track)) return;
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
    }));
  };

  const handleUpsertKeyframe = (clipId: string, kf: ClipKeyframe) => {
    const clip = project.videoClips.find((c) => c.id === clipId);
    if (!clip || !guardTrackUnlocked(clip.track ?? 'V1')) return;
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) => {
        if (c.id !== clipId) return c;
        const existing = c.keyframes ?? [];
        const matchIdx = existing.findIndex(
          (item) => item.id === kf.id || Math.abs(item.time - kf.time) <= 0.08
        );
        const nextList =
          matchIdx >= 0
            ? existing.map((item, idx) => (idx === matchIdx ? kf : item))
            : [...existing, kf];
        nextList.sort((a, b) => a.time - b.time);
        return { ...c, keyframes: nextList };
      }),
    }));
  };

  const handleDeleteKeyframe = (clipId: string, keyframeId: string) => {
    const clip = project.videoClips.find((c) => c.id === clipId);
    if (!clip || !guardTrackUnlocked(clip.track ?? 'V1')) return;
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) => {
        if (c.id !== clipId) return c;
        return {
          ...c,
          keyframes: (c.keyframes ?? []).filter((kf) => kf.id !== keyframeId),
        };
      }),
    }));
  };

  const handleClearKeyframes = (clipId: string) => {
    const clip = project.videoClips.find((c) => c.id === clipId);
    if (!clip || !guardTrackUnlocked(clip.track ?? 'V1')) return;
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) => (c.id === clipId ? { ...c, keyframes: [] } : c)),
    }));
    showToast('Cleared clip keyframes');
  };

  const handleApplyKeyframePreset = (
    clipId: string,
    preset: 'zoom_in' | 'zoom_out' | 'pan_lr' | 'spin_pop' | 'fade_in'
  ) => {
    const clip = project.videoClips.find((c) => c.id === clipId);
    if (!clip || !guardTrackUnlocked(clip.track ?? 'V1')) return;
    const dur = Math.max(0.4, Number(getClipDuration(clip).toFixed(2)));
    const mid = Number((dur * 0.45).toFixed(2));
    const ts = Date.now();
    let nextKeyframes: ClipKeyframe[] = [];

    if (preset === 'zoom_in') {
      nextKeyframes = [
        { id: `kf_${ts}_a`, time: 0, positionX: 0, positionY: 0, scale: 100, rotation: 0, opacity: 100, easing: 'ease_out' },
        { id: `kf_${ts}_b`, time: dur, positionX: 0, positionY: 0, scale: 132, rotation: 0, opacity: 100, easing: 'ease_out' },
      ];
    } else if (preset === 'zoom_out') {
      nextKeyframes = [
        { id: `kf_${ts}_a`, time: 0, positionX: 0, positionY: 0, scale: 135, rotation: 0, opacity: 100, easing: 'ease_out' },
        { id: `kf_${ts}_b`, time: dur, positionX: 0, positionY: 0, scale: 100, rotation: 0, opacity: 100, easing: 'ease_out' },
      ];
    } else if (preset === 'pan_lr') {
      nextKeyframes = [
        { id: `kf_${ts}_a`, time: 0, positionX: -14, positionY: 0, scale: 120, rotation: 0, opacity: 100, easing: 'ease_in_out' },
        { id: `kf_${ts}_b`, time: dur, positionX: 14, positionY: 0, scale: 120, rotation: 0, opacity: 100, easing: 'ease_in_out' },
      ];
    } else if (preset === 'spin_pop') {
      nextKeyframes = [
        { id: `kf_${ts}_a`, time: 0, positionX: 0, positionY: 0, scale: 70, rotation: -18, opacity: 40, easing: 'ease_out' },
        { id: `kf_${ts}_b`, time: mid, positionX: 0, positionY: 0, scale: 112, rotation: 3, opacity: 100, easing: 'ease_out' },
        { id: `kf_${ts}_c`, time: dur, positionX: 0, positionY: 0, scale: 100, rotation: 0, opacity: 100, easing: 'ease_in_out' },
      ];
    } else if (preset === 'fade_in') {
      nextKeyframes = [
        { id: `kf_${ts}_a`, time: 0, positionX: 0, positionY: 6, scale: 106, rotation: 0, opacity: 0, easing: 'ease_out' },
        { id: `kf_${ts}_b`, time: Math.min(dur, 0.8), positionX: 0, positionY: 0, scale: 100, rotation: 0, opacity: 100, easing: 'ease_out' },
      ];
    }

    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) =>
        c.id === clipId ? { ...c, keyframes: nextKeyframes } : c
      ),
    }));
    showToast('Applied keyframe animation');
  };

  const handleSeekToClipKeyframe = (clipId: string, timelineTime: number) => {
    setIsPlaying(false);
    setSelectedItem({ kind: 'video', id: clipId });
    setActiveTab('motion');
    setCurrentTime(timelineTime);
  };

  const handleUpdatePhotoDuration = (clipId: string, durationSec: number) => {
    const target = project.videoClips.find((c) => c.id === clipId);
    if (!target || !guardTrackUnlocked(target.track ?? 'V1')) return;
    const safeDur = Math.min(60, Math.max(0.2, Number(durationSec.toFixed(2))));
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) => {
        if (c.id !== clipId) return c;
        const speed = Math.max(0.25, c.speed);
        const targetEnd = Number((c.trimStart + safeDur * speed).toFixed(2));
        return {
          ...c,
          originalDuration: Math.max(60, targetEnd, c.originalDuration),
          trimEnd: targetEnd,
        };
      }),
    }));
  };

  const handleReplaceClipFile = async (clipId: string, file: File) => {
    const target = project.videoClips.find((c) => c.id === clipId);
    if (!target || !guardTrackUnlocked(target.track ?? 'V1')) return;
    try {
      const replacement = await extractMediaClipFromFile(file);
      commitChange((prev) => ({
        ...prev,
        videoClips: prev.videoClips.map((c) =>
          c.id === clipId
            ? {
                ...replacement,
                id: c.id,
                track: c.track,
                startTime: c.startTime,
                groupId: c.groupId,
                // Keep the clip's length on the timeline (templates rely on it); shorter
                // media is used in full.
                trimStart: 0,
                trimEnd: Number(
                  Math.min(
                    replacement.originalDuration,
                    Math.max(0.1, c.trimEnd - c.trimStart)
                  ).toFixed(3)
                ),
                speed: c.speed,
                volume: c.volume,
                opacity: c.opacity,
                scale: c.scale,
                motionTrackAttachment: cloneMotionTrackAttachment(c.motionTrackAttachment),
                filter: c.filter,
                filterIntensity: c.filterIntensity,
                colorGrade: c.colorGrade,
                blendMode: c.blendMode,
                blendIntensity: c.blendIntensity,
                chromaKey: cloneChromaKey(c.chromaKey),
                mask: cloneClipMask(c.mask),
                transitionIn: c.transitionIn,
                transitionDuration: c.transitionDuration,
                transitionIntensity: c.transitionIntensity,
                transitionDirection: c.transitionDirection,
                animeFx: c.animeFx,
                keyframes: c.keyframes,
              }
            : c
        ),
      }));
      showToast(`Replaced clip with ${replacement.name}`);
    } catch (err) {
      showToast(
        isUnsupportedMediaError(err)
          ? describeSkippedImports([file.name])
          : 'Could not replace selected clip'
      );
    }
  };

  const handleTrimClip = (clipId: string, trimStart: number, trimEnd: number) => {
    const clip = project.videoClips.find((c) => c.id === clipId);
    if (!clip || isTrackLocked(lockedTracks, clip.track ?? 'V1')) return;
    commitChange(
      (prev) => {
        const oldSpan =
          (clip.track ?? 'V1') === 'V1'
            ? computeClipSpans(prev.videoClips, 'V1').find((s) => s.clip.id === clipId)
            : undefined;
        let next: Project = {
          ...prev,
          videoClips: prev.videoClips.map((c) =>
            c.id === clipId ? { ...c, trimStart, trimEnd } : c
          ),
        };
        if (rippleEnabled && oldSpan) {
          const newSpan = computeClipSpans(next.videoClips, 'V1').find(
            (s) => s.clip.id === clipId
          );
          if (newSpan) {
            const delta = newSpan.end - oldSpan.end;
            next = shiftDownstreamUnlockedTracks(next, oldSpan.end, delta);
          }
        }
        return next;
      },
      gestureUndoSnapshotRef.current === null
    );
  };

  const findActiveSpanForClip = (clip: VideoClip | null) => {
    if (clip) {
      const trackSpans = computeClipSpans(project.videoClips, clip.track ?? 'V1');
      const hit = trackSpans.find(
        (s) => s.clip.id === clip.id && currentTime >= s.start && currentTime <= s.end
      );
      if (hit) return hit;
    }
    const v1Spans = computeClipSpans(project.videoClips, 'V1');
    return v1Spans.find((s) => currentTime >= s.start && currentTime <= s.end);
  };

  const handleTrimClipAtPlayhead = (edge: 'left' | 'right') => {
    const activeSpan = findActiveSpanForClip(selectedClip);
    if (!activeSpan) {
      showToast('Move playhead inside a clip to trim');
      return;
    }
    if (!guardTrackUnlocked(activeSpan.clip.track ?? 'V1')) return;
    const offsetTimeline = Math.max(0, currentTime - activeSpan.start);
    const targetMedia = Number(
      (activeSpan.clip.trimStart + offsetTimeline * activeSpan.clip.speed).toFixed(2)
    );

    if (edge === 'left') {
      if (
        targetMedia <= activeSpan.clip.trimStart + 0.1 ||
        targetMedia >= activeSpan.clip.trimEnd - 0.25
      ) {
        showToast('Move playhead further inside the clip');
        return;
      }
      commitChange((prev) => {
        let next: Project = {
          ...prev,
          videoClips: prev.videoClips.map((c) =>
            c.id === activeSpan.clip.id
              ? {
                  ...c,
                  trimStart: targetMedia,
                  startTime:
                    (c.track ?? 'V1') === 'V1'
                      ? c.startTime
                      : Number(currentTime.toFixed(2)),
                }
              : c
          ),
        };
        if (rippleEnabled && (activeSpan.clip.track ?? 'V1') === 'V1') {
          const newSpan = computeClipSpans(next.videoClips, 'V1').find(
            (s) => s.clip.id === activeSpan.clip.id
          );
          if (newSpan) {
            next = shiftDownstreamUnlockedTracks(
              next,
              activeSpan.end,
              newSpan.end - activeSpan.end
            );
          }
        }
        return next;
      });
      if ((activeSpan.clip.track ?? 'V1') === 'V1') {
        setCurrentTime(activeSpan.start);
      }
      showToast('Trimmed clip start');
    } else {
      if (
        targetMedia >= activeSpan.clip.trimEnd - 0.1 ||
        targetMedia <= activeSpan.clip.trimStart + 0.25
      ) {
        showToast('Move playhead earlier inside the clip');
        return;
      }
      commitChange((prev) => {
        let next: Project = {
          ...prev,
          videoClips: prev.videoClips.map((c) =>
            c.id === activeSpan.clip.id ? { ...c, trimEnd: targetMedia } : c
          ),
        };
        if (rippleEnabled && (activeSpan.clip.track ?? 'V1') === 'V1') {
          const newSpan = computeClipSpans(next.videoClips, 'V1').find(
            (s) => s.clip.id === activeSpan.clip.id
          );
          if (newSpan) {
            next = shiftDownstreamUnlockedTracks(
              next,
              activeSpan.end,
              newSpan.end - activeSpan.end
            );
          }
        }
        return next;
      });
      showToast('Trimmed clip end');
    }
  };

  const handleDeleteClip = (clipId: string) => {
    const target = project.videoClips.find((c) => c.id === clipId);
    if (!target || !guardTrackUnlocked(target.track ?? 'V1')) return;
    if (activeMotionTrack?.clipId === clipId && isTrackingRunning) {
      trackingSessionRef.current?.cancel();
    }
    commitChange((prev) => {
      const { nextProject } = deleteVideoClipWithRipple(prev, clipId, rippleEnabled);
      const removedTrackIds = new Set(
        (prev.motionTracks ?? []).filter((t) => t.clipId === clipId).map((t) => t.id)
      );
      const filteredTracks = (prev.motionTracks ?? []).filter((t) => t.clipId !== clipId);
      return removedTrackIds.size > 0
        ? {
            ...nextProject,
            motionTracks: filteredTracks,
            videoClips: nextProject.videoClips.map((c) =>
              c.motionTrackAttachment && removedTrackIds.has(c.motionTrackAttachment.trackId)
                ? { ...c, motionTrackAttachment: undefined }
                : c
            ),
            vfxLayers: (nextProject.vfxLayers ?? []).map((v) =>
              v.motionTrackAttachment && removedTrackIds.has(v.motionTrackAttachment.trackId)
                ? { ...v, motionTrackAttachment: undefined }
                : v
            ),
            textOverlays: nextProject.textOverlays.map((t) =>
              t.motionTrackAttachment && removedTrackIds.has(t.motionTrackAttachment.trackId)
                ? { ...t, motionTrackAttachment: undefined }
                : t
            ),
            stickerOverlays: (nextProject.stickerOverlays ?? []).map((s) =>
              s.motionTrackAttachment && removedTrackIds.has(s.motionTrackAttachment.trackId)
                ? { ...s, motionTrackAttachment: undefined }
                : s
            ),
          }
        : { ...nextProject, motionTracks: filteredTracks };
    });
    const remainingFirstClip = projectRef.current.videoClips[0];
    setSelectedItem(
      remainingFirstClip ? { kind: 'video', id: remainingFirstClip.id } : null
    );
    if (rippleEnabled) showToast('Ripple deleted clip');
  };

  const handleDuplicateClip = (clipId: string) => {
    const target = project.videoClips.find((c) => c.id === clipId);
    if (!target || !guardTrackUnlocked(target.track ?? 'V1')) return;
    const dupTs = Date.now();
    const copyId = `clip_${dupTs}_dup`;
    commitChange((prev) => {
      const idx = prev.videoClips.findIndex((c) => c.id === clipId);
      if (idx === -1) return prev;
      const source = prev.videoClips[idx];
      const { nextTracks, trackIdMap } = duplicateClipMotionTracks(
        prev.motionTracks,
        clipId,
        copyId,
        dupTs
      );
      const copy: VideoClip = {
        ...source,
        id: copyId,
        name: `${source.name} Copy`,
        groupId: undefined,
        blendMode: source.blendMode,
        blendIntensity: source.blendIntensity,
        chromaKey: cloneChromaKey(source.chromaKey),
        mask: cloneClipMask(source.mask),
        colorGrade: source.colorGrade ? cloneColorGrade(source.colorGrade) : undefined,
        animeFx: { ...source.animeFx },
        motionTrackAttachment: cloneMotionTrackAttachment(
          source.motionTrackAttachment,
          trackIdMap
        ),
        startTime:
          (source.track ?? 'V1') === 'V1'
            ? undefined
            : Number(((source.startTime ?? 0) + getClipDuration(source)).toFixed(1)),
        keyframes: source.keyframes?.map((kf, kIdx) => ({
          ...kf,
          id: `kf_${dupTs}_${kIdx}`,
        })),
      };
      const nextClips = [...prev.videoClips];
      nextClips.splice(idx + 1, 0, copy);
      return { ...prev, videoClips: nextClips, motionTracks: nextTracks };
    });
    setSelectedItem({ kind: 'video', id: copyId });
  };

  const handleMoveClip = (clipId: string, dir: -1 | 1) => {
    const target = project.videoClips.find((c) => c.id === clipId);
    if (!target || !guardTrackUnlocked(target.track ?? 'V1')) return;
    commitChange((prev) => {
      const clip = prev.videoClips.find((c) => c.id === clipId);
      if (!clip) return prev;
      const track = clip.track ?? 'V1';
      if (track !== 'V1') {
        const oldStart = clip.startTime ?? 0;
        const nextStart = Math.max(0, Number((oldStart + dir * 0.5).toFixed(2)));
        const delta = nextStart - oldStart;
        if (clip.groupId) {
          return moveGroupedItemsByDelta(prev, clip.groupId, delta, maxTimelineEnd + 8);
        }
        return {
          ...prev,
          videoClips: prev.videoClips.map((c) =>
            c.id === clipId ? { ...c, startTime: nextStart } : c
          ),
        };
      }

      const v1Indices = prev.videoClips
        .map((c, i) => ((c.track ?? 'V1') === 'V1' ? i : -1))
        .filter((i) => i !== -1);
      const posInV1 = v1Indices.findIndex((i) => prev.videoClips[i].id === clipId);
      const targetV1Pos = posInV1 + dir;
      if (posInV1 === -1 || targetV1Pos < 0 || targetV1Pos >= v1Indices.length) return prev;
      const fromIdx = v1Indices[posInV1];
      const toIdx = v1Indices[targetV1Pos];
      const nextClips = [...prev.videoClips];
      const temp = nextClips[fromIdx];
      nextClips[fromIdx] = nextClips[toIdx];
      nextClips[toIdx] = temp;
      return { ...prev, videoClips: nextClips };
    });
  };

  const handleSplitAtPlayhead = () => {
    if (selectedItem?.kind === 'audio' && selectedAudio) {
      handleSplitAudioClip(selectedAudio.id);
      return;
    }

    const activeSpan = findActiveSpanForClip(selectedClip);
    if (
      !activeSpan ||
      currentTime <= activeSpan.start + 0.15 ||
      currentTime >= activeSpan.end - 0.15
    ) {
      showToast('Move playhead inside a clip to split');
      return;
    }
    if (!guardTrackUnlocked(activeSpan.clip.track ?? 'V1')) return;

    const splitOffsetTimeline = currentTime - activeSpan.start;
    const splitMediaTime = Number(
      (activeSpan.clip.trimStart + splitOffsetTimeline * activeSpan.clip.speed).toFixed(2)
    );

    if (
      splitMediaTime <= activeSpan.clip.trimStart + 0.15 ||
      splitMediaTime >= activeSpan.clip.trimEnd - 0.15
    ) {
      showToast('Clip segment too short to split here');
      return;
    }

    if (activeMotionTrack?.clipId === activeSpan.clip.id && isTrackingRunning) {
      trackingSessionRef.current?.cancel();
    }
    const splitTs = Date.now();
    const secondHalfId = `clip_${splitTs}_split`;
    commitChange((prev) => {
      const idx = prev.videoClips.findIndex((c) => c.id === activeSpan.clip.id);
      if (idx === -1) return prev;
      // Insert a keyframe at the cut on both halves so animation doesn't jump at the split.
      const splitKeyframes = splitClipKeyframes(activeSpan.clip, splitOffsetTimeline, (half, i) =>
        half === 'first' ? `kf_${splitTs}_a_${i}` : `kf_${splitTs}_split_${i}`
      );
      const hasKeyframes = (activeSpan.clip.keyframes ?? []).length > 0;
      const firstHalf: VideoClip = {
        ...activeSpan.clip,
        chromaKey: cloneChromaKey(activeSpan.clip.chromaKey),
        mask: cloneClipMask(activeSpan.clip.mask),
        colorGrade: activeSpan.clip.colorGrade
          ? cloneColorGrade(activeSpan.clip.colorGrade)
          : undefined,
        animeFx: { ...activeSpan.clip.animeFx },
        motionTrackAttachment: cloneMotionTrackAttachment(activeSpan.clip.motionTrackAttachment),
        trimEnd: splitMediaTime,
        keyframes: hasKeyframes ? splitKeyframes.first : activeSpan.clip.keyframes,
      };
      const secondHalf: VideoClip = {
        ...activeSpan.clip,
        id: secondHalfId,
        name: `${activeSpan.clip.name} (2)`,
        groupId: undefined,
        chromaKey: cloneChromaKey(activeSpan.clip.chromaKey),
        mask: cloneClipMask(activeSpan.clip.mask),
        colorGrade: activeSpan.clip.colorGrade
          ? cloneColorGrade(activeSpan.clip.colorGrade)
          : undefined,
        animeFx: { ...activeSpan.clip.animeFx },
        motionTrackAttachment: cloneMotionTrackAttachment(activeSpan.clip.motionTrackAttachment),
        trimStart: splitMediaTime,
        startTime:
          (activeSpan.clip.track ?? 'V1') === 'V1'
            ? undefined
            : Number(currentTime.toFixed(1)),
        transitionIn: 'none',
        transitionIntensity: 75,
        keyframes: hasKeyframes ? splitKeyframes.second : activeSpan.clip.keyframes,
      };
      const nextClips = [...prev.videoClips];
      nextClips.splice(idx, 1, firstHalf, secondHalf);
      return splitClipMotionTracks({
        project: { ...prev, videoClips: nextClips },
        sourceClipId: activeSpan.clip.id,
        secondHalfClipId: secondHalfId,
        splitOffsetClipLocal: splitOffsetTimeline,
        splitTimelineTime: currentTime,
        ts: splitTs,
      });
    });
    setSelectedItem({ kind: 'video', id: secondHalfId });
    showToast('Clip split at playhead');
  };

  const handleFreezeFrameAtPlayhead = () => {
    const activeSpan = findActiveSpanForClip(selectedClip);
    if (!activeSpan) {
      showToast('Move playhead over a clip to freeze a frame');
      return;
    }
    if (!guardTrackUnlocked(activeSpan.clip.track ?? 'V1')) return;
    const ts = Date.now();
    const plan = buildFreezeFrame(activeSpan.clip, currentTime - activeSpan.start, ts);
    if (!plan.ok) {
      showToast(plan.reason);
      return;
    }
    if (plan.secondHalfId && activeMotionTrack?.clipId === activeSpan.clip.id && isTrackingRunning) {
      trackingSessionRef.current?.cancel();
    }
    commitChange((prev) => {
      const idx = prev.videoClips.findIndex((c) => c.id === activeSpan.clip.id);
      if (idx === -1) return prev;
      const nextClips = [...prev.videoClips];
      nextClips.splice(idx, 1, ...plan.clips);
      const next = { ...prev, videoClips: nextClips };
      if (!plan.secondHalfId || plan.splitOffset === undefined) return next;
      return splitClipMotionTracks({
        project: next,
        sourceClipId: activeSpan.clip.id,
        secondHalfClipId: plan.secondHalfId,
        splitOffsetClipLocal: plan.splitOffset,
        splitTimelineTime: currentTime,
        ts,
      });
    });
    setSelectedItem({ kind: 'video', id: plan.freezeClipId });
    showToast(`Added a ${FREEZE_DURATION}s freeze frame`);
  };

  const handleApplyFilterToAll = (filter: FilterPresetId, intensity: number) => {
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) =>
        isTrackLocked(prev.lockedTracks, c.track ?? 'V1')
          ? c
          : {
              ...c,
              filter,
              filterIntensity: intensity,
            }
      ),
    }));
    showToast('Filter applied to all unlocked clips');
  };

  const handleApplyColorGradeToAll = (grade: ColorGradingSettings) => {
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) =>
        isTrackLocked(prev.lockedTracks, c.track ?? 'V1')
          ? c
          : {
              ...c,
              colorGrade: cloneColorGrade(grade),
            }
      ),
    }));
    showToast('Color grade applied to all unlocked clips');
  };

  const handleApplyLookToClip = (
    clipId: string,
    look: {
      filter: FilterPresetId;
      filterIntensity: number;
      colorGrade: ColorGradingSettings;
      animeFx?: AnimeEffectSettings;
    },
    label?: string
  ) => {
    const target = project.videoClips.find((c) => c.id === clipId);
    if (!target || !guardTrackUnlocked(target.track ?? 'V1')) return;
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              filter: look.filter,
              filterIntensity: look.filterIntensity,
              colorGrade: cloneColorGrade(look.colorGrade),
              animeFx: look.animeFx ? { ...look.animeFx } : c.animeFx,
            }
          : c
      ),
    }));
    if (label) showToast(`Applied ${label}`);
  };

  const handleApplyLookToAll = (
    look: {
      filter: FilterPresetId;
      filterIntensity: number;
      colorGrade: ColorGradingSettings;
      animeFx?: AnimeEffectSettings;
    },
    label?: string
  ) => {
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) =>
        isTrackLocked(prev.lockedTracks, c.track ?? 'V1')
          ? c
          : {
              ...c,
              filter: look.filter,
              filterIntensity: look.filterIntensity,
              colorGrade: cloneColorGrade(look.colorGrade),
              animeFx: look.animeFx ? { ...look.animeFx } : c.animeFx,
            }
      ),
    }));
    showToast(label ? `Applied ${label} to all clips` : 'Preset applied to all clips');
  };

  const handleApplyTransitionToAll = (
    transitionIn: TransitionType,
    transitionDuration: number,
    transitionDirection?: TransitionDirection,
    transitionIntensity?: number
  ) => {
    if (!guardTrackUnlocked('V1')) return;
    let applied = 0;
    commitChange((prev) => {
      const res = applyTransitionToAllV1Cuts(prev, {
        transitionIn,
        transitionDuration,
        transitionDirection,
        transitionIntensity,
      });
      applied = res.appliedCount;
      return res.nextProject;
    });
    showToast(
      applied > 0
        ? `Transition applied to ${applied} V1 ${applied === 1 ? 'cut' : 'cuts'}`
        : 'Add at least 2 clips on Track V1 to apply transitions'
    );
  };

  const handleSelectTransitionCut = (clipId: string, seekTime?: number) => {
    setIsPlaying(false);
    setSelectedItem({ kind: 'video', id: clipId });
    setActiveTab('transitions');
    if (seekTime !== undefined) {
      setCurrentTime(Math.max(0, Math.min(maxTimelineEnd, seekTime)));
      return;
    }
    const targetClip = projectRef.current.videoClips.find((c) => c.id === clipId);
    if (targetClip) {
      const cutStart = computeClipStartOnTimeline(targetClip);
      const eff =
        targetClip.transitionIn === 'none'
          ? 0
          : Math.min(getClipDuration(targetClip) * 0.65, targetClip.transitionDuration || 0.35);
      setCurrentTime(Math.max(0, Math.min(maxTimelineEnd, cutStart + eff * 0.45)));
    }
  };

  const handlePreviewTransitionCut = (clipId: string) => {
    const targetClip = projectRef.current.videoClips.find((c) => c.id === clipId);
    if (!targetClip) return;
    const cutStart = computeClipStartOnTimeline(targetClip);
    const preRoll = Math.max(0, cutStart - 0.5);
    audioEngine.unlockAudio();
    setCurrentTime(preRoll);
    setIsPlaying(true);
  };

  const handleAddVfxLayer = (type: VfxEffectType) => {
    handleAddBuiltVfxLayer(buildVfxLayer(type, { currentTime, totalDuration }));
  };

  /** Adds a ready-made layer (from the Effects Library, with the settings chosen there). */
  const handleAddBuiltVfxLayer = (layer: VfxLayer) => {
    // New layers go on FX1 (the default VFX track), so respect its lock like other add actions.
    if (!guardTrackUnlocked('FX1')) return;
    commitChange((prev) => ({
      ...prev,
      vfxLayers: [...(prev.vfxLayers ?? []), layer],
    }));
    setSelectedItem({ kind: 'vfx', id: layer.id });
    setActiveTab('anime');
    showToast(`Added ${layer.name} VFX layer`);
  };

  const handleUpdateVfxLayer = (id: string, patch: Partial<VfxLayer>) => {
    const target = vfxLayers.find((v) => v.id === id);
    if (!target || !guardTrackUnlocked(target.track ?? 'FX1')) return;
    if (patch.track && !guardTrackUnlocked(patch.track)) return;
    commitChange((prev) => ({
      ...prev,
      vfxLayers: (prev.vfxLayers ?? []).map((v) => (v.id === id ? { ...v, ...patch } : v)),
    }));
  };

  const handleDeleteVfxLayer = (id: string) => {
    const target = vfxLayers.find((v) => v.id === id);
    if (!target || !guardTrackUnlocked(target.track ?? 'FX1')) return;
    commitChange((prev) => ({
      ...prev,
      vfxLayers: (prev.vfxLayers ?? []).filter((v) => v.id !== id),
    }));
    const updatedProj = projectRef.current;
    const remainingVfx = updatedProj.vfxLayers ?? [];
    setSelectedItem(
      remainingVfx[0]
        ? { kind: 'vfx', id: remainingVfx[0].id }
        : updatedProj.videoClips[0]
          ? { kind: 'video', id: updatedProj.videoClips[0].id }
          : null
    );
  };

  const handleAddTextOverlay = () => {
    if (!guardTrackUnlocked('T1')) return;
    const newOverlay: TextOverlay = {
      id: `txt_${Date.now()}`,
      text: 'NEW SUBTITLE',
      track: 'T1',
      startTime: Number(Math.min(Math.max(0, totalDuration - 1), currentTime).toFixed(1)),
      duration: 2.5,
      stylePreset: 'neon',
      color: '#f4f1ff',
      fontSize: 36,
      positionY: 'bottom',
      yPercent: 84,
      textAlign: 'center',
      animation: 'pop',
    };
    commitChange((prev) => ({
      ...prev,
      textOverlays: [...prev.textOverlays, newOverlay],
    }));
    setSelectedItem({ kind: 'text', id: newOverlay.id });
    setActiveTab('text');
  };

  const handleImportSubtitles = (imported: TextOverlay[], fileName: string) => {
    if (imported.length === 0) {
      showToast(`No valid cues found in ${fileName}`);
      return;
    }
    const targetTrack = imported[0]?.track ?? 'T1';
    if (!guardTrackUnlocked(targetTrack)) return;

    commitChange((prev) => ({
      ...prev,
      textOverlays: [...prev.textOverlays, ...imported],
    }));
    const first = imported[0];
    setSelectedItem({ kind: 'text', id: first.id });
    setActiveTab('text');
    setIsPlaying(false);
    setCurrentTime(first.startTime);
    showToast(`Imported ${imported.length} subtitles to ${targetTrack}`);
  };

  // Texts that can be edited by touch on the preview (not copies from inside compound clips).
  const editableTextIds = useMemo(
    () => new Set(project.textOverlays.map((t) => t.id)),
    [project.textOverlays]
  );

  const handleExportSubtitles = async () => {
    // Flattened timeline: texts inside compound clips are included at their real times.
    const cues = textOverlaysToCues(resolvedTimeline.textOverlays, { timelineEnd: totalDuration });
    if (cues.length === 0) {
      showToast('There is no text on the timeline to export.');
      return;
    }
    const fileName = subtitleFileName(project.title, 'srt');
    // The BOM tells Windows players the file is UTF-8 (the importer skips it).
    const blob = new Blob(['\uFEFF' + buildSrt(cues)], { type: 'application/x-subrip' });
    const result = await saveUserFile(blob, fileName, 'subtitle file');
    showToast(result.ok ? `${result.message} (${cues.length} captions)` : result.message, 3500);
  };

  const handleUpdateTextOverlay = (id: string, patch: Partial<TextOverlay>) => {
    const target = project.textOverlays.find((t) => t.id === id);
    if (!target || !guardTrackUnlocked(target.track ?? 'T1')) return;
    if (patch.track && !guardTrackUnlocked(patch.track)) return;
    commitChange((prev) => ({
      ...prev,
      textOverlays: prev.textOverlays.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  };

  const handleDeleteTextOverlay = (id: string) => {
    const target = project.textOverlays.find((t) => t.id === id);
    if (!target || !guardTrackUnlocked(target.track ?? 'T1')) return;
    commitChange((prev) => ({
      ...prev,
      textOverlays: prev.textOverlays.filter((t) => t.id !== id),
    }));
    setSelectedItem(
      project.videoClips[0] ? { kind: 'video', id: project.videoClips[0].id } : null
    );
  };

  const handleAddBuiltinAudio = (trackId: BuiltinTrackId, targetTrack: AudioTrackId) => {
    if (!guardTrackUnlocked(targetTrack)) return;
    const meta = BUILTIN_AUDIO_TRACKS.find((t) => t.id === trackId);
    if (!meta) return;
    const baseDur =
      meta.kind === 'sfx'
        ? meta.duration
        : Math.max(4, Math.min(meta.duration, Math.max(6, totalDuration - currentTime)));
    const newAudio: AudioClip = {
      id: `aud_${Date.now()}`,
      name: meta.title,
      sourceType: 'builtin',
      track: targetTrack,
      builtinTrackId: trackId,
      startTime: Number(currentTime.toFixed(1)),
      duration: baseDur,
      originalDuration: meta.duration,
      trimStart: 0,
      trimEnd: baseDur,
      speed: 1,
      solo: false,
      waveformPeaks: computeBuiltinTrackWaveformPeaks(trackId, 56),
      volume: 80,
      fadeIn: 0,
      fadeOut: 0,
      muted: false,
    };
    commitChange((prev) => ({
      ...prev,
      audioClips: [...prev.audioClips, newAudio],
    }));
    setSelectedItem({ kind: 'audio', id: newAudio.id });
    showToast(`Added ${meta.title} to ${targetTrack}`);
  };

  const handleImportAudioFiles = async (files: FileList | File[], targetTrack: AudioTrackId) => {
    const fileList = Array.from(files);
    if (fileList.length === 0) return;

    showToast(
      fileList.length === 1
        ? 'Decoding audio waveform...'
        : `Importing ${fileList.length} audio files...`
    );

    const imported: AudioClip[] = [];
    let failedCount = 0;
    const failedNames: string[] = [];
    let cursor = Number(currentTime.toFixed(2));

    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      try {
        const { mediaId, srcUrl, duration, waveformPeaks } = await extractAudioFile(file);
        const newAudio: AudioClip = {
          id: `aud_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
          name: file.name.replace(/\.[^/.]+$/, '') || `Audio ${i + 1}`,
          sourceType: 'file',
          track: targetTrack,
          mediaId,
          srcUrl,
          startTime: cursor,
          duration,
          originalDuration: duration,
          trimStart: 0,
          trimEnd: duration,
          speed: 1,
          solo: false,
          waveformPeaks,
          volume: 85,
          fadeIn: 0,
          fadeOut: 0,
          muted: false,
        };
        imported.push(newAudio);
        cursor = Number((cursor + duration).toFixed(2));
      } catch {
        failedCount++;
        failedNames.push(file.name);
      }
    }

    if (imported.length > 0) {
      commitChange((prev) => ({
        ...prev,
        audioClips: [...prev.audioClips, ...imported],
      }));
      setSelectedItem({ kind: 'audio', id: imported[0].id });
      const hasLargeAudio = imported.some(
        (a) => a.mediaStorageStatus === 'session_only_too_large'
      );
      showToast(
        hasLargeAudio
          ? `Added audio (${imported[0].mediaFileName ?? 'file'} >120 MB: session-only)`
          : failedCount > 0
            ? `Added ${imported.length} audio file(s). ${describeSkippedImports(failedNames, 'audio')}`
            : `Added ${imported.length} audio ${imported.length === 1 ? 'file' : 'files'} to ${targetTrack}`
      );
    } else {
      showToast(
        failedNames.length > 0
          ? describeSkippedImports(failedNames, 'audio')
          : 'Failed to import selected audio file(s)'
      );
    }
  };

  const handleRelinkAudioFile = async (audioId: string, file: File) => {
    const target = project.audioClips.find((a) => a.id === audioId);
    if (!target || !guardTrackUnlocked(target.track ?? 'A1')) return;
    try {
      const extracted = await extractAudioFile(file);
      commitChange((prev) => ({
        ...prev,
        audioClips: prev.audioClips.map((a) =>
          a.id === audioId
            ? {
                ...a,
                mediaId: extracted.mediaId,
                srcUrl: extracted.srcUrl,
                mediaStorageStatus: extracted.mediaStorageStatus,
                mediaFileName: extracted.mediaFileName,
                mediaFileSizeBytes: extracted.mediaFileSizeBytes,
                waveformPeaks:
                  extracted.waveformPeaks.length > 0 ? extracted.waveformPeaks : a.waveformPeaks,
              }
            : a
        ),
      }));
      showToast(`Relinked audio ${file.name}`);
    } catch {
      showToast('Could not relink selected audio file');
    }
  };

  const handleUpdateAudioClip = (id: string, patch: Partial<AudioClip>) => {
    const target = project.audioClips.find((a) => a.id === id);
    if (!target || !guardTrackUnlocked(target.track ?? 'A1')) return;
    if (patch.track && !guardTrackUnlocked(patch.track)) return;
    commitChange((prev) => ({
      ...prev,
      audioClips: prev.audioClips.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    }));
  };

  const handleTrimAudioClip = (
    audioId: string,
    trimStart: number,
    trimEnd: number,
    startTime?: number
  ) => {
    const target = project.audioClips.find((a) => a.id === audioId);
    if (!target || isTrackLocked(lockedTracks, target.track ?? 'A1')) return;
    commitChange(
      (prev) => ({
        ...prev,
        audioClips: prev.audioClips.map((a) => {
          if (a.id !== audioId) return a;
          const speed = getAudioSpeed(a);
          const origDur = getAudioOriginalDuration(a);
          const nextDuration = Math.max(0.2, Number(((trimEnd - trimStart) / speed).toFixed(2)));
          return {
            ...a,
            originalDuration: origDur,
            trimStart,
            trimEnd,
            duration: nextDuration,
            startTime: startTime !== undefined ? startTime : a.startTime,
          };
        }),
      }),
      gestureUndoSnapshotRef.current === null
    );
  };

  const handleSplitAudioClip = (audioId: string) => {
    const target = project.audioClips.find((a) => a.id === audioId);
    if (!target || !guardTrackUnlocked(target.track ?? 'A1')) return;
    const splitResult = splitAudioClipAtTime(target, currentTime);
    if (!splitResult) {
      showToast('Move playhead inside the audio clip to split');
      return;
    }
    const [firstHalf, secondHalf] = splitResult;
    commitChange((prev) => {
      const idx = prev.audioClips.findIndex((a) => a.id === audioId);
      if (idx === -1) return prev;
      const next = [...prev.audioClips];
      next.splice(idx, 1, firstHalf, secondHalf);
      return { ...prev, audioClips: next };
    });
    setSelectedItem({ kind: 'audio', id: secondHalf.id });
    showToast('Audio clip split at playhead');
  };

  const handleTrimAudioAtPlayhead = (audioId: string, edge: 'left' | 'right') => {
    const clip = project.audioClips.find((a) => a.id === audioId);
    if (!clip || !guardTrackUnlocked(clip.track ?? 'A1')) return;
    const effectiveDur = getAudioEffectiveDuration(clip);
    if (currentTime <= clip.startTime || currentTime >= clip.startTime + effectiveDur) {
      showToast('Move playhead inside the audio clip to trim');
      return;
    }

    const speed = getAudioSpeed(clip);
    const trimStart = getAudioTrimStart(clip);
    const trimEnd = getAudioTrimEnd(clip);
    const origDur = getAudioOriginalDuration(clip);
    const targetMedia = Number((trimStart + (currentTime - clip.startTime) * speed).toFixed(2));

    if (edge === 'left') {
      if (targetMedia <= trimStart + 0.1 || targetMedia >= trimEnd - 0.2) {
        showToast('Move playhead further inside the audio clip');
        return;
      }
      const nextDur = Math.max(0.2, Number(((trimEnd - targetMedia) / speed).toFixed(2)));
      commitChange((prev) => ({
        ...prev,
        audioClips: prev.audioClips.map((a) =>
          a.id === audioId
            ? {
                ...a,
                originalDuration: origDur,
                trimStart: targetMedia,
                trimEnd,
                startTime: Number(currentTime.toFixed(2)),
                duration: nextDur,
              }
            : a
        ),
      }));
      showToast('Trimmed audio start');
    } else {
      if (targetMedia >= trimEnd - 0.1 || targetMedia <= trimStart + 0.2) {
        showToast('Move playhead earlier inside the audio clip');
        return;
      }
      const nextDur = Math.max(0.2, Number(((targetMedia - trimStart) / speed).toFixed(2)));
      commitChange((prev) => ({
        ...prev,
        audioClips: prev.audioClips.map((a) =>
          a.id === audioId
            ? {
                ...a,
                originalDuration: origDur,
                trimStart,
                trimEnd: targetMedia,
                duration: nextDur,
              }
            : a
        ),
      }));
      showToast('Trimmed audio end');
    }
  };

  const handleDeleteAudioClip = (id: string) => {
    const target = project.audioClips.find((a) => a.id === id);
    if (!target || !guardTrackUnlocked(target.track ?? 'A1')) return;
    commitChange((prev) => {
      const { nextProject } = deleteAudioClipWithRipple(prev, id, rippleEnabled);
      return nextProject;
    });
    const updatedProj = projectRef.current;
    const remainingAudio = updatedProj.audioClips;
    audioEngine.syncPlayback(isPlaying, currentTime, remainingAudio);
    setSelectedItem(
      remainingAudio[0]
        ? { kind: 'audio', id: remainingAudio[0].id }
        : updatedProj.videoClips[0]
          ? { kind: 'video', id: updatedProj.videoClips[0].id }
          : null
    );
    if (rippleEnabled) showToast('Ripple deleted audio clip');
  };

  const handleImportClipsToTimeline = async (files: FileList | File[]) => {
    // Copy the selection synchronously: a FileList is live and empties when the picker input is reset.
    const fileList = Array.from(files);
    try {
      showToast(`Loading ${fileList.length} ${fileList.length === 1 ? 'file' : 'files'}...`);
      const newClips: VideoClip[] = [];
      const skippedNames: string[] = [];
      for (let i = 0; i < fileList.length; i++) {
        try {
          newClips.push(await extractMediaClipFromFile(fileList[i]));
        } catch (err) {
          if (!isUnsupportedMediaError(err)) throw err;
          skippedNames.push(fileList[i].name);
        }
      }
      if (newClips.length === 0 && skippedNames.length > 0) {
        showToast(describeSkippedImports(skippedNames));
      }
      if (newClips.length > 0) {
        commitChange((prev) => ({
          ...prev,
          coverImage: prev.videoClips.length === 0 ? newClips[0].thumbnailUrl : prev.coverImage,
          videoClips: [...prev.videoClips, ...newClips],
        }));
        setSelectedItem({ kind: 'video', id: newClips[0].id });
        const addedDuration = newClips.reduce((s, c) => s + getClipDuration(c), 0);
        if (addedDuration > 0 && project.videoClips.length === 0) {
          setCurrentTime(0);
        }
        const hasSessionOnlyLargeClip = newClips.some((c) => !c.mediaId);
        showToast(
          skippedNames.length > 0
            ? `Added ${newClips.length} ${newClips.length === 1 ? 'item' : 'items'}. ${describeSkippedImports(skippedNames)}`
            : hasSessionOnlyLargeClip
            ? `Imported ${newClips.length} clip(s) (large file mode)`
            : `Added ${newClips.length} ${newClips.length === 1 ? 'item' : 'items'} to timeline`
        );
      }
    } catch {
      showToast('Could not import selected media');
    }
  };

  // --- Phase 2A: Motion Tracking Studio & Overlay Attachment Handlers ---
  const computeClipStartOnTimeline = (clip: VideoClip): number => {
    const spans = computeClipSpans(projectRef.current.videoClips, clip.track ?? 'V1');
    return spans.find((s) => s.clip.id === clip.id)?.start ?? 0;
  };

  const handleCreateMotionTrack = (clipId: string) => {
    const clip = projectRef.current.videoClips.find((c) => c.id === clipId);
    if (!clip || clip.sourceType === 'sequence') return;
    const clipStart = computeClipStartOnTimeline(clip);
    const clipDur = getClipDuration(clip);
    const localT =
      currentTime >= clipStart && currentTime <= clipStart + clipDur
        ? Number((currentTime - clipStart).toFixed(2))
        : 0;
    const count = (projectRef.current.motionTracks?.length ?? 0) + 1;
    const newTrack = createDefaultMotionTrack(clipId, `Track ${count}`, localT);
    commitChange((prev) => ({
      ...prev,
      motionTracks: [...(prev.motionTracks ?? []), newTrack],
    }));
    setActiveTrackId(newTrack.id);
    setIsTrackingPickMode(true);
    setActiveTab('tracking');
    showToast(`Created ${newTrack.name} — tap preview to place target`);
  };

  const handleUpdateMotionTrack = (
    trackId: string,
    patch: Partial<MotionTrackData>,
    recordUndo = true
  ) => {
    commitChange(
      (prev) => ({
        ...prev,
        motionTracks: (prev.motionTracks ?? []).map((t) =>
          t.id === trackId ? { ...t, ...patch, updatedAt: Date.now() } : t
        ),
      }),
      recordUndo
    );
  };

  const handleDeleteMotionTrack = (trackId: string) => {
    if (isTrackingRunning) {
      trackingSessionRef.current?.cancel();
    }
    commitChange((prev) => {
      const remaining = (prev.motionTracks ?? []).filter((t) => t.id !== trackId);
      return {
        ...prev,
        motionTracks: remaining,
        videoClips: prev.videoClips.map((c) =>
          c.motionTrackAttachment?.trackId === trackId
            ? { ...c, motionTrackAttachment: undefined }
            : c
        ),
        vfxLayers: (prev.vfxLayers ?? []).map((v) =>
          v.motionTrackAttachment?.trackId === trackId
            ? { ...v, motionTrackAttachment: undefined }
            : v
        ),
        textOverlays: prev.textOverlays.map((t) =>
          t.motionTrackAttachment?.trackId === trackId
            ? { ...t, motionTrackAttachment: undefined }
            : t
        ),
        stickerOverlays: (prev.stickerOverlays ?? []).map((s) =>
          s.motionTrackAttachment?.trackId === trackId
            ? { ...s, motionTrackAttachment: undefined }
            : s
        ),
      };
    });
    const remainingTracks = projectRef.current.motionTracks ?? [];
    setActiveTrackId((cur) => (cur === trackId ? remainingTracks[0]?.id ?? null : cur));
    showToast('Deleted motion track');
  };

  const handleSetManualTrackPoint = (
    trackId: string,
    clipLocalTime: number,
    x: number,
    y: number
  ) => {
    commitChange((prev) => ({
      ...prev,
      motionTracks: (prev.motionTracks ?? []).map((t) =>
        t.id === trackId ? upsertManualTrackPoint(t, clipLocalTime, x, y) : t
      ),
    }));
  };

  const handleDeleteTrackPoint = (trackId: string, clipLocalTime: number) => {
    commitChange((prev) => ({
      ...prev,
      motionTracks: (prev.motionTracks ?? []).map((t) =>
        t.id === trackId ? deleteTrackPointAtTime(t, clipLocalTime) : t
      ),
    }));
  };

  const startTrackingSessionForTrack = (
    trackId: string,
    mode: 'anchor' | 'playhead' | 'restart'
  ) => {
    const latest = projectRef.current;
    const rawTrack = (latest.motionTracks ?? []).find((t) => t.id === trackId);
    if (!rawTrack) return;
    const targetClip = latest.videoClips.find((c) => c.id === rawTrack.clipId);
    if (!targetClip) {
      showToast('Target clip not found');
      return;
    }

    setIsPlaying(false);
    setIsTrackingPickMode(false);
    trackingSessionRef.current?.cancel();

    const clipStart = computeClipStartOnTimeline(targetClip);
    const clipDur = getClipDuration(targetClip);
    const playheadLocal = Number(
      Math.max(0, Math.min(clipDur - 0.05, currentTimeRef.current - clipStart)).toFixed(2)
    );
    const startFromTime =
      mode === 'playhead' ? playheadLocal : Math.max(0, Math.min(clipDur, rawTrack.anchorTime));

    const preparedTrack = truncateTrackPointsAfter(rawTrack, startFromTime);
    setUndoStack((stack) => pushUndoSnapshot(stack, latest, UNDO_HISTORY_LIMIT));
    setRedoStack([]);
    handleUpdateMotionTrack(
      trackId,
      {
        points: preparedTrack.points,
        status: 'tracking',
        failureReason: undefined,
      },
      false
    );

    const { width, height } = getCanvasResolution(latest.aspectRatio, '480p');
    latestTrackedTrackRef.current = preparedTrack;
    lastTrackCommitAtRef.current = performance.now();
    onTrackingActiveChangeRef.current?.(true);
    setIsTrackingRunning(true);
    setIsTrackingPaused(false);
    setTrackingProgress(0);

    const controller = runClipMotionTrackingSession({
      track: preparedTrack,
      clipDuration: clipDur,
      canvasAspectWidth: width,
      canvasAspectHeight: height,
      startFromTime,
      renderFrameToCanvas: (ctx, clipLocalTime, w, h) =>
        renderClipAnalysisFrame(ctx, targetClip, clipLocalTime, w, h, mediaCacheRef.current),
      onProgress: ({ track, progress, currentTime: trackedLocal }) => {
        latestTrackedTrackRef.current = track;
        setTrackingProgress(progress);
        setCurrentTime(Math.min(maxTimelineEnd, clipStart + trackedLocal));
        const now = performance.now();
        if (now - lastTrackCommitAtRef.current >= 650 || progress >= 100) {
          lastTrackCommitAtRef.current = now;
          commitChange(
            (prev) => ({
              ...prev,
              motionTracks: (prev.motionTracks ?? []).map((t) =>
                t.id === track.id ? track : t
              ),
            }),
            false
          );
        }
      },
      onComplete: (finalTrack) => {
        latestTrackedTrackRef.current = null;
        onTrackingActiveChangeRef.current?.(false);
        commitChange(
          (prev) => ({
            ...prev,
            motionTracks: (prev.motionTracks ?? []).map((t) =>
              t.id === finalTrack.id ? finalTrack : t
            ),
          }),
          false
        );
        setIsTrackingRunning(false);
        setIsTrackingPaused(false);
        setTrackingProgress(finalTrack.status === 'completed' ? 100 : null);
        if (finalTrack.status === 'completed') {
          showToast(`Tracking finished (${finalTrack.points.length} pts)`);
        } else if (finalTrack.status === 'failed') {
          showToast(finalTrack.failureReason ?? 'Tracking stopped at low confidence');
        } else if (finalTrack.status === 'cancelled') {
          showToast('Tracking cancelled');
        }
      },
      onCleanup: () => {
        trackingSessionRef.current = null;
        latestTrackedTrackRef.current = null;
        onTrackingActiveChangeRef.current?.(false);
        disposeTrackingVideoCache(mediaCacheRef.current);
      },
    });

    trackingSessionRef.current = controller;
  };

  const handlePauseTracking = () => {
    trackingSessionRef.current?.pause();
    onTrackingActiveChangeRef.current?.(false);
    setIsTrackingPaused(true);
    const buffered = latestTrackedTrackRef.current;
    const targetId = buffered?.id ?? activeMotionTrack?.id;
    if (targetId) {
      commitChange(
        (prev) => ({
          ...prev,
          motionTracks: (prev.motionTracks ?? []).map((t) =>
            t.id === targetId
              ? { ...(buffered && buffered.id === targetId ? buffered : t), status: 'paused', updatedAt: Date.now() }
              : t
          ),
        }),
        false
      );
    }
  };

  const handleResumeTracking = () => {
    onTrackingActiveChangeRef.current?.(true);
    trackingSessionRef.current?.resume();
    setIsTrackingPaused(false);
    if (activeMotionTrack) {
      handleUpdateMotionTrack(activeMotionTrack.id, { status: 'tracking' }, false);
    }
  };

  const handleCancelTracking = () => {
    trackingSessionRef.current?.cancel();
    onTrackingActiveChangeRef.current?.(false);
    setIsTrackingPaused(false);
  };

  const handleAddSticker = (presetId: StickerPresetId, attachTrackId?: string) => {
    const preset = STICKER_PRESETS.find((p) => p.id === presetId);
    const id = `stk_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const targetTrack = attachTrackId
      ? (projectRef.current.motionTracks ?? []).find((t) => t.id === attachTrackId)
      : undefined;
    const ownerClip = targetTrack
      ? projectRef.current.videoClips.find((c) => c.id === targetTrack.clipId)
      : selectedClip;
    const ownerStart = ownerClip ? computeClipStartOnTimeline(ownerClip) : currentTime;
    const ownerDur = ownerClip ? getClipDuration(ownerClip) : Math.max(2.5, totalDuration || 3);

    const sticker: StickerOverlay = {
      id,
      presetId,
      name: preset?.label ?? presetId,
      label: presetId === 'neon_badge' ? 'TARGET LOCK' : undefined,
      color: preset?.defaultColor ?? '#a855f7',
      startTime: Number(Math.max(0, targetTrack ? ownerStart : currentTime).toFixed(2)),
      duration: Number(Math.max(0.8, targetTrack ? ownerDur : Math.min(3, Math.max(1.5, totalDuration || 3))).toFixed(2)),
      xPercent: 50,
      yPercent: 50,
      scale: 100,
      rotation: 0,
      opacity: 100,
      motionTrackAttachment: attachTrackId
        ? { trackId: attachTrackId, offsetX: 0, offsetY: 0, smoothing: 25 }
        : undefined,
    };

    commitChange((prev) => ({
      ...prev,
      stickerOverlays: [...(prev.stickerOverlays ?? []), sticker],
    }));
    setSelectedStickerId(sticker.id);
    showToast(
      attachTrackId ? `Added ${sticker.name} following track` : `Added ${sticker.name} sticker`
    );
  };

  const handleUpdateSticker = (id: string, patch: Partial<StickerOverlay>) => {
    commitChange((prev) => ({
      ...prev,
      stickerOverlays: (prev.stickerOverlays ?? []).map((s) =>
        s.id === id ? { ...s, ...patch } : s
      ),
    }));
  };

  const handleDeleteSticker = (id: string) => {
    commitChange((prev) => ({
      ...prev,
      stickerOverlays: (prev.stickerOverlays ?? []).filter((s) => s.id !== id),
    }));
    const remainingStickers = projectRef.current.stickerOverlays ?? [];
    setSelectedStickerId((cur) => (cur === id ? remainingStickers[0]?.id ?? null : cur));
  };

  const handleUpdateTextAttachment = (
    textId: string,
    attachment: MotionTrackAttachment | undefined
  ) => {
    commitChange((prev) => ({
      ...prev,
      textOverlays: prev.textOverlays.map((t) =>
        t.id === textId ? { ...t, motionTrackAttachment: attachment } : t
      ),
    }));
  };

  const handleUpdateVfxAttachment = (
    vfxId: string,
    attachment: MotionTrackAttachment | undefined
  ) => {
    commitChange((prev) => ({
      ...prev,
      vfxLayers: (prev.vfxLayers ?? []).map((v) =>
        v.id === vfxId ? { ...v, motionTrackAttachment: attachment } : v
      ),
    }));
  };

  const handleUpdateClipAttachment = (
    clipId: string,
    attachment: MotionTrackAttachment | undefined
  ) => {
    commitChange((prev) => ({
      ...prev,
      videoClips: prev.videoClips.map((c) =>
        c.id === clipId ? { ...c, motionTrackAttachment: attachment } : c
      ),
    }));
  };

  return (
    <div className="h-[100dvh] w-full overflow-hidden bg-[#08070d] text-[#f4f1ff] flex flex-col relative pt-[var(--app-safe-top)]">
      <input
        ref={mediaFileInputRef}
        type="file"
        accept="video/*,image/*,.mp4,.mov,.mkv,.webm,.3gp,.m4v,.png,.jpg,.jpeg,.webp"
        multiple
        className="sr-only"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleImportClipsToTimeline(Array.from(e.target.files));
            e.target.value = '';
          }
        }}
      />
      <input
        ref={relinkFileInputRef}
        type="file"
        accept="video/*,image/*,audio/*,.mp4,.mov,.mkv,.webm,.3gp,.m4v,.png,.jpg,.jpeg,.webp,.mp3,.wav,.m4a,.aac,.ogg"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const target = relinkTargetRef.current;
          relinkTargetRef.current = null;
          e.target.value = '';
          if (!file || !target) return;
          if (target.kind === 'video') {
            void handleReplaceClipFile(target.id, file);
          } else {
            void handleRelinkAudioFile(target.id, file);
          }
        }}
      />

      {/* Studio Top Bar */}
      <header className="h-14 shrink-0 px-2 sm:px-5 bg-[#08070d] lg:bg-[#0b0914] lg:border-b border-white/[0.07] flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            setIsPlaying(false);
            audioEngine.stopAll();
            onSaveProjectNow({ ...project, updatedAt: Date.now() });
            onBackHome();
          }}
          aria-label="Back to Home"
          className="min-h-[40px] min-w-[40px] px-2 sm:px-2.5 rounded-lg hover:bg-white/[0.06] flex items-center justify-center gap-1 text-sm font-medium text-[#c9c2e0] hover:text-white transition-colors shrink-0"
        >
          <X className="w-6 h-6 sm:w-4 sm:h-4" />
          <span className="hidden sm:inline">Home</span>
        </button>

        <div className="min-w-0 flex-1 flex flex-col items-center justify-center">
          <input
            type="text"
            aria-label="Project title"
            value={project.title}
            onChange={(e) =>
              commitChange((prev) => ({ ...prev, title: e.target.value }), false)
            }
            className="w-full max-w-[200px] sm:max-w-xs text-center bg-transparent hover:bg-white/[0.04] focus:bg-[#141022] rounded-md px-2 py-1 font-display text-[15px] sm:text-base font-semibold tracking-tight text-white truncate focus:outline-none focus:ring-1 focus:ring-violet-500/70"
          />
          <span className="hidden sm:block text-[9px] font-medium tracking-[0.18em] uppercase text-[#7d74a0] select-none">
            EDIT SMART. EDIT EASY.
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleManualSave}
            aria-label={justSaved ? 'Saved' : 'Save project'}
            className="min-h-[36px] min-w-[36px] px-2 sm:px-3 rounded-lg hover:bg-white/[0.06] text-xs font-semibold text-[#d8d0f2] flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
          >
            {justSaved ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Save className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            )}
            <span className="hidden sm:inline">{justSaved ? 'Saved' : 'Save'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setIsExportOpen(true);
            }}
            className="min-h-[38px] px-4 rounded-xl bg-violet-500 hover:bg-violet-400 active:bg-violet-600 text-white text-sm font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export</span>
          </button>
        </div>
      </header>

      {(storageNotice ||
        mediaIssues.missingVideoClips.length > 0 ||
        mediaIssues.missingAudioClips.length > 0 ||
        (!dismissedLargeBanner && mediaIssues.sessionOnlyLargeItems.some((item) => item.hasLiveUrl))) && (
        <div
          role="alert"
          className="shrink-0 bg-[#171026] border-b border-amber-500/35 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
            {/* Import/storage notices can name skipped files, so let them wrap instead of truncating */}
            <span className={storageNotice ? 'line-clamp-3 break-words' : 'truncate'}>
              {storageNotice
                ? storageNotice
                : mediaIssues.missingVideoClips.length + mediaIssues.missingAudioClips.length > 0
                  ? `${mediaIssues.missingVideoClips.length + mediaIssues.missingAudioClips.length} media file(s) need relinking (files over 120 MB or cleared browser cache) — all edits preserved.`
                  : 'Large media (>120 MB) active in session-only mode — edits save locally, relink file if reloaded.'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {mediaIssues.missingVideoClips[0] && (
              <button
                type="button"
                onClick={() => {
                  relinkTargetRef.current = {
                    kind: 'video',
                    id: mediaIssues.missingVideoClips[0].id,
                  };
                  relinkFileInputRef.current?.click();
                }}
                className="min-h-[28px] px-2.5 rounded-lg bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/50 text-[11px] font-semibold text-white inline-flex items-center gap-1"
              >
                <Link2 className="w-3 h-3" />
                <span>Relink {mediaIssues.missingVideoClips[0].name}</span>
              </button>
            )}
            {!mediaIssues.missingVideoClips[0] && mediaIssues.missingAudioClips[0] && (
              <button
                type="button"
                onClick={() => {
                  relinkTargetRef.current = {
                    kind: 'audio',
                    id: mediaIssues.missingAudioClips[0].id,
                  };
                  relinkFileInputRef.current?.click();
                }}
                className="min-h-[28px] px-2.5 rounded-lg bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/50 text-[11px] font-semibold text-white inline-flex items-center gap-1"
              >
                <Link2 className="w-3 h-3" />
                <span>Relink {mediaIssues.missingAudioClips[0].name}</span>
              </button>
            )}
            {(storageNotice || mediaIssues.sessionOnlyLargeItems.some((item) => item.hasLiveUrl)) && (
              <button
                type="button"
                aria-label="Dismiss media notice"
                onClick={() => {
                  if (storageNotice) onDismissStorageNotice?.();
                  else setDismissedLargeBanner(true);
                }}
                className="p-1 rounded-lg hover:bg-white/10 text-amber-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Non-intrusive Action Feedback Toast */}
      {toastMsg && (
        <div
          role="status"
          className="pointer-events-none absolute top-15 left-1/2 -translate-x-1/2 z-40 w-max max-w-[calc(100vw-24px)] sm:max-w-xl px-3.5 py-1.5 rounded-xl bg-[#19122e]/95 border border-violet-500/50 text-xs font-semibold text-center text-white shadow-[0_0_24px_rgba(139,92,246,0.4)]"
        >
          {toastMsg}
        </div>
      )}

      {/* Main Responsive Workspace */}
      <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-12">
        <div className="flex-1 min-h-0 overflow-hidden lg:col-span-7 xl:col-span-8 flex flex-col">
          <VideoPreview
            aspectRatio={project.aspectRatio}
            clips={previewTimeline.videoClips}
            vfxLayers={previewTimeline.vfxLayers}
            textOverlays={resolvedTimeline.textOverlays}
            motionTracks={resolvedTimeline.motionTracks}
            stickerOverlays={resolvedTimeline.stickerOverlays}
            showTrackingOverlay={activeTab === 'tracking'}
            activeMotionTrack={activeMotionTrack}
            isTrackingPickMode={isTrackingPickMode}
            onUpdateTrackingPoint={(xNorm, yNorm, clipLocalTime) => {
              if (!activeMotionTrack) return;
              handleSetManualTrackPoint(activeMotionTrack.id, clipLocalTime, xNorm, yNorm);
              setIsTrackingPickMode(false);
            }}
            onCancelTrackingPickMode={() => setIsTrackingPickMode(false)}
            currentTime={currentTime}
            totalDuration={totalDuration}
            isPlaying={isPlaying}
            isMuted={isMuted}
            mediaCache={mediaCacheRef.current}
            gradeCompareMode={gradeCompareMode}
            gradeCompareSplit={gradeCompareSplit}
            onChangeGradeCompareSplit={setGradeCompareSplit}
            onPreviewFrameRendered={handlePreviewFrameRendered}
            isEyedropperActive={isChromaEyedropperActive}
            onPickPreviewColor={handlePickChromaColor}
            onCancelEyedropper={() => setIsChromaEyedropperActive(false)}
            onTogglePlay={() => {
              audioEngine.unlockAudio();
              setIsPlaying((p) => !p);
            }}
            onSeek={(t) => {
              setIsPlaying(false);
              setCurrentTime(t);
            }}
            selectedTextId={selectedItem?.kind === 'text' ? selectedItem.id : null}
            editableTextIds={editableTextIds}
            onSelectText={(id, openTools) => {
              setSelectedItem({ kind: 'text', id });
              setActiveTab('text');
              if (openTools) setIsToolSheetOpen(true);
            }}
            onUpdateTextOverlay={handleUpdateTextOverlay}
            onToggleMute={() => setIsMuted((m) => !m)}
            onChangeAspectRatio={(ratio) =>
              commitChange((prev) => ({ ...prev, aspectRatio: ratio }))
            }
          />

          <TimelinePanel
            onEmptyLaneTap={(kind) => {
              if (kind === 'video') {
                mediaFileInputRef.current?.click();
                return;
              }
              if (kind === 'vfx') {
                setIsEffectsLibraryOpen(true);
                return;
              }
              openToolSheet(kind);
            }}
            clips={project.videoClips}
            vfxLayers={vfxLayers}
            textOverlays={project.textOverlays}
            audioClips={project.audioClips}
            stickerOverlays={stickerOverlays}
            selectedStickerId={selectedStickerId}
            onSelectSticker={(id, seekTime) => {
              setSelectedStickerId(id);
              setActiveTab('tracking');
              if (typeof seekTime === 'number') {
                setIsPlaying(false);
                setCurrentTime(seekTime);
              }
            }}
            lockedTracks={lockedTracks}
            extraTracks={project.extraTracks}
            currentTime={currentTime}
            totalDuration={totalDuration}
            selectedItem={selectedItem}
            multiSelectedItems={multiSelectedItems}
            isMultiSelectMode={isMultiSelectMode}
            snapEnabled={snapEnabled}
            rippleEnabled={rippleEnabled}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            onSeek={(t) => {
              setIsPlaying(false);
              setCurrentTime(t);
            }}
            onSelectItem={handleSelectItem}
            onToggleMultiSelectMode={handleToggleMultiSelectMode}
            onToggleMultiSelectItem={handleToggleMultiSelectItem}
            onToggleTrackLock={handleToggleTrackLock}
            onToggleExtraTrack={handleToggleExtraTrack}
            onToggleSnap={() => {
              setSnapEnabled((s) => {
                showToast(!s ? 'Magnetic Snap On' : 'Magnetic Snap Off');
                return !s;
              });
            }}
            onToggleRipple={() => {
              setRippleEnabled((r) => {
                showToast(!r ? 'Ripple Edit On' : 'Ripple Edit Off');
                return !r;
              });
            }}
            onGroupSelection={handleGroupSelection}
            onUngroupSelection={() => handleUngroupSelection()}
            onCreateNestedSequence={handleCreateNestedSequence}
            onUnnestSequence={handleUnnestSequence}
            onJumpCut={handleJumpCut}
            onSplitAtPlayhead={handleSplitAtPlayhead}
            onAddMediaClick={() => mediaFileInputRef.current?.click()}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onTrimClip={handleTrimClip}
            onTrimAudioClip={handleTrimAudioClip}
            onReorderVideoClip={handleMoveClip}
            onTimelineGestureStart={handleTimelineGestureStart}
            onTimelineGestureEnd={handleTimelineGestureEnd}
            onMoveVideoStart={(clipId, startTime) =>
              commitChange((prev) => {
                const target = prev.videoClips.find((c) => c.id === clipId);
                if (!target || isTrackLocked(prev.lockedTracks, target.track ?? 'V1')) return prev;
                if (target.groupId) {
                  return moveGroupedItemsByDelta(
                    prev,
                    target.groupId,
                    startTime - (target.startTime ?? 0),
                    maxTimelineEnd + 8
                  );
                }
                return {
                  ...prev,
                  videoClips: prev.videoClips.map((c) =>
                    c.id === clipId ? { ...c, startTime } : c
                  ),
                };
              }, gestureUndoSnapshotRef.current === null)
            }
            onMoveVfxStart={(id, startTime) =>
              commitChange((prev) => {
                const target = (prev.vfxLayers ?? []).find((v) => v.id === id);
                if (!target || isTrackLocked(prev.lockedTracks, target.track ?? 'FX1')) return prev;
                if (target.groupId) {
                  return moveGroupedItemsByDelta(
                    prev,
                    target.groupId,
                    startTime - target.startTime,
                    maxTimelineEnd + 8
                  );
                }
                return {
                  ...prev,
                  vfxLayers: (prev.vfxLayers ?? []).map((v) =>
                    v.id === id ? { ...v, startTime } : v
                  ),
                };
              }, gestureUndoSnapshotRef.current === null)
            }
            onMoveTextStart={(id, startTime) =>
              commitChange((prev) => {
                const target = prev.textOverlays.find((t) => t.id === id);
                if (!target || isTrackLocked(prev.lockedTracks, target.track ?? 'T1')) return prev;
                if (target.groupId) {
                  return moveGroupedItemsByDelta(
                    prev,
                    target.groupId,
                    startTime - target.startTime,
                    maxTimelineEnd + 8
                  );
                }
                return {
                  ...prev,
                  textOverlays: prev.textOverlays.map((t) =>
                    t.id === id ? { ...t, startTime } : t
                  ),
                };
              }, gestureUndoSnapshotRef.current === null)
            }
            onMoveAudioStart={(id, startTime) =>
              commitChange((prev) => {
                const target = prev.audioClips.find((a) => a.id === id);
                if (!target || isTrackLocked(prev.lockedTracks, target.track ?? 'A1')) return prev;
                if (target.groupId) {
                  return moveGroupedItemsByDelta(
                    prev,
                    target.groupId,
                    startTime - target.startTime,
                    maxTimelineEnd + 8
                  );
                }
                return {
                  ...prev,
                  audioClips: prev.audioClips.map((a) =>
                    a.id === id ? { ...a, startTime } : a
                  ),
                };
              }, gestureUndoSnapshotRef.current === null)
            }
            onSeekToClipKeyframe={handleSeekToClipKeyframe}
            activeTab={activeTab}
            onSelectTransitionCut={handleSelectTransitionCut}
          />
        </div>

        {isToolSheetOpen && (
          <div
            aria-hidden="true"
            onClick={() => setIsToolSheetOpen(false)}
            className="lg:hidden fixed inset-0 z-40 bg-black/45"
          />
        )}
        <div
          className={`${
            isToolSheetOpen
              ? 'fixed inset-x-0 bottom-0 z-50 h-[62dvh] pb-[var(--app-safe-bottom)] flex rounded-t-2xl border-t border-white/10 bg-[#0b0914] shadow-[0_-16px_40px_rgba(0,0,0,0.6)]'
              : 'hidden'
          } lg:static lg:z-auto lg:h-auto lg:flex lg:rounded-none lg:shadow-none lg:border-t-0 lg:border-l lg:col-span-5 xl:col-span-4 min-h-0 border-white/8 overflow-hidden flex-col`}
        >
          <div className="lg:hidden shrink-0 px-4 pt-2 pb-1.5 flex flex-col items-center gap-1.5 border-b border-white/[0.07]">
            <span aria-hidden="true" className="w-9 h-1 rounded-full bg-white/20" />
            <div className="w-full flex items-center justify-between">
              <span className="font-display text-[15px] font-semibold text-white">
                {MOBILE_TOOLS.find((t) => t.id === activeTab)?.label ?? 'Tools'}
              </span>
              <button
                type="button"
                aria-label="Close tool panel"
                onClick={() => setIsToolSheetOpen(false)}
                className="min-h-[36px] min-w-[36px] rounded-full bg-white/[0.07] hover:bg-white/[0.12] flex items-center justify-center text-white"
              >
                <ChevronDown className="w-5 h-5" />
              </button>
            </div>
          </div>
          <ToolInspector
            activeTab={activeTab}
            onChangeTab={setActiveTab}
            clips={project.videoClips}
            selectedClip={selectedClip}
            selectedVfx={selectedVfx}
            vfxLayers={vfxLayers}
            textOverlays={project.textOverlays}
            selectedText={selectedText}
            selectedAudio={selectedAudio}
            selectedItem={selectedItem}
            selectedClipStartTime={selectedClipStartTime}
            lockedTracks={lockedTracks}
            onToggleTrackLock={handleToggleTrackLock}
            onUnnestSequence={handleUnnestSequence}
            onUngroupItem={(gid) => handleUngroupSelection(gid)}
            currentTime={currentTime}
            totalDuration={totalDuration}
            onSeek={(t) => {
              setIsPlaying(false);
              setCurrentTime(t);
            }}
            onPreviewFrom={(t) => {
              audioEngine.unlockAudio();
              setCurrentTime(t);
              setIsPlaying(true);
            }}
            onUpdateClip={handleUpdateClip}
            onFreezeFrameAtPlayhead={handleFreezeFrameAtPlayhead}
            onUpsertKeyframe={handleUpsertKeyframe}
            onDeleteKeyframe={handleDeleteKeyframe}
            onClearKeyframes={handleClearKeyframes}
            onApplyKeyframePreset={handleApplyKeyframePreset}
            onUpdatePhotoDuration={handleUpdatePhotoDuration}
            onReplaceClipFile={handleReplaceClipFile}
            onDeleteClip={handleDeleteClip}
            onDuplicateClip={handleDuplicateClip}
            onMoveClip={handleMoveClip}
            onSplitAtPlayhead={handleSplitAtPlayhead}
            onTrimClipAtPlayhead={handleTrimClipAtPlayhead}
            onApplyFilterToAll={handleApplyFilterToAll}
            onApplyColorGradeToAll={handleApplyColorGradeToAll}
            onApplyLookToClip={handleApplyLookToClip}
            onApplyLookToAll={handleApplyLookToAll}
            scopes={liveScopes}
            gradeCompareMode={gradeCompareMode}
            onChangeGradeCompareMode={setGradeCompareMode}
            userPresets={userPresets}
            onSaveUserPreset={(input) => {
              onSaveUserPreset(input);
              showToast(`Saved preset "${input.name}"`);
            }}
            onRenameUserPreset={(id, name) => {
              onRenameUserPreset(id, name);
              showToast('Preset renamed');
            }}
            onDeleteUserPreset={(id) => {
              onDeleteUserPreset(id);
              showToast('Preset deleted');
            }}
            onApplyTransitionToAll={handleApplyTransitionToAll}
            onSelectTransitionCut={handleSelectTransitionCut}
            onPreviewTransitionCut={handlePreviewTransitionCut}
            onAddVfxLayer={handleAddVfxLayer}
            onOpenEffectsLibrary={() => setIsEffectsLibraryOpen(true)}
            onOpenTransitionsLibrary={() => setIsTransitionsLibraryOpen(true)}
            onSelectVfxLayer={(id) => handleSelectItem({ kind: 'vfx', id })}
            onUpdateVfxLayer={handleUpdateVfxLayer}
            onDeleteVfxLayer={handleDeleteVfxLayer}
            onAddTextOverlay={handleAddTextOverlay}
            onImportSubtitles={handleImportSubtitles}
            onExportSubtitles={() => void handleExportSubtitles()}
            onUpdateTextOverlay={handleUpdateTextOverlay}
            onDeleteTextOverlay={handleDeleteTextOverlay}
            onAddBuiltinAudio={handleAddBuiltinAudio}
            onImportAudioFiles={handleImportAudioFiles}
            onUpdateAudioClip={handleUpdateAudioClip}
            onSplitAudioClip={handleSplitAudioClip}
            onTrimAudioAtPlayhead={handleTrimAudioAtPlayhead}
            onDeleteAudioClip={handleDeleteAudioClip}
            onImportVideoToTimeline={() => mediaFileInputRef.current?.click()}
            isEyedropperActive={isChromaEyedropperActive}
            onToggleEyedropper={() => {
              setIsPlaying(false);
              setIsChromaEyedropperActive((prev) => !prev);
            }}
            motionTracks={motionTracks}
            activeTrackId={activeMotionTrack?.id ?? null}
            isTrackingPickMode={isTrackingPickMode}
            trackingProgress={trackingProgress}
            isTrackingRunning={isTrackingRunning}
            isTrackingPaused={isTrackingPaused}
            stickerOverlays={stickerOverlays}
            selectedStickerId={selectedStickerId}
            onSelectTrack={(id) => setActiveTrackId(id)}
            onCreateTrack={handleCreateMotionTrack}
            onUpdateTrack={(id, patch) => handleUpdateMotionTrack(id, patch, true)}
            onDeleteTrack={handleDeleteMotionTrack}
            onToggleTrackingPickMode={() => {
              setIsPlaying(false);
              setIsTrackingPickMode((prev) => !prev);
            }}
            onStartTracking={(id, fromPlayhead) =>
              startTrackingSessionForTrack(id, fromPlayhead ? 'playhead' : 'anchor')
            }
            onPauseTracking={handlePauseTracking}
            onResumeTracking={handleResumeTracking}
            onCancelTracking={handleCancelTracking}
            onRestartTracking={(id) => startTrackingSessionForTrack(id, 'restart')}
            onSetManualTrackPoint={handleSetManualTrackPoint}
            onDeleteTrackPoint={handleDeleteTrackPoint}
            onSelectSticker={(id) => setSelectedStickerId(id)}
            onAddSticker={handleAddSticker}
            onUpdateSticker={handleUpdateSticker}
            onDeleteSticker={handleDeleteSticker}
            onUpdateTextAttachment={handleUpdateTextAttachment}
            onUpdateVfxAttachment={handleUpdateVfxAttachment}
            onUpdateClipAttachment={handleUpdateClipAttachment}
          />
        </div>
      </div>

      {/* Phones: CapCut-style bottom tool bar */}
      <nav
        aria-label="Editing tools"
        className="lg:hidden shrink-0 bg-[#08070d] border-t border-white/[0.07] pb-[var(--app-safe-bottom)]"
      >
        <div className="flex overflow-x-auto studio-scroll px-1">
          {MOBILE_TOOLS.map((tool) => {
            const Icon = tool.icon;
            const active = isToolSheetOpen && activeTab === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  active ? setIsToolSheetOpen(false) : openToolSheet(tool.id)
                }
                className={`min-w-[68px] min-h-[62px] px-1 shrink-0 flex flex-col items-center justify-center gap-1 transition-colors ${
                  active ? 'text-violet-300' : 'text-[#d8d0f2] hover:text-white'
                }`}
              >
                <Icon className="w-[22px] h-[22px]" />
                <span className="text-[11px] font-medium whitespace-nowrap">{tool.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <AnimatePresence>
        {isEffectsLibraryOpen && (
          <EffectsLibrary
            key="effects-library"
            targetClip={selectedClip}
            favorites={effectFavorites}
            onToggleFavorite={(id) => setEffectFavorites((prev) => toggleEffectFavorite(prev, id))}
            currentTime={currentTime}
            totalDuration={totalDuration}
            isPlaying={isPlaying}
            onTogglePlay={() => {
              audioEngine.unlockAudio();
              setIsPlaying((p) => !p);
            }}
            onDraftChange={setEffectDraft}
            onAddLayer={handleAddBuiltVfxLayer}
            onUpdateClip={handleUpdateClip}
            onClose={() => setIsEffectsLibraryOpen(false)}
          />
        )}
        {isTransitionsLibraryOpen && (
          <TransitionsLibrary
            key="transitions-library"
            clips={project.videoClips}
            selectedClip={selectedClip}
            favorites={transitionFavorites}
            onToggleFavorite={(id) => setTransitionFavorites((prev) => toggleTransitionFavorite(prev, id))}
            onSelectCut={(clipId) => handleSelectTransitionCut(clipId)}
            onUpdateClip={handleUpdateClip}
            onApplyToAll={handleApplyTransitionToAll}
            onPreviewCut={handlePreviewTransitionCut}
            onClose={() => setIsTransitionsLibraryOpen(false)}
          />
        )}
      </AnimatePresence>

      <ExportModal
        isOpen={isExportOpen}
        projectTitle={project.title}
        aspectRatio={project.aspectRatio}
        clips={resolvedTimeline.videoClips}
        vfxLayers={resolvedTimeline.vfxLayers}
        textOverlays={resolvedTimeline.textOverlays}
        audioClips={resolvedTimeline.audioClips}
        motionTracks={resolvedTimeline.motionTracks}
        stickerOverlays={resolvedTimeline.stickerOverlays}
        totalDuration={effectiveDuration}
        visualDuration={totalDuration}
        mediaCache={mediaCacheRef.current}
        isPreviewMuted={isMuted}
        onClose={() => setIsExportOpen(false)}
        onOpenDeviceTest={onOpenDeviceTest}
        defaultQuality={exportDefaults?.quality}
        defaultFps={exportDefaults?.fps}
        defaultBitrateQuality={exportDefaults?.bitrateQuality}
        onExportComplete={onExportComplete}
      />
    </div>
  );
};
