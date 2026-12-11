import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, Film, Smartphone, X } from 'lucide-react';
import type {
  AudioClip,
  AspectRatio,
  MotionTrackData,
  StickerOverlay,
  TextOverlay,
  VfxLayer,
  VideoClip,
} from '../../types/editor';
import {
  areActiveClipsReady,
  formatTimecode,
  getCanvasResolution,
  MediaCache,
  preloadProjectMedia,
  renderTimelineFrame,
  warmInitialVideoFrames,
} from '../../services/videoCompositor';
import { audioEngine } from '../../services/audioEngine';
import {
  checkMediaCapabilitiesSupport,
  createMediaRecorderWithFallbacks,
  EXPORT_QUICK_PRESETS,
  extractRecorderErrorMessage,
  getBrowserRecorderProbe,
  selectRecorderFormatForProfile,
  type ExportBitrateQuality,
} from '../../services/deviceCompatibility';
import { chooseExportPlan, type ExportResolution } from '../../services/export/codecLadder';
import {
  runExportPipeline,
  timelineHasAudio,
  type ExportPipelineResult,
} from '../../services/export/exportPipeline';
import {
  chooseExportEngine,
  createFileReleaser,
  joinNotes,
  legacyFallbackNote,
  planFormatLabel,
  progressEtaSec,
  progressPercent,
  shouldFallBackToLegacy,
  type FileReleaser,
} from '../../services/export/preciseExportSession';
import {
  ARTIFACT_DOWNLOADS_UNAVAILABLE_MESSAGE,
  detectDeliveryEnvironment,
  getClaudeRuntime,
  resolveArtifactDownloads,
  saveWithArtifactDownloads,
  type ArtifactDownloadsApi,
} from '../../services/export/downloadDelivery';
import { Capacitor } from '@capacitor/core';
import { saveFileNatively } from '../../services/export/nativeSave';
import { ensureTextFontsLoaded } from '../../services/fontLoader';

interface ExportModalProps {
  isOpen: boolean;
  projectTitle: string;
  aspectRatio: AspectRatio;
  clips: VideoClip[];
  vfxLayers?: VfxLayer[];
  textOverlays: TextOverlay[];
  audioClips: AudioClip[];
  motionTracks?: MotionTrackData[];
  stickerOverlays?: StickerOverlay[];
  totalDuration: number;
  visualDuration?: number;
  mediaCache: MediaCache;
  isPreviewMuted?: boolean;
  onClose: () => void;
  onOpenDeviceTest?: () => void;
  /** Starting values for the panel (from Settings). Each export can still change them. */
  defaultQuality?: ExportQuality;
  defaultFps?: 30 | 60;
  defaultBitrateQuality?: ExportBitrateQuality;
  /** Called once per finished, downloadable export (used for the local export history). */
  onExportComplete?: (info: ExportCompleteInfo) => void;
}

export interface ExportCompleteInfo {
  resolution: ExportQuality;
  width: number;
  height: number;
  fps: number;
  container: 'mp4' | 'webm';
  durationSec: number;
  sizeBytes: number;
  engine: 'precise' | 'legacy';
}

type ExportQuality = '480p' | '720p' | '1080p';

/**
 * Returns a brief flush delay (ms) after the last rendered frame before stopping
 * MediaRecorder so Web Audio / MediaStreamDestination trailing samples are not cut off.
 */
export function computeExportAudioDrainDelayMs(
  audioClips: AudioClip[],
  clips: VideoClip[]
): number {
  const hasExternalAudio = audioClips.some((a) => !a.muted && (a.volume ?? 100) > 0);
  const hasVideoAudio = clips.some((c) => c.sourceType === 'video' && (c.volume ?? 100) > 0);
  if (hasExternalAudio || hasVideoAudio) return 180;
  return 60;
}

export function createExportLoopPacer(
  fps: number,
  startWallMs: number,
  uiUpdateIntervalMs = 200
) {
  const safeFps = Math.max(1, fps);
  const frameIntervalMs = 1000 / safeFps;
  const jitterToleranceMs = Math.min(2, frameIntervalMs * 0.15);
  let nextRenderWall = startWallMs + frameIntervalMs;
  let lastUiUpdateWall = startWallMs;
  let lastProgress = -1;
  let lastEta: number | null = null;

  return {
    shouldRenderFrame(nowMs: number, force = false): boolean {
      if (force) {
        nextRenderWall = nowMs + frameIntervalMs;
        return true;
      }
      if (nowMs + jitterToleranceMs < nextRenderWall) {
        return false;
      }
      nextRenderWall =
        nowMs - nextRenderWall >= frameIntervalMs
          ? nowMs + frameIntervalMs
          : nextRenderWall + frameIntervalMs;
      return true;
    },
    shouldUpdateUi(
      nowMs: number,
      nextProgress: number,
      nextEta: number,
      force = false
    ): boolean {
      if (!force && nowMs - lastUiUpdateWall < uiUpdateIntervalMs) {
        return false;
      }
      if (!force && nextProgress === lastProgress && nextEta === lastEta) {
        return false;
      }
      lastUiUpdateWall = nowMs;
      lastProgress = nextProgress;
      lastEta = nextEta;
      return true;
    },
  };
}

export interface ExportSessionResources {
  rafId?: number | null;
  timeoutId?: number | null;
  recorder?: {
    state: string;
    stop: () => void;
    ondataavailable: ((ev: never) => unknown) | null;
    onerror: ((ev: never) => unknown) | null;
    onstop: ((ev: never) => unknown) | null;
  } | null;
  streams?: Array<{ getTracks: () => Array<{ stop: () => void }> }>;
  canvas?: { width: number; height: number } | null;
  chunks?: BlobPart[] | null;
  wakeLock?: { release: () => Promise<void> } | null;
  onCancelSettle?: () => void;
  onAudioCleanup?: () => void;
}

export function createExportSessionCleanup(
  resources: ExportSessionResources,
  options?: {
    cancelAnimationFrameFn?: (id: number) => void;
    clearTimeoutFn?: (id: number) => void;
  }
) {
  let cleaned = false;
  const cancelRaf =
    options?.cancelAnimationFrameFn ??
    ((id: number) => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
    });
  const clearTimer =
    options?.clearTimeoutFn ??
    ((id: number) => {
      if (typeof window !== 'undefined') window.clearTimeout(id);
      else clearTimeout(id);
    });

  return {
    get isCleanedUp() {
      return cleaned;
    },
    cleanup(): boolean {
      if (cleaned) return false;
      cleaned = true;

      if (resources.rafId != null) {
        try {
          cancelRaf(resources.rafId);
        } catch {
          // Ignore rAF cancel error
        }
        resources.rafId = null;
      }

      if (resources.timeoutId != null) {
        try {
          clearTimer(resources.timeoutId);
        } catch {
          // Ignore timer clear error
        }
        resources.timeoutId = null;
      }

      const rec = resources.recorder;
      if (rec) {
        try {
          rec.ondataavailable = null;
          rec.onerror = null;
          rec.onstop = null;
          if (rec.state !== 'inactive') {
            rec.stop();
          }
        } catch {
          // Ignore recorder teardown error
        }
        resources.recorder = null;
      }

      if (resources.streams && resources.streams.length > 0) {
        for (const stream of resources.streams) {
          try {
            stream.getTracks().forEach((t) => {
              try {
                t.stop();
              } catch {
                // Ignore track stop error
              }
            });
          } catch {
            // Ignore stream cleanup error
          }
        }
        resources.streams.length = 0;
      }

      if (resources.chunks) {
        resources.chunks.length = 0;
        resources.chunks = null;
      }

      if (resources.canvas) {
        try {
          resources.canvas.width = 0;
          resources.canvas.height = 0;
        } catch {
          // Ignore canvas zeroing error
        }
        resources.canvas = null;
      }

      if (resources.wakeLock) {
        try {
          resources.wakeLock.release().catch(() => {});
        } catch {
          // Ignore wake lock release error
        }
        resources.wakeLock = null;
      }

      if (resources.onAudioCleanup) {
        try {
          resources.onAudioCleanup();
        } catch {
          // Ignore audio cleanup error
        }
        resources.onAudioCleanup = undefined;
      }

      if (resources.onCancelSettle) {
        try {
          resources.onCancelSettle();
        } catch {
          // Ignore promise settle callback error
        }
        resources.onCancelSettle = undefined;
      }

      return true;
    },
  };
}

export interface FinalizationRecorderLike {
  state: string;
  mimeType?: string;
  stop: () => void;
  ondataavailable: ((ev: never) => unknown) | null;
  onerror: ((ev: never) => unknown) | null;
  onstop: ((ev: never) => unknown) | null;
}

export interface RecorderFinalizationOptions {
  recorder: FinalizationRecorderLike;
  chunks: BlobPart[];
  blobType: string;
  renderWatchdogMs: number;
  finalizationTimeoutMs: number;
  isCleanedUp: () => boolean;
  formatError: (errOrEvent: unknown) => string;
  onAfterStopSettled?: () => void;
  setTimeoutFn?: (cb: () => void, ms: number) => number;
  clearTimeoutFn?: (id: number) => void;
  scheduleMicrotaskFn?: (cb: () => void) => void;
}

export function createRecorderFinalizationSession(options: RecorderFinalizationOptions) {
  const {
    recorder,
    chunks,
    blobType,
    renderWatchdogMs,
    finalizationTimeoutMs,
    isCleanedUp,
    formatError,
    onAfterStopSettled,
  } = options;

  const setTimer =
    options.setTimeoutFn ??
    ((cb: () => void, ms: number) =>
      typeof window !== 'undefined' ? window.setTimeout(cb, ms) : Number(setTimeout(cb, ms)));
  const clearTimer =
    options.clearTimeoutFn ??
    ((id: number) => {
      if (typeof window !== 'undefined') window.clearTimeout(id);
      else clearTimeout(id);
    });
  const scheduleMicrotask =
    options.scheduleMicrotaskFn ??
    ((cb: () => void) => {
      if (typeof queueMicrotask === 'function') queueMicrotask(cb);
      else Promise.resolve().then(cb);
    });

  let phase: 'rendering' | 'finalizing' | 'settled' = 'rendering';
  let settled = false;
  let stopCallbackFired = false;
  let renderTimerId: number | null = null;
  let finalizationTimerId: number | null = null;

  let resolvePromise!: (blob: Blob) => void;
  let rejectPromise!: (reason?: unknown) => void;

  const promise = new Promise<Blob>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  const clearTimers = () => {
    if (renderTimerId !== null) {
      try {
        clearTimer(renderTimerId);
      } catch {
        // Ignore clear error
      }
      renderTimerId = null;
    }
    if (finalizationTimerId !== null) {
      try {
        clearTimer(finalizationTimerId);
      } catch {
        // Ignore clear error
      }
      finalizationTimerId = null;
    }
  };

  const detachHandlers = () => {
    recorder.ondataavailable = null;
    recorder.onerror = null;
    recorder.onstop = null;
  };

  const rejectWith = (reason: unknown) => {
    if (settled) return;
    settled = true;
    phase = 'settled';
    clearTimers();
    detachHandlers();
    chunks.length = 0;
    onAfterStopSettled?.();
    rejectPromise(reason instanceof Error ? reason : new Error(formatError(reason)));
  };

  const cancelSettle = () => {
    if (settled) return;
    settled = true;
    phase = 'settled';
    clearTimers();
    detachHandlers();
    chunks.length = 0;
    resolvePromise(new Blob([]));
  };

  const finalizeBlob = () => {
    if (settled) return;
    settled = true;
    phase = 'settled';
    clearTimers();
    detachHandlers();
    const outBlob = new Blob(chunks, { type: recorder.mimeType || blobType });
    chunks.length = 0;
    onAfterStopSettled?.();
    resolvePromise(outBlob);
  };

  const armRenderWatchdog = () => {
    if (settled || phase !== 'rendering') return;
    if (renderTimerId !== null) {
      try {
        clearTimer(renderTimerId);
      } catch {
        // Ignore
      }
      renderTimerId = null;
    }
    renderTimerId = setTimer(() => {
      if (!settled && phase === 'rendering') {
        rejectWith(
          new Error('Export rendering stalled while preparing frames. Try 720p @ 30 FPS.')
        );
      }
    }, renderWatchdogMs);
  };

  recorder.ondataavailable = ((ev: { data?: Blob | null }) => {
    if (settled || isCleanedUp()) return;
    if (ev?.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  }) as FinalizationRecorderLike['ondataavailable'];

  recorder.onerror = ((ev: unknown) => {
    rejectWith(new Error(formatError(ev)));
  }) as FinalizationRecorderLike['onerror'];

  recorder.onstop = (() => {
    if (settled || stopCallbackFired) return;
    stopCallbackFired = true;
    // Wait one microtask before sealing the Blob so any same-turn trailing
    // dataavailable event still appends its final chunk cleanly.
    scheduleMicrotask(() => {
      finalizeBlob();
    });
  }) as FinalizationRecorderLike['onstop'];

  armRenderWatchdog();

  return {
    promise,
    get isSettled() {
      return settled;
    },
    get phase() {
      return phase;
    },
    notifyRenderProgress() {
      if (!settled && phase === 'rendering') {
        armRenderWatchdog();
      }
    },
    beginFinalizing() {
      if (settled || phase !== 'rendering') return;
      phase = 'finalizing';
      if (renderTimerId !== null) {
        try {
          clearTimer(renderTimerId);
        } catch {
          // Ignore
        }
        renderTimerId = null;
      }
      finalizationTimerId = setTimer(() => {
        if (!settled) {
          rejectWith(new Error('Export finalization timed out. Try 480p @ 30 FPS.'));
        }
      }, finalizationTimeoutMs);
    },
    rejectWith,
    cancelSettle,
  };
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  projectTitle,
  aspectRatio,
  clips,
  vfxLayers = [],
  textOverlays,
  audioClips,
  motionTracks = [],
  stickerOverlays = [],
  totalDuration,
  visualDuration,
  mediaCache,
  isPreviewMuted = false,
  onClose,
  onOpenDeviceTest,
  defaultQuality = '720p',
  defaultFps = 30,
  defaultBitrateQuality = 'balanced',
  onExportComplete,
}) => {
  const [quality, setQuality] = useState<ExportQuality>(defaultQuality);
  const [fps, setFps] = useState<30 | 60>(defaultFps);
  const [bitrateQuality, setBitrateQuality] = useState<ExportBitrateQuality>(defaultBitrateQuality);
  const [status, setStatus] = useState<'idle' | 'rendering' | 'done' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [etaSec, setEtaSec] = useState<number | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [fileExt, setFileExt] = useState<'webm' | 'mp4'>('webm');
  const [errorMsg, setErrorMsg] = useState('');
  const [fallbackNote, setFallbackNote] = useState<string | null>(null);
  const [verifiedMeta, setVerifiedMeta] = useState<string | null>(null);
  const [capabilityStatus, setCapabilityStatus] = useState<'supported' | 'unsupported' | 'unknown'>('unknown');

  const [precisePreview, setPrecisePreview] = useState<{ label: string; bitrate: number; notes: string[] } | null>(null);
  /** Finished frame-accurate export file, kept until its download link is no longer needed. */
  const fileReleaserRef = useRef<FileReleaser | null>(null);
  const fileReleaser = (fileReleaserRef.current ??= createFileReleaser());

  // Download delivery: in the Claude artifact panel <a download> is blocked, so the finished
  // file is saved through the panel's downloads capability instead (see downloadDelivery.ts).
  const [downloadNote, setDownloadNote] = useState<string | null>(null);
  const downloadFileRef = useRef<Blob | null>(null);
  const artifactDownloadsRef = useRef<ArtifactDownloadsApi | null>(null);
  const deliveryEnv = useMemo(() => detectDeliveryEnvironment(typeof window === 'undefined' ? null : window), []);
  // Inside the Android app (Capacitor) <a download> does nothing, so the file is written to the
  // app's cache and handed to Android's share sheet instead (see nativeSave.ts).
  const isNativeApp = useMemo(() => Capacitor.isNativePlatform(), []);
  const [nativeSaving, setNativeSaving] = useState(false);

  const cancelRef = useRef(false);
  const exportSessionIdRef = useRef(0);
  const activeCleanupRef = useRef<{ id: number; run: () => void } | null>(null);
  const isPreviewMutedRef = useRef(isPreviewMuted);
  isPreviewMutedRef.current = isPreviewMuted;

  const detectedFormat = useMemo(() => {
    const probe = getBrowserRecorderProbe();
    if (!isOpen) return selectRecorderFormatForProfile(quality, fps, probe, bitrateQuality);
    return selectRecorderFormatForProfile(quality, fps, probe, bitrateQuality);
  }, [isOpen, quality, fps, bitrateQuality]);

  const targetRes = useMemo(
    () => getCanvasResolution(aspectRatio, quality),
    [aspectRatio, quality]
  );

  useEffect(() => {
    let cancelled = false;
    setCapabilityStatus('unknown');
    if (!isOpen || !detectedFormat.supported || !detectedFormat.mimeType) {
      return;
    }
    checkMediaCapabilitiesSupport(
      targetRes.width,
      targetRes.height,
      fps,
      detectedFormat.targetBitrate,
      detectedFormat.mimeType
    ).then((res) => {
      if (!cancelled) {
        setCapabilityStatus(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    targetRes.width,
    targetRes.height,
    fps,
    detectedFormat.supported,
    detectedFormat.mimeType,
    detectedFormat.targetBitrate,
  ]);

  const advisoryWarning = useMemo(() => {
    if (!detectedFormat.supported) {
      return detectedFormat.warning;
    }
    // The frame-accurate engine has already checked this exact setting with the real encoders;
    // the recorder warnings below are about the old engine, which will not be used.
    if (precisePreview) {
      return joinNotes(...precisePreview.notes);
    }
    if (capabilityStatus === 'unsupported') {
      return `Browser MediaCapabilities indicates ${quality} @ ${fps} FPS (${detectedFormat.label}) may not be reliably encoded on this device. You can still try exporting, or switch to 720p @ 30 FPS / run Device Compatibility Check.`;
    }
    return detectedFormat.warning;
  }, [detectedFormat, capabilityStatus, quality, fps, precisePreview]);

  const runActiveSessionCleanup = () => {
    const active = activeCleanupRef.current;
    if (active) {
      activeCleanupRef.current = null;
      active.run();
    } else {
      audioEngine.stopExportKeepalive();
      audioEngine.stopAll();
      audioEngine.setMuted(isPreviewMutedRef.current);
    }
  };

  useEffect(() => {
    if (status !== 'rendering') return;
    const warnUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warnUnload);
    return () => window.removeEventListener('beforeunload', warnUnload);
  }, [status]);

  useEffect(() => {
    if (!isOpen) {
      cancelRef.current = true;
      exportSessionIdRef.current += 1;
      runActiveSessionCleanup();
      // A download started just before closing may still be reading the stored file.
      fileReleaser.releaseLater();
      setStatus('idle');
      setProgress(0);
      setEtaSec(null);
      setErrorMsg('');
      setFallbackNote(null);
      setVerifiedMeta(null);
    }
  }, [isOpen, isPreviewMuted]);

  useEffect(() => {
    return () => {
      cancelRef.current = true;
      exportSessionIdRef.current += 1;
      const active = activeCleanupRef.current;
      if (active) {
        activeCleanupRef.current = null;
        active.run();
      }
      fileReleaserRef.current?.releaseLater();
    };
  }, []);

  useEffect(() => {
    if (deliveryEnv !== 'claude-artifact') return;
    const runtime = getClaudeRuntime(window);
    if (!runtime) return;
    let active = true;
    void resolveArtifactDownloads(runtime).then((api) => {
      if (active) artifactDownloadsRef.current = api;
    });
    return () => {
      active = false;
    };
  }, [deliveryEnv]);

  // What the frame-accurate engine will really produce, for the Detected Format row.
  const usesPreciseEngine = chooseExportEngine(quality) === 'precise';
  const timelineMakesSound = useMemo(() => timelineHasAudio(audioClips, clips), [audioClips, clips]);
  useEffect(() => {
    if (!isOpen || !usesPreciseEngine) {
      setPrecisePreview(null);
      return;
    }
    let cancelled = false;
    chooseExportPlan({
      resolution: quality as ExportResolution,
      fps,
      width: targetRes.width,
      height: targetRes.height,
      bitrateQuality,
      hasAudio: timelineMakesSound,
    })
      .then((r) => {
        if (cancelled) return;
        setPrecisePreview(
          r.ok ? { label: planFormatLabel(r.plan), bitrate: r.plan.video.bitrate ?? 0, notes: r.plan.notes } : null
        );
      })
      .catch(() => {
        if (!cancelled) setPrecisePreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, usesPreciseEngine, quality, fps, targetRes.width, targetRes.height, bitrateQuality, timelineMakesSound]);

  useEffect(() => {
    return () => {
      if (downloadUrl) {
        URL.revokeObjectURL(downloadUrl);
      }
    };
  }, [downloadUrl]);

  if (!isOpen) return null;

  const handleCancelRender = () => {
    cancelRef.current = true;
    exportSessionIdRef.current += 1;
    runActiveSessionCleanup();
    setProgress(0);
    setEtaSec(null);
    setStatus('idle');
  };

  /**
   * Runs the frame-accurate pipeline. Returns handled: true when the export finished, failed with
   * a real error, or was cancelled; handled: false (with a note) when this browser/device cannot
   * do it for this setting and the old engine should run instead.
   */
  const runPreciseExport = async (): Promise<{ handled: true } | { handled: false; note: string }> => {
    cancelRef.current = false;
    const sessionId = ++exportSessionIdRef.current;
    const controller = new AbortController();
    let wakeLock: { release: () => Promise<void> } | null = null;
    const releaseWakeLock = () => {
      wakeLock?.release().catch(() => {});
      wakeLock = null;
    };
    activeCleanupRef.current = {
      id: sessionId,
      run: () => {
        controller.abort();
        releaseWakeLock();
      },
    };
    const isStale = () =>
      cancelRef.current || exportSessionIdRef.current !== sessionId || controller.signal.aborted;
    const finishSession = () => {
      releaseWakeLock();
      if (activeCleanupRef.current?.id === sessionId) activeCleanupRef.current = null;
    };

    setStatus('rendering');
    setProgress(0);
    setEtaSec(null);
    setErrorMsg('');
    setFallbackNote(null);
    setVerifiedMeta(null);
    if (downloadUrl) {
      URL.revokeObjectURL(downloadUrl);
      setDownloadUrl(null);
    }

    if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
      try {
        const wl = await (
          navigator as unknown as {
            wakeLock: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
          }
        ).wakeLock.request('screen');
        if (isStale()) wl.release().catch(() => {});
        else wakeLock = wl;
      } catch {
        // Wake lock optional on mobile browsers
      }
    }

    let result: ExportPipelineResult;
    try {
      result = await runExportPipeline({
        snapshot: { clips, textOverlays, vfxLayers, motionTracks, stickerOverlays },
        audioClips,
        durationSec: totalDuration,
        resolution: quality as ExportResolution,
        fps,
        bitrateQuality,
        width: targetRes.width,
        height: targetRes.height,
        mediaCache,
        signal: controller.signal,
        onProgress: (p) => {
          if (isStale()) return;
          setProgress(progressPercent(p));
          setEtaSec(progressEtaSec(p));
        },
      });
    } catch (err) {
      // runExportPipeline reports failures as results; this only guards unexpected throws.
      result = {
        ok: false,
        reason: 'failed',
        message: `Export failed: ${err instanceof Error ? err.message : String(err)}`,
        error: err,
      };
    }
    finishSession();

    if (result.ok) {
      if (isStale()) {
        // Cancelled or closed just as it finished: nobody will download it.
        await result.release().catch(() => {});
        return { handled: true };
      }
      fileReleaser.hold(result.release);
      downloadFileRef.current = result.file;
      setDownloadUrl(URL.createObjectURL(result.file));
      setFileExt(result.fileExtension);
      onExportComplete?.({
        resolution: quality,
        width: targetRes.width,
        height: targetRes.height,
        fps,
        container: result.fileExtension,
        durationSec: totalDuration,
        sizeBytes: result.file.size,
        engine: 'precise',
      });
      setFallbackNote(joinNotes(...result.notices));
      setProgress(100);
      setEtaSec(0);
      setStatus('done');
      return { handled: true };
    }
    if (isStale() || result.reason === 'cancelled') return { handled: true };
    if (shouldFallBackToLegacy(result)) return { handled: false, note: legacyFallbackNote(result) };
    setErrorMsg(result.message);
    setStatus('error');
    return { handled: true };
  };

  const handleStartExport = async () => {
    if (totalDuration <= 0 || clips.length === 0) {
      setErrorMsg('Add at least one clip before exporting.');
      setStatus('error');
      return;
    }

    if (!detectedFormat.supported) {
      setErrorMsg('Live video recording is not supported in this browser.');
      setStatus('error');
      return;
    }

    // Synchronously unlock Web Audio inside user tap for Android Chrome
    // (before any await, so it still counts as part of the tap if the old engine is used below).
    audioEngine.unlockAudio();

    // The previous export's stored file is no longer needed once a new export starts.
    void fileReleaser.releaseNow();
    downloadFileRef.current = null;
    setDownloadNote(null);

    // Text fonts must be loaded before the first frame, or early frames use the fallback font.
    await ensureTextFontsLoaded(textOverlays);

    // Frame-accurate engine first (480p/720p/1080p). It hands over to the old engine below only when
    // this browser or device cannot do frame-by-frame export for this setting.
    let engineNote: string | null = null;
    if (chooseExportEngine(quality) === 'precise') {
      const outcome = await runPreciseExport();
      if (outcome.handled) return;
      engineNote = outcome.note;
    }

    cancelRef.current = false;
    setStatus('rendering');
    setProgress(0);
    setEtaSec(Math.ceil(totalDuration));
    setErrorMsg('');
    setFallbackNote(null);
    setVerifiedMeta(null);
    if (downloadUrl) {
      URL.revokeObjectURL(downloadUrl);
      setDownloadUrl(null);
    }

    const sessionId = ++exportSessionIdRef.current;
    const sessionResources: ExportSessionResources = {
      streams: [],
      chunks: [],
      onAudioCleanup: () => {
        audioEngine.stopExportKeepalive();
        audioEngine.stopAll();
        audioEngine.setMuted(isPreviewMutedRef.current);
      },
    };
    const sessionCleanup = createExportSessionCleanup(sessionResources);
    activeCleanupRef.current = {
      id: sessionId,
      run: () => sessionCleanup.cleanup(),
    };

    const isSessionStale = () =>
      cancelRef.current || exportSessionIdRef.current !== sessionId || sessionCleanup.isCleanedUp;

    try {
      if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
        try {
          const wl = await (
            navigator as unknown as {
              wakeLock: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
            }
          ).wakeLock.request('screen');
          if (isSessionStale()) {
            wl.release().catch(() => {});
            sessionCleanup.cleanup();
            return;
          }
          sessionResources.wakeLock = wl;
        } catch {
          // Wake lock optional on mobile browsers
        }
      }

      const { width, height } = targetRes;
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = width;
      exportCanvas.height = height;
      sessionResources.canvas = exportCanvas;
      const ctx = exportCanvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable.');

      // Eagerly decode ALL photos + warm initial videos so Clip 3+ never drops to black
      await Promise.all([
        preloadProjectMedia(clips, mediaCache),
        warmInitialVideoFrames(clips, mediaCache, 950),
      ]);
      if (isSessionStale()) {
        sessionCleanup.cleanup();
        return;
      }

      renderTimelineFrame(
        ctx,
        width,
        height,
        0,
        clips,
        textOverlays,
        mediaCache,
        false,
        false,
        vfxLayers,
        { motionTracks, stickerOverlays }
      );
      audioEngine.setMuted(false);
      audioEngine.startExportKeepalive();

      let videoStream: MediaStream;
      try {
        videoStream = exportCanvas.captureStream(fps);
      } catch (captureErr) {
        throw new Error(
          extractRecorderErrorMessage(captureErr, quality, fps)
        );
      }
      const audioStream = audioEngine.createExportStream();
      sessionResources.streams = audioStream ? [videoStream, audioStream] : [videoStream];

      const { recorder, usedExt, usedMimeType, note } = createMediaRecorderWithFallbacks({
        videoStream,
        audioStream,
        profile: detectedFormat,
        resolution: quality,
        fps,
      });

      sessionResources.recorder = recorder;
      setFileExt(usedExt);
      setFallbackNote(joinNotes(engineNote, note));

      const chunks = sessionResources.chunks!;
      const fallbackBlobType =
        recorder.mimeType ||
        usedMimeType ||
        detectedFormat.mimeType ||
        (usedExt === 'mp4' ? 'video/mp4' : 'video/webm');

      const finalizationTimeoutMs = quality === '1080p' || fps === 60 ? 15_000 : 12_000;
      const finalizer = createRecorderFinalizationSession({
        recorder,
        chunks,
        blobType: fallbackBlobType,
        renderWatchdogMs: 10_000,
        finalizationTimeoutMs,
        isCleanedUp: () => sessionCleanup.isCleanedUp,
        formatError: (ev) => extractRecorderErrorMessage(ev, quality, fps),
        onAfterStopSettled: () => audioEngine.stopExportKeepalive(),
      });

      sessionResources.onCancelSettle = () => {
        finalizer.cancelSettle();
      };

      if (recorder.state === 'inactive' && !finalizer.isSettled) {
        throw new Error(
          extractRecorderErrorMessage('MediaRecorder stopped before frame capture began', quality, fps)
        );
      }

      const startWall = performance.now();
      let pausedStallMs = 0;
      let lastTickWall = startWall;
      let currentClipStallMs = 0;
      let completionScheduled = false;
      const durationMs = totalDuration * 1000;
      const drainDelayMs = computeExportAudioDrainDelayMs(audioClips, clips);
      const pacer = createExportLoopPacer(fps, startWall, 200);

      const stepFrame = () => {
        if (completionScheduled || isSessionStale() || finalizer.isSettled) {
          if (!completionScheduled) {
            sessionCleanup.cleanup();
          }
          return;
        }
        try {
          if (recorder.state === 'inactive') {
            throw new Error(
              extractRecorderErrorMessage('MediaRecorder stopped unexpectedly mid-export', quality, fps)
            );
          }

          finalizer.notifyRenderProgress();

          const now = performance.now();
          const frameDtMs = Math.max(0, now - lastTickWall);
          lastTickWall = now;

          const tentativeElapsedMs = Math.max(0, now - startWall - pausedStallMs);
          const tentativeSec = Math.min(totalDuration, tentativeElapsedMs / 1000);

          if (
            currentClipStallMs < 1200 &&
            !areActiveClipsReady(clips, tentativeSec, mediaCache)
          ) {
            pausedStallMs += frameDtMs;
            currentClipStallMs += frameDtMs;
            audioEngine.pauseForStall();
            if (pacer.shouldRenderFrame(now, false)) {
              renderTimelineFrame(
                ctx,
                width,
                height,
                tentativeSec,
                clips,
                textOverlays,
                mediaCache,
                false,
                false,
                vfxLayers,
                { motionTracks, stickerOverlays }
              );
            }
            sessionResources.rafId = requestAnimationFrame(stepFrame);
            return;
          }
          currentClipStallMs = 0;

          const elapsedMs = Math.max(0, now - startWall - pausedStallMs);
          const isFinalFrame = elapsedMs >= durationMs;
          if (!pacer.shouldRenderFrame(now, isFinalFrame)) {
            sessionResources.rafId = requestAnimationFrame(stepFrame);
            return;
          }

          const timelineSec = Math.min(totalDuration, elapsedMs / 1000);

          renderTimelineFrame(
            ctx,
            width,
            height,
            timelineSec,
            clips,
            textOverlays,
            mediaCache,
            true,
            false,
            vfxLayers,
            { motionTracks, stickerOverlays }
          );
          audioEngine.syncPlayback(true, timelineSec, audioClips);

          const nextProgress = Math.min(99, Math.round((elapsedMs / durationMs) * 100));
          const nextEta = Math.max(0, Math.ceil((durationMs - elapsedMs) / 1000));
          if (pacer.shouldUpdateUi(now, nextProgress, nextEta, isFinalFrame)) {
            setProgress(nextProgress);
            setEtaSec(nextEta);
          }

          if (elapsedMs < durationMs) {
            sessionResources.rafId = requestAnimationFrame(stepFrame);
          } else {
            completionScheduled = true;
            sessionResources.rafId = null;
            // Allow queued Web Audio / audio-element tail buffers to flush into
            // MediaRecorder before pausing tracks and stopping the recorder.
            sessionResources.timeoutId = window.setTimeout(() => {
              sessionResources.timeoutId = null;
              if (isSessionStale() || finalizer.isSettled) return;
              audioEngine.stopAll();
              finalizer.beginFinalizing();
              if ((recorder.state as RecordingState) !== 'inactive') {
                recorder.stop();
              }
            }, drainDelayMs);
          }
        } catch (frameErr) {
          finalizer.rejectWith(
            frameErr instanceof Error
              ? frameErr
              : new Error(extractRecorderErrorMessage(frameErr, quality, fps))
          );
          sessionCleanup.cleanup();
        }
      };

      sessionResources.rafId = requestAnimationFrame(stepFrame);
      const blob = await finalizer.promise;

      sessionCleanup.cleanup();
      if (activeCleanupRef.current?.id === sessionId) {
        activeCleanupRef.current = null;
      }

      if (cancelRef.current || exportSessionIdRef.current !== sessionId) return;
      if (blob.size === 0) {
        throw new Error('Rendered video was empty. Try 480p @ 30 FPS.');
      }

      const url = URL.createObjectURL(blob);
      downloadFileRef.current = blob;
      onExportComplete?.({
        resolution: quality,
        width: targetRes.width,
        height: targetRes.height,
        fps,
        container: blob.type.includes('mp4') ? 'mp4' : 'webm',
        durationSec: totalDuration,
        sizeBytes: blob.size,
        engine: 'legacy',
      });
      setDownloadUrl(url);
      setProgress(100);
      setEtaSec(0);
      setStatus('done');
    } catch (err) {
      sessionCleanup.cleanup();
      if (activeCleanupRef.current?.id === sessionId) {
        activeCleanupRef.current = null;
      }
      if (cancelRef.current || exportSessionIdRef.current !== sessionId) return;
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Export failed. Try lowering resolution to 480p @ 30 FPS.'
      );
      setStatus('error');
    }
  };

  const safeSlug =
    projectTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'edit_easygame_export';

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 pt-[var(--app-safe-top)] pb-[var(--app-safe-bottom)] sm:p-4">
      <div className="w-full sm:max-w-md max-h-[92dvh] overflow-y-auto studio-scroll rounded-t-3xl sm:rounded-3xl bg-[#110d1c] border border-white/12 p-5 sm:p-6 space-y-5 shadow-[0_0_50px_rgba(139,92,246,0.25)]">
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-violet-600/20 border border-violet-500/40 flex items-center justify-center text-violet-300 shrink-0">
              <Film className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h2 className="font-display text-base font-bold text-white truncate">Export Video</h2>
              <p className="text-xs text-[#8f86ad] font-mono-tabular">
                {aspectRatio} · {targetRes.width}×{targetRes.height} · {formatTimecode(totalDuration)}
                {visualDuration !== undefined && totalDuration > visualDuration + 0.05
                  ? ` (+${(totalDuration - visualDuration).toFixed(1)}s audio)`
                  : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close export modal"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-[#9d94ba] hover:text-white hover:bg-white/6 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Settings */}
        {status === 'idle' && (
          <div className="space-y-4">
            <div className="space-y-2">
              <span className="text-xs font-medium text-[#b5add1]">Quick Presets</span>
              <div className="grid grid-cols-2 gap-1.5">
                {EXPORT_QUICK_PRESETS.map((preset) => {
                  const isActivePreset =
                    quality === preset.resolution &&
                    fps === preset.fps &&
                    bitrateQuality === preset.bitrateQuality;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setQuality(preset.resolution);
                        setFps(preset.fps);
                        setBitrateQuality(preset.bitrateQuality);
                      }}
                      className={`min-h-[42px] px-2.5 py-1.5 rounded-xl text-left border transition-colors ${
                        isActivePreset
                          ? 'bg-violet-600/25 border-violet-400 text-white'
                          : 'bg-[#08070d] border-white/10 text-[#b5add1] hover:border-white/20'
                      }`}
                    >
                      <div className="text-[11px] font-bold truncate">{preset.label}</div>
                      <div className="text-[10px] text-[#8f86ad] truncate">{preset.sub}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-xs font-medium text-[#b5add1]">Resolution</span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: '480p', title: '480p', sub: 'Android Fast' },
                    { id: '720p', title: '720p HD', sub: 'Balanced' },
                    { id: '1080p', title: '1080p FHD', sub: 'High Detail' },
                  ] as const
                ).map((res) => (
                  <button
                    key={res.id}
                    type="button"
                    onClick={() => setQuality(res.id)}
                    className={`min-h-[50px] px-2 py-1.5 rounded-xl text-center border transition-colors ${
                      quality === res.id
                        ? 'bg-violet-600 border-violet-400 text-white shadow-[0_0_14px_rgba(139,92,246,0.35)]'
                        : 'bg-[#08070d] border-white/10 text-[#b5add1]'
                    }`}
                  >
                    <div className="text-xs font-bold">{res.title}</div>
                    <div className="text-[10px] opacity-80">{res.sub}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-[#b5add1]">Frame Rate</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {([30, 60] as const).map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => setFps(rate)}
                      className={`min-h-[42px] rounded-xl text-xs font-semibold border transition-colors ${
                        fps === rate
                          ? 'bg-violet-600 border-violet-400 text-white'
                          : 'bg-[#08070d] border-white/10 text-[#b5add1]'
                      }`}
                    >
                      {rate} FPS
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-medium text-[#b5add1]">Bitrate</span>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { id: 'data_saver', label: 'Saver' },
                      { id: 'balanced', label: 'Std' },
                      { id: 'high', label: 'High' },
                    ] as Array<{ id: ExportBitrateQuality; label: string }>
                  ).map((tier) => (
                    <button
                      key={tier.id}
                      type="button"
                      onClick={() => setBitrateQuality(tier.id)}
                      className={`min-h-[42px] rounded-xl text-[11px] font-semibold border transition-colors ${
                        bitrateQuality === tier.id
                          ? 'bg-fuchsia-600 border-fuchsia-400 text-white'
                          : 'bg-[#08070d] border-white/10 text-[#b5add1]'
                      }`}
                    >
                      {tier.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-[#08070d] border border-white/8 px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
              <span className="text-[#8f86ad]">Detected Format</span>
              <span
                className={`font-mono-tabular font-semibold ${
                  detectedFormat.supported ? 'text-violet-300' : 'text-rose-400'
                }`}
              >
                {precisePreview ? precisePreview.label : detectedFormat.label} ·{' '}
                {((precisePreview ? precisePreview.bitrate : detectedFormat.targetBitrate) / 1_000_000).toFixed(1)} Mbps
              </span>
            </div>

            {advisoryWarning && (
              <div
                className={`rounded-xl px-3 py-2.5 text-xs flex items-start gap-2 border ${
                  !detectedFormat.supported
                    ? 'bg-rose-500/10 border-rose-500/35 text-rose-200'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                }`}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{advisoryWarning}</span>
              </div>
            )}

            {onOpenDeviceTest && (
              <button
                type="button"
                onClick={onOpenDeviceTest}
                className="w-full min-h-[40px] rounded-xl bg-[#181329] hover:bg-[#231b3b] border border-white/10 text-xs font-semibold text-[#d8d0f2] flex items-center justify-center gap-1.5"
              >
                <Smartphone className="w-3.5 h-3.5 text-violet-400" />
                <span>Run Device Compatibility Check</span>
              </button>
            )}

            <button
              type="button"
              disabled={!detectedFormat.supported}
              onClick={handleStartExport}
              className="w-full min-h-[48px] rounded-2xl bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-[0_0_24px_rgba(139,92,246,0.45)] transition-all"
            >
              <Download className="w-4 h-4" />
              <span>Render &amp; Export Video</span>
            </button>
          </div>
        )}

        {/* Rendering Progress */}
        {status === 'rendering' && (
          <div className="space-y-4 py-2">
            <div className="flex justify-between text-xs">
              <span className="text-[#d8d0f2] font-medium">
                Rendering {quality} @ {fps} FPS...
              </span>
              <span className="font-mono-tabular text-violet-300 font-semibold">
                {progress}%{etaSec !== null ? ` · ~${etaSec}s` : ''}
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-[#08070d] overflow-hidden border border-white/10">
              <div
                style={{ width: `${progress}%` }}
                className="h-full bg-gradient-to-r from-violet-600 to-fuchsia-500 transition-all duration-150"
              />
            </div>
            <p className="text-xs text-[#8f86ad]">
              Keep this screen active while Edit EasyGame renders your tracks and audio.
            </p>
            <button
              type="button"
              onClick={handleCancelRender}
              className="w-full min-h-[44px] rounded-xl bg-[#181329] hover:bg-[#231b3b] border border-white/10 text-xs font-semibold text-[#d8d0f2]"
            >
              Cancel Export
            </button>
          </div>
        )}

        {/* Done */}
        {status === 'done' && downloadUrl && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-emerald-400 text-sm font-semibold">
              <CheckCircle2 className="w-5 h-5 shrink-0" />
              <span>Export Complete ({quality})</span>
            </div>

            {fallbackNote && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs text-amber-200 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{fallbackNote}</span>
              </div>
            )}

            <video
              src={downloadUrl}
              controls
              playsInline
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth > 0) {
                  setVerifiedMeta(
                    `Verified ${v.videoWidth}×${v.videoHeight}${
                      Number.isFinite(v.duration) && v.duration > 0
                        ? ` · ${v.duration.toFixed(1)}s`
                        : ''
                    }`
                  );
                }
              }}
              className="w-full max-h-56 rounded-xl bg-black border border-white/10"
            />
            {verifiedMeta && (
              <p className="text-[11px] font-mono-tabular text-violet-300 text-center">
                {verifiedMeta}
              </p>
            )}

            <div className="flex gap-2">
              <a
                href={downloadUrl}
                download={`${safeSlug}_${quality}.${fileExt}`}
                onClick={(e) => {
                  if (isNativeApp) {
                    e.preventDefault();
                    const file = downloadFileRef.current;
                    if (!file) {
                      setDownloadNote('The exported file is no longer available. Please export again.');
                      return;
                    }
                    if (nativeSaving) return;
                    setNativeSaving(true);
                    setDownloadNote('Preparing the video for saving…');
                    void (async () => {
                      try {
                        const [{ Filesystem, Directory }, { Share }] = await Promise.all([
                          import('@capacitor/filesystem'),
                          import('@capacitor/share'),
                        ]);
                        const fsApi = {
                          writeFile: (o: { path: string; data: string; recursive?: boolean }) =>
                            Filesystem.writeFile({ path: o.path, data: o.data, directory: Directory.Cache, recursive: o.recursive }),
                          appendFile: (o: { path: string; data: string }) =>
                            Filesystem.appendFile({ path: o.path, data: o.data, directory: Directory.Cache }),
                          deleteFile: (o: { path: string }) => Filesystem.deleteFile({ path: o.path, directory: Directory.Cache }),
                        };
                        const out = await saveFileNatively(file, `${safeSlug}_${quality}.${fileExt}`, fsApi, Share, undefined, (p) =>
                          setDownloadNote(`Preparing the video for saving… ${Math.round(p * 100)}%`)
                        );
                        setDownloadNote(out.message);
                      } catch {
                        setDownloadNote('The video could not be saved on this phone. Please try again.');
                      } finally {
                        setNativeSaving(false);
                      }
                    })();
                    return;
                  }
                  // Normal browsers: the link downloads by itself (unchanged).
                  if (deliveryEnv !== 'claude-artifact') return;
                  e.preventDefault();
                  const file = downloadFileRef.current;
                  const api = artifactDownloadsRef.current;
                  if (!file) {
                    setDownloadNote('The exported file is no longer available. Please export again.');
                    return;
                  }
                  if (!api) {
                    setDownloadNote(ARTIFACT_DOWNLOADS_UNAVAILABLE_MESSAGE);
                    return;
                  }
                  setDownloadNote(null);
                  // Called inside the tap so the platform can show its save prompt.
                  void saveWithArtifactDownloads(api, file, `${safeSlug}_${quality}.${fileExt}`).then((out) =>
                    setDownloadNote(out.message)
                  );
                }}
                className="flex-1 min-h-[46px] rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(139,92,246,0.4)]"
              >
                <Download className="w-4 h-4" />
                <span>{isNativeApp ? `Save / Share (.${fileExt})` : `Download (.${fileExt})`}</span>
              </a>
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = false;
                  setErrorMsg('');
                  setFallbackNote(null);
                  setVerifiedMeta(null);
                  setProgress(0);
                  setEtaSec(null);
                  setStatus('idle');
                  // The finished file is not shown any more; delete it from storage.
                  void fileReleaser.releaseNow();
                  downloadFileRef.current = null;
                  setDownloadNote(null);
                }}
                className="min-h-[46px] px-4 rounded-xl bg-[#181329] border border-white/10 text-xs font-semibold text-[#c7bfe3]"
              >
                Re-export
              </button>
            </div>
            {downloadNote && (
              <p role="status" aria-live="polite" className="text-[11px] text-violet-300 text-center">
                {downloadNote}
              </p>
            )}
          </div>
        )}

        {/* Error */}
        {status === 'error' && (
          <div className="space-y-3">
            <p className="text-sm text-rose-400">{errorMsg}</p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = false;
                  setErrorMsg('');
                  setFallbackNote(null);
                  setVerifiedMeta(null);
                  setProgress(0);
                  setEtaSec(null);
                  setStatus('idle');
                }}
                className="flex-1 min-h-[44px] rounded-xl bg-[#181329] border border-white/10 text-xs font-semibold text-white"
              >
                Try Again
              </button>
              {onOpenDeviceTest && (
                <button
                  type="button"
                  onClick={onOpenDeviceTest}
                  className="min-h-[44px] px-4 rounded-xl bg-[#181329] border border-violet-500/40 text-xs font-semibold text-violet-300"
                >
                  Device Test
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
