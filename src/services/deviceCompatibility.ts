import { audioEngine } from './audioEngine';
import { getCanvasResolution } from './videoCompositor';

export type SupportState = 'supported' | 'maybe' | 'unsupported';

export interface CodecSupportItem {
  label: string;
  mime: string;
  playback: SupportState;
  recording: boolean;
}

export interface StorageStats {
  supported: boolean;
  quotaMb: number | null;
  usageMb: number | null;
  availableMb: number | null;
  indexedDbAvailable: boolean;
  localStorageAvailable: boolean;
}

export interface DeviceCompatibilityReport {
  userAgentLabel: string;
  isAndroid: boolean;
  isMobile: boolean;
  canvas2d: boolean;
  captureStream: boolean;
  webAudio: boolean;
  mediaRecorder: boolean;
  wakeLock: boolean;
  videoCodecs: CodecSupportItem[];
  audioCodecs: CodecSupportItem[];
  recommendedExportFormat: {
    supported: boolean;
    mimeType: string;
    ext: 'mp4' | 'webm';
    label: string;
  };
  mp4ExportSupported: boolean;
  webmExportSupported: boolean;
  storage: StorageStats;
}

export type ExportResolution = '480p' | '720p' | '1080p';
export type ExportBitrateQuality = 'data_saver' | 'balanced' | 'high';
export type TestableResolution = ExportResolution;

export interface ExportQuickPreset {
  id: string;
  label: string;
  sub: string;
  resolution: ExportResolution;
  fps: 30 | 60;
  bitrateQuality: ExportBitrateQuality;
}

export const EXPORT_QUICK_PRESETS: ExportQuickPreset[] = [
  {
    id: 'android_fast',
    label: 'Android Fast',
    sub: '480p · 30fps · Saver',
    resolution: '480p',
    fps: 30,
    bitrateQuality: 'data_saver',
  },
  {
    id: 'hd_balanced',
    label: 'HD Balanced',
    sub: '720p · 30fps · Balanced',
    resolution: '720p',
    fps: 30,
    bitrateQuality: 'balanced',
  },
  {
    id: 'reels_shorts',
    label: 'Reels / Shorts',
    sub: '1080p · 30fps · High',
    resolution: '1080p',
    fps: 30,
    bitrateQuality: 'high',
  },
  {
    id: 'action_60',
    label: '60fps Action',
    sub: '720p · 60fps · High',
    resolution: '720p',
    fps: 60,
    bitrateQuality: 'high',
  },
];

export interface RecorderFormatCandidate {
  mimeType: string;
  ext: 'mp4' | 'webm';
  label: string;
  hasAudioCodec: boolean;
}

export interface ExportProfileSelection {
  supported: boolean;
  mimeType: string;
  ext: 'mp4' | 'webm';
  label: string;
  candidates: RecorderFormatCandidate[];
  targetBitrate: number;
  warning: string | null;
  reliabilityLevel: 'standard' | 'demanding' | 'unsupported';
}

export interface RecorderEnvironmentProbe {
  hasMediaRecorder: boolean;
  hasCaptureStream: boolean;
  isTypeSupported: (mime: string) => boolean;
  isAndroid?: boolean;
  isMobile?: boolean;
  deviceMemoryGb?: number | null;
  hardwareConcurrency?: number | null;
}

export interface RecorderLike {
  state: string;
  mimeType?: string;
  start: (timesliceMs?: number) => void;
  stop: () => void;
  requestData?: () => void;
  ondataavailable: ((ev: never) => unknown) | null;
  onerror: ((ev: never) => unknown) | null;
  onstop: ((ev: never) => unknown) | null;
}

export interface LiveSelfTestResult {
  resolution: TestableResolution;
  width: number;
  height: number;
  success: boolean;
  mimeType: string;
  ext: 'mp4' | 'webm';
  bytesProduced: number;
  durationMs: number;
  error?: string;
}

function mapCanPlay(result: string): SupportState {
  if (result === 'probably') return 'supported';
  if (result === 'maybe') return 'maybe';
  return 'unsupported';
}

function detectBrowserLabel(ua: string): { label: string; isAndroid: boolean; isMobile: boolean } {
  const isAndroid = /Android/i.test(ua);
  const isMobile = isAndroid || /iPhone|iPad|iPod|Mobile/i.test(ua);
  if (isAndroid) {
    const chromeMatch = ua.match(/Chrome\/(\d+)/);
    if (chromeMatch) return { label: `Android Chrome ${chromeMatch[1]}`, isAndroid: true, isMobile: true };
    if (/SamsungBrowser/i.test(ua)) return { label: 'Samsung Internet (Android)', isAndroid: true, isMobile: true };
    return { label: 'Android Browser', isAndroid: true, isMobile: true };
  }
  const chromeMatch = ua.match(/Chrome\/(\d+)/);
  if (chromeMatch) return { label: `Chrome ${chromeMatch[1]}`, isAndroid: false, isMobile };
  if (/Firefox\/(\d+)/.test(ua)) return { label: 'Firefox', isAndroid: false, isMobile };
  if (/Safari/i.test(ua)) return { label: 'Safari / WebKit', isAndroid: false, isMobile };
  return { label: 'Standard Browser', isAndroid: false, isMobile };
}

export function getBrowserRecorderProbe(): RecorderEnvironmentProbe {
  const hasMediaRecorder = typeof MediaRecorder !== 'undefined';
  const hasCaptureStream =
    typeof document !== 'undefined' &&
    typeof document.createElement('canvas').captureStream === 'function';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const browser = detectBrowserLabel(ua);
  const navWithMem =
    typeof navigator !== 'undefined'
      ? (navigator as unknown as { deviceMemory?: number; hardwareConcurrency?: number })
      : null;

  return {
    hasMediaRecorder,
    hasCaptureStream,
    isTypeSupported: (mime: string) => {
      if (!hasMediaRecorder || typeof MediaRecorder.isTypeSupported !== 'function') return false;
      try {
        return MediaRecorder.isTypeSupported(mime);
      } catch {
        return false;
      }
    },
    isAndroid: browser.isAndroid,
    isMobile: browser.isMobile,
    deviceMemoryGb:
      navWithMem && typeof navWithMem.deviceMemory === 'number' ? navWithMem.deviceMemory : null,
    hardwareConcurrency:
      navWithMem && typeof navWithMem.hardwareConcurrency === 'number'
        ? navWithMem.hardwareConcurrency
        : null,
  };
}

export function getRecorderFormatCandidates(
  resolution: ExportResolution,
  fps: 30 | 60,
  isMobileOrAndroid = false
): RecorderFormatCandidate[] {
  const highDemand = resolution === '1080p' || fps === 60;

  if (highDemand) {
    // At 1080p or 60 FPS, H.264 Level 3.0 (avc1.42E01E) often exceeds macroblock/bitrate caps
    // and VP9 software encoding can OOM/stall on Android. Prefer Level 4.0/4.2 H.264 and lighter VP8/H264 WebM.
    const mp4HighCandidates: RecorderFormatCandidate[] = [
      { mimeType: 'video/mp4;codecs=avc1.64002a,mp4a.40.2', ext: 'mp4', label: 'MP4 (H.264 High L4.2 + AAC)', hasAudioCodec: true },
      { mimeType: 'video/mp4;codecs=avc1.4d402a,mp4a.40.2', ext: 'mp4', label: 'MP4 (H.264 Main L4.2 + AAC)', hasAudioCodec: true },
      { mimeType: 'video/mp4;codecs=avc1.420028,mp4a.40.2', ext: 'mp4', label: 'MP4 (H.264 L4.0 + AAC)', hasAudioCodec: true },
      { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', ext: 'mp4', label: 'MP4 (H.264 + AAC)', hasAudioCodec: true },
      { mimeType: 'video/mp4;codecs=avc1', ext: 'mp4', label: 'MP4 (H.264)', hasAudioCodec: false },
      { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4 Container', hasAudioCodec: false },
    ];
    const webmHighCandidates: RecorderFormatCandidate[] = isMobileOrAndroid
      ? [
          { mimeType: 'video/webm;codecs=h264,opus', ext: 'webm', label: 'WebM (H.264 + Opus)', hasAudioCodec: true },
          { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm', label: 'WebM (VP8 + Opus)', hasAudioCodec: true },
          { mimeType: 'video/webm;codecs=vp8', ext: 'webm', label: 'WebM (VP8)', hasAudioCodec: false },
          { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'WebM (VP9 + Opus)', hasAudioCodec: true },
          { mimeType: 'video/webm', ext: 'webm', label: 'WebM Container', hasAudioCodec: false },
        ]
      : [
          { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm', label: 'WebM (VP8 + Opus)', hasAudioCodec: true },
          { mimeType: 'video/webm;codecs=h264,opus', ext: 'webm', label: 'WebM (H.264 + Opus)', hasAudioCodec: true },
          { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'WebM (VP9 + Opus)', hasAudioCodec: true },
          { mimeType: 'video/webm;codecs=vp8', ext: 'webm', label: 'WebM (VP8)', hasAudioCodec: false },
          { mimeType: 'video/webm', ext: 'webm', label: 'WebM Container', hasAudioCodec: false },
        ];
    return [...mp4HighCandidates, ...webmHighCandidates];
  }

  return [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4', label: 'MP4 (H.264 + AAC)', hasAudioCodec: true },
    { mimeType: 'video/mp4;codecs=avc1', ext: 'mp4', label: 'MP4 (H.264)', hasAudioCodec: false },
    { mimeType: 'video/mp4', ext: 'mp4', label: 'MP4 Container', hasAudioCodec: false },
    { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'WebM (VP9 + Opus)', hasAudioCodec: true },
    { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm', label: 'WebM (VP8 + Opus)', hasAudioCodec: true },
    { mimeType: 'video/webm;codecs=h264,opus', ext: 'webm', label: 'WebM (H.264 + Opus)', hasAudioCodec: true },
    { mimeType: 'video/webm', ext: 'webm', label: 'WebM Container', hasAudioCodec: false },
  ];
}

export function getTargetBitrateForProfile(
  resolution: ExportResolution,
  fps: 30 | 60,
  isMobileOrAndroid = false,
  bitrateQuality: ExportBitrateQuality = 'balanced'
): number {
  let baseBitrate: number;
  if (resolution === '480p') {
    baseBitrate = fps === 60 ? 1_800_000 : 1_200_000;
  } else if (resolution === '720p') {
    baseBitrate = fps === 60 ? (isMobileOrAndroid ? 3_200_000 : 3_600_000) : 2_500_000;
  } else {
    baseBitrate = fps === 60 ? (isMobileOrAndroid ? 4_800_000 : 6_000_000) : 4_500_000;
  }

  const multiplier =
    bitrateQuality === 'data_saver' ? 0.68 : bitrateQuality === 'high' ? 1.38 : 1;
  return Math.max(600_000, Math.round((baseBitrate * multiplier) / 50_000) * 50_000);
}

export function selectRecorderFormatForProfile(
  resolution: ExportResolution,
  fps: 30 | 60,
  probe: RecorderEnvironmentProbe = getBrowserRecorderProbe(),
  bitrateQuality: ExportBitrateQuality = 'balanced'
): ExportProfileSelection {
  const isMobileOrAndroid = Boolean(probe.isAndroid || probe.isMobile);
  const targetBitrate = getTargetBitrateForProfile(
    resolution,
    fps,
    isMobileOrAndroid,
    bitrateQuality
  );

  if (!probe.hasMediaRecorder) {
    return {
      supported: false,
      mimeType: '',
      ext: 'webm',
      label: 'MediaRecorder unavailable',
      candidates: [],
      targetBitrate,
      warning: 'Live video recording (MediaRecorder) is not supported in this browser.',
      reliabilityLevel: 'unsupported',
    };
  }

  if (!probe.hasCaptureStream) {
    return {
      supported: false,
      mimeType: '',
      ext: 'webm',
      label: 'captureStream() unavailable',
      candidates: [],
      targetBitrate,
      warning: 'Canvas video capture (captureStream) is not supported in this browser.',
      reliabilityLevel: 'unsupported',
    };
  }

  const ordered = getRecorderFormatCandidates(resolution, fps, isMobileOrAndroid);
  const supportedCandidates = ordered.filter((c) => {
    try {
      return probe.isTypeSupported(c.mimeType);
    } catch {
      return false;
    }
  });

  const primary = supportedCandidates[0] ?? null;
  const lowMemDevice =
    typeof probe.deviceMemoryGb === 'number' && probe.deviceMemoryGb > 0 && probe.deviceMemoryGb <= 4;

  let warning: string | null = null;
  let reliabilityLevel: 'standard' | 'demanding' | 'unsupported' = 'standard';

  if (resolution === '1080p' && fps === 60) {
    reliabilityLevel = 'demanding';
    warning = isMobileOrAndroid || lowMemDevice
      ? '1080p @ 60 FPS is not guaranteed by browser codec checks and may exceed mobile memory or hardware encoder limits. If export fails or lags, use 720p @ 30 FPS or run Device Compatibility Check.'
      : 'Browser codec checks do not verify 1080p @ 60 FPS encoder throughput. If recording fails, switch to 720p or 30 FPS.';
  } else if (resolution === '1080p' && (isMobileOrAndroid || lowMemDevice)) {
    reliabilityLevel = 'demanding';
    warning =
      '1080p requires substantial video memory on mobile browsers. Try 720p @ 30 FPS or run Device Compatibility Check if encoding fails.';
  } else if (fps === 60 && (isMobileOrAndroid || lowMemDevice)) {
    reliabilityLevel = 'demanding';
    warning =
      '60 FPS doubles capture and encoder load on mobile devices. Lower to 30 FPS if recording drops frames or fails.';
  } else if (!primary) {
    warning = 'No explicit codec profile matched; using browser default MediaRecorder format.';
  }

  if (primary) {
    return {
      supported: true,
      mimeType: primary.mimeType,
      ext: primary.ext,
      label: primary.label,
      candidates: supportedCandidates,
      targetBitrate,
      warning,
      reliabilityLevel,
    };
  }

  return {
    supported: true,
    mimeType: '',
    ext: 'webm',
    label: 'Browser Default (WebM)',
    candidates: [],
    targetBitrate,
    warning,
    reliabilityLevel,
  };
}

export async function checkMediaCapabilitiesSupport(
  width: number,
  height: number,
  fps: 30 | 60,
  bitrate: number,
  mimeType: string
): Promise<'supported' | 'unsupported' | 'unknown'> {
  if (
    !mimeType ||
    typeof navigator === 'undefined' ||
    !('mediaCapabilities' in navigator) ||
    typeof navigator.mediaCapabilities?.encodingInfo !== 'function'
  ) {
    return 'unknown';
  }
  try {
    const info = await navigator.mediaCapabilities.encodingInfo({
      type: 'record',
      video: {
        contentType: mimeType.split(';')[0] === 'video/mp4' && mimeType.includes('avc1')
          ? mimeType.split(',')[0]
          : mimeType,
        width,
        height,
        bitrate,
        framerate: fps,
      },
    });
    return info.supported ? 'supported' : 'unsupported';
  } catch {
    return 'unknown';
  }
}

export function extractRecorderErrorMessage(
  errOrEvent: unknown,
  resolution: ExportResolution,
  fps: 30 | 60
): string {
  let raw = '';
  if (errOrEvent instanceof Error) {
    raw = errOrEvent.message || errOrEvent.name;
  } else if (errOrEvent && typeof errOrEvent === 'object') {
    const ev = errOrEvent as {
      error?: { name?: string; message?: string };
      message?: string;
      name?: string;
    };
    if (ev.error) {
      raw = [ev.error.name, ev.error.message].filter(Boolean).join(': ');
    } else {
      raw = [ev.name, ev.message].filter(Boolean).join(': ');
    }
  } else if (typeof errOrEvent === 'string') {
    raw = errOrEvent;
  }

  const lower = raw.toLowerCase();
  const profileLabel = `${resolution} @ ${fps} FPS`;

  if (lower.includes('notsupported') || lower.includes('unsupported') || lower.includes('mime')) {
    return `This browser rejected the recording codec for ${profileLabel}${raw ? ` (${raw})` : ''}. Try 720p @ 30 FPS or run Device Compatibility Check.`;
  }
  if (lower.includes('memory') || lower.includes('oom') || lower.includes('alloc') || lower.includes('quota')) {
    return `Device memory was exhausted during ${profileLabel} recording. Switch to 720p @ 30 FPS or 480p @ 30 FPS.`;
  }
  if (lower.includes('encoding') || lower.includes('invalidstate') || lower.includes('stopped immediately')) {
    return `Hardware/browser encoder failed at ${profileLabel}${raw ? ` (${raw})` : ''}. Try 720p @ 30 FPS for reliable mobile export.`;
  }
  if (resolution === '1080p' && fps === 60) {
    return raw
      ? `1080p @ 60 FPS recording failed (${raw}). This device may not sustain 1080p60 encoding — try 1080p @ 30 FPS or 720p @ 30 FPS.`
      : '1080p @ 60 FPS recording failed. This device may not sustain 1080p60 encoding — try 1080p @ 30 FPS or 720p @ 30 FPS.';
  }
  return raw
    ? `MediaRecorder failed at ${profileLabel}: ${raw}. Try 720p @ 30 FPS or 480p @ 30 FPS.`
    : `MediaRecorder encountered an error at ${profileLabel}. Try lowering resolution or FPS.`;
}

function inferContainerExt(mimeType: string | undefined, fallbackExt: 'mp4' | 'webm'): 'mp4' | 'webm' {
  if (!mimeType) return fallbackExt;
  return mimeType.toLowerCase().includes('mp4') ? 'mp4' : 'webm';
}

export function createMediaRecorderWithFallbacks<
  S extends { getVideoTracks: () => unknown[]; getAudioTracks: () => unknown[] } = MediaStream,
  R extends RecorderLike = MediaRecorder,
>(params: {
  videoStream: S;
  audioStream: S | null;
  profile: ExportProfileSelection;
  resolution: ExportResolution;
  fps: 30 | 60;
  combineStreams?: (videoTracks: unknown[], audioTracks: unknown[]) => S;
  createRecorder?: (stream: S, options?: MediaRecorderOptions) => R;
}): {
  recorder: R;
  usedMimeType: string;
  usedExt: 'mp4' | 'webm';
  note: string | null;
  audioMuxed: boolean;
} {
  const {
    videoStream,
    audioStream,
    profile,
    resolution,
    fps,
    combineStreams,
    createRecorder,
  } = params;

  const factory: (stream: S, options?: MediaRecorderOptions) => R =
    createRecorder ??
    ((stream, options) =>
      (options
        ? new MediaRecorder(stream as unknown as MediaStream, options)
        : new MediaRecorder(stream as unknown as MediaStream)) as unknown as R);

  const buildStream: (videoTracks: unknown[], audioTracks: unknown[]) => S =
    combineStreams ??
    ((vt, at) => {
      const ms = new MediaStream();
      (vt as MediaStreamTrack[]).forEach((t) => ms.addTrack(t));
      (at as MediaStreamTrack[]).forEach((t) => ms.addTrack(t));
      return ms as unknown as S;
    });

  const isTrackLive = (t: unknown) => {
    const state = (t as { readyState?: string } | null)?.readyState;
    return state === undefined || state === 'live';
  };

  const getLiveVideoTracks = () => videoStream.getVideoTracks().filter(isTrackLive);
  const getLiveAudioTracks = () =>
    audioStream ? audioStream.getAudioTracks().filter(isTrackLive) : [];

  const initialVideoTracks = getLiveVideoTracks();
  if (initialVideoTracks.length === 0) {
    throw new Error(
      extractRecorderErrorMessage('Video capture track ended before recording started', resolution, fps)
    );
  }
  const hasAudio = getLiveAudioTracks().length > 0;

  let lastError: unknown = null;

  const tryStart = (
    withAudio: boolean,
    candidate: RecorderFormatCandidate | null,
    withBitrate: boolean
  ): R => {
    const vt = getLiveVideoTracks();
    if (vt.length === 0) {
      throw new Error(
        extractRecorderErrorMessage('Video capture track ended before fallback retry', resolution, fps)
      );
    }
    const at = withAudio ? getLiveAudioTracks() : [];
    if (withAudio && at.length === 0) {
      throw new Error('Audio export track ended before recorder start');
    }

    const stream = buildStream(vt, at);
    const options: MediaRecorderOptions | undefined =
      candidate && candidate.mimeType
        ? withBitrate
          ? { mimeType: candidate.mimeType, videoBitsPerSecond: profile.targetBitrate }
          : { mimeType: candidate.mimeType }
        : undefined;

    const rec = factory(stream, options);
    let immediateError: unknown = null;
    rec.onerror = ((ev: unknown) => {
      immediateError = ev ?? new Error('MediaRecorder emitted immediate error.');
    }) as R['onerror'];

    rec.start(200);
    rec.onerror = null;

    if (immediateError || rec.state === 'inactive') {
      throw immediateError instanceof Error
        ? immediateError
        : new Error(
            extractRecorderErrorMessage(
              immediateError ?? 'MediaRecorder stopped immediately on start',
              resolution,
              fps
            )
          );
    }
    return rec;
  };

  if (hasAudio) {
    for (let i = 0; i < profile.candidates.length; i += 1) {
      const candidate = profile.candidates[i];
      try {
        const rec = tryStart(true, candidate, true);
        const usedMimeType = rec.mimeType || candidate.mimeType;
        return {
          recorder: rec,
          usedMimeType,
          usedExt: inferContainerExt(usedMimeType, candidate.ext),
          note:
            i > 0
              ? `Switched to ${candidate.label} because the primary codec rejected ${resolution} @ ${fps} FPS.`
              : null,
          audioMuxed: true,
        };
      } catch (err) {
        lastError = err;
      }

      try {
        const rec = tryStart(true, candidate, false);
        const usedMimeType = rec.mimeType || candidate.mimeType;
        return {
          recorder: rec,
          usedMimeType,
          usedExt: inferContainerExt(usedMimeType, candidate.ext),
          note: `Adjusted ${candidate.label} bitrate to browser default for ${resolution} @ ${fps} FPS compatibility.`,
          audioMuxed: true,
        };
      } catch (err) {
        lastError = err;
      }
    }

    try {
      const rec = tryStart(true, null, false);
      const usedMimeType = rec.mimeType || '';
      return {
        recorder: rec,
        usedMimeType,
        usedExt: inferContainerExt(usedMimeType, 'webm'),
        note:
          profile.candidates.length > 0
            ? 'Used browser default recording codec for compatibility.'
            : null,
        audioMuxed: true,
      };
    } catch (err) {
      lastError = err;
    }
  }

  // Video-only stream path (either no audio tracks or browser rejected audio muxing)
  const audioFallbackNote = hasAudio
    ? 'Exported video stream only (this browser rejected muxing Web Audio tracks).'
    : null;

  for (let i = 0; i < profile.candidates.length; i += 1) {
    const candidate = profile.candidates[i];
    try {
      const rec = tryStart(false, candidate, true);
      const usedMimeType = rec.mimeType || candidate.mimeType;
      return {
        recorder: rec,
        usedMimeType,
        usedExt: inferContainerExt(usedMimeType, candidate.ext),
        note:
          audioFallbackNote ??
          (i > 0
            ? `Switched to ${candidate.label} because the primary codec rejected ${resolution} @ ${fps} FPS.`
            : null),
        audioMuxed: false,
      };
    } catch (err) {
      lastError = err;
    }

    try {
      const rec = tryStart(false, candidate, false);
      const usedMimeType = rec.mimeType || candidate.mimeType;
      return {
        recorder: rec,
        usedMimeType,
        usedExt: inferContainerExt(usedMimeType, candidate.ext),
        note:
          audioFallbackNote ??
          `Adjusted ${candidate.label} bitrate to browser default for compatibility.`,
        audioMuxed: false,
      };
    } catch (err) {
      lastError = err;
    }
  }

  try {
    const rec = tryStart(false, null, false);
    const usedMimeType = rec.mimeType || '';
    return {
      recorder: rec,
      usedMimeType,
      usedExt: inferContainerExt(usedMimeType, 'webm'),
      note: audioFallbackNote ?? 'Exported using minimal browser compatibility fallback.',
      audioMuxed: false,
    };
  } catch (err) {
    lastError = err;
  }

  throw new Error(extractRecorderErrorMessage(lastError, resolution, fps));
}

export function detectBestRecorderFormat(): {
  supported: boolean;
  mimeType: string;
  ext: 'mp4' | 'webm';
  label: string;
} {
  const selected = selectRecorderFormatForProfile('720p', 30);
  return {
    supported: selected.supported,
    mimeType: selected.mimeType,
    ext: selected.ext,
    label: selected.label,
  };
}

export async function probeDeviceCompatibility(): Promise<DeviceCompatibilityReport> {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const browser = detectBrowserLabel(ua);

  const testCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  const canvas2d = Boolean(testCanvas && testCanvas.getContext('2d'));
  const captureStream = Boolean(testCanvas && typeof testCanvas.captureStream === 'function');
  const webAudio =
    typeof window !== 'undefined' &&
    Boolean(
      window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    );
  const mediaRecorder = typeof MediaRecorder !== 'undefined';
  const wakeLock = typeof navigator !== 'undefined' && 'wakeLock' in navigator;

  const isRecSupported = (mime: string): boolean => {
    if (!mediaRecorder || typeof MediaRecorder.isTypeSupported !== 'function') return false;
    try {
      return MediaRecorder.isTypeSupported(mime);
    } catch {
      return false;
    }
  };

  const vidEl = typeof document !== 'undefined' ? document.createElement('video') : null;
  const audEl = typeof document !== 'undefined' ? document.createElement('audio') : null;

  const videoCodecSpecs = [
    { label: 'MP4 / H.264 (AVC1)', playbackMime: 'video/mp4; codecs="avc1.42E01E"', recMime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' },
    { label: 'MP4 Container', playbackMime: 'video/mp4', recMime: 'video/mp4' },
    { label: 'WebM / VP9', playbackMime: 'video/webm; codecs="vp9"', recMime: 'video/webm;codecs=vp9,opus' },
    { label: 'WebM / VP8', playbackMime: 'video/webm; codecs="vp8"', recMime: 'video/webm;codecs=vp8,opus' },
    { label: 'WebM Container', playbackMime: 'video/webm', recMime: 'video/webm' },
  ];

  const videoCodecs: CodecSupportItem[] = videoCodecSpecs.map((spec) => ({
    label: spec.label,
    mime: spec.recMime,
    playback: vidEl ? mapCanPlay(vidEl.canPlayType(spec.playbackMime)) : 'unsupported',
    recording: isRecSupported(spec.recMime),
  }));

  const audioCodecSpecs = [
    { label: 'AAC (MP4 Audio)', playbackMime: 'audio/mp4; codecs="mp4a.40.2"', recMime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' },
    { label: 'Opus (WebM Audio)', playbackMime: 'audio/webm; codecs="opus"', recMime: 'audio/webm;codecs=opus' },
    { label: 'MP3 (MPEG Audio)', playbackMime: 'audio/mpeg', recMime: 'audio/mpeg' },
    { label: 'WAV / PCM', playbackMime: 'audio/wav', recMime: 'audio/wav' },
  ];

  const audioCodecs: CodecSupportItem[] = audioCodecSpecs.map((spec) => ({
    label: spec.label,
    mime: spec.recMime,
    playback: audEl ? mapCanPlay(audEl.canPlayType(spec.playbackMime)) : 'unsupported',
    recording: isRecSupported(spec.recMime),
  }));

  const recommendedExportFormat = detectBestRecorderFormat();
  const mp4ExportSupported =
    isRecSupported('video/mp4') ||
    isRecSupported('video/mp4;codecs=avc1') ||
    isRecSupported('video/mp4;codecs=avc1.42E01E,mp4a.40.2');
  const webmExportSupported =
    isRecSupported('video/webm') ||
    isRecSupported('video/webm;codecs=vp8,opus') ||
    isRecSupported('video/webm;codecs=vp9,opus');

  let localStorageAvailable = false;
  try {
    const k = '__eeg_probe__';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    localStorageAvailable = true;
  } catch {
    localStorageAvailable = false;
  }

  const indexedDbAvailable = typeof indexedDB !== 'undefined';

  let quotaMb: number | null = null;
  let usageMb: number | null = null;
  let availableMb: number | null = null;
  let storageApiSupported = false;

  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      storageApiSupported = true;
      if (typeof est.quota === 'number') {
        quotaMb = Math.round(est.quota / (1024 * 1024));
      }
      if (typeof est.usage === 'number') {
        usageMb = Math.round(est.usage / (1024 * 1024));
      }
      if (quotaMb !== null && usageMb !== null) {
        availableMb = Math.max(0, quotaMb - usageMb);
      }
    } catch {
      // Ignore restricted storage estimate
    }
  }

  return {
    userAgentLabel: browser.label,
    isAndroid: browser.isAndroid,
    isMobile: browser.isMobile,
    canvas2d,
    captureStream,
    webAudio,
    mediaRecorder,
    wakeLock,
    videoCodecs,
    audioCodecs,
    recommendedExportFormat,
    mp4ExportSupported,
    webmExportSupported,
    storage: {
      supported: storageApiSupported,
      quotaMb,
      usageMb,
      availableMb,
      indexedDbAvailable,
      localStorageAvailable,
    },
  };
}

export async function runLiveExportSelfTest(
  resolution: TestableResolution
): Promise<LiveSelfTestResult> {
  const { width, height } = getCanvasResolution('9:16', resolution);
  const start = performance.now();
  const profile = selectRecorderFormatForProfile(resolution, 30);

  if (!profile.supported) {
    return {
      resolution,
      width,
      height,
      success: false,
      mimeType: '',
      ext: 'webm',
      bytesProduced: 0,
      durationMs: Math.round(performance.now() - start),
      error: profile.label,
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      resolution,
      width,
      height,
      success: false,
      mimeType: '',
      ext: 'webm',
      bytesProduced: 0,
      durationMs: Math.round(performance.now() - start),
      error: 'Canvas 2D context unavailable',
    };
  }

  let videoStream: MediaStream | null = null;
  let audioStream: MediaStream | null = null;

  try {
    audioEngine.unlockAudio();
    audioEngine.startExportKeepalive();
    videoStream = canvas.captureStream(30);
    audioStream = audioEngine.createExportStream();

    const { recorder, usedExt, usedMimeType } = createMediaRecorderWithFallbacks({
      videoStream,
      audioStream,
      profile,
      resolution,
      fps: 30,
    });

    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const donePromise = new Promise<Blob>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        reject(new Error('Recorder stop timeout'));
      }, 2500);
      recorder.onerror = (ev) => {
        window.clearTimeout(timeout);
        reject(new Error(extractRecorderErrorMessage(ev, resolution, 30)));
      };
      recorder.onstop = () => {
        window.clearTimeout(timeout);
        resolve(new Blob(chunks, { type: recorder.mimeType || usedMimeType || 'video/webm' }));
      };
    });

    // Draw ~240ms of synthetic test frames
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = '#08070d';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#8b5cf6';
      ctx.fillRect((i * 40) % width, height * 0.4, 80, 80);
      await new Promise((r) => window.setTimeout(r, 40));
    }

    if (recorder.state === 'recording') {
      recorder.stop();
    }

    const blob = await donePromise;
    return {
      resolution,
      width,
      height,
      success: blob.size > 0,
      mimeType: recorder.mimeType || usedMimeType || 'browser-default',
      ext: usedExt,
      bytesProduced: blob.size,
      durationMs: Math.round(performance.now() - start),
      error: blob.size === 0 ? '0 bytes recorded' : undefined,
    };
  } catch (err) {
    return {
      resolution,
      width,
      height,
      success: false,
      mimeType: profile.mimeType,
      ext: profile.ext,
      bytesProduced: 0,
      durationMs: Math.round(performance.now() - start),
      error: err instanceof Error ? err.message : 'Self-test failed',
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    audioEngine.stopExportKeepalive();
    if (videoStream) videoStream.getTracks().forEach((t) => t.stop());
    if (audioStream) audioStream.getTracks().forEach((t) => t.stop());
  }
}
