import React, { useEffect, useMemo, useRef } from 'react';
import type { EffectEntry } from '../../services/effectRegistry';
import { renderTimelineFrame, type MediaCache } from '../../services/videoCompositor';
import {
  THUMB_FPS,
  THUMB_MAX_DPR,
  THUMB_STILL_TIME,
  buildEffectSample,
  isAnimatedPreview,
  thumbLoopTime,
} from '../../services/effectThumbnail';

/**
 * One timer draws every moving tile that is on screen, THUMB_FPS times a second. Tiles scrolled
 * out of view, a hidden app, or the list being closed cost nothing. Colour filters, and every tile
 * when "reduce motion" is on, show one still frame.
 */
type Draw = (time: number) => void;
const visible = new Set<Draw>();
/** Still tiles, redrawn only when the sample picture finishes loading. */
const stills = new Set<Draw>();
const sharedCache: MediaCache = { videos: new Map(), images: new Map() };
let timer: number | null = null;

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function tick() {
  if (typeof document !== 'undefined' && document.hidden) return;
  const t = reducedMotion() ? THUMB_STILL_TIME : thumbLoopTime(performance.now());
  visible.forEach((draw) => draw(t));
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

// Redraw as soon as the sample picture has loaded (tiles drawn before it show only the backdrop).
sharedCache.onMediaReady = () => {
  stills.forEach((draw) => draw(THUMB_STILL_TIME));
  tick();
};

interface EffectThumbnailProps {
  entry: EffectEntry;
  className?: string;
}

export function EffectThumbnail({ entry, className }: EffectThumbnailProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sample = useMemo(() => buildEffectSample(entry), [entry]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw: Draw = (time) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      const dpr = Math.min(THUMB_MAX_DPR, window.devicePixelRatio || 1);
      const w = Math.round(rect.width * dpr);
      const h = Math.round(rect.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      try {
        renderTimelineFrame(ctx, w, h, time, sample.clips, [], sharedCache, false, true, sample.vfxLayers);
      } catch {
        // A preview must never break the menu; the tile keeps its colour backdrop.
      }
    };

    // The first draw also starts loading the sample picture (the compositor's own loader).
    if (!isAnimatedPreview(entry) || reducedMotion()) {
      draw(THUMB_STILL_TIME);
      stills.add(draw);
      return () => {
        stills.delete(draw);
      };
    }

    draw(thumbLoopTime(performance.now()));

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
  }, [sample, entry]);

  return <canvas ref={canvasRef} aria-hidden="true" className={className} />;
}
