export type AspectRatio = '9:16' | '16:9' | '1:1';

export type VideoTrackId = 'V1' | 'V2' | 'V3' | 'V4';
export type VfxTrackId = 'FX1' | 'FX2';
export type TextTrackId = 'T1' | 'T2';
export type AudioTrackId = 'A1' | 'A2' | 'A3';
export type TimelineTrackId = VideoTrackId | VfxTrackId | TextTrackId | AudioTrackId;

export type FilterPresetId =
  | 'none'
  | 'violet_neon'
  | 'anime_cel'
  | 'hyper_contrast'
  | 'retro_vhs'
  | 'midnight_noir'
  | 'sunset_ember'
  | 'crisp_hdr'
  | 'shibuya_cyber'
  | 'sakura_pastel'
  | 'crimson_moon'
  | 'frost_aura';

export type TransitionType =
  | 'none'
  | 'crossfade'
  | 'smooth_zoom'
  | 'flash_impact'
  | 'zoom_whip'
  | 'glitch_cut'
  | 'slide_left'
  | 'blur_dissolve'
  | 'spin'
  | 'cinematic_wipe';

export type TransitionDirection = 'left' | 'right' | 'up' | 'down';

export type ProceduralSceneId =
  | 'domain_clash'
  | 'speedline_slash'
  | 'cyber_clutch'
  | 'amv_neon'
  | 'neon_pulse';

export interface AnimeEffectSettings {
  speedlines: number; // 0 - 100
  auraGlow: number; // 0 - 100
  chromaticSplit: number; // 0 - 100
  sakuraPetals: number; // 0 - 100
  impactFlash: number; // 0 - 100
  halftone: number; // 0 - 100
  neonGlow?: number; // 0 - 100
  glitchFx?: number; // 0 - 100
  cinematicBars?: number; // 0 - 100
}

export interface CurvePoint {
  x: number; // 0 to 1 normalized input
  y: number; // 0 to 1 normalized output
}

export type CurveChannelId = 'rgb' | 'r' | 'g' | 'b';

export interface ColorCurvesSettings {
  rgb: CurvePoint[];
  r: CurvePoint[];
  g: CurvePoint[];
  b: CurvePoint[];
}

export interface ColorWheelValue {
  x: number; // -1 to 1 horizontal chrominance offset
  y: number; // -1 to 1 vertical chrominance offset
  luma: number; // -1 to 1 luminance offset
}

export interface ColorWheelsSettings {
  shadows: ColorWheelValue;
  midtones: ColorWheelValue;
  highlights: ColorWheelValue;
}

export type HslColorBandId = 'reds' | 'yellows' | 'greens' | 'cyans' | 'blues' | 'magentas';

export interface HslAdjustment {
  hue: number; // -60 to 60 deg
  saturation: number; // -100 to 100
  luminance: number; // -100 to 100
}

export type HslBandSettings = Record<HslColorBandId, HslAdjustment>;

export interface ColorLutData {
  id: string;
  name: string;
  size: number; // Normalized 3D cube size (typically 17)
  originalSize: number; // Original .cube size (2..65)
  intensity: number; // 0 to 100
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  tableBase64: string; // Compact Uint8 RGB triplets (size^3 * 3 bytes)
}

export interface ColorGradingSettings {
  brightness: number; // -100 to 100
  contrast: number; // -100 to 100
  saturation: number; // -100 to 100
  exposure: number; // -100 to 100
  temperature: number; // -100 to 100
  tint: number; // -100 to 100
  highlights: number; // -100 to 100
  shadows: number; // -100 to 100
  sharpness: number; // 0 to 100
  hue: number; // -180 to 180
  fade: number; // 0 to 100
  vignette: number; // 0 to 100
  /** Film grain, 0 to 100 (Stage 5; missing in older projects = 0). */
  grain?: number;
  curves?: ColorCurvesSettings;
  colorWheels?: ColorWheelsSettings;
  hsl?: {
    luminance: number; // -100 to 100 (Master Luminance)
    bands: HslBandSettings;
  };
  lut?: ColorLutData | null;
}

export type VfxEffectType =
  | 'glow'
  | 'neon'
  | 'glitch'
  | 'rgb_split'
  | 'motion_blur'
  | 'shake'
  | 'flash'
  | 'lightning'
  | 'particles'
  | 'cinematic';

export interface VfxLayer {
  id: string;
  type: VfxEffectType;
  name: string;
  track?: VfxTrackId; // Defaults to 'FX1'; supports 'FX1' and 'FX2'
  groupId?: string;
  enabled: boolean;
  startTime: number; // timeline seconds
  duration: number; // seconds (endTime = startTime + duration)
  intensity: number; // 0 - 100
  opacity: number; // 0 - 100
  size: number; // 10 - 200 (%)
  positionX: number; // 0 - 100 (%)
  positionY: number; // 0 - 100 (%)
  speed: number; // 0.25 - 4.0
  motionTrackAttachment?: MotionTrackAttachment;
  /**
   * Optional strength animation. When present, intensity and opacity come from these keyframes
   * (interpolated) instead of the two fields above. Older projects simply have none.
   */
  keyframes?: VfxKeyframe[];
}

export interface VfxKeyframe {
  id: string;
  time: number; // seconds from the layer's start (0 .. duration)
  intensity: number; // 0 - 100
  opacity: number; // 0 - 100
  /** Curve used when moving INTO this keyframe from the previous one. */
  easing?: KeyframeEasing;
}

export type KeyframeEasing = 'linear' | 'ease_in' | 'ease_out' | 'ease_in_out';

export type ClipBlendMode =
  | 'normal'
  | 'screen'
  | 'multiply'
  | 'overlay'
  | 'add'
  | 'lighter'
  | 'darken'
  | 'lighten';

export interface ChromaKeySettings {
  enabled: boolean;
  keyColor: string; // Hex e.g. '#00b140'
  similarity: number; // 0 to 100
  smoothness: number; // 0 to 100
  edgeFeather: number; // 0 to 100
  spillSuppression: number; // 0 to 100
}

export type ClipMaskShape = 'none' | 'circle' | 'rectangle' | 'polygon';

export interface MaskPoint {
  x: number; // 0 to 1 normalized within mask box
  y: number; // 0 to 1 normalized within mask box
}

export interface ClipMaskSettings {
  shape: ClipMaskShape;
  centerX: number; // 0 to 100 (%)
  centerY: number; // 0 to 100 (%)
  width: number; // 5 to 150 (%)
  height: number; // 5 to 150 (%)
  rotation: number; // -180 to 180 (deg)
  cornerRadius: number; // 0 to 50 (%)
  feather: number; // 0 to 100
  opacity: number; // 0 to 100
  invert: boolean;
  polygonPoints?: MaskPoint[];
}

export interface ClipKeyframe {
  id: string;
  time: number; // seconds relative to clip start (0 .. clipDuration)
  positionX: number; // -100 to 100 (% offset)
  positionY: number; // -100 to 100 (% offset)
  scale: number; // 20 to 250 (%)
  rotation: number; // -180 to 180 (deg)
  opacity: number; // 0 to 100 (%)
  easing?: KeyframeEasing;
  maskCenterX?: number;
  maskCenterY?: number;
  maskWidth?: number;
  maskHeight?: number;
  maskRotation?: number;
  maskFeather?: number;
  maskOpacity?: number;
}

/** Quarter-turn rotation applied to a clip's picture (clockwise). */
export type ClipRotation = 0 | 90 | 180 | 270;

/** Edge crop as fractions of the frame (0 = no crop). Cropped edges are left empty. */
export interface ClipCrop {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface VideoClip {
  id: string;
  name: string;
  sourceType: 'video' | 'image' | 'procedural' | 'sequence';
  nestedSequenceId?: string;
  track?: VideoTrackId; // Defaults to 'V1' (sequential); 'V2', 'V3', 'V4' are overlay tracks
  groupId?: string;
  startTime?: number; // Timeline start seconds for V2/V3/V4 overlay clips
  opacity?: number; // 0 - 100 (default 100)
  scale?: number; // 25 - 100 (default 100, useful for PiP on overlay tracks)
  blendMode?: ClipBlendMode;
  blendIntensity?: number; // 0 - 100 (default 100)
  chromaKey?: ChromaKeySettings;
  mask?: ClipMaskSettings;
  mediaId?: string;
  srcUrl?: string;
  mediaStorageStatus?: 'persisted' | 'session_only_too_large' | 'session_only_error' | 'missing';
  mediaFileName?: string;
  mediaFileSizeBytes?: number;
  proceduralSceneId?: ProceduralSceneId;
  thumbnailUrl: string;
  originalDuration: number; // seconds
  trimStart: number; // seconds inside original media
  trimEnd: number; // seconds inside original media
  speed: number; // 0.25 to 4.0
  filter: FilterPresetId;
  filterIntensity: number; // 0 - 100
  colorGrade?: ColorGradingSettings;
  transitionIn: TransitionType;
  transitionDuration: number; // seconds (0.15 - 2.0)
  transitionIntensity?: number; // 0 - 100 (default 75)
  transitionDirection?: TransitionDirection;
  volume: number; // 0 - 100
  animeFx: AnimeEffectSettings;
  keyframes?: ClipKeyframe[];
  motionTrackAttachment?: MotionTrackAttachment;
  /** Edit tools: mirror left-right. */
  mirror?: boolean;
  /** Edit tools: flip upside down. */
  flipVertical?: boolean;
  /** Edit tools: clockwise quarter turns (default 0). */
  rotation?: ClipRotation;
  /** Edit tools: edge crop (default none). */
  crop?: ClipCrop;
  /**
   * Freeze frame: when set, the clip shows this media second as a still picture for its
   * whole length (trimStart..trimEnd only sets the length) and is silent.
   */
  freezeAt?: number;
}

export type MotionTrackAlgorithm = 'ncc' | 'sad';

export type MotionTrackStatus =
  | 'idle'
  | 'tracking'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MotionTrackPoint {
  time: number; // seconds relative to clip start (0 .. clipDuration)
  x: number; // normalized 0..1 frame X
  y: number; // normalized 0..1 frame Y
  confidence: number; // 0..1 deterministic NCC/SAD score (1.0 for manual)
  manual?: boolean;
  failed?: boolean;
  failureReason?: string;
}

export interface MotionTrackRegion {
  centerX: number; // normalized 0..1
  centerY: number; // normalized 0..1
  patchRadiusNorm: number; // 0.04..0.18 of min(width, height)
  searchRadiusNorm: number; // 0.08..0.32 of min(width, height)
}

export interface MotionTrackData {
  id: string;
  clipId: string;
  name: string;
  algorithm: MotionTrackAlgorithm;
  region: MotionTrackRegion;
  sampleFps: number; // 10..30
  confidenceThreshold: number; // 0.25..0.9
  anchorTime: number; // clip-local seconds where tracking begins
  points: MotionTrackPoint[];
  status: MotionTrackStatus;
  failureReason?: string;
  lastTrackedTime?: number;
  createdAt: number;
  updatedAt: number;
}

export interface MotionTrackAttachment {
  trackId: string;
  offsetX: number; // -50..50 (% of canvas width)
  offsetY: number; // -50..50 (% of canvas height)
  smoothing?: number; // 0..100
}

export type StickerPresetId =
  | 'target_reticle'
  | 'arrow_pointer'
  | 'hit_marker'
  | 'crown_gold'
  | 'spark_star'
  | 'bolt_violet'
  | 'neon_badge'
  | 'censor_blur';

export interface StickerOverlay {
  id: string;
  presetId: StickerPresetId;
  name: string;
  startTime: number; // timeline seconds
  duration: number; // seconds
  xPercent: number; // 0..100
  yPercent: number; // 0..100
  scale: number; // 20..250 (%)
  rotation: number; // -180..180 deg
  opacity: number; // 0..100
  color?: string;
  label?: string;
  motionTrackAttachment?: MotionTrackAttachment;
}

export type TextStylePreset = 'subtitle' | 'neon' | 'manga' | 'killfeed';
export type TextAnimationType =
  | 'none'
  | 'fade'
  | 'pop'
  | 'slide_up'
  | 'typewriter'
  | 'glow_pulse';

/** Entrance/exit motions for text (Phase 2). An exit plays its entrance in reverse. */
export type TextMotionType =
  | 'none'
  | 'fade'
  | 'pop'
  | 'zoom'
  | 'slide_up'
  | 'slide_down'
  | 'slide_left'
  | 'slide_right'
  | 'rotate'
  | 'bounce'
  | 'typewriter'
  // Stage 4 part 3
  | 'spin'
  | 'stamp'
  | 'swing'
  | 'flicker';

export interface TextAnimationPhase {
  type: TextMotionType;
  /** Seconds; defaults per type when omitted. */
  duration?: number;
}

/** Effects that run for the whole time the text is on screen. */
export type TextLoopAnimationType = 'none' | 'glow_pulse' | 'float' | 'pulse' | 'shake' | 'wiggle' | 'flicker';

/**
 * Transform keyframe for text. Same value ranges and easing as ClipKeyframe so the
 * same editors and interpolation rules apply.
 */
export interface TextKeyframe {
  id: string;
  time: number; // seconds relative to the text's start (0 .. duration)
  positionX: number; // -100 to 100 (% of frame width, added to the text's position)
  positionY: number; // -100 to 100 (% of frame height)
  scale: number; // 20 to 250 (%)
  rotation: number; // -180 to 180 (deg)
  opacity: number; // 0 to 100 (%)
  easing?: KeyframeEasing;
}

export interface TextOverlay {
  id: string;
  text: string;
  track?: TextTrackId; // Defaults to 'T1'; supports 'T1' and 'T2'
  groupId?: string;
  startTime: number; // timeline seconds
  duration: number; // seconds
  stylePreset: TextStylePreset;
  color: string;
  fontSize: number; // relative px scale 20 - 120
  positionY: 'top' | 'center' | 'bottom';
  yPercent?: number; // optional fine vertical % (10 - 90)
  xPercent?: number; // optional fine horizontal % (5 - 95)
  textAlign?: 'left' | 'center' | 'right';
  /** Original single animation setting. Still honoured when the fields below are not set. */
  animation?: TextAnimationType;
  /** Phase 2 (optional): entrance, exit and looping effect; each overrides `animation` for its part. */
  animationIn?: TextAnimationPhase;
  animationOut?: TextAnimationPhase;
  loopAnimation?: TextLoopAnimationType;
  /** Phase 2 (optional): custom motion keyframes. */
  keyframes?: TextKeyframe[];
  motionTrackAttachment?: MotionTrackAttachment;
  /** Stage 4 (optional): per-text look on top of the style preset. Absent = preset look. */
  style?: TextStyleSettings;
}

/**
 * Optional per-text styling (Stage 4). Every field is optional; a missing field keeps the
 * preset's own look. Sizes are reference pixels at 720 px frame width, like fontSize.
 */
export interface TextStyleSettings {
  bold?: boolean;
  outlineWidth?: number; // 0 to 12 (0 = preset default)
  outlineColor?: string; // #rrggbb
  shadow?: number; // 0 to 100 (drop shadow strength)
  shadowColor?: string;
  glow?: number; // 0 to 100
  glowColor?: string;
  backgroundColor?: string; // box behind the text
  backgroundOpacity?: number; // 0 to 100
  letterSpacing?: number; // -5 to 30
  lineHeight?: number; // 80 to 200 (% of the preset's line spacing)
  rotation?: number; // -180 to 180 (deg, added to animation/keyframe rotation)
  /** Font id from src/data/textFonts.ts; absent = the preset's own font. */
  font?: string;
}

export type BuiltinTrackId =
  | 'phonk_drive'
  | 'shibuya_synth'
  | 'boss_rush'
  | 'lofi_sakura'
  | 'sfx_whoosh'
  | 'sfx_slash'
  | 'sfx_impact'
  | 'sfx_glitch';

export interface AudioClip {
  id: string;
  name: string;
  sourceType: 'builtin' | 'file';
  track?: AudioTrackId; // Defaults to 'A1'; supports 'A1', 'A2', and 'A3'
  groupId?: string;
  mediaId?: string;
  builtinTrackId?: BuiltinTrackId;
  srcUrl?: string;
  mediaStorageStatus?: 'persisted' | 'session_only_too_large' | 'session_only_error' | 'missing';
  mediaFileName?: string;
  mediaFileSizeBytes?: number;
  startTime: number; // timeline seconds
  duration: number; // timeline duration seconds
  originalDuration?: number; // full source media duration in seconds
  trimStart?: number; // seconds inside source audio (default 0)
  trimEnd?: number; // seconds inside source audio (default originalDuration/duration)
  speed?: number; // playback speed 0.5 - 2.0 (default 1)
  solo?: boolean; // track/clip solo toggle
  waveformPeaks?: number[]; // normalized real decoded waveform peaks (0..1)
  volume: number; // 0 - 100
  muted?: boolean;
  duckUnderVoice?: boolean; // auto-duck volume when an audible A3 voice clip plays
  fadeIn?: number; // seconds 0 - 3
  fadeOut?: number; // seconds 0 - 3
}

export interface NestedSequence {
  id: string;
  name: string;
  duration: number;
  thumbnailUrl: string;
  videoClips: VideoClip[];
  vfxLayers?: VfxLayer[];
  textOverlays: TextOverlay[];
  audioClips: AudioClip[];
  motionTracks?: MotionTrackData[];
  stickerOverlays?: StickerOverlay[];
}

export interface Project {
  id: string;
  title: string;
  updatedAt: number;
  aspectRatio: AspectRatio;
  coverImage: string;
  category: 'custom' | 'anime' | 'template';
  videoClips: VideoClip[];
  vfxLayers?: VfxLayer[];
  textOverlays: TextOverlay[];
  audioClips: AudioClip[];
  motionTracks?: MotionTrackData[];
  stickerOverlays?: StickerOverlay[];
  lockedTracks?: TimelineTrackId[];
  extraTracks?: TimelineTrackId[];
  nestedSequences?: NestedSequence[];
}

export interface AnimePresetItem {
  id: string;
  title: string;
  subtitle: string;
  durationLabel: string;
  coverImage: string;
  sceneId: ProceduralSceneId;
  filter: FilterPresetId;
  animeFx: AnimeEffectSettings;
  colorGrade?: ColorGradingSettings;
  sampleText: string;
  trackId: BuiltinTrackId;
}

export interface AnimeColorGradePreset {
  id: string;
  title: string;
  category: 'Neon' | 'Cel' | 'Moody' | 'Warm' | 'Retro';
  description: string;
  swatch: string;
  filter: FilterPresetId;
  filterIntensity: number;
  colorGrade: ColorGradingSettings;
}

export interface UserPreset {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  filter: FilterPresetId;
  filterIntensity: number;
  colorGrade: ColorGradingSettings;
  animeFx?: AnimeEffectSettings;
  includeAnimeFx?: boolean;
}

export interface TemplatePresetItem {
  id: string;
  title: string;
  subtitle: string;
  aspectRatio: AspectRatio;
  clipCount: number;
  durationLabel: string;
  coverImage: string;
  buildProject: () => Project;
}

export type EditorToolTab =
  | 'trim'
  | 'motion'
  | 'tracking'
  | 'speed'
  | 'filters'
  | 'transitions'
  | 'anime'
  | 'text'
  | 'audio';

export type SelectedItem =
  | { kind: 'video'; id: string }
  | { kind: 'vfx'; id: string }
  | { kind: 'text'; id: string }
  | { kind: 'audio'; id: string }
  | null;
