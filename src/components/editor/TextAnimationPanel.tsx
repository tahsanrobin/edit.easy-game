import React, { useState } from 'react';
import { Play } from 'lucide-react';
import type { TextLoopAnimationType, TextMotionType, TextOverlay } from '../../types/editor';
import { TEXT_LOOP_OPTIONS, TEXT_MOTION_OPTIONS, resolveTextAnimation } from '../../services/textAnimation';

interface TextAnimationPanelProps {
  text: TextOverlay;
  onUpdate: (patch: Partial<TextOverlay>) => void;
  /** Jump to a time and play, to see the animation. */
  onPreviewFrom?: (time: number) => void;
}

type Part = 'in' | 'out' | 'loop';

const PHASE_MIN_SEC = 0.1;
const PHASE_MAX_SEC = 2;

/**
 * Text animation in three parts: In (entrance), Out (exit, its In played in reverse) and Loop
 * (runs the whole time). Shows what the text really does, including texts saved with the older
 * single "animation" setting, which keep working until changed here.
 */
export default function TextAnimationPanel({ text, onUpdate, onPreviewFrom }: TextAnimationPanelProps) {
  const [part, setPart] = useState<Part>('in');
  const resolved = resolveTextAnimation(text);
  const phase = part === 'in' ? resolved.entrance : resolved.exit;
  const maxPhase = Math.max(PHASE_MIN_SEC, Math.min(PHASE_MAX_SEC, text.duration));

  const pickMotion = (type: TextMotionType) => {
    const value = { type };
    onUpdate(part === 'in' ? { animationIn: value } : { animationOut: value });
  };
  const setPhaseDuration = (duration: number) => {
    const value = { type: phase.type, duration };
    onUpdate(part === 'in' ? { animationIn: value } : { animationOut: value });
  };
  const pickLoop = (loop: TextLoopAnimationType) => onUpdate({ loopAnimation: loop });

  const previewStart = () => {
    if (part === 'out') {
      const end = text.startTime + text.duration;
      return Math.max(text.startTime, end - resolved.exit.duration - 0.4);
    }
    return text.startTime;
  };

  const hasAny = resolved.entrance.type !== 'none' || resolved.exit.type !== 'none' || resolved.loop !== 'none';
  const tabs: Array<{ id: Part; label: string; active: boolean }> = [
    { id: 'in', label: 'In', active: resolved.entrance.type !== 'none' },
    { id: 'out', label: 'Out', active: resolved.exit.type !== 'none' },
    { id: 'loop', label: 'Loop', active: resolved.loop !== 'none' },
  ];

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-[#b5add1]">Text Animation</span>
        <div className="flex items-center gap-1.5">
          {onPreviewFrom && hasAny && (
            <button
              type="button"
              onClick={() => onPreviewFrom(previewStart())}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-white/5 border border-white/10 text-[#d8d0f2]"
            >
              <Play className="w-3 h-3 fill-current" />
              Preview
            </button>
          )}
          {hasAny && (
            <button
              type="button"
              onClick={() =>
                onUpdate({ animation: undefined, animationIn: undefined, animationOut: undefined, loopAnimation: undefined })
              }
              className="h-7 px-2.5 rounded-lg text-[11px] font-semibold bg-white/5 border border-white/10 text-[#d8d0f2]"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div role="tablist" aria-label="Animation part" className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#08070d] border border-white/10">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={part === t.id}
            onClick={() => setPart(t.id)}
            className={`relative h-8 rounded-lg text-[12px] font-semibold ${
              part === t.id ? 'bg-violet-600 text-white' : 'text-[#b5add1]'
            }`}
          >
            {t.label}
            {t.active && (
              <span aria-hidden="true" className="absolute top-1.5 right-2 w-1.5 h-1.5 rounded-full bg-fuchsia-400" />
            )}
          </button>
        ))}
      </div>

      {part === 'loop' ? (
        <div role="radiogroup" aria-label="Loop animation" className="grid grid-cols-3 gap-1.5">
          {TEXT_LOOP_OPTIONS.map((o) => (
            <OptionButton key={o.id} label={o.label} selected={resolved.loop === o.id} onClick={() => pickLoop(o.id)} />
          ))}
        </div>
      ) : (
        <>
          <div
            role="radiogroup"
            aria-label={part === 'in' ? 'In animation' : 'Out animation'}
            className="grid grid-cols-3 gap-1.5"
          >
            {TEXT_MOTION_OPTIONS.map((o) => (
              <OptionButton key={o.id} label={o.label} selected={phase.type === o.id} onClick={() => pickMotion(o.id)} />
            ))}
          </div>
          {phase.type !== 'none' && (
            <label className="block space-y-1">
              <span className="flex justify-between text-[11px]">
                <span className="text-[#b5add1]">{part === 'in' ? 'In length' : 'Out length'}</span>
                <span className="font-mono-tabular text-violet-300">{phase.duration.toFixed(2)}s</span>
              </span>
              <input
                type="range"
                aria-label={part === 'in' ? 'In length' : 'Out length'}
                min={PHASE_MIN_SEC}
                max={maxPhase}
                step={0.05}
                value={Math.min(maxPhase, Math.max(PHASE_MIN_SEC, phase.duration))}
                onChange={(e) => setPhaseDuration(Number(e.target.value))}
                className="w-full neon-range"
              />
            </label>
          )}
        </>
      )}
    </div>
  );
}

function OptionButton({ label, selected, onClick }: { label: string; selected: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={`min-h-[36px] rounded-lg text-[11px] font-semibold transition-colors ${
        selected ? 'bg-violet-600 text-white' : 'bg-[#08070d] border border-white/10 text-[#b5add1]'
      }`}
    >
      {label}
    </button>
  );
}
