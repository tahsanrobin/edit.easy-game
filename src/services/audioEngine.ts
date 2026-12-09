import type { AudioClip, BuiltinTrackId } from '../types/editor';
import { BUILTIN_AUDIO_TRACKS } from '../data/presets';
import {
  computeAudioDuckingMultiplier,
  computeAudioFadeMultiplier,
  computeAudioMediaTime,
  getAudioEffectiveDuration,
  getAudioSpeed,
  getAudioTrimStart,
  isAudioClipAudible,
} from './audioWaveform';
import { scheduleSfx, scheduleSynthBeat } from './synthVoices';

export interface ExportDestinationLike {
  stream: {
    getAudioTracks: () => Array<{ readyState?: string }>;
  };
}

export function isExportDestinationLive(dest: ExportDestinationLike | null): boolean {
  if (!dest) return false;
  try {
    const tracks = dest.stream.getAudioTracks();
    return tracks.length > 0 && tracks.some((t) => t.readyState !== 'ended');
  } catch {
    return false;
  }
}

/**
 * Multi-track Web Audio API synthesizer & audio-file playback manager.
 * Supports simultaneous A1 + A2 playback, trim, speed, solo, mute, fade-in/fade-out envelopes, SFX, and MediaStream export routing.
 */
export class StudioAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private exportDestination: MediaStreamAudioDestinationNode | null = null;
  private activeFileAudios = new Map<string, HTMLAudioElement>();
  private audioElementUrls = new Map<string, string>();
  private activeMediaSources = new Map<string, MediaElementAudioSourceNode>();
  private clipGainNodes = new Map<string, GainNode>();
  private connectedAudioElements = new WeakSet<HTMLAudioElement>();
  private attachedVideoElements = new WeakSet<HTMLVideoElement>();
  private exportKeepaliveOsc: OscillatorNode | null = null;
  private exportKeepaliveGain: GainNode | null = null;
  private synthTimer: number | null = null;
  private lastStepMap = new Map<string, number>();
  private isMuted = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isMuted ? 0 : 1;

      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -3;
      this.limiter.knee.value = 12;
      this.limiter.ratio.value = 6;
      this.limiter.attack.value = 0.003;
      this.limiter.release.value = 0.15;

      this.masterGain.connect(this.limiter);
      this.limiter.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public unlockAudio() {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.02);
    }
  }

  public attachVideoElement(video: HTMLVideoElement) {
    if (this.attachedVideoElements.has(video)) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    try {
      const source = ctx.createMediaElementSource(video);
      source.connect(this.masterGain);
      this.attachedVideoElements.add(video);
    } catch {
      // Ignore if media element cannot be routed into Web Audio (falls back to native element output)
    }
  }

  public createExportStream(): MediaStream | null {
    const ctx = this.ensureContext();
    const outNode = this.limiter ?? this.masterGain;
    if (!ctx || !outNode) return null;
    if (this.exportDestination && isExportDestinationLive(this.exportDestination)) {
      return this.exportDestination.stream;
    }
    if (this.exportDestination) {
      try {
        outNode.disconnect(this.exportDestination);
      } catch {
        // Ignore if destination was already disconnected
      }
      this.exportDestination = null;
    }
    const freshDest = ctx.createMediaStreamDestination();
    outNode.connect(freshDest);
    this.exportDestination = freshDest;
    return freshDest.stream;
  }

  public startExportKeepalive() {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || this.exportKeepaliveOsc) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start();
      this.exportKeepaliveOsc = osc;
      this.exportKeepaliveGain = gain;
    } catch {
      // Ignore if keepalive creation fails
    }
  }

  public stopExportKeepalive() {
    if (this.exportKeepaliveOsc) {
      try {
        this.exportKeepaliveOsc.stop();
        this.exportKeepaliveOsc.disconnect();
      } catch {
        // Ignore
      }
      this.exportKeepaliveOsc = null;
    }
    if (this.exportKeepaliveGain) {
      try {
        this.exportKeepaliveGain.disconnect();
      } catch {
        // Ignore
      }
      this.exportKeepaliveGain = null;
    }
  }

  private computeFadeMultiplier(
    clip: AudioClip,
    currentTime: number,
    effectiveDuration: number
  ): number {
    return computeAudioFadeMultiplier(clip, currentTime, effectiveDuration);
  }

  private disposeClipAudio(id: string) {
    const el = this.activeFileAudios.get(id);
    if (el) {
      try {
        if (!el.paused) el.pause();
        el.removeAttribute('src');
        el.load();
      } catch {
        // Ignore cleanup errors
      }
      this.activeFileAudios.delete(id);
    }
    this.audioElementUrls.delete(id);

    const srcNode = this.activeMediaSources.get(id);
    if (srcNode) {
      try {
        srcNode.disconnect();
      } catch {
        // Ignore
      }
      this.activeMediaSources.delete(id);
    }

    const gainNode = this.clipGainNodes.get(id);
    if (gainNode) {
      try {
        gainNode.disconnect();
      } catch {
        // Ignore
      }
      this.clipGainNodes.delete(id);
    }
  }

  private triggerSfx(trackId: BuiltinTrackId, volumeNorm: number) {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || volumeNorm <= 0.01) return;
    scheduleSfx(ctx, this.masterGain, trackId, volumeNorm, ctx.currentTime);
  }

  public triggerSynthBeat(trackId: BuiltinTrackId, step: number, volumeNorm: number) {
    if (trackId.startsWith('sfx_')) {
      if (step === 0) {
        this.triggerSfx(trackId, volumeNorm);
      }
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain || volumeNorm <= 0.01) return;
    scheduleSynthBeat(ctx, this.masterGain, trackId, step, volumeNorm, ctx.currentTime);
  }

  public syncPlayback(isPlaying: boolean, currentTime: number, audioClips: AudioClip[]) {
    if (!isPlaying) {
      this.stopAll();
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;

    // 1. Handle Builtin Synth & SFX Tracks across A1 and A2 simultaneously
    const activeBuiltinIds = new Set<string>();
    for (const clip of audioClips) {
      if (clip.sourceType !== 'builtin' || !clip.builtinTrackId) continue;
      const effectiveDur = getAudioEffectiveDuration(clip);
      const inRange =
        currentTime >= clip.startTime && currentTime <= clip.startTime + effectiveDur;
      if (!inRange) continue;

      activeBuiltinIds.add(clip.id);
      const trackMeta = BUILTIN_AUDIO_TRACKS.find((t) => t.id === clip.builtinTrackId);
      const bpm = trackMeta?.bpm ?? 128;
      const stepDuration = 60 / bpm / 4;
      const speed = getAudioSpeed(clip);
      const trimStart = getAudioTrimStart(clip);
      const elapsedSource = trimStart + Math.max(0, currentTime - clip.startTime) * speed;
      const stepIndex = Math.floor(elapsedSource / stepDuration);
      const prevStep = this.lastStepMap.get(clip.id) ?? -1;

      if (stepIndex !== prevStep) {
        this.lastStepMap.set(clip.id, stepIndex);
        const audible = isAudioClipAudible(clip, audioClips);
        if (!audible) continue;
        const fade = this.computeFadeMultiplier(clip, currentTime, effectiveDur);
        const duck = computeAudioDuckingMultiplier(clip, currentTime, audioClips);
        const effectiveVol = (clip.volume / 100) * fade * duck;
        if (effectiveVol <= 0.005) continue;

        if (clip.builtinTrackId.startsWith('sfx_')) {
          if (prevStep === -1 && currentTime - clip.startTime < Math.min(effectiveDur, 0.5)) {
            this.triggerSfx(clip.builtinTrackId, effectiveVol);
          }
        } else {
          this.triggerSynthBeat(clip.builtinTrackId, stepIndex, effectiveVol);
        }
      }
    }

    for (const id of Array.from(this.lastStepMap.keys())) {
      if (!activeBuiltinIds.has(id)) {
        this.lastStepMap.delete(id);
      }
    }

    // 2. Handle Uploaded File Audio Tracks across A1 and A2 with trim, speed, solo, fades & mute
    const projectFileIds = new Set(
      audioClips.filter((c) => c.sourceType === 'file').map((c) => c.id)
    );
    const activeFileIds = new Set<string>();
    for (const clip of audioClips) {
      if (clip.sourceType !== 'file' || !clip.srcUrl) continue;
      const effectiveDur = getAudioEffectiveDuration(clip);
      const inRange =
        currentTime >= clip.startTime && currentTime < clip.startTime + effectiveDur;
      if (!inRange) continue;

      activeFileIds.add(clip.id);

      // Re-create audio element if clip's blob URL changed (e.g. after rehydration)
      if (
        this.activeFileAudios.has(clip.id) &&
        this.audioElementUrls.get(clip.id) !== clip.srcUrl
      ) {
        this.disposeClipAudio(clip.id);
      }

      let audioEl = this.activeFileAudios.get(clip.id);
      if (!audioEl) {
        audioEl = new Audio(clip.srcUrl);
        audioEl.crossOrigin = 'anonymous';
        audioEl.preload = 'auto';
        this.activeFileAudios.set(clip.id, audioEl);
        this.audioElementUrls.set(clip.id, clip.srcUrl);

        if (this.masterGain && !this.connectedAudioElements.has(audioEl)) {
          try {
            const source = ctx.createMediaElementSource(audioEl);
            const clipGain = ctx.createGain();
            source.connect(clipGain);
            clipGain.connect(this.masterGain);
            this.connectedAudioElements.add(audioEl);
            this.activeMediaSources.set(clip.id, source);
            this.clipGainNodes.set(clip.id, clipGain);
          } catch {
            // Fallback to native element output if Web Audio routing fails
          }
        }
      }

      const speed = getAudioSpeed(clip);
      if (Math.abs(audioEl.playbackRate - speed) > 0.02) {
        try {
          audioEl.playbackRate = speed;
        } catch {
          // Ignore unsupported playbackRate ranges
        }
      }

      const audible = isAudioClipAudible(clip, audioClips);
      const fade = audible ? this.computeFadeMultiplier(clip, currentTime, effectiveDur) : 0;
      const duck = audible ? computeAudioDuckingMultiplier(clip, currentTime, audioClips) : 1;
      const effectiveGain = audible
        ? Math.min(1, Math.max(0, (clip.volume / 100) * fade * duck))
        : 0;

      const clipGainNode = this.clipGainNodes.get(clip.id);
      if (clipGainNode) {
        clipGainNode.gain.setTargetAtTime(effectiveGain, ctx.currentTime, 0.015);
        audioEl.muted = false;
        audioEl.volume = 1;
      } else {
        audioEl.muted = this.isMuted || !audible;
        audioEl.volume = effectiveGain;
      }

      const desiredOffset = computeAudioMediaTime(clip, currentTime);
      const maxPlayableOffset =
        Number.isFinite(audioEl.duration) && audioEl.duration > 0.05
          ? Math.max(0, audioEl.duration - 0.03)
          : desiredOffset;
      const clampedOffset = Math.min(desiredOffset, maxPlayableOffset);

      if (
        audioEl.readyState >= 1 &&
        !audioEl.seeking &&
        (Math.abs(audioEl.currentTime - clampedOffset) > 0.12 ||
          (audioEl.ended && clampedOffset < maxPlayableOffset - 0.06))
      ) {
        try {
          audioEl.currentTime = clampedOffset;
        } catch {
          // Ignore seek errors on streaming mobile audio
        }
      }
      if (audioEl.paused && clampedOffset < maxPlayableOffset) {
        audioEl.play().catch(() => {});
      }
    }

    for (const id of Array.from(this.activeFileAudios.keys())) {
      if (!projectFileIds.has(id)) {
        this.disposeClipAudio(id);
      } else if (!activeFileIds.has(id)) {
        const el = this.activeFileAudios.get(id);
        if (el && !el.paused) el.pause();
      }
    }
  }

  public previewTrackSample(trackId: BuiltinTrackId) {
    this.stopPreview();
    this.ensureContext();
    if (trackId.startsWith('sfx_')) {
      this.triggerSfx(trackId, 0.85);
      return;
    }
    let step = 0;
    this.triggerSynthBeat(trackId, step++, 0.8);
    this.synthTimer = window.setInterval(() => {
      if (step >= 16) {
        this.stopPreview();
        return;
      }
      this.triggerSynthBeat(trackId, step++, 0.8);
    }, 115);
  }

  public stopPreview() {
    if (this.synthTimer !== null) {
      clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
  }

  public pauseForStall() {
    for (const el of this.activeFileAudios.values()) {
      if (!el.paused) el.pause();
    }
  }

  public stopAll() {
    this.lastStepMap.clear();
    this.stopPreview();
    for (const el of this.activeFileAudios.values()) {
      if (!el.paused) el.pause();
    }
  }

  public disposeAll() {
    this.stopAll();
    this.stopExportKeepalive();
    if (this.exportDestination) {
      const outNode = this.limiter ?? this.masterGain;
      if (outNode) {
        try {
          outNode.disconnect(this.exportDestination);
        } catch {
          // Ignore disconnect error
        }
      }
      this.exportDestination = null;
    }
    for (const id of Array.from(this.activeFileAudios.keys())) {
      this.disposeClipAudio(id);
    }
  }
}

export const audioEngine = new StudioAudioEngine();
