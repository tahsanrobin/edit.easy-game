import { Crop, FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, Snowflake } from 'lucide-react';
import type { ClipCrop, VideoClip } from '../../types/editor';
import {
  cropEdgePatch,
  FREEZE_DURATION,
  getClipEditState,
  hasClipEdits,
  hasCrop,
  isFreezeFrame,
  MAX_CROP_EDGE,
  resetClipEditsPatch,
  resetCropPatch,
  rotateClipPatch,
} from '../../services/clipEditTools';

interface ClipEditToolsProps {
  clip: VideoClip;
  onUpdateClip: (clipId: string, patch: Partial<VideoClip>) => void;
  onFreezeFrame: () => void;
}

const CROP_EDGES: Array<{ edge: keyof ClipCrop; label: string }> = [
  { edge: 'left', label: 'Left' },
  { edge: 'right', label: 'Right' },
  { edge: 'top', label: 'Top' },
  { edge: 'bottom', label: 'Bottom' },
];

const btnBase =
  'min-h-[44px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors';
const btnIdle = `${btnBase} bg-[#141022] hover:bg-[#1f1836] border-white/10 text-[#d8d0f2]`;
const btnOn = `${btnBase} bg-violet-600/30 border-violet-400/60 text-white`;

/** Mirror, Flip, Rotate, Crop and Freeze frame for the selected clip. */
export function ClipEditTools({ clip, onUpdateClip, onFreezeFrame }: ClipEditToolsProps) {
  const edit = getClipEditState(clip);
  const frozen = isFreezeFrame(clip);
  const canFreeze = !frozen && clip.sourceType !== 'image' && clip.sourceType !== 'sequence';

  return (
    <div className="rounded-2xl bg-[#120e1f] border border-white/[0.08] p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-white">Edit</span>
        <button
          type="button"
          onClick={() => onUpdateClip(clip.id, resetClipEditsPatch())}
          disabled={!hasClipEdits(clip)}
          className="min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold text-violet-200 hover:bg-white/5 disabled:opacity-40 disabled:hover:bg-transparent"
        >
          Reset all
        </button>
      </div>

      <div className="grid grid-cols-4 gap-2">
        <button
          type="button"
          aria-pressed={edit.mirror}
          onClick={() => onUpdateClip(clip.id, { mirror: edit.mirror ? undefined : true })}
          className={edit.mirror ? btnOn : btnIdle}
        >
          <FlipHorizontal2 className="w-4 h-4" />
          <span>Mirror</span>
        </button>
        <button
          type="button"
          aria-pressed={edit.flipVertical}
          onClick={() => onUpdateClip(clip.id, { flipVertical: edit.flipVertical ? undefined : true })}
          className={edit.flipVertical ? btnOn : btnIdle}
        >
          <FlipVertical2 className="w-4 h-4" />
          <span>Flip</span>
        </button>
        <button
          type="button"
          aria-label="Rotate left 90 degrees"
          onClick={() => onUpdateClip(clip.id, rotateClipPatch(clip, -1))}
          className={btnIdle}
        >
          <RotateCcw className="w-4 h-4" />
          <span>90°</span>
        </button>
        <button
          type="button"
          aria-label="Rotate right 90 degrees"
          onClick={() => onUpdateClip(clip.id, rotateClipPatch(clip, 1))}
          className={btnIdle}
        >
          <RotateCw className="w-4 h-4" />
          <span>90°</span>
        </button>
      </div>
      {edit.rotation !== 0 && (
        <p className="text-[11px] text-[#8f86ad]">Rotated {edit.rotation}°</p>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[#cfc6ea] flex items-center gap-1.5">
            <Crop className="w-3.5 h-3.5" />
            Crop
          </span>
          <button
            type="button"
            onClick={() => onUpdateClip(clip.id, resetCropPatch())}
            disabled={!hasCrop(edit.crop)}
            className="min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold text-violet-200 hover:bg-white/5 disabled:opacity-40 disabled:hover:bg-transparent"
          >
            Reset crop
          </button>
        </div>
        {CROP_EDGES.map(({ edge, label }) => {
          const pct = Math.round(edit.crop[edge] * 100);
          return (
            <label key={edge} className="flex items-center gap-2.5">
              <span className="w-12 text-[11px] text-[#8f86ad]">{label}</span>
              <input
                type="range"
                min={0}
                max={Math.round(MAX_CROP_EDGE * 100)}
                step={1}
                value={pct}
                aria-label={`Crop ${label.toLowerCase()}`}
                onChange={(e) => onUpdateClip(clip.id, cropEdgePatch(clip, edge, Number(e.target.value) / 100))}
                className="flex-1 accent-violet-500"
              />
              <span className="w-9 text-right text-[11px] font-mono-tabular text-violet-300">{pct}%</span>
            </label>
          );
        })}
      </div>

      <button
        type="button"
        onClick={onFreezeFrame}
        disabled={!canFreeze}
        className={`${btnIdle} w-full disabled:opacity-40`}
      >
        <Snowflake className="w-4 h-4 text-sky-300" />
        <span>{frozen ? 'This clip is a freeze frame' : `Freeze frame at playhead (${FREEZE_DURATION}s)`}</span>
      </button>
    </div>
  );
}
