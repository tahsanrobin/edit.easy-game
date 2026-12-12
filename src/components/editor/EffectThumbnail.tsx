import React, { useEffect, useMemo, useRef } from 'react';
import type { TransitionType } from '../../types/editor';
import type { EffectEntry } from '../../services/effectRegistry';
import { renderTimelineFrame, type MediaCache } from '../../services/videoCompositor';
import {
  THUMB_FPS,
  THUMB_LOOP_SEC,
  THUMB_MAX_DPR,
  THUMB_STILL_TIME,
  buildEffectSample,
  buildTransitionSample,
  isAnimatedPreview,
  thumbLoopTime,
  type ThumbSample,
} from '../../services/effectThumbnail';

/**
 * Live preview tiles for the Effects and Transitions browsers.
 *
 * One timer draws every moving tile that is on screen, THUMB_FPS times a second. Tiles scrolled
 * out of view, a hidden app, or a closed menu cost nothing. Still tiles (colour filters, and every
 * tile when "reduce motion" is on) are drawn once.
 */
type Draw = (nowMs: number | null) => void;
const visible = new Set<Draw>();
/** Still tiles, redrawn only when a sample picture finishes loading. */
const stills = new Set<Draw>();
const sharedCache: MediaCache = { videos: new Map(), images: new Map() };
let timer: number | null = null;

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function tick() {
  if (typeof document !== 'undefined' && document.hidden) return;
  const now = reducedMotion() ? null : performance.now();
  visible.forEach((draw) => draw(now));
}

function setVisible(draw: Draw, on: boolean) {
  if (on) visible.add(draw);
  else visible.delete(draw);
  if (visible.size > 0 && timer === null) timer = window.setInterval(tick, 1000 / THUMB_FPS);
  if (visible.size === 0 && timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

// Redraw as soon as a sample picture has loaded (tiles drawn before it show only the backdrop).
sharedCache.onMediaReady = () => {
  stills.forEach((draw) => draw(null));
  tick();
};

interface SampleThumbnailProps {
  sample: ThumbSample;
  animated: boolean;
  /** Timeline time where the loop starts, and how long it runs. */
  startSec?: number;
  loopSec?: number;
  /** Timeline time shown when the tile is still. */
  stillSec: number;
  className?: string;
}

function SampleThumbnail({ sample, animated, startSec = 0, loopSec = THUMB_LOOP_SEC, stillSec, className }: SampleThumbnailProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw: Draw = (nowMs) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const dpr = Math.min(THUMB_MAX_DPR, window.devicePixelRatio || 1);
      const w = Math.round(rect.width * dpr);
      const h = Math.round(rect.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const time = nowMs === null ? stillSec : startSec + thumbLoopTime(nowMs, loopSec);
      try {
        renderTimelineFrame(ctx, w, h, time, sample.clips, [], sharedCache, false, true, sample.vfxLayers);
      } catch {
        // A preview must never break the menu; the tile keeps its colour backdrop.
      }
    };

    // The first draw also starts loading the sample pictures (the compositor's own loader).
    if (!animated || reducedMotion()) {
      draw(null);
      stills.add(draw);
      return () => {
        stills.delete(draw);
      };
    }

    draw(performance.now());

    if (typeof IntersectionObserver === 'undefined') {
      setVisible(draw, true);
      return () => setVisible(draw, false);
    }
    const io = new IntersectionObserver(([e]) => setVisible(draw, e.isIntersecting), { rootMargin: '40px' });
    io.observe(canvas);
    return () => {
      io.disconnect();
      setVisible(draw, false);
    };
  }, [sample, animated, startSec, loopSec, stillSec]);

  return <canvas ref={canvasRef} aria-hidden="true" className={className} />;
}

export function EffectThumbnail({ entry, className }: { entry: EffectEntry; className?: string }) {
  const sample = useMemo(() => buildEffectSample(entry), [entry]);
  return (
    <SampleThumbnail sample={sample} animated={isAnimatedPreview(entry)} stillSec={THUMB_STILL_TIME} className={className} />
  );
}

export function TransitionThumbnail({ id, className }: { id: TransitionType; className?: string }) {
  const s = useMemo(() => buildTransitionSample(id), [id]);
  return (
    <SampleThumbnail
      sample={s}
      animated
      startSec={s.startSec}
      loopSec={s.loopSec}
      stillSec={s.stillSec}
      className={className}
    />
  );
}
