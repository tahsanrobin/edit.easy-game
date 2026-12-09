/**
 * Frame-clock video encode loop.
 *
 * For i = 0 … frameCount-1: ask for frame i (drawn for timeline time i/fps), wrap it in a
 * VideoFrame stamped exactly i/fps, encode it, close it. The loop waits whenever the encoder
 * has too many frames queued, so a slow device makes export slower but never drops a frame,
 * and memory stays bounded. Encoded chunks go to a sink (the muxer).
 */
import { frameDurationUs, frameTimestampUs } from './frameClock';

export const MAX_ENCODE_QUEUE = 6;

export interface EncodeProgress {
  framesDone: number;
  frameCount: number;
  /** Export speed relative to real time (1 = as fast as playback). */
  speed: number;
  /** Estimated seconds left, from the speed over the last few seconds. */
  secondsLeft: number | null;
}

export interface VideoEncodeLoopOptions {
  config: VideoEncoderConfig;
  fps: number;
  frameCount: number;
  /** Draws frame i and returns the canvas holding it. */
  renderFrame: (index: number) => Promise<CanvasImageSource> | CanvasImageSource;
  onChunk: (chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata) => void | Promise<void>;
  onProgress?: (p: EncodeProgress) => void;
  signal?: AbortSignal;
  /** Keyframe interval in seconds (default 2). */
  keyframeIntervalSec?: number;
  /** Override for tests. */
  createEncoder?: (init: VideoEncoderInit) => VideoEncoder;
}

function abortError() {
  return new DOMException('Export cancelled', 'AbortError');
}

export async function runVideoEncodeLoop(opts: VideoEncodeLoopOptions): Promise<{ framesEncoded: number; chunks: number }> {
  const { fps, frameCount, signal } = opts;
  let encoderError: Error | null = null;
  let chunks = 0;
  const pendingSink: Promise<void>[] = [];
  const encoder = (opts.createEncoder ?? ((init) => new VideoEncoder(init)))({
    output: (chunk, meta) => {
      chunks++;
      const r = opts.onChunk(chunk, meta);
      if (r) pendingSink.push(r);
    },
    error: (e) => {
      encoderError = e instanceof Error ? e : new Error(String(e));
    },
  });
  encoder.configure(opts.config);

  const keyEvery = Math.max(1, Math.round((opts.keyframeIntervalSec ?? 2) * fps));
  const started = performance.now();
  const recent: Array<{ wall: number; frame: number }> = [{ wall: started, frame: 0 }];

  const waitForQueue = async () => {
    while (encoder.encodeQueueSize > MAX_ENCODE_QUEUE) {
      if (encoderError) throw encoderError;
      if (signal?.aborted) throw abortError();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5);
        encoder.addEventListener?.('dequeue', () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
    }
  };

  try {
    for (let i = 0; i < frameCount; i++) {
      if (signal?.aborted) throw abortError();
      if (encoderError) throw encoderError;
      await waitForQueue();
      const source = await opts.renderFrame(i);
      const frame = new VideoFrame(source, {
        timestamp: frameTimestampUs(i, fps),
        duration: frameDurationUs(i, fps),
      });
      try {
        encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
      } finally {
        frame.close();
      }

      if (opts.onProgress) {
        const now = performance.now();
        recent.push({ wall: now, frame: i + 1 });
        while (recent.length > 2 && now - recent[0].wall > 3000) recent.shift();
        const span = (now - recent[0].wall) / 1000;
        const framesPerSec = span > 0 ? (i + 1 - recent[0].frame) / span : 0;
        opts.onProgress({
          framesDone: i + 1,
          frameCount,
          speed: framesPerSec / fps,
          secondsLeft: framesPerSec > 0 ? (frameCount - i - 1) / framesPerSec : null,
        });
      }
    }
    await encoder.flush();
    await Promise.all(pendingSink);
    if (encoderError) throw encoderError;
    return { framesEncoded: frameCount, chunks };
  } finally {
    if (encoder.state !== 'closed') {
      try {
        encoder.close();
      } catch {
        // Already closed
      }
    }
  }
}
