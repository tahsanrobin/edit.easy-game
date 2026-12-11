import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { MotionTrackData, TextOverlay, VideoClip } from '../../types/editor';
import { RotateCw } from 'lucide-react';
import { computeClipSpans, getTextOverlayLayout } from '../../services/videoCompositor';
import { patchTextStyle } from '../../services/textStyle';

/** Limits shared with the Text panel sliders. */
export const TEXT_POSITION_MIN = 2;
export const TEXT_POSITION_MAX = 98;
export const TEXT_FONT_SIZE_MIN = 20;
export const TEXT_FONT_SIZE_MAX = 120;
/** Within this many % of the middle, a dragged text snaps to the centre line. */
const SNAP_PCT = 1.5;
/** Pointer movement (screen px) before a press counts as a drag rather than a tap. */
const TAP_SLOP_PX = 6;
/** Smallest touch area around a text (screen px), however small the text looks. */
const MIN_HIT_W = 44;
const MIN_HIT_H = 36;
/** Rotation snaps to 0/90/180/-90 degrees within this many degrees. */
const ROTATE_SNAP_DEG = 4;

/** Wrap any angle into -180..180. */
export function normalizeDegrees(deg: number): number {
  const d = ((((deg + 180) % 360) + 360) % 360) - 180;
  return d === -180 ? 180 : d;
}

/** Round to whole degrees and snap to the nearest right angle when close to it. */
export function snapRotation(deg: number): number {
  const d = normalizeDegrees(deg);
  for (const target of [-180, -90, 0, 90, 180]) {
    if (Math.abs(d - target) <= ROTATE_SNAP_DEG) return target === -180 ? 180 : target;
  }
  return Math.round(d);
}

interface TextTransformLayerProps {
  textOverlays: TextOverlay[];
  clips: VideoClip[];
  motionTracks: MotionTrackData[];
  currentTime: number;
  width: number;
  height: number;
  selectedTextId: string | null;
  editableTextIds: ReadonlySet<string>;
  onSelectText: (id: string, openTools: boolean) => void;
  onUpdateText: (id: string, patch: Partial<TextOverlay>) => void;
}

type Gesture =
  | {
      kind: 'move';
      id: string;
      pointerId: number;
      startX: number;
      startY: number;
      baseX: number;
      baseY: number;
      moved: boolean;
      wasSelected: boolean;
      canMove: boolean;
    }
  | { kind: 'resize'; id: string; pointerId: number; centerX: number; centerY: number; startDist: number; startSize: number }
  | {
      kind: 'rotate';
      id: string;
      pointerId: number;
      centerX: number;
      centerY: number;
      startAngle: number;
      startRotation: number;
    };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

let measureCtx: CanvasRenderingContext2D | null = null;
function getMeasureContext(): CanvasRenderingContext2D | null {
  if (!measureCtx && typeof document !== 'undefined') {
    measureCtx = document.createElement('canvas').getContext('2d');
  }
  return measureCtx;
}

/**
 * Touch layer over the paused preview: tap a text to select it, drag to move it (snaps to the
 * centre lines), drag the corner handle to resize it. Each drag is one undo step
 * (data-undo-gesture). Never drawn into the video.
 */
export function TextTransformLayer({
  textOverlays,
  clips,
  motionTracks,
  currentTime,
  width,
  height,
  selectedTextId,
  editableTextIds,
  onSelectText,
  onUpdateText,
}: TextTransformLayerProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  // Text whose tools open on the click that follows a tap (opening on pointer-up would let that
  // click land on the tool sheet's backdrop and close it again).
  const openOnClickRef = useRef<string | null>(null);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [guides, setGuides] = useState<{ v: boolean; h: boolean }>({ v: false, h: false });

  useEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const update = () => setStageSize({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const allClipSpans = useMemo(
    () => [
      ...computeClipSpans(clips, 'V1'),
      ...computeClipSpans(clips, 'V2'),
      ...computeClipSpans(clips, 'V3'),
      ...computeClipSpans(clips, 'V4'),
    ],
    [clips]
  );

  const boxes = useMemo(() => {
    const ctx = getMeasureContext();
    if (!ctx) return [];
    return textOverlays
      .filter(
        (t) =>
          editableTextIds.has(t.id) &&
          currentTime >= t.startTime &&
          currentTime <= t.startTime + t.duration
      )
      .map((t) => ({ text: t, layout: getTextOverlayLayout(ctx, t, currentTime, width, height, motionTracks, allClipSpans) }))
      .filter((b): b is { text: TextOverlay; layout: NonNullable<typeof b.layout> } => b.layout !== null);
  }, [textOverlays, editableTextIds, currentTime, width, height, motionTracks, allClipSpans]);

  const toScreen = stageSize.w > 0 ? stageSize.w / width : 0;
  if (toScreen === 0) return <div ref={layerRef} className="absolute inset-0 pointer-events-none" />;

  const endGesture = (e: React.PointerEvent) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gestureRef.current = null;
    setGuides({ v: false, h: false });
    // A tap (no drag) on a text that was already selected opens its tools, on the click.
    openOnClickRef.current = g.kind === 'move' && !g.moved && g.wasSelected ? g.id : null;
  };

  return (
    <div ref={layerRef} className="absolute inset-0 z-10 pointer-events-none">
      {guides.v && <div className="absolute inset-y-0 left-1/2 w-px bg-fuchsia-300/90 shadow-[0_0_6px_rgba(232,121,249,0.9)]" />}
      {guides.h && <div className="absolute inset-x-0 top-1/2 h-px bg-fuchsia-300/90 shadow-[0_0_6px_rgba(232,121,249,0.9)]" />}

      {boxes.map(({ text, layout }) => {
        const selected = text.id === selectedTextId;
        const s = layout.scale * toScreen;
        const boxLeft = layout.left * s;
        const boxTop = layout.top * s;
        const boxW = (layout.right - layout.left) * s;
        const boxH = (layout.bottom - layout.top) * s;
        const hitW = Math.max(boxW, MIN_HIT_W);
        const hitH = Math.max(boxH, MIN_HIT_H);
        const hitLeft = boxLeft - (hitW - boxW) / 2;
        const hitTop = boxTop - (hitH - boxH) / 2;
        // Centre of the text box on screen (the box is rotated around the anchor point).
        const boxCenterOnScreen = () => {
          const rect = layerRef.current!.getBoundingClientRect();
          const lx = ((layout.left + layout.right) / 2) * s;
          const ly = ((layout.top + layout.bottom) / 2) * s;
          const rad = (layout.rotationDeg * Math.PI) / 180;
          return {
            x: rect.left + layout.x * toScreen + lx * Math.cos(rad) - ly * Math.sin(rad),
            y: rect.top + layout.y * toScreen + lx * Math.sin(rad) + ly * Math.cos(rad),
          };
        };
        const userRotation = text.style?.rotation ?? 0;
        return (
          <div
            key={text.id}
            className="absolute"
            style={{
              left: layout.x * toScreen,
              top: layout.y * toScreen,
              width: 0,
              height: 0,
              transform: layout.rotationDeg ? `rotate(${layout.rotationDeg}deg)` : undefined,
            }}
          >
            <div
              role="button"
              tabIndex={-1}
              aria-label={`${selected ? 'Move' : 'Select'} text: ${text.text}`}
              data-undo-gesture=""
              data-text-box={text.id}
              onClick={(e) => {
                e.stopPropagation();
                if (openOnClickRef.current === text.id) {
                  openOnClickRef.current = null;
                  onSelectText(text.id, true);
                }
              }}
              onPointerDown={(e) => {
                e.stopPropagation();
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                if (!selected) onSelectText(text.id, false);
                gestureRef.current = {
                  kind: 'move',
                  id: text.id,
                  pointerId: e.pointerId,
                  startX: e.clientX,
                  startY: e.clientY,
                  baseX: layout.baseXPercent,
                  baseY: layout.baseYPercent,
                  moved: false,
                  wasSelected: selected,
                  canMove: !layout.attached,
                };
              }}
              onPointerMove={(e) => {
                const g = gestureRef.current;
                if (!g || g.kind !== 'move' || g.pointerId !== e.pointerId) return;
                e.stopPropagation();
                const dx = e.clientX - g.startX;
                const dy = e.clientY - g.startY;
                if (!g.moved && Math.hypot(dx, dy) < TAP_SLOP_PX) return;
                g.moved = true;
                if (!g.canMove) return;
                let nx = g.baseX + (dx / stageSize.w) * 100;
                let ny = g.baseY + (dy / stageSize.h) * 100;
                const snapV = Math.abs(nx - 50) < SNAP_PCT;
                const snapH = Math.abs(ny - 50) < SNAP_PCT;
                if (snapV) nx = 50;
                if (snapH) ny = 50;
                setGuides({ v: snapV, h: snapH });
                nx = Math.round(clamp(nx, TEXT_POSITION_MIN, TEXT_POSITION_MAX) * 10) / 10;
                ny = Math.round(clamp(ny, TEXT_POSITION_MIN, TEXT_POSITION_MAX) * 10) / 10;
                onUpdateText(g.id, {
                  xPercent: nx,
                  yPercent: ny,
                  positionY: ny < 34 ? 'top' : ny < 67 ? 'center' : 'bottom',
                });
              }}
              onPointerUp={endGesture}
              onPointerCancel={endGesture}
              style={{ left: hitLeft, top: hitTop, width: hitW, height: hitH }}
              className={`absolute pointer-events-auto touch-none ${
                selected ? (layout.attached ? 'cursor-default' : 'cursor-move') : 'cursor-pointer'
              }`}
            />
            {selected && (
              <div
                aria-hidden="true"
                style={{ left: boxLeft, top: boxTop, width: boxW, height: boxH }}
                className="absolute pointer-events-none rounded-md border-2 border-dashed border-fuchsia-300/90 bg-fuchsia-400/5"
              />
            )}
            {selected && (
              <div
                role="slider"
                aria-label="Drag to resize text"
                aria-valuemin={TEXT_FONT_SIZE_MIN}
                aria-valuemax={TEXT_FONT_SIZE_MAX}
                aria-valuenow={text.fontSize}
                tabIndex={-1}
                data-undo-gesture=""
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  const { x: centerX, y: centerY } = boxCenterOnScreen();
                  gestureRef.current = {
                    kind: 'resize',
                    id: text.id,
                    pointerId: e.pointerId,
                    centerX,
                    centerY,
                    startDist: Math.max(8, Math.hypot(e.clientX - centerX, e.clientY - centerY)),
                    startSize: text.fontSize,
                  };
                }}
                onPointerMove={(e) => {
                  const g = gestureRef.current;
                  if (!g || g.kind !== 'resize' || g.pointerId !== e.pointerId) return;
                  e.stopPropagation();
                  const dist = Math.hypot(e.clientX - g.centerX, e.clientY - g.centerY);
                  const size = Math.round(clamp((g.startSize * dist) / g.startDist, TEXT_FONT_SIZE_MIN, TEXT_FONT_SIZE_MAX));
                  if (size !== text.fontSize) onUpdateText(g.id, { fontSize: size });
                }}
                onPointerUp={endGesture}
                onPointerCancel={endGesture}
                style={{ left: boxLeft + boxW, top: boxTop + boxH }}
                className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 pointer-events-auto touch-none cursor-nwse-resize flex items-center justify-center"
              >
                <span className="w-4 h-4 rounded-full bg-white border-2 border-fuchsia-500 shadow-[0_0_8px_rgba(232,121,249,0.8)]" />
              </div>
            )}
            {selected && (
              <div
                role="slider"
                aria-label="Drag to rotate text"
                aria-valuemin={-180}
                aria-valuemax={180}
                aria-valuenow={userRotation}
                aria-valuetext={`${userRotation} degrees`}
                tabIndex={-1}
                data-undo-gesture=""
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onUpdateText(text.id, { style: patchTextStyle(text.style, { rotation: undefined }) });
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  const { x: centerX, y: centerY } = boxCenterOnScreen();
                  gestureRef.current = {
                    kind: 'rotate',
                    id: text.id,
                    pointerId: e.pointerId,
                    centerX,
                    centerY,
                    startAngle: (Math.atan2(e.clientY - centerY, e.clientX - centerX) * 180) / Math.PI,
                    startRotation: userRotation,
                  };
                }}
                onPointerMove={(e) => {
                  const g = gestureRef.current;
                  if (!g || g.kind !== 'rotate' || g.pointerId !== e.pointerId) return;
                  e.stopPropagation();
                  const angle = (Math.atan2(e.clientY - g.centerY, e.clientX - g.centerX) * 180) / Math.PI;
                  const next = snapRotation(g.startRotation + (angle - g.startAngle));
                  if (next !== (text.style?.rotation ?? 0)) {
                    onUpdateText(g.id, {
                      style: patchTextStyle(text.style, { rotation: next === 0 ? undefined : next }),
                    });
                  }
                }}
                onPointerUp={endGesture}
                onPointerCancel={endGesture}
                style={{ left: boxLeft + boxW / 2, top: boxTop - 22 }}
                className="absolute -translate-x-1/2 -translate-y-1/2 w-8 h-8 pointer-events-auto touch-none cursor-grab active:cursor-grabbing flex items-center justify-center"
              >
                <span className="w-6 h-6 rounded-full bg-white text-fuchsia-600 border-2 border-fuchsia-500 shadow-[0_0_8px_rgba(232,121,249,0.8)] flex items-center justify-center">
                  <RotateCw className="w-3.5 h-3.5" strokeWidth={2.75} />
                </span>
                <span
                  aria-hidden="true"
                  className="absolute top-full left-1/2 -translate-x-1/2 w-px h-2 bg-fuchsia-300/90"
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
