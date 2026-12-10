/**
 * Codec and container selection for the frame-accurate export engine.
 *
 * The device is asked, for the exact width, height, frame rate and bitrate chosen, which codecs
 * it can really encode. The first working rung of a fixed ladder is used:
 *
 *   1. MP4: H.264 High, then Main, then Baseline + AAC-LC
 *   2. WebM: VP9, then VP8 + Opus  (used when the device lacks H.264 or AAC, owner decision 4:
 *      WebM rather than an MP4 with Opus audio that some players refuse)
 *   3. none: the browser has no WebCodecs, so the old real-time engine must be used
 *
 * Nothing is faked: if 1080p60 cannot be encoded, the plan says so and suggests real options.
 */

export type ExportResolution = '480p' | '720p' | '1080p';
export type ExportFps = 30 | 60;
export type ExportBitrateQuality = 'data_saver' | 'balanced' | 'high';
export type ExportContainer = 'mp4' | 'webm';

/** Approved starting bitrates (owner decision 5) for the "balanced" (Std) setting, bits/s. */
export const BASE_VIDEO_BITRATES: Record<ExportResolution, Record<ExportFps, number>> = {
  // 480p (Stage 1): scaled from 720p by pixel count (0.44x), rounded up for fast-motion gaming clips.
  '480p': { 30: 2_500_000, 60: 3_800_000 },
  '720p': { 30: 5_000_000, 60: 7_500_000 },
  '1080p': { 30: 8_000_000, 60: 12_000_000 },
};
export const BITRATE_SCALE: Record<ExportBitrateQuality, number> = {
  data_saver: 0.6,
  balanced: 1,
  high: 1.5,
};
export const AUDIO_BITRATE = 192_000;
export const AUDIO_SAMPLE_RATE = 48_000;
export const AUDIO_CHANNELS = 2;

export function videoBitrateFor(res: ExportResolution, fps: ExportFps, quality: ExportBitrateQuality = 'balanced'): number {
  return Math.round(BASE_VIDEO_BITRATES[res][fps] * BITRATE_SCALE[quality]);
}

/** H.264 level per profile so the encoder accepts the size and frame rate (both orientations). */
const AVC_LEVEL_HEX: Record<ExportResolution, Record<ExportFps, string>> = {
  '480p': { 30: '1F', 60: '1F' }, // 3.1 (854x480 is 1620 macroblocks; 30 fps already exceeds level 3.0)
  '720p': { 30: '1F', 60: '20' }, // 3.1, 3.2
  '1080p': { 30: '28', 60: '2A' }, // 4.0, 4.2
};
const VP9_LEVEL: Record<ExportResolution, Record<ExportFps, string>> = {
  '480p': { 30: '30', 60: '31' },
  '720p': { 30: '31', 60: '40' },
  '1080p': { 30: '40', 60: '41' },
};

export interface VideoCandidate {
  container: ExportContainer;
  codec: string;
  label: string;
}

export function videoCandidates(res: ExportResolution, fps: ExportFps): VideoCandidate[] {
  const lvl = AVC_LEVEL_HEX[res][fps];
  return [
    { container: 'mp4', codec: `avc1.6400${lvl}`, label: 'H.264 High' },
    { container: 'mp4', codec: `avc1.4D00${lvl}`, label: 'H.264 Main' },
    { container: 'mp4', codec: `avc1.42E0${lvl}`, label: 'H.264 Baseline' },
    { container: 'webm', codec: `vp09.00.${VP9_LEVEL[res][fps]}.08`, label: 'VP9' },
    { container: 'webm', codec: 'vp8', label: 'VP8' },
  ];
}

export const AUDIO_CODEC_FOR: Record<ExportContainer, { codec: string; label: string }> = {
  mp4: { codec: 'mp4a.40.2', label: 'AAC' },
  webm: { codec: 'opus', label: 'Opus' },
};

export interface ExportProfile {
  resolution: ExportResolution;
  fps: ExportFps;
  width: number;
  height: number;
  bitrateQuality?: ExportBitrateQuality;
  /** Whether the timeline has any sound; a silent timeline needs no audio encoder. */
  hasAudio: boolean;
}

export interface ExportPlan {
  container: ExportContainer;
  video: VideoEncoderConfig & { label: string };
  audio: (AudioEncoderConfig & { label: string }) | null;
  /** Shown to the user before export, e.g. "MP4 · H.264 High + AAC · 1920×1080 · 60 fps". */
  description: string;
  /** Why a lower rung was used, if one was. */
  notes: string[];
}

export type PlanResult =
  | { ok: true; plan: ExportPlan }
  | { ok: false; reason: 'no-webcodecs' | 'unsupported-profile'; message: string };

/** Probes are injectable so the ladder logic can be tested without a browser. */
export interface CodecProbe {
  hasWebCodecs: boolean;
  video(config: VideoEncoderConfig): Promise<boolean>;
  audio(config: AudioEncoderConfig): Promise<boolean>;
}

export const browserCodecProbe: CodecProbe = {
  hasWebCodecs: typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined',
  async video(config) {
    try {
      return (await VideoEncoder.isConfigSupported(config)).supported === true;
    } catch {
      return false;
    }
  },
  async audio(config) {
    if (typeof AudioEncoder === 'undefined') return false;
    try {
      return (await AudioEncoder.isConfigSupported(config)).supported === true;
    } catch {
      return false;
    }
  },
};

export async function chooseExportPlan(profile: ExportProfile, probe: CodecProbe = browserCodecProbe): Promise<PlanResult> {
  if (!probe.hasWebCodecs) {
    return {
      ok: false,
      reason: 'no-webcodecs',
      message: 'This browser cannot encode video frame by frame. Compatibility mode (the previous real-time export) will be used.',
    };
  }
  const bitrate = videoBitrateFor(profile.resolution, profile.fps, profile.bitrateQuality);
  const notes: string[] = [];
  const audioOk = new Map<ExportContainer, boolean>();
  const audioConfig = (container: ExportContainer): AudioEncoderConfig => ({
    codec: AUDIO_CODEC_FOR[container].codec,
    sampleRate: AUDIO_SAMPLE_RATE,
    numberOfChannels: AUDIO_CHANNELS,
    bitrate: AUDIO_BITRATE,
  });
  const canAudio = async (container: ExportContainer) => {
    if (!profile.hasAudio) return true;
    if (!audioOk.has(container)) audioOk.set(container, await probe.audio(audioConfig(container)));
    return audioOk.get(container)!;
  };

  for (const cand of videoCandidates(profile.resolution, profile.fps)) {
    if (!(await canAudio(cand.container))) {
      if (cand.container === 'mp4' && !notes.some((n) => n.startsWith('AAC'))) {
        notes.push('AAC audio encoding is not available on this device, so the file will be WebM (VP9/VP8 + Opus).');
      }
      continue;
    }
    for (const hardwareAcceleration of ['prefer-hardware', 'no-preference'] as const) {
      const config: VideoEncoderConfig = {
        codec: cand.codec,
        width: profile.width,
        height: profile.height,
        framerate: profile.fps,
        bitrate,
        bitrateMode: 'variable',
        latencyMode: 'quality',
        hardwareAcceleration,
        ...(cand.container === 'mp4' ? { avc: { format: 'avc' as const } } : {}),
      };
      if (await probe.video(config)) {
        if (cand.label !== 'H.264 High' && cand.container === 'mp4') notes.push(`${cand.label} is used because H.264 High is not available at this size and frame rate.`);
        if (cand.container === 'webm' && !notes.some((n) => n.startsWith('AAC'))) {
          notes.push('H.264 encoding is not available at this size and frame rate, so the file will be WebM.');
        }
        const audio = profile.hasAudio
          ? { ...audioConfig(cand.container), label: AUDIO_CODEC_FOR[cand.container].label }
          : null;
        return {
          ok: true,
          plan: {
            container: cand.container,
            video: { ...config, label: cand.label },
            audio,
            description: `${cand.container.toUpperCase()} · ${cand.label}${audio ? ` + ${audio.label}` : ''} · ${profile.width}×${profile.height} · ${profile.fps} fps`,
            notes,
          },
        };
      }
    }
  }
  return {
    ok: false,
    reason: 'unsupported-profile',
    message: `This device cannot encode ${profile.resolution} at ${profile.fps} fps. Try ${profile.fps === 60 ? `${profile.resolution} at 30 fps` : '720p'} instead.`,
  };
}
