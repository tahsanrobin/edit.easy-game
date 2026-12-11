import React from 'react';
import { Diamond, Trash2 } from 'lucide-react';
import type { KeyframeEasing, VfxLayer } from '../../types/editor';
import {
  removeVfxKeyframe,
  setVfxKeyframeEasing,
  sortedVfxKeyframes,
  upsertVfxKeyframe,
  vfxKeyframeAt,
  vfxValuesAt,
} from '../../services/vfxKeyframes';

interface VfxKeyframePanelProps {
  layer: VfxLayer;
  currentTime: number;
  onSeek: (time: number) => void;
  onUpdateLayer: (patch: Partial<VfxLayer>) => void;
}

const EASING_OPTIONS: Array<{ value: KeyframeEasing; label: string }> = [
  { value: 'linear', label: 'Linear' },
  { value: 'ease_in', label: 'Ease in' },
  { value: 'ease_out', label: 'Ease out' },
  { value: 'ease_in_out', label: 'Smooth' },
];

/** Keyframes so an effect layer's Intensity and Opacity can change over its length. */
export const VfxKeyframePanel: React.FC<VfxKeyframePanelProps> = ({ layer, currentTime, onSeek, onUpdateLayer }) => {
  const localTime = currentTime - layer.startTime;
  const inRange = localTime >= -0.001 && localTime <= layer.duration + 0.001;
  const keyframes = sortedVfxKeyframes(layer);
  const atPlayhead = inRange ? vfxKeyframeAt(layer, localTime) : undefined;
  const now = vfxValuesAt(layer, localTime);

  const addOrUpdate = () => {
    if (!inRange) return;
    onUpdateLayer({
      keyframes: upsertVfxKeyframe(layer, localTime, { intensity: now.intensity, opacity: now.opacity }),
    });
  };

  const clearAll = () => {
    // Keep the look at the playhead as the plain value, so removing keyframes doesn't jump.
    onUpdateLayer({ keyframes: [], intensity: Math.round(now.intensity), opacity: Math.round(now.opacity) });
  };

  return (
    <div className="rounded-xl bg-[#0d0a16] border border-white/10 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-white inline-flex items-center gap-1.5">
          <Diamond className="w-3.5 h-3.5 text-violet-300" />
          Keyframes
        </span>
        <span className="text-[11px] font-mono-tabular text-[#9d94ba]">{keyframes.length}</span>
      </div>

      <button
        type="button"
        disabled={!inRange}
        onClick={addOrUpdate}
        className="w-full min-h-[40px] rounded-lg bg-violet-600 hover:bg-violet-500 disabled:bg-white/[0.06] disabled:text-[#7d7499] text-white text-[12px] font-semibold"
      >
        {atPlayhead ? 'Update keyframe at playhead' : 'Add keyframe at playhead'}
      </button>
      <p className="text-[10.5px] text-[#8f86ad] leading-snug">
        {!inRange
          ? `Move the playhead inside this effect (${layer.startTime.toFixed(1)}s – ${(layer.startTime + layer.duration).toFixed(1)}s) to add keyframes.`
          : keyframes.length > 0
            ? 'Intensity and Opacity now follow the keyframes. Moving those sliders sets a keyframe at the playhead.'
            : 'Add two or more keyframes with different Intensity or Opacity to make the effect fade or pulse.'}
      </p>

      {keyframes.length > 0 && (
        <>
          <ul className="space-y-1.5">
            {keyframes.map((k, i) => {
              const current = atPlayhead?.id === k.id;
              return (
                <li
                  key={k.id}
                  className={`flex items-center gap-1.5 rounded-lg px-2 py-1.5 border ${
                    current ? 'border-violet-400 bg-violet-500/15' : 'border-white/[0.06] bg-white/[0.03]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSeek(layer.startTime + k.time)}
                    aria-label={`Go to keyframe at ${k.time.toFixed(2)} seconds`}
                    className="min-h-[32px] px-1.5 rounded-md text-[11px] font-mono-tabular text-violet-200 hover:bg-white/[0.08]"
                  >
                    {k.time.toFixed(2)}s
                  </button>
                  <span className="flex-1 text-[10.5px] font-mono-tabular text-[#c7bfe3] truncate">
                    I {k.intensity} · O {k.opacity}
                  </span>
                  {i > 0 && (
                    <select
                      aria-label={`Curve into keyframe at ${k.time.toFixed(2)} seconds`}
                      value={k.easing ?? 'linear'}
                      onChange={(e) => onUpdateLayer({ keyframes: setVfxKeyframeEasing(layer, k.id, e.target.value as KeyframeEasing) })}
                      className="min-h-[30px] rounded-md bg-[#161126] border border-white/10 text-[10.5px] text-white px-1"
                    >
                      {EASING_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => onUpdateLayer({ keyframes: removeVfxKeyframe(layer, k.id) })}
                    aria-label={`Delete keyframe at ${k.time.toFixed(2)} seconds`}
                    className="w-8 h-8 rounded-md flex items-center justify-center text-[#9d94ba] hover:text-rose-300 hover:bg-white/[0.06]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
          <button type="button" onClick={clearAll} className="text-[11px] font-semibold text-rose-300 hover:text-rose-200">
            Remove all keyframes
          </button>
        </>
      )}
    </div>
  );
};
