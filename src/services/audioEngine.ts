import type { AudioClip, BuiltinTrackId } from '../types/editor';
import { BUILTIN_AUDIO_TRACKS } from '../data/presets';
import {
  computeAudioDuckingMultiplier,
  computeAudioMediaTime,
  getAudioEffectiveDuration,
  getAudioSpeed,
  getAudioTrimStart,
  isAudioClipAudible,
} from './audioWaveform';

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
    if (clip.muted) return 0;
    const elapsed = Math.max(0, currentTime - clip.startTime);
    const remaining = Math.max(0, clip.startTime + effectiveDuration - currentTime);
    const fadeIn = Math.max(0, clip.fadeIn ?? 0);
    const fadeOut = Math.max(0, clip.fadeOut ?? 0);

    let mult = 1;
    if (fadeIn > 0.05 && elapsed < fadeIn) {
      mult *= elapsed / fadeIn;
    }
    if (fadeOut > 0.05 && remaining < fadeOut) {
      mult *= remaining / fadeOut;
    }
    return Math.min(1, Math.max(0, mult));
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
    const now = ctx.currentTime;
    const vol = Math.min(1, volumeNorm) * 0.5;

    if (trackId === 'sfx_whoosh') {
      const bufferSize = Math.floor(ctx.sampleRate * 0.65);
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const out = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) out[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(280, now);
      filter.frequency.exponentialRampToValueAtTime(2400, now + 0.3);
      filter.frequency.exponentialRampToValueAtTime(420, now + 0.6);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.01, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.25);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      src.start(now);
      return;
    }

    if (trackId === 'sfx_slash') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(2600, now);
      osc.frequency.exponentialRampToValueAtTime(440, now + 0.22);
      gain.gain.setValueAtTime(vol * 0.65, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.28);
      return;
    }

    if (trackId === 'sfx_impact') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(160, now);
      osc.frequency.exponentialRampToValueAtTime(32, now + 0.55);
      gain.gain.setValueAtTime(vol * 1.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.62);
      return;
    }

    if (trackId === 'sfx_glitch') {
      for (let i = 0; i < 4; i++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(400 + i * 520, now + i * 0.05);
        gain.gain.setValueAtTime(vol * 0.35, now + i * 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.05 + 0.04);
        osc.connect(gain);
        gain.connect(this.masterGain);
        osc.start(now + i * 0.05);
        osc.stop(now + i * 0.05 + 0.045);
      }
    }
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

    const now = ctx.currentTime;
    const vol = Math.min(1, Math.max(0, volumeNorm)) * 0.35;

    const kickSteps =
      trackId === 'boss_rush'
        ? [0, 3, 6, 10, 12]
        : trackId === 'lofi_sakura'
          ? [0, 6, 10]
          : [0, 4, 8, 12];

    if (kickSteps.includes(step % 16)) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(trackId === 'phonk_drive' ? 145 : 120, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.14);
      gain.gain.setValueAtTime(vol * 1.1, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.2);
    }

    if (step % 16 === 4 || step % 16 === 12) {
      const bufferSize = ctx.sampleRate * 0.1;
      const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const output = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        output[i] = Math.random() * 2 - 1;
      }
      const whiteNoise = ctx.createBufferSource();
      whiteNoise.buffer = noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = trackId === 'lofi_sakura' ? 950 : 1800;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(vol * 0.55, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
      whiteNoise.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      whiteNoise.start(now);
    }

    if (step % 2 === 0) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(7200, now);
      gain.gain.setValueAtTime(vol * 0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.035);
    }

    if (step % 2 === 0) {
      const scaleMap: Record<'phonk_drive' | 'shibuya_synth' | 'boss_rush' | 'lofi_sakura', number[]> = {
        phonk_drive: [110, 130.81, 146.83, 164.81, 196, 164.81, 146.83, 130.81],
        shibuya_synth: [220, 261.63, 329.63, 392, 440, 392, 329.63, 293.66],
        boss_rush: [82.41, 82.41, 98, 110, 123.47, 110, 98, 73.42],
        lofi_sakura: [261.63, 311.13, 392, 466.16, 392, 349.23, 311.13, 293.66],
      };
      const notes = scaleMap[trackId as keyof typeof scaleMap] ?? scaleMap.phonk_drive;
      const freq = notes[(step / 2) % notes.length];
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = trackId === 'lofi_sakura' ? 'triangle' : 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(trackId === 'lofi_sakura' ? 900 : 2100, now);

      gain.gain.setValueAtTime(vol * 0.38, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.18);
    }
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
