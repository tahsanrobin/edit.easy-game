import React, { useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crosshair,
  Diamond,
  Eye,
  EyeOff,
  Gauge,
  Music,
  Palette,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scissors,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Type,
  Upload,
  Download,
  Volume2,
  VolumeX,
  Wand2,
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
  KeyframeEasing,
  MotionTrackAttachment,
  MotionTrackData,
  SelectedItem,
  StickerOverlay,
  StickerPresetId,
  TextOverlay,
  TextStylePreset,
  TextTrackId,
  TimelineTrackId,
  TransitionDirection,
  TransitionType,
  UserPreset,
  VfxEffectType,
  VfxLayer,
  VfxTrackId,
  VideoClip,
  VideoTrackId,
} from '../../types/editor';
import {
  BUILTIN_AUDIO_TRACKS,
  CLIP_BLEND_MODES,
  DEFAULT_ANIME_FX,
  TRANSITION_PRESETS,
  VFX_CATALOG,
} from '../../data/presets';
import { audioEngine } from '../../services/audioEngine';
import { ClipEditTools } from './ClipEditTools';
import {
  computeBuiltinTrackWaveformPeaks,
  getAudioEffectiveDuration,
  getAudioOriginalDuration,
  getAudioSpeed,
  getAudioTrimEnd,
  getAudioTrimStart,
} from '../../services/audioWaveform';
import {
  parseSubtitles,
  subtitleCuesToTextOverlays,
} from '../../services/subtitleParser';
import type { ColorScopesAnalysis } from '../../services/colorGradingEngine';
import { normalizeClipBlendMode } from '../../services/compositingEngine';
import { evaluateClipKeyframes, getClipDuration } from '../../services/videoCompositor';
import {
  clampTransitionDuration,
  clampTransitionIntensity,
  getEffectiveTransitionWindow,
  isClipEligibleForTransition,
} from '../../services/transitionEngine';
import { ColorGradingStudio } from './ColorGradingStudio';
import { VfxKeyframePanel } from './VfxKeyframePanel';
import TextStylePanel from './TextStylePanel';
import TextAnimationPanel from './TextAnimationPanel';
import { hasVfxKeyframes, upsertVfxKeyframe, vfxValuesAt } from '../../services/vfxKeyframes';
import { MotionTrackingStudio } from './MotionTrackingStudio';
import {
  VfxCompositingStudio,
  type CompositingStudioSection,
} from './VfxCompositingStudio';
import type { GradeCompareMode } from './VideoPreview';

interface ToolInspectorProps {
  activeTab: EditorToolTab;
  onChangeTab: (tab: EditorToolTab) => void;
  clips: VideoClip[];
  selectedClip: VideoClip | null;
  selectedVfx: VfxLayer | null;
  vfxLayers: VfxLayer[];
  textOverlays: TextOverlay[];
  selectedText: TextOverlay | null;
  selectedAudio: AudioClip | null;
  selectedItem: SelectedItem;
  selectedClipStartTime: number;
  lockedTracks?: TimelineTrackId[];
  onToggleTrackLock?: (track: TimelineTrackId) => void;
  onUnnestSequence?: (clipId: string) => void;
  onUngroupItem?: (groupId: string) => void;
  currentTime: number;
  totalDuration: number;
  onSeek: (time: number) => void;
  /** Jump to a time and start playing (animation previews). */
  onPreviewFrom?: (time: number) => void;
  onUpdateClip: (clipId: string, patch: Partial<VideoClip>) => void;
  onUpsertKeyframe: (clipId: string, keyframe: ClipKeyframe) => void;
  onDeleteKeyframe: (clipId: string, keyframeId: string) => void;
  onClearKeyframes: (clipId: string) => void;
  onApplyKeyframePreset: (
    clipId: string,
    preset: 'zoom_in' | 'zoom_out' | 'pan_lr' | 'spin_pop' | 'fade_in'
  ) => void;
  onUpdatePhotoDuration: (clipId: string, durationSec: number) => void;
  onReplaceClipFile: (clipId: string, file: File) => void;
  onDeleteClip: (clipId: string) => void;
  onDuplicateClip: (clipId: string) => void;
  onMoveClip: (clipId: string, dir: -1 | 1) => void;
  onSplitAtPlayhead: () => void;
  onFreezeFrameAtPlayhead: () => void;
  onTrimClipAtPlayhead: (edge: 'left' | 'right') => void;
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
  scopes?: ColorScopesAnalysis | null;
  gradeCompareMode?: GradeCompareMode;
  onChangeGradeCompareMode?: (mode: GradeCompareMode) => void;
  userPresets: UserPreset[];
  onSaveUserPreset: (input: Omit<UserPreset, 'id' | 'createdAt' | 'updatedAt'>) => void;
  onRenameUserPreset: (id: string, name: string) => void;
  onDeleteUserPreset: (id: string) => void;
  onApplyTransitionToAll: (
    transitionIn: TransitionType,
    duration: number,
    direction?: TransitionDirection,
    intensity?: number
  ) => void;
  onSelectTransitionCut?: (clipId: string, seekTime?: number) => void;
  onPreviewTransitionCut?: (clipId: string) => void;
  onAddVfxLayer: (type: VfxEffectType) => void;
  /** Opens the searchable Effects Library sheet. */
  onOpenEffectsLibrary?: () => void;
  /** Opens the Transitions browser (live previews, categories, favorites). */
  onOpenTransitionsLibrary?: () => void;
  onSelectVfxLayer: (id: string) => void;
  onUpdateVfxLayer: (id: string, patch: Partial<VfxLayer>) => void;
  onDeleteVfxLayer: (id: string) => void;
  onAddTextOverlay: () => void;
  onImportSubtitles?: (overlays: TextOverlay[], fileName: string) => void;
  /** Save all texts as an .srt subtitle file. */
  onExportSubtitles?: () => void;
  onUpdateTextOverlay: (id: string, patch: Partial<TextOverlay>) => void;
  onDeleteTextOverlay: (id: string) => void;
  onAddBuiltinAudio: (trackId: BuiltinTrackId, targetTrack: AudioTrackId) => void;
  onImportAudioFiles: (files: FileList | File[], targetTrack: AudioTrackId) => void;
  onUpdateAudioClip: (id: string, patch: Partial<AudioClip>) => void;
  onSplitAudioClip: (id: string) => void;
  onTrimAudioAtPlayhead: (id: string, edge: 'left' | 'right') => void;
  onDeleteAudioClip: (id: string) => void;
  onImportVideoToTimeline: () => void;
  isEyedropperActive?: boolean;
  onToggleEyedropper?: () => void;
  motionTracks: MotionTrackData[];
  activeTrackId: string | null;
  isTrackingPickMode: boolean;
  trackingProgress: number | null;
  isTrackingRunning: boolean;
  isTrackingPaused: boolean;
  stickerOverlays: StickerOverlay[];
  selectedStickerId: string | null;
  onSelectTrack: (trackId: string | null) => void;
  onCreateTrack: (clipId: string) => void;
  onUpdateTrack: (trackId: string, patch: Partial<MotionTrackData>) => void;
  onDeleteTrack: (trackId: string) => void;
  onToggleTrackingPickMode: () => void;
  onStartTracking: (trackId: string, fromPlayhead?: boolean) => void;
  onPauseTracking: () => void;
  onResumeTracking: () => void;
  onCancelTracking: () => void;
  onRestartTracking: (trackId: string) => void;
  onSetManualTrackPoint: (trackId: string, clipLocalTime: number, x: number, y: number) => void;
  onDeleteTrackPoint: (trackId: string, clipLocalTime: number) => void;
  onSelectSticker: (id: string | null) => void;
  onAddSticker: (presetId: StickerPresetId, attachTrackId?: string) => void;
  onUpdateSticker: (id: string, patch: Partial<StickerOverlay>) => void;
  onDeleteSticker: (id: string) => void;
  onUpdateTextAttachment: (textId: string, attachment: MotionTrackAttachment | undefined) => void;
  onUpdateVfxAttachment: (vfxId: string, attachment: MotionTrackAttachment | undefined) => void;
  onUpdateClipAttachment: (clipId: string, attachment: MotionTrackAttachment | undefined) => void;
}

const TOOL_TABS: Array<{ id: EditorToolTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'trim', label: 'Trim', icon: Scissors },
  { id: 'motion', label: 'Animate', icon: Diamond },
  { id: 'tracking', label: 'Track', icon: Crosshair },
  { id: 'speed', label: 'Speed', icon: Gauge },
  { id: 'filters', label: 'Color', icon: Palette },
  { id: 'transitions', label: 'Trans.', icon: Sliders },
  { id: 'anime', label: 'VFX', icon: Sparkles },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'audio', label: 'Audio', icon: Music },
];

const PHOTO_DURATION_PRESETS = [0.5, 1, 2, 3, 5, 10];

export const ToolInspector: React.FC<ToolInspectorProps> = ({
  activeTab,
  onChangeTab,
  clips,
  selectedClip,
  selectedVfx,
  vfxLayers,
  textOverlays,
  selectedText,
  selectedAudio,
  selectedClipStartTime,
  lockedTracks = [],
  onToggleTrackLock,
  onUnnestSequence,
  onUngroupItem,
  currentTime,
  totalDuration,
  onSeek,
  onPreviewFrom,
  onExportSubtitles,
  onUpdateClip,
  onUpsertKeyframe,
  onDeleteKeyframe,
  onClearKeyframes,
  onApplyKeyframePreset,
  onUpdatePhotoDuration,
  onReplaceClipFile,
  onDeleteClip,
  onDuplicateClip,
  onMoveClip,
  onSplitAtPlayhead,
  onFreezeFrameAtPlayhead,
  onTrimClipAtPlayhead,
  onApplyFilterToAll,
  onApplyColorGradeToAll,
  onApplyLookToClip,
  onApplyLookToAll,
  scopes = null,
  gradeCompareMode = 'off',
  onChangeGradeCompareMode,
  userPresets,
  onSaveUserPreset,
  onRenameUserPreset,
  onDeleteUserPreset,
  onApplyTransitionToAll,
  onSelectTransitionCut,
  onPreviewTransitionCut,
  onAddVfxLayer,
  onOpenEffectsLibrary,
  onOpenTransitionsLibrary,
  onSelectVfxLayer,
  onUpdateVfxLayer,
  onDeleteVfxLayer,
  onAddTextOverlay,
  onImportSubtitles,
  onUpdateTextOverlay,
  onDeleteTextOverlay,
  onAddBuiltinAudio,
  onImportAudioFiles,
  onUpdateAudioClip,
  onSplitAudioClip,
  onTrimAudioAtPlayhead,
  onDeleteAudioClip,
  onImportVideoToTimeline,
  isEyedropperActive = false,
  onToggleEyedropper,
  motionTracks,
  activeTrackId,
  isTrackingPickMode,
  trackingProgress,
  isTrackingRunning,
  isTrackingPaused,
  stickerOverlays,
  selectedStickerId,
  onSelectTrack,
  onCreateTrack,
  onUpdateTrack,
  onDeleteTrack,
  onToggleTrackingPickMode,
  onStartTracking,
  onPauseTracking,
  onResumeTracking,
  onCancelTracking,
  onRestartTracking,
  onSetManualTrackPoint,
  onDeleteTrackPoint,
  onSelectSticker,
  onAddSticker,
  onUpdateSticker,
  onDeleteSticker,
  onUpdateTextAttachment,
  onUpdateVfxAttachment,
  onUpdateClipAttachment,
}) => {
  const audioInputRef = useRef<HTMLInputElement>(null);
  const replaceClipInputRef = useRef<HTMLInputElement>(null);
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const [previewingTrackId, setPreviewingTrackId] = useState<BuiltinTrackId | null>(null);
  const [targetAudioTrack, setTargetAudioTrack] = useState<AudioTrackId>('A1');
  const [customPhotoInput, setCustomPhotoInput] = useState<string>('');
  const [vfxStudioTab, setVfxStudioTab] = useState<'fx' | CompositingStudioSection>('fx');

  const updateAnimeFx = (key: keyof AnimeEffectSettings, val: number) => {
    if (!selectedClip) return;
    onUpdateClip(selectedClip.id, {
      animeFx: {
        ...selectedClip.animeFx,
        [key]: val,
      },
    });
  };

  const handleTogglePreviewTrack = (trackId: BuiltinTrackId) => {
    if (previewingTrackId === trackId) {
      audioEngine.stopPreview();
      setPreviewingTrackId(null);
    } else {
      audioEngine.previewTrackSample(trackId);
      setPreviewingTrackId(trackId);
      window.setTimeout(() => {
        setPreviewingTrackId((cur) => (cur === trackId ? null : cur));
      }, 2000);
    }
  };

  const musicTracks = BUILTIN_AUDIO_TRACKS.filter((t) => t.kind === 'music');
  const sfxTracks = BUILTIN_AUDIO_TRACKS.filter((t) => t.kind === 'sfx');

  const currentTransitionMeta = selectedClip
    ? TRANSITION_PRESETS.find((t) => t.id === selectedClip.transitionIn)
    : undefined;

  return (
    <div className="flex flex-col h-full bg-[#0e0b18] relative">
      <input
        ref={audioInputRef}
        type="file"
        multiple
        accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg"
        className="sr-only"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onImportAudioFiles(Array.from(e.target.files), targetAudioTrack);
            e.target.value = '';
          }
        }}
      />

      <input
        ref={replaceClipInputRef}
        type="file"
        accept="video/*,image/*,.mp4,.mov,.mkv,.webm,.3gp,.m4v,.png,.jpg,.jpeg,.webp"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f && selectedClip) {
            onReplaceClipFile(selectedClip.id, f);
            e.target.value = '';
          }
        }}
      />

      <input
        ref={subtitleInputRef}
        type="file"
        accept=".srt,.vtt,text/vtt,text/plain,application/x-subrip"
        className="sr-only"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file || !onImportSubtitles) return;
          try {
            const raw = await file.text();
            const cues = parseSubtitles(raw);
            if (cues.length === 0) {
              onImportSubtitles([], file.name);
              return;
            }
            const targetTrack: TextTrackId = selectedText?.track === 'T2' ? 'T2' : 'T1';
            const overlays = subtitleCuesToTextOverlays(cues, { track: targetTrack });
            onImportSubtitles(overlays, file.name);
          } catch {
            onImportSubtitles([], file.name);
          }
        }}
      />

      {/* Tool Tab Strip */}
      <div
        role="tablist"
        aria-label="Editing tools"
        className="border-b border-white/[0.07] bg-[#0b0914] px-1.5 hidden lg:flex items-stretch gap-0.5 overflow-x-auto studio-scroll shrink-0"
      >
        {TOOL_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onChangeTab(tab.id)}
              className={`relative min-h-[44px] px-3 flex items-center gap-1.5 text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                active ? 'text-white' : 'text-[#8f86ad] hover:text-[#d8d0f2]'
              }`}
            >
              <Icon className={`w-4 h-4 ${active ? 'text-violet-300' : ''}`} />
              <span>{tab.label}</span>
              <span
                aria-hidden="true"
                className={`absolute left-2 right-2 bottom-0 h-[2px] rounded-full transition-colors ${
                  active ? 'bg-violet-400' : 'bg-transparent'
                }`}
              />
            </button>
          );
        })}
      </div>

      {/* Tool Body */}
      <div className="flex-1 overflow-y-auto studio-scroll p-3.5 sm:p-4 space-y-4 pb-8">
        {/* 1. TRIM, PHOTO DURATION, REPLACE, SPLIT & TRACK LAYERING */}
        {activeTab === 'trim' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-white">
                Trim, Photo Timing &amp; Layers
              </h3>
              <button
                type="button"
                onClick={onImportVideoToTimeline}
                className="min-h-[38px] px-3 rounded-lg bg-[#1b152d] hover:bg-[#251d3d] border border-violet-500/35 text-xs font-semibold text-violet-200 flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Photos/Video</span>
              </button>
            </div>

            {!selectedClip ? (
              <p className="text-xs text-[#8f86ad]">
                Select a video or photo clip on the timeline to adjust duration, trim, split, or reorder.
              </p>
            ) : (
              <>
                {/* Custom Photo Duration Controls */}
                {selectedClip.sourceType === 'image' && (
                  <div className="rounded-2xl bg-[#161126] border border-violet-500/40 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white">Photo Duration</span>
                      <span className="text-xs font-mono-tabular text-violet-300 font-semibold">
                        {getClipDuration(selectedClip).toFixed(1)}s
                      </span>
                    </div>

                    <div className="grid grid-cols-6 gap-1.5">
                      {PHOTO_DURATION_PRESETS.map((dur) => {
                        const active = Math.abs(getClipDuration(selectedClip) - dur) < 0.08;
                        return (
                          <button
                            key={dur}
                            type="button"
                            onClick={() => onUpdatePhotoDuration(selectedClip.id, dur)}
                            className={`min-h-[36px] rounded-lg text-[11px] font-mono-tabular font-semibold transition-colors ${
                              active
                                ? 'bg-violet-600 text-white shadow-[0_0_12px_rgba(139,92,246,0.45)]'
                                : 'bg-[#08070d] border border-white/10 text-[#c7bfe3] hover:text-white'
                            }`}
                          >
                            {dur}s
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min={0.2}
                        max={30}
                        step={0.1}
                        value={Math.min(30, getClipDuration(selectedClip))}
                        onChange={(e) =>
                          onUpdatePhotoDuration(selectedClip.id, Number(e.target.value))
                        }
                        className="flex-1 neon-range"
                      />
                      <div className="flex items-center gap-1 shrink-0">
                        <input
                          type="number"
                          min={0.2}
                          max={60}
                          step={0.1}
                          aria-label="Custom photo duration in seconds"
                          placeholder={getClipDuration(selectedClip).toFixed(1)}
                          value={customPhotoInput}
                          onChange={(e) => {
                            setCustomPhotoInput(e.target.value);
                            const parsed = parseFloat(e.target.value);
                            if (Number.isFinite(parsed) && parsed >= 0.2 && parsed <= 60) {
                              onUpdatePhotoDuration(selectedClip.id, parsed);
                            }
                          }}
                          onBlur={() => setCustomPhotoInput('')}
                          className="w-16 min-h-[34px] px-2 rounded-lg bg-[#08070d] border border-white/15 text-xs font-mono-tabular text-white text-center focus:border-violet-500 focus:outline-none"
                        />
                        <span className="text-[11px] text-[#8f86ad]">s</span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Locked Track / Nested Sequence / Group Banner */}
                {(lockedTracks.includes(selectedClip.track ?? 'V1') ||
                  selectedClip.sourceType === 'sequence' ||
                  selectedClip.groupId) && (
                  <div className="rounded-2xl bg-[#161126] border border-white/12 p-3 flex flex-wrap items-center justify-between gap-2">
                    {lockedTracks.includes(selectedClip.track ?? 'V1') && (
                      <div className="flex items-center justify-between gap-2 w-full">
                        <span className="text-xs font-semibold text-rose-300">
                          Track {selectedClip.track ?? 'V1'} is locked
                        </span>
                        {onToggleTrackLock && (
                          <button
                            type="button"
                            onClick={() => onToggleTrackLock(selectedClip.track ?? 'V1')}
                            className="min-h-[30px] px-2.5 rounded-lg bg-rose-500/20 border border-rose-400/40 text-[11px] font-semibold text-rose-100"
                          >
                            Unlock Track
                          </button>
                        )}
                      </div>
                    )}
                    {selectedClip.sourceType === 'sequence' && onUnnestSequence && (
                      <div className="flex items-center justify-between gap-2 w-full">
                        <span className="text-xs font-semibold text-cyan-200">
                          Nested Sequence Clip
                        </span>
                        <button
                          type="button"
                          onClick={() => onUnnestSequence(selectedClip.id)}
                          className="min-h-[30px] px-2.5 rounded-lg bg-cyan-500/20 border border-cyan-400/45 text-[11px] font-semibold text-cyan-100"
                        >
                          Break Apart Sequence
                        </button>
                      </div>
                    )}
                    {selectedClip.groupId && onUngroupItem && (
                      <div className="flex items-center justify-between gap-2 w-full">
                        <span className="text-xs font-semibold text-violet-200">
                          Linked in Clip Group
                        </span>
                        <button
                          type="button"
                          onClick={() => onUngroupItem(selectedClip.groupId!)}
                          className="min-h-[30px] px-2.5 rounded-lg bg-violet-500/20 border border-violet-400/45 text-[11px] font-semibold text-violet-100"
                        >
                          Ungroup
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Track Selector (V1, V2, V3, V4) */}
                <div className="rounded-2xl bg-[#141022] border border-white/8 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#b5add1] font-medium">Video Track</span>
                    <span className="text-[11px] text-[#8f86ad]">
                      {(selectedClip.track ?? 'V1') === 'V1' ? 'Main Sequence' : 'Overlay / PiP'}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['V1', 'V2', 'V3', 'V4'] as VideoTrackId[]).map((trk) => {
                      const active = (selectedClip.track ?? 'V1') === trk;
                      return (
                        <button
                          key={trk}
                          type="button"
                          onClick={() =>
                            onUpdateClip(selectedClip.id, {
                              track: trk,
                              startTime:
                                trk === 'V1'
                                  ? undefined
                                  : selectedClip.startTime ?? Number(currentTime.toFixed(1)),
                              scale: trk === 'V1' ? 100 : selectedClip.scale ?? 48,
                              opacity: trk === 'V1' ? 100 : selectedClip.opacity ?? 95,
                            })
                          }
                          className={`min-h-[38px] rounded-xl text-xs font-semibold transition-colors ${
                            active
                              ? 'bg-violet-600 text-white'
                              : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
                          }`}
                        >
                          {trk} {trk === 'V1' ? 'Main' : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Overlay Controls for V2/V3/V4 */}
                {(selectedClip.track ?? 'V1') !== 'V1' && (
                  <div className="rounded-2xl bg-[#161126] border border-violet-500/35 p-3.5 space-y-3">
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1] font-medium">Blend Mode</span>
                        <span className="font-mono-tabular text-violet-300 capitalize">
                          {normalizeClipBlendMode(selectedClip.blendMode)} (
                          {selectedClip.blendIntensity ?? 100}%)
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {CLIP_BLEND_MODES.map((bm) => (
                          <button
                            key={bm.id}
                            type="button"
                            onClick={() => onUpdateClip(selectedClip.id, { blendMode: bm.id })}
                            className={`min-h-[34px] rounded-lg text-[11px] font-semibold ${
                              normalizeClipBlendMode(selectedClip.blendMode) === bm.id
                                ? 'bg-violet-600 text-white'
                                : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
                            }`}
                          >
                            {bm.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Blend Intensity</span>
                        <span className="font-mono-tabular text-violet-300">
                          {selectedClip.blendIntensity ?? 100}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={selectedClip.blendIntensity ?? 100}
                        onChange={(e) =>
                          onUpdateClip(selectedClip.id, {
                            blendIntensity: Number(e.target.value),
                          })
                        }
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-[#b5add1]">Start</span>
                          <span className="font-mono-tabular text-violet-300">
                            {(selectedClip.startTime ?? 0).toFixed(1)}s
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={Math.max(2, totalDuration)}
                          step={0.1}
                          value={selectedClip.startTime ?? 0}
                          onChange={(e) =>
                            onUpdateClip(selectedClip.id, { startTime: Number(e.target.value) })
                          }
                          className="w-full neon-range"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-[#b5add1]">Size</span>
                          <span className="font-mono-tabular text-violet-300">
                            {selectedClip.scale ?? 48}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={25}
                          max={100}
                          value={selectedClip.scale ?? 48}
                          onChange={(e) =>
                            onUpdateClip(selectedClip.id, { scale: Number(e.target.value) })
                          }
                          className="w-full neon-range"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-[#b5add1]">Opacity</span>
                          <span className="font-mono-tabular text-violet-300">
                            {selectedClip.opacity ?? 95}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={10}
                          max={100}
                          value={selectedClip.opacity ?? 95}
                          onChange={(e) =>
                            onUpdateClip(selectedClip.id, { opacity: Number(e.target.value) })
                          }
                          className="w-full neon-range"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Quick Split & Trim at Playhead */}
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => onTrimClipAtPlayhead('left')}
                    className="min-h-[44px] px-2 rounded-xl bg-[#181329] hover:bg-[#211a38] border border-white/10 text-xs font-semibold text-white flex items-center justify-center gap-1"
                  >
                    <span>Trim Left</span>
                  </button>
                  <button
                    type="button"
                    onClick={onSplitAtPlayhead}
                    className="min-h-[44px] px-2 rounded-xl bg-violet-600/25 hover:bg-violet-600/40 border border-violet-500/50 text-xs font-semibold text-white flex items-center justify-center gap-1.5"
                  >
                    <Scissors className="w-4 h-4 text-violet-300" />
                    <span>Split</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onTrimClipAtPlayhead('right')}
                    className="min-h-[44px] px-2 rounded-xl bg-[#181329] hover:bg-[#211a38] border border-white/10 text-xs font-semibold text-white flex items-center justify-center gap-1"
                  >
                    <span>Trim Right</span>
                  </button>
                </div>

                {/* Edit tools: Mirror, Flip, Rotate, Crop, Freeze */}
                <ClipEditTools
                  clip={selectedClip}
                  onUpdateClip={onUpdateClip}
                  onFreezeFrame={onFreezeFrameAtPlayhead}
                />

                {/* Clip Ordering, Duplicate & Replace */}
                <div className="grid grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => onMoveClip(selectedClip.id, -1)}
                    className="min-h-[42px] px-2 rounded-xl bg-[#141022] hover:bg-[#1f1836] border border-white/10 text-xs font-semibold text-[#d8d0f2] flex items-center justify-center gap-1"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Left</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDuplicateClip(selectedClip.id)}
                    className="min-h-[42px] px-2 rounded-xl bg-[#141022] hover:bg-[#1f1836] border border-white/10 text-xs font-semibold text-[#d8d0f2] flex items-center justify-center gap-1"
                  >
                    <Copy className="w-3.5 h-3.5 text-violet-400" />
                    <span>Dup</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => replaceClipInputRef.current?.click()}
                    className="min-h-[42px] px-2 rounded-xl bg-[#141022] hover:bg-[#1f1836] border border-white/10 text-xs font-semibold text-[#d8d0f2] flex items-center justify-center gap-1"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-violet-400" />
                    <span>Replace</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onMoveClip(selectedClip.id, 1)}
                    className="min-h-[42px] px-2 rounded-xl bg-[#141022] hover:bg-[#1f1836] border border-white/10 text-xs font-semibold text-[#d8d0f2] flex items-center justify-center gap-1"
                  >
                    <span>Right</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Precision Sliders */}
                <div className="space-y-3 rounded-2xl bg-[#141022] border border-white/8 p-4">
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#b5add1]">Trim In</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedClip.trimStart.toFixed(1)}s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, selectedClip.trimEnd - 0.25)}
                      step={0.1}
                      value={selectedClip.trimStart}
                      onChange={(e) =>
                        onUpdateClip(selectedClip.id, { trimStart: Number(e.target.value) })
                      }
                      className="w-full neon-range"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#b5add1]">Trim Out</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedClip.trimEnd.toFixed(1)}s / {selectedClip.originalDuration.toFixed(1)}s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={Math.min(selectedClip.originalDuration, selectedClip.trimStart + 0.25)}
                      max={selectedClip.originalDuration}
                      step={0.1}
                      value={selectedClip.trimEnd}
                      onChange={(e) =>
                        onUpdateClip(selectedClip.id, { trimEnd: Number(e.target.value) })
                      }
                      className="w-full neon-range"
                    />
                  </div>

                  {selectedClip.sourceType === 'video' && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex justify-between text-xs">
                        <span className="text-[#b5add1]">Clip Audio Volume</span>
                        <span className="font-mono-tabular text-violet-300">
                          {selectedClip.volume}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={selectedClip.volume}
                        onChange={(e) =>
                          onUpdateClip(selectedClip.id, { volume: Number(e.target.value) })
                        }
                        className="w-full neon-range"
                      />
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onDeleteClip(selectedClip.id)}
                  className="w-full min-h-[44px] rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Delete Selected Clip</span>
                </button>
              </>
            )}
          </div>
        )}

        {/* 1B. KEYFRAME ANIMATION (POSITION, SCALE, ROTATION, OPACITY, EASING) */}
        {activeTab === 'motion' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-white">
                  Keyframe Animation
                </h3>
                <p className="text-[11px] text-[#8f86ad]">
                  Animate position, scale, rotation &amp; opacity smoothly over time
                </p>
              </div>
              {selectedClip && (selectedClip.keyframes?.length ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => onClearKeyframes(selectedClip.id)}
                  className="text-xs font-semibold text-rose-300 hover:text-rose-200 min-h-[32px] px-2.5 rounded-lg bg-rose-500/10 border border-rose-500/25 shrink-0"
                >
                  Clear All
                </button>
              )}
            </div>

            {!selectedClip ? (
              <p className="text-xs text-[#8f86ad]">
                Select a video or photo clip on the timeline to animate keyframes.
              </p>
            ) : (
              (() => {
                const clipDur = getClipDuration(selectedClip);
                const rawLocal = currentTime - selectedClipStartTime;
                const clipLocalTime = Number(
                  Math.max(0, Math.min(clipDur, rawLocal)).toFixed(2)
                );
                const sortedKeyframes = [...(selectedClip.keyframes ?? [])].sort(
                  (a, b) => a.time - b.time
                );
                const activeKf =
                  sortedKeyframes.find((kf) => Math.abs(kf.time - clipLocalTime) <= 0.08) ??
                  null;
                const evaluated = evaluateClipKeyframes(selectedClip, clipLocalTime);
                const currentValues = activeKf
                  ? {
                      positionX: activeKf.positionX,
                      positionY: activeKf.positionY,
                      scale: activeKf.scale,
                      rotation: activeKf.rotation,
                      opacity: activeKf.opacity,
                      easing: activeKf.easing ?? 'ease_out',
                    }
                  : {
                      positionX: Number(evaluated.positionX.toFixed(0)),
                      positionY: Number(evaluated.positionY.toFixed(0)),
                      scale: Number(evaluated.scale.toFixed(0)),
                      rotation: Number(evaluated.rotation.toFixed(0)),
                      opacity: Number(evaluated.opacity.toFixed(0)),
                      easing: 'ease_out' as KeyframeEasing,
                    };

                const commitKeyframeField = (
                  patch: Partial<Omit<ClipKeyframe, 'id' | 'time'>>
                ) => {
                  const nextKf: ClipKeyframe = {
                    ...(activeKf ?? {}),
                    id: activeKf?.id ?? `kf_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                    time: activeKf ? activeKf.time : clipLocalTime,
                    positionX: patch.positionX ?? currentValues.positionX,
                    positionY: patch.positionY ?? currentValues.positionY,
                    scale: patch.scale ?? currentValues.scale,
                    rotation: patch.rotation ?? currentValues.rotation,
                    opacity: patch.opacity ?? currentValues.opacity,
                    easing: patch.easing ?? currentValues.easing,
                  };
                  onUpsertKeyframe(selectedClip.id, nextKf);
                };

                const prevKf = [...sortedKeyframes]
                  .reverse()
                  .find((kf) => kf.time < clipLocalTime - 0.08);
                const nextKf = sortedKeyframes.find((kf) => kf.time > clipLocalTime + 0.08);

                return (
                  <>
                    {/* Playhead Keyframe Bar */}
                    <div className="rounded-2xl bg-[#161126] border border-violet-500/40 p-3.5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white truncate">
                            {selectedClip.name}
                          </div>
                          <div className="text-[11px] font-mono-tabular text-violet-300">
                            Clip Time {clipLocalTime.toFixed(2)}s / {clipDur.toFixed(2)}s
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={!prevKf}
                            aria-label="Previous keyframe"
                            onClick={() =>
                              prevKf && onSeek(selectedClipStartTime + prevKf.time)
                            }
                            className="min-h-[36px] min-w-[34px] rounded-lg bg-[#08070d] border border-white/10 flex items-center justify-center text-[#c7bfe3] hover:text-white disabled:opacity-35"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => commitKeyframeField({})}
                            className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${
                              activeKf
                                ? 'bg-amber-400/20 border border-amber-300/60 text-amber-200'
                                : 'bg-violet-600 hover:bg-violet-500 text-white shadow-[0_0_14px_rgba(139,92,246,0.45)]'
                            }`}
                          >
                            <Diamond className="w-3.5 h-3.5 fill-current" />
                            <span>{activeKf ? 'Keyframe Active' : '+ Add Keyframe'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={!nextKf}
                            aria-label="Next keyframe"
                            onClick={() =>
                              nextKf && onSeek(selectedClipStartTime + nextKf.time)
                            }
                            className="min-h-[36px] min-w-[34px] rounded-lg bg-[#08070d] border border-white/10 flex items-center justify-center text-[#c7bfe3] hover:text-white disabled:opacity-35"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Keyframe Pills List */}
                      {sortedKeyframes.length > 0 ? (
                        <div className="flex items-center gap-1.5 overflow-x-auto studio-scroll pb-0.5">
                          {sortedKeyframes.map((kf, idx) => {
                            const isCurrent = activeKf?.id === kf.id;
                            return (
                              <div
                                key={kf.id}
                                className={`inline-flex items-center rounded-lg border text-[11px] font-mono-tabular shrink-0 ${
                                  isCurrent
                                    ? 'bg-violet-600/30 border-amber-300/70 text-white'
                                    : 'bg-[#08070d] border-white/10 text-[#c7bfe3]'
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
                                  aria-label={`Delete keyframe at ${kf.time.toFixed(2)}s`}
                                  onClick={() => onDeleteKeyframe(selectedClip.id, kf.id)}
                                  className="pr-1.5 pl-0.5 py-1 text-rose-300/80 hover:text-rose-200"
                                >
                                  ×
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-[11px] text-[#9d94ba]">
                          Scrub to any time, adjust sliders or tap &ldquo;+ Add Keyframe&rdquo; to create smooth motion paths.
                        </p>
                      )}
                    </div>

                    {/* 1-Tap Motion Animation Presets */}
                    <div className="space-y-2">
                      <span className="block text-xs font-semibold text-[#b5add1]">
                        Quick Animation Presets
                      </span>
                      <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'zoom_in', label: 'Zoom In' },
                            { id: 'zoom_out', label: 'Zoom Out' },
                            { id: 'pan_lr', label: 'Pan L→R' },
                            { id: 'spin_pop', label: 'Spin Pop' },
                            { id: 'fade_in', label: 'Fade In' },
                          ] as const
                        ).map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => onApplyKeyframePreset(selectedClip.id, preset.id)}
                            className="min-h-[36px] px-2 rounded-xl bg-[#161126] hover:bg-[#231b3d] border border-violet-500/30 text-[11px] font-semibold text-violet-100 transition-colors"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Keyframe Transform Sliders */}
                    <div className="rounded-2xl bg-[#141022] border border-white/8 p-3.5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-white">
                          Transform Properties
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            commitKeyframeField({
                              positionX: 0,
                              positionY: 0,
                              scale: 100,
                              rotation: 0,
                              opacity: 100,
                            })
                          }
                          className="text-[11px] font-semibold text-[#9d94ba] hover:text-white flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Reset Pose</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-[#d8d0f2]">Position X</span>
                            <span className="font-mono-tabular text-violet-300">
                              {currentValues.positionX > 0
                                ? `+${currentValues.positionX}%`
                                : `${currentValues.positionX}%`}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-100}
                            max={100}
                            value={currentValues.positionX}
                            onChange={(e) =>
                              commitKeyframeField({ positionX: Number(e.target.value) })
                            }
                            className="w-full neon-range"
                          />
                        </div>

                        <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-[#d8d0f2]">Position Y</span>
                            <span className="font-mono-tabular text-violet-300">
                              {currentValues.positionY > 0
                                ? `+${currentValues.positionY}%`
                                : `${currentValues.positionY}%`}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-100}
                            max={100}
                            value={currentValues.positionY}
                            onChange={(e) =>
                              commitKeyframeField({ positionY: Number(e.target.value) })
                            }
                            className="w-full neon-range"
                          />
                        </div>

                        <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-[#d8d0f2]">Scale</span>
                            <span className="font-mono-tabular text-violet-300">
                              {currentValues.scale}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={20}
                            max={250}
                            value={currentValues.scale}
                            onChange={(e) =>
                              commitKeyframeField({ scale: Number(e.target.value) })
                            }
                            className="w-full neon-range"
                          />
                        </div>

                        <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-[#d8d0f2]">Rotation</span>
                            <span className="font-mono-tabular text-violet-300">
                              {currentValues.rotation}°
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-180}
                            max={180}
                            value={currentValues.rotation}
                            onChange={(e) =>
                              commitKeyframeField({ rotation: Number(e.target.value) })
                            }
                            className="w-full neon-range"
                          />
                        </div>

                        <div className="rounded-xl bg-[#0e0b18] border border-white/6 p-2.5 space-y-1 sm:col-span-2">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-[#d8d0f2]">Opacity</span>
                            <span className="font-mono-tabular text-violet-300">
                              {currentValues.opacity}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={currentValues.opacity}
                            onChange={(e) =>
                              commitKeyframeField({ opacity: Number(e.target.value) })
                            }
                            className="w-full neon-range"
                          />
                        </div>
                      </div>

                      {/* Easing Curve Selector */}
                      <div className="space-y-1.5 pt-1">
                        <span className="block text-[11px] text-[#b5add1]">
                          Easing Curve
                        </span>
                        <div className="grid grid-cols-4 gap-1.5">
                          {(
                            [
                              { id: 'linear', label: 'Linear' },
                              { id: 'ease_in', label: 'Ease In' },
                              { id: 'ease_out', label: 'Ease Out' },
                              { id: 'ease_in_out', label: 'Smooth' },
                            ] as Array<{ id: KeyframeEasing; label: string }>
                          ).map((ease) => (
                            <button
                              key={ease.id}
                              type="button"
                              onClick={() => commitKeyframeField({ easing: ease.id })}
                              className={`min-h-[34px] rounded-lg text-[11px] font-semibold transition-colors ${
                                currentValues.easing === ease.id
                                  ? 'bg-violet-600 text-white'
                                  : 'bg-[#08070d] border border-white/10 text-[#b5add1] hover:text-white'
                              }`}
                            >
                              {ease.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </>
                );
              })()
            )}
          </div>
        )}

        {/* 2. SPEED CONTROL */}
        {activeTab === 'speed' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-white">
                Playback Speed Control
              </h3>
              {selectedClip && (
                <span className="text-xs font-mono-tabular text-violet-300">
                  Clip: {getClipDuration(selectedClip).toFixed(1)}s
                </span>
              )}
            </div>
            {!selectedClip ? (
              <p className="text-xs text-[#8f86ad]">Select a clip on the timeline to change its speed.</p>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-4 gap-2">
                  {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      onClick={() => onUpdateClip(selectedClip.id, { speed: spd })}
                      className={`min-h-[44px] rounded-xl text-xs font-mono-tabular font-semibold transition-all ${
                        selectedClip.speed === spd
                          ? 'bg-violet-600 text-white shadow-[0_0_14px_rgba(139,92,246,0.45)]'
                          : 'bg-[#141022] border border-white/10 text-[#c7bfe3] hover:text-white'
                      }`}
                    >
                      {spd}x
                    </button>
                  ))}
                </div>

                <div className="rounded-2xl bg-[#141022] border border-white/8 p-4 space-y-2">
                  <div className="flex justify-between text-xs">
                    <span className="text-[#b5add1]">
                      {selectedClip.speed < 1
                        ? 'Slow Motion'
                        : selectedClip.speed > 1
                          ? 'Fast Motion'
                          : 'Normal Speed'}
                    </span>
                    <span className="font-mono-tabular text-violet-300">
                      {selectedClip.speed.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={4}
                    step={0.05}
                    value={selectedClip.speed}
                    onChange={(e) =>
                      onUpdateClip(selectedClip.id, { speed: Number(e.target.value) })
                    }
                    className="w-full neon-range"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* 3. PROFESSIONAL COLOR GRADING STUDIO */}
        {activeTab === 'filters' && (
          <div className="space-y-3">
            {selectedClip && lockedTracks.includes(selectedClip.track ?? 'V1') && (
              <div className="rounded-2xl bg-[#161126] border border-rose-500/40 p-3 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-rose-300">
                  Track {selectedClip.track ?? 'V1'} is locked — unlock to edit color grading
                </span>
                {onToggleTrackLock && (
                  <button
                    type="button"
                    onClick={() => onToggleTrackLock(selectedClip.track ?? 'V1')}
                    className="min-h-[30px] px-2.5 rounded-lg bg-rose-500/20 border border-rose-400/40 text-[11px] font-semibold text-rose-100 shrink-0"
                  >
                    Unlock Track
                  </button>
                )}
              </div>
            )}
            <ColorGradingStudio
              selectedClip={selectedClip}
              scopes={scopes}
              gradeCompareMode={gradeCompareMode}
              onChangeGradeCompareMode={(mode) => onChangeGradeCompareMode?.(mode)}
              userPresets={userPresets}
              onUpdateClip={onUpdateClip}
              onApplyFilterToAll={onApplyFilterToAll}
              onApplyColorGradeToAll={onApplyColorGradeToAll}
              onApplyLookToClip={onApplyLookToClip}
              onApplyLookToAll={onApplyLookToAll}
              onSaveUserPreset={onSaveUserPreset}
              onRenameUserPreset={onRenameUserPreset}
              onDeleteUserPreset={onDeleteUserPreset}
            />
          </div>
        )}

        {/* 4. ADVANCED TRANSITIONS STUDIO */}
        {activeTab === 'transitions' && (() => {
          const v1Clips = clips.filter((c) => (c.track ?? 'V1') === 'V1');
          const selectedV1Index = selectedClip
            ? v1Clips.findIndex((c) => c.id === selectedClip.id)
            : -1;
          const isFirstV1Clip = selectedV1Index === 0;
          const isSelectedOverlayClip = Boolean(
            selectedClip && (selectedClip.track ?? 'V1') !== 'V1'
          );
          const canEditSelectedTransition = isClipEligibleForTransition(clips, selectedClip);
          const cutClips = v1Clips.slice(1);
          const studioFeatured = TRANSITION_PRESETS.filter((t) => t.isStudioFeatured);
          const classicTransitions = TRANSITION_PRESETS.filter((t) => !t.isStudioFeatured);
          const activeIntensity = clampTransitionIntensity(selectedClip?.transitionIntensity);
          const activeDuration = clampTransitionDuration(selectedClip?.transitionDuration);
          const effectiveWindow = selectedClip
            ? getEffectiveTransitionWindow(getClipDuration(selectedClip), activeDuration)
            : activeDuration;

          const selectTransitionPreset = (tr: (typeof TRANSITION_PRESETS)[number]) => {
            if (!selectedClip || !canEditSelectedTransition) return;
            const patch: Partial<VideoClip> = {
              transitionIn: tr.id as TransitionType,
            };
            if (tr.id !== 'none') {
              if (selectedClip.transitionIn === 'none' && tr.defaultDuration) {
                patch.transitionDuration = tr.defaultDuration;
              }
              if (selectedClip.transitionIntensity === undefined && tr.defaultIntensity !== undefined) {
                patch.transitionIntensity = tr.defaultIntensity;
              }
            }
            onUpdateClip(selectedClip.id, patch);
          };

          return (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-white">
                    Transitions Studio
                  </h3>
                  <p className="text-[11px] text-[#8f86ad]">
                    Smooth Zoom, Glitch, Flash, Blur &amp; all 9 classic cuts
                  </p>
                </div>
                {selectedClip && canEditSelectedTransition && (
                  <button
                    type="button"
                    onClick={() =>
                      onApplyTransitionToAll(
                        selectedClip.transitionIn,
                        activeDuration,
                        selectedClip.transitionDirection,
                        activeIntensity
                      )
                    }
                    className="text-xs font-semibold text-violet-300 hover:text-violet-200 min-h-[34px] px-2 shrink-0"
                  >
                    Apply to All Cuts
                  </button>
                )}
              </div>

              {onOpenTransitionsLibrary && (
                <button
                  type="button"
                  onClick={onOpenTransitionsLibrary}
                  className="w-full min-h-[52px] px-4 rounded-2xl bg-gradient-to-r from-violet-600 to-fuchsia-600 text-white text-left flex items-center justify-between gap-3 shadow-[0_8px_24px_rgba(124,58,237,0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <span>
                    <span className="block text-sm font-bold">Browse all transitions</span>
                    <span className="block text-[11px] text-white/80">Live previews, categories and favorites</span>
                  </span>
                  <Sparkles className="w-5 h-5 shrink-0" />
                </button>
              )}

              {/* Timeline Cut Switcher Pills */}
              {cutClips.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#b5add1]">
                      Timeline Cut Markers ({cutClips.length})
                    </span>
                    {selectedClip && canEditSelectedTransition && onPreviewTransitionCut && (
                      <button
                        type="button"
                        onClick={() => onPreviewTransitionCut(selectedClip.id)}
                        className="min-h-[28px] px-2.5 rounded-lg bg-violet-600/25 hover:bg-violet-600/40 border border-violet-500/40 text-[11px] font-semibold text-violet-100 inline-flex items-center gap-1"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        <span>Preview Cut</span>
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 overflow-x-auto studio-scroll pb-0.5">
                    {cutClips.map((c, idx) => {
                      const prevClip = v1Clips[idx];
                      const isSel = selectedClip?.id === c.id;
                      const trLabel =
                        TRANSITION_PRESETS.find((p) => p.id === c.transitionIn)?.label ?? 'Cut';
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onSelectTransitionCut?.(c.id)}
                          className={`min-h-[36px] px-2.5 py-1 rounded-xl border text-left shrink-0 transition-colors ${
                            isSel
                              ? 'bg-violet-600/30 border-violet-400 text-white'
                              : c.transitionIn !== 'none'
                                ? 'bg-[#171128] border-violet-500/35 text-violet-200 hover:border-violet-400'
                                : 'bg-[#141022] border-white/10 text-[#9d94ba] hover:text-white'
                          }`}
                        >
                          <div className="text-[10px] font-semibold truncate max-w-[130px]">
                            Cut {idx + 1}→{idx + 2}: {prevClip?.name} / {c.name}
                          </div>
                          <div className="text-[9px] font-mono-tabular text-violet-300">
                            {trLabel}
                            {c.transitionIn !== 'none'
                              ? ` · ${clampTransitionDuration(c.transitionDuration).toFixed(2)}s`
                              : ''}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {!selectedClip ? (
                <p className="text-xs text-[#8f86ad]">Select a clip on Track V1 or tap a timeline cut marker to edit its transition.</p>
              ) : isSelectedOverlayClip ? (
                <div className="rounded-2xl bg-[#141022] border border-white/8 p-4 space-y-2.5">
                  <p className="text-xs text-[#b5add1]">
                    Transitions apply only to adjacent cuts on Track V1, not overlay tracks ({selectedClip.track}). Select a V1 cut clip or choose a cut marker above.
                  </p>
                  {cutClips[0] && (
                    <button
                      type="button"
                      onClick={() => onSelectTransitionCut?.(cutClips[0].id)}
                      className="min-h-[36px] px-3 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold"
                    >
                      Edit Cut 1 → 2 ({cutClips[0].name})
                    </button>
                  )}
                </div>
              ) : isFirstV1Clip ? (
                <div className="rounded-2xl bg-[#141022] border border-white/8 p-4 space-y-2.5">
                  <p className="text-xs text-[#b5add1]">
                    Entry transitions blend between two adjacent clips on Track V1. Clip 1 starts at 0.0s, so choose a cut marker (Cut 1→2+) to edit transitions.
                  </p>
                  {cutClips[0] && (
                    <button
                      type="button"
                      onClick={() => onSelectTransitionCut?.(cutClips[0].id)}
                      className="min-h-[36px] px-3 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold"
                    >
                      Edit Cut 1 → 2 ({cutClips[0].name})
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {/* Studio Featured Transitions */}
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-semibold uppercase tracking-wider text-violet-300">
                      Transitions Studio Pack
                    </span>
                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 gap-2">
                      {studioFeatured.map((tr) => {
                        const active = selectedClip.transitionIn === tr.id;
                        return (
                          <button
                            key={tr.id}
                            type="button"
                            onClick={() => selectTransitionPreset(tr)}
                            className={`min-h-[56px] p-2.5 rounded-xl border text-left transition-all ${
                              active
                                ? 'bg-violet-600/25 border-violet-400 text-white shadow-[0_0_14px_rgba(139,92,246,0.3)]'
                                : 'bg-[#161126] border-violet-500/25 text-[#d8d0f2] hover:border-violet-400/60'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-xs font-semibold">{tr.label}</span>
                              {active && (
                                <span className="px-1.5 py-0.5 rounded bg-violet-500 text-[9px] font-bold text-white">
                                  ON
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-[#9d94ba] mt-0.5 truncate">
                              {tr.hint}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Classic Transitions (All Preserved) */}
                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-[#8f86ad]">
                      Classic &amp; Directional Cuts
                    </span>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-2 gap-1.5">
                      {classicTransitions.map((tr) => {
                        const active = selectedClip.transitionIn === tr.id;
                        return (
                          <button
                            key={tr.id}
                            type="button"
                            onClick={() => selectTransitionPreset(tr)}
                            className={`min-h-[48px] p-2 rounded-xl border text-left transition-all ${
                              active
                                ? 'bg-violet-600/20 border-violet-400 text-white'
                                : 'bg-[#141022] border-white/8 text-[#c7bfe3] hover:border-white/25'
                            }`}
                          >
                            <div className="text-xs font-semibold">{tr.label}</div>
                            <div className="text-[10px] text-[#8f86ad] mt-0.5 truncate">
                              {tr.hint}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Duration, Intensity & Direction Controls */}
                  {selectedClip.transitionIn !== 'none' && (
                    <div className="rounded-2xl bg-[#141022] border border-violet-500/35 p-4 space-y-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-white">
                          {currentTransitionMeta?.label ?? 'Transition'} Controls
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateClip(selectedClip.id, { transitionIn: 'none' })
                          }
                          className="min-h-[28px] px-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-[10px] font-semibold text-rose-200"
                        >
                          Remove Cut FX
                        </button>
                      </div>

                      {/* Duration */}
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-xs">
                          <span className="text-[#b5add1]">
                            Transition Duration
                            {effectiveWindow < activeDuration && (
                              <span className="text-[10px] text-amber-300 ml-1">
                                (capped {effectiveWindow.toFixed(2)}s on short clip)
                              </span>
                            )}
                          </span>
                          <span className="font-mono-tabular text-violet-300">
                            {activeDuration.toFixed(2)}s
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="Transition duration"
                          min={0.15}
                          max={2.0}
                          step={0.05}
                          value={activeDuration}
                          onChange={(e) =>
                            onUpdateClip(selectedClip.id, {
                              transitionDuration: Number(e.target.value),
                            })
                          }
                          className="w-full neon-range"
                        />
                        <div className="grid grid-cols-4 gap-1">
                          {[0.25, 0.4, 0.65, 1.0].map((sec) => (
                            <button
                              key={sec}
                              type="button"
                              onClick={() =>
                                onUpdateClip(selectedClip.id, { transitionDuration: sec })
                              }
                              className={`min-h-[28px] rounded-lg text-[10px] font-mono-tabular font-semibold ${
                                Math.abs(activeDuration - sec) < 0.03
                                  ? 'bg-violet-600 text-white'
                                  : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
                              }`}
                            >
                              {sec.toFixed(2)}s
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Intensity */}
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-xs">
                          <span className="text-[#b5add1]">Transition Intensity</span>
                          <span className="font-mono-tabular text-violet-300">
                            {activeIntensity}%
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="Transition intensity"
                          min={0}
                          max={100}
                          step={5}
                          value={activeIntensity}
                          onChange={(e) =>
                            onUpdateClip(selectedClip.id, {
                              transitionIntensity: Number(e.target.value),
                            })
                          }
                          className="w-full neon-range"
                        />
                        <div className="grid grid-cols-4 gap-1">
                          {[35, 65, 85, 100].map((pct) => (
                            <button
                              key={pct}
                              type="button"
                              onClick={() =>
                                onUpdateClip(selectedClip.id, { transitionIntensity: pct })
                              }
                              className={`min-h-[28px] rounded-lg text-[10px] font-mono-tabular font-semibold ${
                                activeIntensity === pct
                                  ? 'bg-violet-600 text-white'
                                  : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
                              }`}
                            >
                              {pct}%
                            </button>
                          ))}
                        </div>
                      </div>

                      {currentTransitionMeta?.supportsDirection && (
                        <div className="space-y-1.5 pt-1">
                          <span className="block text-xs text-[#b5add1]">
                            {selectedClip.transitionIn === 'smooth_zoom'
                              ? 'Zoom Style & Pan Drift (Left/Down: Zoom In · Right/Up: Pull Out)'
                              : 'Direction'}
                          </span>
                          <div className="grid grid-cols-4 gap-1.5">
                            {(['left', 'right', 'up', 'down'] as TransitionDirection[]).map(
                              (dir) => (
                                <button
                                  key={dir}
                                  type="button"
                                  onClick={() =>
                                    onUpdateClip(selectedClip.id, { transitionDirection: dir })
                                  }
                                  className={`min-h-[36px] rounded-lg text-xs font-semibold capitalize ${
                                    (selectedClip.transitionDirection ?? 'left') === dir
                                      ? 'bg-violet-600 text-white'
                                      : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
                                  }`}
                                >
                                  {dir}
                                </button>
                              )
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })()}

        {/* 5. VFX & COMPOSITING STUDIO (FX + CHROMA KEY + MASKING + BLEND) */}
        {activeTab === 'anime' && (
          <div className="space-y-4">
            {/* VFX Studio Mode Switcher */}
            <div className="grid grid-cols-4 gap-1 p-1 rounded-2xl bg-[#141022] border border-white/10">
              {(
                [
                  { id: 'fx', label: 'FX / Anime' },
                  { id: 'chroma', label: 'Chroma Key' },
                  { id: 'mask', label: 'Masking' },
                  { id: 'blend', label: 'Blend' },
                ] as const
              ).map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => setVfxStudioTab(sub.id)}
                  className={`min-h-[36px] px-1.5 rounded-xl text-[11px] font-semibold transition-all whitespace-nowrap ${
                    vfxStudioTab === sub.id
                      ? 'bg-violet-600 text-white shadow-[0_0_12px_rgba(139,92,246,0.45)]'
                      : 'text-[#9d94ba] hover:text-white'
                  }`}
                >
                  {sub.label}
                </button>
              ))}
            </div>

            {vfxStudioTab !== 'fx' ? (
              <div className="space-y-3">
                {selectedClip && lockedTracks.includes(selectedClip.track ?? 'V1') && (
                  <div className="rounded-2xl bg-[#161126] border border-rose-500/40 p-3 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-rose-300">
                      Track {selectedClip.track ?? 'V1'} is locked — unlock to edit compositing
                    </span>
                    {onToggleTrackLock && (
                      <button
                        type="button"
                        onClick={() => onToggleTrackLock(selectedClip.track ?? 'V1')}
                        className="min-h-[30px] px-2.5 rounded-lg bg-rose-500/20 border border-rose-400/40 text-[11px] font-semibold text-rose-100 shrink-0"
                      >
                        Unlock Track
                      </button>
                    )}
                  </div>
                )}
                <VfxCompositingStudio
                  section={vfxStudioTab}
                  selectedClip={selectedClip}
                  selectedClipStartTime={selectedClipStartTime}
                  currentTime={currentTime}
                  isEyedropperActive={isEyedropperActive}
                  onToggleEyedropper={onToggleEyedropper}
                  onSeek={onSeek}
                  onUpdateClip={onUpdateClip}
                  onUpsertKeyframe={onUpsertKeyframe}
                  onDeleteKeyframe={onDeleteKeyframe}
                />
              </div>
            ) : (
              <>
            {onOpenEffectsLibrary && (
              <button
                type="button"
                onClick={onOpenEffectsLibrary}
                className="w-full min-h-[52px] px-4 rounded-2xl bg-gradient-to-r from-violet-600 to-fuchsia-600 text-white text-left flex items-center justify-between gap-3 shadow-[0_8px_24px_rgba(124,58,237,0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <span>
                  <span className="block text-sm font-bold">Browse all effects</span>
                  <span className="block text-[11px] text-white/80">Search, categories and favorites</span>
                </span>
                <Sparkles className="w-5 h-5 shrink-0" />
              </button>
            )}

            {/* Stackable VFX Layers Section */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-sm font-semibold text-white">
                  Stackable VFX Layers (FX Track)
                </h3>
                <span className="text-[11px] font-mono-tabular text-violet-300">
                  {vfxLayers.length} stacked
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-2 gap-1.5">
                {VFX_CATALOG.map((item) => (
                  <button
                    key={item.type}
                    type="button"
                    onClick={() => onAddVfxLayer(item.type)}
                    className="min-h-[42px] px-2.5 py-1.5 rounded-xl bg-[#161126] hover:bg-[#22193b] border border-violet-500/30 text-left flex items-center justify-between gap-1.5 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">
                        + {item.label}
                      </div>
                      <div className="text-[10px] text-[#8f86ad] truncate">{item.hint}</div>
                    </div>
                  </button>
                ))}
              </div>

              {/* Stacked FX List */}
              {vfxLayers.length > 0 && (
                <div className="space-y-1.5">
                  {vfxLayers.map((fx) => {
                    const active = selectedVfx?.id === fx.id;
                    return (
                      <div
                        key={fx.id}
                        className={`rounded-xl px-2.5 py-2 border flex items-center justify-between gap-2 ${
                          active
                            ? 'bg-violet-600/20 border-violet-400'
                            : 'bg-[#141022] border-white/8'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectVfxLayer(fx.id)}
                          className="flex-1 min-w-0 text-left"
                        >
                          <div className="text-xs font-semibold text-white truncate">
                            [{fx.track ?? 'FX1'}] {fx.name}
                          </div>
                          <div className="text-[10px] font-mono-tabular text-[#9d94ba]">
                            {fx.startTime.toFixed(1)}s → {(fx.startTime + fx.duration).toFixed(1)}s · {fx.intensity}%
                          </div>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            aria-label={fx.enabled ? `Disable ${fx.name}` : `Enable ${fx.name}`}
                            onClick={() => onUpdateVfxLayer(fx.id, { enabled: !fx.enabled })}
                            className="min-h-[34px] min-w-[34px] rounded-lg bg-[#08070d] border border-white/10 flex items-center justify-center text-[#c7bfe3]"
                          >
                            {fx.enabled ? (
                              <Eye className="w-3.5 h-3.5 text-violet-300" />
                            ) : (
                              <EyeOff className="w-3.5 h-3.5 text-[#6f668c]" />
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${fx.name}`}
                            onClick={() => onDeleteVfxLayer(fx.id)}
                            className="min-h-[34px] min-w-[34px] rounded-lg bg-rose-500/10 text-rose-300 flex items-center justify-center"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Selected VFX Layer Inspector */}
              {selectedVfx && (
                <div className="rounded-2xl bg-[#161126] border border-violet-500/45 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">
                      Editing: {selectedVfx.name}
                    </span>
                    <div className="flex items-center gap-1">
                      {(['FX1', 'FX2'] as VfxTrackId[]).map((trk) => (
                        <button
                          key={trk}
                          type="button"
                          onClick={() => onUpdateVfxLayer(selectedVfx.id, { track: trk })}
                          className={`min-h-[28px] px-2 rounded-md text-[10px] font-semibold ${
                            (selectedVfx.track ?? 'FX1') === trk
                              ? 'bg-violet-600 text-white'
                              : 'bg-[#08070d] text-[#9d94ba] border border-white/10'
                          }`}
                        >
                          {trk}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="text-[11px] font-mono-tabular text-violet-300">
                    {selectedVfx.startTime.toFixed(1)}s – {(selectedVfx.startTime + selectedVfx.duration).toFixed(1)}s
                  </div>

                  <VfxKeyframePanel
                    layer={selectedVfx}
                    currentTime={currentTime}
                    onSeek={onSeek}
                    onUpdateLayer={(patch) => onUpdateVfxLayer(selectedVfx.id, patch)}
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Intensity</span>
                        <span className="font-mono-tabular text-violet-300">
                          {Math.round(vfxValuesAt(selectedVfx, currentTime - selectedVfx.startTime).intensity)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(vfxValuesAt(selectedVfx, currentTime - selectedVfx.startTime).intensity)}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (!hasVfxKeyframes(selectedVfx)) {
                            onUpdateVfxLayer(selectedVfx.id, { intensity: v });
                            return;
                          }
                          // Keyframed: the change becomes a keyframe at the playhead.
                          const local = currentTime - selectedVfx.startTime;
                          const now = vfxValuesAt(selectedVfx, local);
                          onUpdateVfxLayer(selectedVfx.id, {
                            keyframes: upsertVfxKeyframe(selectedVfx, local, { intensity: v, opacity: now.opacity }),
                          });
                        }}
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Opacity</span>
                        <span className="font-mono-tabular text-violet-300">
                          {Math.round(vfxValuesAt(selectedVfx, currentTime - selectedVfx.startTime).opacity)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={Math.round(vfxValuesAt(selectedVfx, currentTime - selectedVfx.startTime).opacity)}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (!hasVfxKeyframes(selectedVfx)) {
                            onUpdateVfxLayer(selectedVfx.id, { opacity: v });
                            return;
                          }
                          const local = currentTime - selectedVfx.startTime;
                          const now = vfxValuesAt(selectedVfx, local);
                          onUpdateVfxLayer(selectedVfx.id, {
                            keyframes: upsertVfxKeyframe(selectedVfx, local, { intensity: now.intensity, opacity: v }),
                          });
                        }}
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Size</span>
                        <span className="font-mono-tabular text-violet-300">
                          {selectedVfx.size}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={200}
                        value={selectedVfx.size}
                        onChange={(e) =>
                          onUpdateVfxLayer(selectedVfx.id, { size: Number(e.target.value) })
                        }
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Speed</span>
                        <span className="font-mono-tabular text-violet-300">
                          {selectedVfx.speed.toFixed(2)}x
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.25}
                        max={4}
                        step={0.05}
                        value={selectedVfx.speed}
                        onChange={(e) =>
                          onUpdateVfxLayer(selectedVfx.id, { speed: Number(e.target.value) })
                        }
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Position X</span>
                        <span className="font-mono-tabular text-violet-300">
                          {selectedVfx.positionX}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={selectedVfx.positionX}
                        onChange={(e) =>
                          onUpdateVfxLayer(selectedVfx.id, { positionX: Number(e.target.value) })
                        }
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Position Y</span>
                        <span className="font-mono-tabular text-violet-300">
                          {selectedVfx.positionY}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={selectedVfx.positionY}
                        onChange={(e) =>
                          onUpdateVfxLayer(selectedVfx.id, { positionY: Number(e.target.value) })
                        }
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Start Time</span>
                        <span className="font-mono-tabular text-violet-300">
                          {selectedVfx.startTime.toFixed(1)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(2, totalDuration)}
                        step={0.1}
                        value={selectedVfx.startTime}
                        onChange={(e) =>
                          onUpdateVfxLayer(selectedVfx.id, { startTime: Number(e.target.value) })
                        }
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Duration</span>
                        <span className="font-mono-tabular text-violet-300">
                          {selectedVfx.duration.toFixed(1)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.3}
                        max={Math.max(4, totalDuration + 5)}
                        step={0.1}
                        value={selectedVfx.duration}
                        onChange={(e) =>
                          onUpdateVfxLayer(selectedVfx.id, { duration: Number(e.target.value) })
                        }
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1 sm:col-span-2">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">End Time</span>
                        <span className="font-mono-tabular text-violet-300">
                          {(selectedVfx.startTime + selectedVfx.duration).toFixed(1)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={Number((selectedVfx.startTime + 0.3).toFixed(1))}
                        max={Math.max(4, totalDuration + 5)}
                        step={0.1}
                        value={Number((selectedVfx.startTime + selectedVfx.duration).toFixed(1))}
                        onChange={(e) => {
                          const nextEnd = Number(e.target.value);
                          onUpdateVfxLayer(selectedVfx.id, {
                            duration: Math.max(0.3, Number((nextEnd - selectedVfx.startTime).toFixed(1))),
                          });
                        }}
                        className="w-full neon-range"
                      />
                    </div>

                    {motionTracks.length > 0 && (
                      <div className="sm:col-span-2 rounded-xl bg-[#0e0b18] border border-white/8 p-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-[#d8d0f2]">
                            Motion Track Follow
                          </span>
                          <select
                            aria-label="VFX motion track"
                            value={selectedVfx.motionTrackAttachment?.trackId ?? ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              onUpdateVfxAttachment(
                                selectedVfx.id,
                                val
                                  ? {
                                      trackId: val,
                                      offsetX: selectedVfx.motionTrackAttachment?.offsetX ?? 0,
                                      offsetY: selectedVfx.motionTrackAttachment?.offsetY ?? 0,
                                      smoothing: selectedVfx.motionTrackAttachment?.smoothing ?? 25,
                                    }
                                  : undefined
                              );
                            }}
                            className="min-h-[30px] px-2 rounded-lg bg-[#08070d] border border-white/15 text-[11px] text-white focus:outline-none"
                          >
                            <option value="">None (Static)</option>
                            {motionTracks.map((trk) => (
                              <option key={trk.id} value={trk.id}>
                                {trk.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        {selectedVfx.motionTrackAttachment && (
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-0.5">
                              <div className="flex justify-between text-[10px]">
                                <span className="text-[#b5add1]">Offset X</span>
                                <span className="font-mono-tabular text-violet-300">
                                  {selectedVfx.motionTrackAttachment.offsetX}%
                                </span>
                              </div>
                              <input
                                type="range"
                                min={-40}
                                max={40}
                                value={selectedVfx.motionTrackAttachment.offsetX}
                                onChange={(e) =>
                                  onUpdateVfxAttachment(selectedVfx.id, {
                                    ...selectedVfx.motionTrackAttachment!,
                                    offsetX: Number(e.target.value),
                                  })
                                }
                                className="w-full neon-range"
                              />
                            </div>
                            <div className="space-y-0.5">
                              <div className="flex justify-between text-[10px]">
                                <span className="text-[#b5add1]">Offset Y</span>
                                <span className="font-mono-tabular text-violet-300">
                                  {selectedVfx.motionTrackAttachment.offsetY}%
                                </span>
                              </div>
                              <input
                                type="range"
                                min={-40}
                                max={40}
                                value={selectedVfx.motionTrackAttachment.offsetY}
                                onChange={(e) =>
                                  onUpdateVfxAttachment(selectedVfx.id, {
                                    ...selectedVfx.motionTrackAttachment!,
                                    offsetY: Number(e.target.value),
                                  })
                                }
                                className="w-full neon-range"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Per-Clip Anime & Aura Presets */}
            <div className="pt-2 border-t border-white/8 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-display text-xs font-semibold uppercase tracking-wider text-[#b5add1]">
                  Clip Anime FX Presets
                </h4>
                {selectedClip && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateClip(selectedClip.id, { animeFx: { ...DEFAULT_ANIME_FX } })
                    }
                    className="text-xs font-semibold text-[#9d94ba] hover:text-white min-h-[30px] px-2"
                  >
                    Reset Clip FX
                  </button>
                )}
              </div>

              {!selectedClip ? (
                <p className="text-xs text-[#8f86ad]">Select a clip to adjust clip-level anime overlays.</p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateClip(selectedClip.id, {
                          animeFx: {
                            ...DEFAULT_ANIME_FX,
                            speedlines: 75,
                            auraGlow: 85,
                            neonGlow: 60,
                            chromaticSplit: 35,
                            impactFlash: 45,
                          },
                        })
                      }
                      className="min-h-[38px] px-3 rounded-xl bg-violet-600/20 border border-violet-500/40 text-xs font-semibold text-violet-200 flex items-center gap-1.5"
                    >
                      <Wand2 className="w-3.5 h-3.5" />
                      <span>Domain Burst</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onUpdateClip(selectedClip.id, {
                          animeFx: {
                            ...DEFAULT_ANIME_FX,
                            speedlines: 90,
                            chromaticSplit: 60,
                            glitchFx: 55,
                            impactFlash: 75,
                            halftone: 35,
                          },
                        })
                      }
                      className="min-h-[38px] px-3 rounded-xl bg-[#181329] border border-white/10 text-xs font-semibold text-[#d8d0f2]"
                    >
                      Cyber Slash
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onUpdateClip(selectedClip.id, {
                          animeFx: {
                            ...DEFAULT_ANIME_FX,
                            auraGlow: 45,
                            neonGlow: 40,
                            sakuraPetals: 80,
                            cinematicBars: 85,
                          },
                        })
                      }
                      className="min-h-[38px] px-3 rounded-xl bg-[#181329] border border-white/10 text-xs font-semibold text-[#d8d0f2]"
                    >
                      Cinematic AMV
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
                    {(
                      [
                        { key: 'neonGlow', label: 'Neon Violet Glow' },
                        { key: 'glitchFx', label: 'Cyber Glitch Bands' },
                        { key: 'cinematicBars', label: 'Cinematic Letterbox' },
                        { key: 'speedlines', label: 'Manga Speedlines' },
                        { key: 'auraGlow', label: 'Purple Ki Aura' },
                        { key: 'chromaticSplit', label: 'RGB Chromatic Split' },
                        { key: 'sakuraPetals', label: 'Sakura Petals' },
                        { key: 'impactFlash', label: 'Impact Flash Strobe' },
                        { key: 'halftone', label: 'Manga Halftone Dots' },
                      ] as Array<{ key: keyof AnimeEffectSettings; label: string }>
                    ).map((fx) => (
                      <div
                        key={fx.key}
                        className="rounded-xl bg-[#141022] border border-white/8 p-2.5 space-y-1"
                      >
                        <div className="flex justify-between text-xs">
                          <span className="text-[#d8d0f2] font-medium">{fx.label}</span>
                          <span className="font-mono-tabular text-violet-300">
                            {selectedClip.animeFx[fx.key] ?? 0}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={selectedClip.animeFx[fx.key] ?? 0}
                          onChange={(e) => updateAnimeFx(fx.key, Number(e.target.value))}
                          className="w-full neon-range"
                        />
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
              </>
            )}
          </div>
        )}

        {/* 6. TEXT & SUBTITLE EDITOR */}
        {activeTab === 'text' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="font-display text-sm font-semibold text-white">
                Text &amp; Subtitles
              </h3>
              <div className="flex items-center gap-1.5">
                {onImportSubtitles && (
                  <button
                    type="button"
                    onClick={() => subtitleInputRef.current?.click()}
                    className="min-h-[40px] px-3 rounded-xl bg-[#1b152d] hover:bg-[#251d3d] border border-violet-500/40 text-xs font-semibold text-violet-200 flex items-center gap-1.5"
                    title="Import timed captions from .SRT or .VTT subtitle file"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Import .SRT/.VTT</span>
                  </button>
                )}
                {onExportSubtitles && textOverlays.length > 0 && (
                  <button
                    type="button"
                    onClick={onExportSubtitles}
                    className="min-h-[40px] px-3 rounded-xl bg-[#1b152d] hover:bg-[#251d3d] border border-violet-500/40 text-xs font-semibold text-violet-200 flex items-center gap-1.5"
                    title="Save all texts as an .SRT subtitle file"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export .SRT</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onAddTextOverlay}
                  className="min-h-[40px] px-3.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Text</span>
                </button>
              </div>
            </div>

            {!selectedText ? (
              <div className="rounded-2xl bg-[#141022] border border-white/8 p-5 text-center space-y-2">
                <p className="text-xs text-[#8f86ad]">
                  Tap &ldquo;Add Text&rdquo; to insert a subtitle at {currentTime.toFixed(1)}s, or tap a text block on track T1.
                </p>
              </div>
            ) : (
              <div className="space-y-3 rounded-2xl bg-[#141022] border border-white/8 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-[#b5add1]">Text Track</span>
                  <div className="inline-flex gap-1">
                    {(['T1', 'T2'] as TextTrackId[]).map((trk) => (
                      <button
                        key={trk}
                        type="button"
                        onClick={() => onUpdateTextOverlay(selectedText.id, { track: trk })}
                        className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-semibold ${
                          (selectedText.track ?? 'T1') === trk
                            ? 'bg-fuchsia-600 text-white'
                            : 'bg-[#08070d] text-[#9d94ba] border border-white/10'
                        }`}
                      >
                        {trk}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-[#b5add1] mb-1">Caption Text</label>
                  <input
                    type="text"
                    value={selectedText.text}
                    onChange={(e) =>
                      onUpdateTextOverlay(selectedText.id, { text: e.target.value })
                    }
                    placeholder="Enter subtitle or title..."
                    className="w-full min-h-[44px] px-3 rounded-xl bg-[#08070d] border border-white/15 focus:border-violet-500 text-sm text-white focus:outline-none"
                  />
                </div>

                <div>
                  <span className="block text-xs text-[#b5add1] mb-1.5">Style</span>
                  <div className="grid grid-cols-4 gap-2">
                    {(
                      [
                        { id: 'subtitle', label: 'Subtitle' },
                        { id: 'neon', label: 'Neon' },
                        { id: 'manga', label: 'Manga' },
                        { id: 'killfeed', label: 'Killfeed' },
                      ] as Array<{ id: TextStylePreset; label: string }>
                    ).map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() =>
                          onUpdateTextOverlay(selectedText.id, { stylePreset: st.id })
                        }
                        className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors ${
                          selectedText.stylePreset === st.id
                            ? 'bg-violet-600 text-white'
                            : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>

                <TextAnimationPanel
                  text={selectedText}
                  onUpdate={(patch) => onUpdateTextOverlay(selectedText.id, patch)}
                  onPreviewFrom={onPreviewFrom}
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <span className="block text-xs text-[#b5add1] mb-1.5">Position</span>
                    <div className="grid grid-cols-3 gap-1">
                      {(['top', 'center', 'bottom'] as const).map((pos) => (
                        <button
                          key={pos}
                          type="button"
                          onClick={() =>
                            onUpdateTextOverlay(selectedText.id, {
                              positionY: pos,
                              yPercent: pos === 'top' ? 16 : pos === 'center' ? 50 : 84,
                            })
                          }
                          className={`min-h-[38px] rounded-lg text-[11px] font-semibold capitalize ${
                            selectedText.positionY === pos
                              ? 'bg-violet-600 text-white'
                              : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
                          }`}
                        >
                          {pos}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <span className="block text-xs text-[#b5add1] mb-1.5">Alignment</span>
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: 'left', icon: AlignLeft },
                          { id: 'center', icon: AlignCenter },
                          { id: 'right', icon: AlignRight },
                        ] as const
                      ).map((al) => {
                        const Icon = al.icon;
                        return (
                          <button
                            key={al.id}
                            type="button"
                            aria-label={`Align ${al.id}`}
                            onClick={() =>
                              onUpdateTextOverlay(selectedText.id, { textAlign: al.id })
                            }
                            className={`min-h-[38px] rounded-lg flex items-center justify-center ${
                              (selectedText.textAlign ?? 'center') === al.id
                                ? 'bg-violet-600 text-white'
                                : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
                            }`}
                          >
                            <Icon className="w-4 h-4" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
                  <div>
                    <span className="block text-xs text-[#b5add1] mb-1.5">Color</span>
                    <div className="flex items-center gap-2">
                      {['#ffffff', '#c084fc', '#f472b6', '#fde047', '#38bdf8'].map((col) => (
                        <button
                          key={col}
                          type="button"
                          aria-label={`Color ${col}`}
                          onClick={() =>
                            onUpdateTextOverlay(selectedText.id, { color: col })
                          }
                          style={{ backgroundColor: col }}
                          className={`w-8 h-8 rounded-full border-2 transition-transform ${
                            selectedText.color === col
                              ? 'border-white scale-110'
                              : 'border-transparent'
                          }`}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#b5add1]">Horizontal X</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedText.xPercent ??
                          ((selectedText.textAlign ?? 'center') === 'left'
                            ? 8
                            : (selectedText.textAlign ?? 'center') === 'right'
                              ? 92
                              : 50)}
                        %
                      </span>
                    </div>
                    <input
                      type="range"
                      min={2}
                      max={98}
                      value={
                        selectedText.xPercent ??
                        ((selectedText.textAlign ?? 'center') === 'left'
                          ? 8
                          : (selectedText.textAlign ?? 'center') === 'right'
                            ? 92
                            : 50)
                      }
                      onChange={(e) =>
                        onUpdateTextOverlay(selectedText.id, {
                          xPercent: Number(e.target.value),
                        })
                      }
                      className="w-full neon-range"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#b5add1]">Vertical Y</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedText.yPercent ??
                          (selectedText.positionY === 'top'
                            ? 16
                            : selectedText.positionY === 'center'
                              ? 50
                              : 84)}
                        %
                      </span>
                    </div>
                    <input
                      type="range"
                      min={2}
                      max={98}
                      value={
                        selectedText.yPercent ??
                        (selectedText.positionY === 'top'
                          ? 16
                          : selectedText.positionY === 'center'
                            ? 50
                            : 84)
                      }
                      onChange={(e) => {
                        const yVal = Number(e.target.value);
                        onUpdateTextOverlay(selectedText.id, {
                          yPercent: yVal,
                          positionY: yVal < 34 ? 'top' : yVal < 67 ? 'center' : 'bottom',
                        });
                      }}
                      className="w-full neon-range"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#b5add1]">Start</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedText.startTime.toFixed(1)}s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(1, totalDuration)}
                      step={0.1}
                      value={selectedText.startTime}
                      onChange={(e) =>
                        onUpdateTextOverlay(selectedText.id, {
                          startTime: Number(e.target.value),
                        })
                      }
                      className="w-full neon-range"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#b5add1]">Duration</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedText.duration.toFixed(1)}s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={Math.max(2, totalDuration)}
                      step={0.1}
                      value={selectedText.duration}
                      onChange={(e) =>
                        onUpdateTextOverlay(selectedText.id, {
                          duration: Number(e.target.value),
                        })
                      }
                      className="w-full neon-range"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#b5add1]">Size</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedText.fontSize}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={20}
                      max={120}
                      value={selectedText.fontSize}
                      onChange={(e) =>
                        onUpdateTextOverlay(selectedText.id, {
                          fontSize: Number(e.target.value),
                        })
                      }
                      className="w-full neon-range"
                    />
                  </div>
                </div>

                <TextStylePanel
                  text={selectedText}
                  onChange={(style) => onUpdateTextOverlay(selectedText.id, { style })}
                />

                {motionTracks.length > 0 && (
                  <div className="rounded-xl bg-[#0e0b18] border border-white/8 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[#d8d0f2]">
                        Motion Track Follow
                      </span>
                      <select
                        aria-label="Text motion track"
                        value={selectedText.motionTrackAttachment?.trackId ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          onUpdateTextAttachment(
                            selectedText.id,
                            val
                              ? {
                                  trackId: val,
                                  offsetX: selectedText.motionTrackAttachment?.offsetX ?? 0,
                                  offsetY: selectedText.motionTrackAttachment?.offsetY ?? -8,
                                  smoothing: selectedText.motionTrackAttachment?.smoothing ?? 30,
                                }
                              : undefined
                          );
                        }}
                        className="min-h-[30px] px-2 rounded-lg bg-[#08070d] border border-white/15 text-[11px] text-white focus:outline-none"
                      >
                        <option value="">None (Static)</option>
                        {motionTracks.map((trk) => (
                          <option key={trk.id} value={trk.id}>
                            {trk.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    {selectedText.motionTrackAttachment && (
                      <div className="grid grid-cols-3 gap-2">
                        <div className="space-y-0.5">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-[#b5add1]">Offset X</span>
                            <span className="font-mono-tabular text-violet-300">
                              {selectedText.motionTrackAttachment.offsetX}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-40}
                            max={40}
                            value={selectedText.motionTrackAttachment.offsetX}
                            onChange={(e) =>
                              onUpdateTextAttachment(selectedText.id, {
                                ...selectedText.motionTrackAttachment!,
                                offsetX: Number(e.target.value),
                              })
                            }
                            className="w-full neon-range"
                          />
                        </div>
                        <div className="space-y-0.5">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-[#b5add1]">Offset Y</span>
                            <span className="font-mono-tabular text-violet-300">
                              {selectedText.motionTrackAttachment.offsetY}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-40}
                            max={40}
                            value={selectedText.motionTrackAttachment.offsetY}
                            onChange={(e) =>
                              onUpdateTextAttachment(selectedText.id, {
                                ...selectedText.motionTrackAttachment!,
                                offsetY: Number(e.target.value),
                              })
                            }
                            className="w-full neon-range"
                          />
                        </div>
                        <div className="space-y-0.5">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-[#b5add1]">Smooth</span>
                            <span className="font-mono-tabular text-violet-300">
                              {selectedText.motionTrackAttachment.smoothing ?? 30}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={selectedText.motionTrackAttachment.smoothing ?? 30}
                            onChange={(e) =>
                              onUpdateTextAttachment(selectedText.id, {
                                ...selectedText.motionTrackAttachment!,
                                smoothing: Number(e.target.value),
                              })
                            }
                            className="w-full neon-range"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => onDeleteTextOverlay(selectedText.id)}
                  className="w-full min-h-[42px] rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center justify-center gap-1.5"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Remove Text</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* MOTION TRACKING STUDIO */}
        {activeTab === 'tracking' && (
          <MotionTrackingStudio
            selectedClip={selectedClip}
            selectedClipStartTime={selectedClipStartTime}
            allClips={clips}
            motionTracks={motionTracks}
            activeTrackId={activeTrackId}
            isPickMode={isTrackingPickMode}
            trackingProgress={trackingProgress}
            isTrackingRunning={isTrackingRunning}
            isTrackingPaused={isTrackingPaused}
            textOverlays={textOverlays}
            vfxLayers={vfxLayers}
            stickerOverlays={stickerOverlays}
            selectedStickerId={selectedStickerId}
            currentTime={currentTime}
            totalDuration={totalDuration}
            onSeek={onSeek}
            onSelectTrack={onSelectTrack}
            onCreateTrack={onCreateTrack}
            onUpdateTrack={onUpdateTrack}
            onDeleteTrack={onDeleteTrack}
            onTogglePickMode={onToggleTrackingPickMode}
            onStartTracking={onStartTracking}
            onPauseTracking={onPauseTracking}
            onResumeTracking={onResumeTracking}
            onCancelTracking={onCancelTracking}
            onRestartTracking={onRestartTracking}
            onSetManualPoint={onSetManualTrackPoint}
            onDeleteTrackPoint={onDeleteTrackPoint}
            onSelectSticker={onSelectSticker}
            onAddSticker={onAddSticker}
            onUpdateSticker={onUpdateSticker}
            onDeleteSticker={onDeleteSticker}
            onUpdateTextAttachment={onUpdateTextAttachment}
            onUpdateVfxAttachment={onUpdateVfxAttachment}
            onUpdateClipAttachment={onUpdateClipAttachment}
          />
        )}

        {/* 7. MULTI-TRACK AUDIO & SFX EDITOR */}
        {activeTab === 'audio' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-white">
                Music &amp; SFX Tracks
              </h3>
              <button
                type="button"
                onClick={() => audioInputRef.current?.click()}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#1b152d] hover:bg-[#251d3d] border border-violet-500/40 text-xs font-semibold text-violet-200 flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Import Audio</span>
              </button>
            </div>

            <div className="flex items-center justify-between rounded-xl bg-[#141022] border border-white/8 px-3 py-2">
              <span className="text-xs text-[#b5add1]">Target Track</span>
              <div className="inline-flex gap-1">
                {(['A1', 'A2', 'A3'] as AudioTrackId[]).map((trk) => (
                  <button
                    key={trk}
                    type="button"
                    onClick={() => setTargetAudioTrack(trk)}
                    className={`min-h-[32px] px-2.5 rounded-lg text-xs font-semibold ${
                      targetAudioTrack === trk
                        ? 'bg-violet-600 text-white'
                        : 'bg-[#08070d] text-[#9d94ba]'
                    }`}
                  >
                    {trk} {trk === 'A1' ? 'Music' : trk === 'A2' ? 'SFX' : 'Voice'}
                  </button>
                ))}
              </div>
            </div>

            {selectedAudio && (() => {
              const audioSpeed = getAudioSpeed(selectedAudio);
              const audioTrimStart = getAudioTrimStart(selectedAudio);
              const audioOrigDur = getAudioOriginalDuration(selectedAudio);
              const audioTrimEnd = getAudioTrimEnd(selectedAudio);
              const audioEffectiveDur = getAudioEffectiveDuration(selectedAudio);
              const waveformPeaks =
                selectedAudio.sourceType === 'builtin'
                  ? selectedAudio.waveformPeaks && selectedAudio.waveformPeaks.length > 0
                    ? selectedAudio.waveformPeaks
                    : computeBuiltinTrackWaveformPeaks(selectedAudio.builtinTrackId, 56)
                  : selectedAudio.waveformPeaks ?? [];
              const trimLeftPct = audioOrigDur > 0 ? (audioTrimStart / audioOrigDur) * 100 : 0;
              const trimRightPct = audioOrigDur > 0 ? (audioTrimEnd / audioOrigDur) * 100 : 100;
              const isPlayheadInAudio =
                currentTime >= selectedAudio.startTime &&
                currentTime <= selectedAudio.startTime + audioEffectiveDur;
              const currentMediaPos =
                audioTrimStart + Math.max(0, currentTime - selectedAudio.startTime) * audioSpeed;
              const playheadPct =
                audioOrigDur > 0
                  ? Math.max(0, Math.min(100, (currentMediaPos / audioOrigDur) * 100))
                  : 0;

              const applySpeed = (nextSpeed: number) => {
                const clamped = Math.max(0.5, Math.min(2, Number(nextSpeed.toFixed(2))));
                const nextDur = Math.max(
                  0.2,
                  Number(((audioTrimEnd - audioTrimStart) / clamped).toFixed(2))
                );
                onUpdateAudioClip(selectedAudio.id, {
                  originalDuration: audioOrigDur,
                  trimStart: audioTrimStart,
                  trimEnd: audioTrimEnd,
                  speed: clamped,
                  duration: nextDur,
                });
              };

              return (
                <div className="rounded-2xl bg-[#161126] border border-violet-500/40 p-4 space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">
                        Selected ({selectedAudio.track ?? 'A1'}): {selectedAudio.name}
                      </div>
                      <div className="text-[11px] text-[#9d94ba] font-mono-tabular">
                        Start {selectedAudio.startTime.toFixed(1)}s · Play {audioEffectiveDur.toFixed(1)}s
                        {audioSpeed !== 1 ? ` (${audioSpeed}x)` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label={selectedAudio.solo ? 'Unsolo clip' : 'Solo clip'}
                        onClick={() =>
                          onUpdateAudioClip(selectedAudio.id, {
                            solo: !selectedAudio.solo,
                          })
                        }
                        className={`min-h-[34px] px-2 rounded-lg text-[11px] font-bold transition-colors ${
                          selectedAudio.solo
                            ? 'bg-amber-400 text-[#08070d]'
                            : 'bg-[#08070d] text-[#d8d0f2] border border-white/10 hover:border-amber-400/50'
                        }`}
                      >
                        Solo
                      </button>

                      <button
                        type="button"
                        aria-label={selectedAudio.muted ? 'Unmute clip' : 'Mute clip'}
                        onClick={() =>
                          onUpdateAudioClip(selectedAudio.id, {
                            muted: !selectedAudio.muted,
                          })
                        }
                        className={`min-h-[34px] px-2 rounded-lg text-[11px] font-semibold flex items-center gap-1 ${
                          selectedAudio.muted
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                            : 'bg-[#08070d] text-[#d8d0f2] border border-white/10'
                        }`}
                      >
                        {selectedAudio.muted ? (
                          <VolumeX className="w-3.5 h-3.5" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        aria-label="Split audio clip at playhead"
                        onClick={() => onSplitAudioClip(selectedAudio.id)}
                        className="min-h-[34px] px-2 rounded-lg bg-[#08070d] hover:bg-violet-500/20 border border-white/10 text-violet-300 flex items-center gap-1 text-[11px] font-semibold"
                        title="Split at playhead"
                      >
                        <Scissors className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        aria-label="Delete selected audio"
                        onClick={() => onDeleteAudioClip(selectedAudio.id)}
                        className="min-h-[34px] min-w-[34px] rounded-lg bg-rose-500/15 text-rose-300 flex items-center justify-center"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Real Decoded Audio Waveform with Trim Region & Tap-to-Seek */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-[#9d94ba] font-mono-tabular">
                      <span>Waveform ({audioOrigDur.toFixed(1)}s source)</span>
                      <span>
                        Trim {audioTrimStart.toFixed(1)}s – {audioTrimEnd.toFixed(1)}s
                      </span>
                    </div>
                    <div
                      role="slider"
                      tabIndex={0}
                      aria-label="Audio waveform seek"
                      aria-valuemin={audioTrimStart}
                      aria-valuemax={audioTrimEnd}
                      aria-valuenow={Math.max(audioTrimStart, Math.min(audioTrimEnd, currentMediaPos))}
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                        const clickedMedia = Math.max(
                          audioTrimStart,
                          Math.min(audioTrimEnd, ratio * audioOrigDur)
                        );
                        const timelineTarget =
                          selectedAudio.startTime + (clickedMedia - audioTrimStart) / audioSpeed;
                        onSeek(Number(timelineTarget.toFixed(2)));
                      }}
                      className="relative h-14 rounded-xl bg-[#0b0815] border border-white/10 overflow-hidden cursor-pointer select-none px-1 flex items-center"
                    >
                      {/* Shaded Outside-Trim Regions */}
                      {trimLeftPct > 0.5 && (
                        <div
                          style={{ width: `${trimLeftPct}%` }}
                          className="absolute left-0 top-0 bottom-0 bg-black/65 pointer-events-none z-10 border-r border-violet-400/70"
                        />
                      )}
                      {trimRightPct < 99.5 && (
                        <div
                          style={{ left: `${trimRightPct}%`, right: 0 }}
                          className="absolute top-0 bottom-0 bg-black/65 pointer-events-none z-10 border-l border-violet-400/70"
                        />
                      )}

                      {waveformPeaks.length > 0 ? (
                        <div className="w-full h-10 flex items-center justify-between gap-[1.5px]">
                          {waveformPeaks.map((peak, idx) => {
                            const barPct = ((idx + 0.5) / waveformPeaks.length) * 100;
                            const inActiveTrim = barPct >= trimLeftPct && barPct <= trimRightPct;
                            return (
                              <div
                                key={idx}
                                style={{
                                  height: `${Math.round(Math.max(12, Math.min(100, peak * 100)))}%`,
                                }}
                                className={`flex-1 min-w-[2px] max-w-[5px] rounded-full transition-colors ${
                                  inActiveTrim
                                    ? 'bg-gradient-to-t from-violet-500 to-fuchsia-300'
                                    : 'bg-white/15'
                                }`}
                              />
                            );
                          })}
                        </div>
                      ) : (
                        <div className="w-full text-center text-[11px] text-[#8f86ad]">
                          Decoding audio waveform...
                        </div>
                      )}

                      {isPlayheadInAudio && (
                        <div
                          style={{ left: `${playheadPct}%` }}
                          className="absolute top-0 bottom-0 w-0.5 bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,0.9)] z-20 pointer-events-none"
                        />
                      )}
                    </div>
                  </div>

                  {/* Track Assignment */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-[#b5add1]">Track:</span>
                      {(['A1', 'A2', 'A3'] as AudioTrackId[]).map((trk) => (
                        <button
                          key={trk}
                          type="button"
                          onClick={() => onUpdateAudioClip(selectedAudio.id, { track: trk })}
                          className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-semibold ${
                            (selectedAudio.track ?? 'A1') === trk
                              ? 'bg-violet-600 text-white'
                              : 'bg-[#08070d] text-[#9d94ba]'
                          }`}
                        >
                          {trk}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onTrimAudioAtPlayhead(selectedAudio.id, 'left')}
                        className="min-h-[30px] px-2 rounded-lg bg-[#08070d] hover:bg-[#1f1836] border border-white/10 text-[10px] font-semibold text-[#d8d0f2]"
                      >
                        Trim Left
                      </button>
                      <button
                        type="button"
                        onClick={() => onTrimAudioAtPlayhead(selectedAudio.id, 'right')}
                        className="min-h-[30px] px-2 rounded-lg bg-[#08070d] hover:bg-[#1f1836] border border-white/10 text-[10px] font-semibold text-[#d8d0f2]"
                      >
                        Trim Right
                      </button>
                    </div>
                  </div>

                  {(selectedAudio.track ?? 'A1') !== 'A3' && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateAudioClip(selectedAudio.id, {
                          duckUnderVoice: !selectedAudio.duckUnderVoice,
                        })
                      }
                      aria-pressed={Boolean(selectedAudio.duckUnderVoice)}
                      className={`w-full min-h-[36px] px-3 rounded-xl border text-[11px] font-semibold flex items-center justify-between transition-colors ${
                        selectedAudio.duckUnderVoice
                          ? 'bg-indigo-600/25 border-indigo-400 text-indigo-100'
                          : 'bg-[#08070d] border-white/10 text-[#9d94ba] hover:text-white'
                      }`}
                    >
                      <span>Auto-Duck Under A3 Voice</span>
                      <span className="font-mono-tabular text-[10px]">
                        {selectedAudio.duckUnderVoice ? 'ON (-70%)' : 'OFF'}
                      </span>
                    </button>
                  )}

                  {/* Trim Start & Trim End */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Trim Start</span>
                        <span className="font-mono-tabular text-violet-300">
                          {audioTrimStart.toFixed(1)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0, Number((audioTrimEnd - 0.2).toFixed(2)))}
                        step={0.1}
                        value={audioTrimStart}
                        onChange={(e) => {
                          const nextStart = Math.min(audioTrimEnd - 0.2, Number(e.target.value));
                          const nextDur = Math.max(
                            0.2,
                            Number(((audioTrimEnd - nextStart) / audioSpeed).toFixed(2))
                          );
                          onUpdateAudioClip(selectedAudio.id, {
                            originalDuration: audioOrigDur,
                            trimStart: nextStart,
                            trimEnd: audioTrimEnd,
                            duration: nextDur,
                            speed: audioSpeed,
                          });
                        }}
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Trim End</span>
                        <span className="font-mono-tabular text-violet-300">
                          {audioTrimEnd.toFixed(1)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={Math.min(audioOrigDur, Number((audioTrimStart + 0.2).toFixed(2)))}
                        max={audioOrigDur}
                        step={0.1}
                        value={audioTrimEnd}
                        onChange={(e) => {
                          const nextEnd = Math.max(audioTrimStart + 0.2, Number(e.target.value));
                          const nextDur = Math.max(
                            0.2,
                            Number(((nextEnd - audioTrimStart) / audioSpeed).toFixed(2))
                          );
                          onUpdateAudioClip(selectedAudio.id, {
                            originalDuration: audioOrigDur,
                            trimStart: audioTrimStart,
                            trimEnd: nextEnd,
                            duration: nextDur,
                            speed: audioSpeed,
                          });
                        }}
                        className="w-full neon-range"
                      />
                    </div>
                  </div>

                  {/* Playback Speed Control */}
                  <div className="space-y-2 rounded-xl bg-[#110c1f] border border-white/8 p-2.5">
                    <div className="flex justify-between items-center text-[11px]">
                      <span className="text-[#b5add1] font-medium">Audio Speed</span>
                      <span className="font-mono-tabular text-violet-300 font-semibold">
                        {audioSpeed.toFixed(2)}x
                      </span>
                    </div>
                    <div className="grid grid-cols-6 gap-1">
                      {[0.5, 0.75, 1, 1.25, 1.5, 2].map((spd) => (
                        <button
                          key={spd}
                          type="button"
                          onClick={() => applySpeed(spd)}
                          className={`min-h-[30px] rounded-lg text-[11px] font-mono-tabular font-semibold ${
                            Math.abs(audioSpeed - spd) < 0.03
                              ? 'bg-violet-600 text-white'
                              : 'bg-[#08070d] text-[#9d94ba] hover:text-white border border-white/8'
                          }`}
                        >
                          {spd}x
                        </button>
                      ))}
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={2}
                      step={0.05}
                      value={audioSpeed}
                      onChange={(e) => applySpeed(Number(e.target.value))}
                      className="w-full neon-range"
                    />
                  </div>

                  {/* Volume & Fades */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Volume</span>
                        <span className="font-mono-tabular text-violet-300">
                          {selectedAudio.volume}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={selectedAudio.volume}
                        onChange={(e) =>
                          onUpdateAudioClip(selectedAudio.id, {
                            volume: Number(e.target.value),
                          })
                        }
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Fade In</span>
                        <span className="font-mono-tabular text-violet-300">
                          {(selectedAudio.fadeIn ?? 0).toFixed(1)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={3}
                        step={0.1}
                        value={selectedAudio.fadeIn ?? 0}
                        onChange={(e) =>
                          onUpdateAudioClip(selectedAudio.id, {
                            fadeIn: Number(e.target.value),
                          })
                        }
                        className="w-full neon-range"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#b5add1]">Fade Out</span>
                        <span className="font-mono-tabular text-violet-300">
                          {(selectedAudio.fadeOut ?? 0).toFixed(1)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={3}
                        step={0.1}
                        value={selectedAudio.fadeOut ?? 0}
                        onChange={(e) =>
                          onUpdateAudioClip(selectedAudio.id, {
                            fadeOut: Number(e.target.value),
                          })
                        }
                        className="w-full neon-range"
                      />
                    </div>
                  </div>

                  {/* Start Time Placement */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#b5add1]">Timeline Start Position</span>
                      <span className="font-mono-tabular text-violet-300">
                        {selectedAudio.startTime.toFixed(1)}s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(5, totalDuration, selectedAudio.startTime + 5)}
                      step={0.1}
                      value={selectedAudio.startTime}
                      onChange={(e) =>
                        onUpdateAudioClip(selectedAudio.id, {
                          startTime: Number(e.target.value),
                        })
                      }
                      className="w-full neon-range"
                    />
                  </div>
                </div>
              );
            })()}

            <div className="space-y-2">
              <div className="text-xs font-medium text-[#8f86ad]">
                Built-in Gaming &amp; Anime Music
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
                {musicTracks.map((track) => {
                  const isPreviewing = previewingTrackId === track.id;
                  return (
                    <div
                      key={track.id}
                      className="rounded-xl bg-[#141022] border border-white/8 p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white truncate">
                          {track.title}
                        </div>
                        <div className="text-[11px] text-[#8f86ad] font-mono-tabular">
                          {track.genre} · {track.bpm} BPM
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleTogglePreviewTrack(track.id)}
                          className="min-h-[38px] px-2.5 rounded-lg bg-[#08070d] border border-white/10 text-[11px] font-semibold text-[#c7bfe3] hover:text-white flex items-center gap-1"
                        >
                          {isPreviewing && <Square className="w-3 h-3 fill-current text-violet-400" />}
                          <span>{isPreviewing ? 'Stop' : 'Preview'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onAddBuiltinAudio(track.id, targetAudioTrack)}
                          className="min-h-[38px] px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-[11px] font-semibold text-white"
                        >
                          + {targetAudioTrack}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-[#8f86ad]">
                Sound Effects (SFX)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
                {sfxTracks.map((track) => (
                  <div
                    key={track.id}
                    className="rounded-xl bg-[#141022] border border-white/8 p-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">
                        {track.title}
                      </div>
                      <div className="text-[11px] text-[#8f86ad] font-mono-tabular">
                        {track.genre} · {track.duration}s
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => audioEngine.previewTrackSample(track.id)}
                        className="min-h-[38px] px-2.5 rounded-lg bg-[#08070d] border border-white/10 text-[11px] font-semibold text-[#c7bfe3] hover:text-white"
                      >
                        Play
                      </button>
                      <button
                        type="button"
                        onClick={() => onAddBuiltinAudio(track.id, 'A2')}
                        className="min-h-[38px] px-3 rounded-lg bg-fuchsia-600 hover:bg-fuchsia-500 text-[11px] font-semibold text-white"
                      >
                        + A2
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
