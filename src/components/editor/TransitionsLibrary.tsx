import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { Check, Layers, Play, Search, Star, X } from 'lucide-react';
import type { TransitionDirection, TransitionType, VideoClip } from '../../types/editor';
import {
  TRANSITION_CATEGORIES,
  TRANSITION_REGISTRY,
  filterTransitions,
  transitionPatchForPick,
  type TransitionTab,
} from '../../services/transitionRegistry';
import {
  clampTransitionDuration,
  clampTransitionIntensity,
  isClipEligibleForTransition,
} from '../../services/transitionEngine';
import { TransitionThumbnail } from './EffectThumbnail';

interface TransitionsLibraryProps {
  clips: VideoClip[];
  selectedClip: VideoClip | null;
  favorites: string[];
  onToggleFavorite: (id: string) => void;
  /** Select a cut (the clip after it) on the timeline. */
  onSelectCut: (clipId: string) => void;
  onUpdateClip: (clipId: string, patch: Partial<VideoClip>) => void;
  onApplyToAll: (
    transitionIn: TransitionType,
    transitionDuration: number,
    transitionDirection?: TransitionDirection,
    transitionIntensity?: number
  ) => void;
  /** Play the video from just before this cut. */
  onPreviewCut: (clipId: string) => void;
  onClose: () => void;
}

export const TransitionsLibrary: React.FC<TransitionsLibraryProps> = ({
  clips,
  selectedClip,
  favorites,
  onToggleFavorite,
  onSelectCut,
  onUpdateClip,
  onApplyToAll,
  onPreviewCut,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<TransitionTab>('all');
  const [note, setNote] = useState<string | null>(null);

  const results = useMemo(() => filterTransitions(TRANSITION_REGISTRY, { query, tab, favorites }), [query, tab, favorites]);
  const v1Clips = clips.filter((c) => (c.track ?? 'V1') === 'V1');
  const cutClips = v1Clips.slice(1);
  const target = isClipEligibleForTransition(clips, selectedClip) ? selectedClip : null;
  const targetCutIndex = target ? v1Clips.findIndex((c) => c.id === target.id) : -1;
  const cutName = (index: number) => `Cut ${index} → ${index + 1}`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pick = (id: TransitionType, label: string) => {
    if (!target) {
      setNote(cutClips.length > 0 ? 'Pick a cut above first.' : 'Add at least 2 clips on Track V1 to use transitions.');
      return;
    }
    onUpdateClip(target.id, transitionPatchForPick(target, id));
    setNote(id === 'none' ? `${cutName(targetCutIndex)} is now a hard cut.` : `${label} on ${cutName(targetCutIndex)}.`);
  };

  const applyAll = () => {
    if (!target) return;
    onApplyToAll(
      target.transitionIn,
      clampTransitionDuration(target.transitionDuration),
      target.transitionDirection,
      clampTransitionIntensity(target.transitionIntensity)
    );
  };

  const tabs: Array<{ id: TransitionTab; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'favorites', label: 'Favorites' },
    ...TRANSITION_CATEGORIES,
  ];
  const fav = (id: string) => favorites.includes(id);
  const targetLabel = target ? TRANSITION_REGISTRY.find((e) => e.id === target.transitionIn)?.label ?? 'Hard Cut' : '';

  return (
    <>
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="fixed inset-0 z-40 bg-black/60"
      />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby="transitions-library-title"
        initial={{ y: 40, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 40, opacity: 0 }}
        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        className="fixed z-50 inset-x-0 bottom-0 h-[82dvh] rounded-t-[24px] lg:inset-auto lg:left-1/2 lg:top-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2 lg:w-[760px] lg:h-[80vh] lg:rounded-[24px] bg-[#0f0b1a] border border-white/10 text-[#f4f1ff] flex flex-col shadow-[0_-20px_60px_rgba(0,0,0,0.5)]"
      >
        <div aria-hidden="true" className="lg:hidden mx-auto mt-2 w-10 h-1 rounded-full bg-white/20 shrink-0" />

        <header className="shrink-0 px-4 pt-3 pb-2 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 id="transitions-library-title" className="font-display text-lg font-bold text-white">
              Transitions
            </h2>
            <p className="text-[11.5px] text-[#8f86ad] truncate">
              {target ? (
                <>
                  Tap one to use it on <span className="text-[#d8d0f2] font-semibold">{cutName(targetCutIndex)}</span>
                </>
              ) : cutClips.length > 0 ? (
                'Pick a cut, then tap a transition.'
              ) : (
                'Add at least 2 clips on Track V1 to use transitions.'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close transitions"
            className="w-10 h-10 shrink-0 rounded-xl flex items-center justify-center hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            <X className="w-5 h-5" />
          </button>
        </header>

        <div className="shrink-0 px-4 space-y-2.5">
          {cutClips.length > 0 && (
            <div role="radiogroup" aria-label="Cut" className="flex gap-1.5 overflow-x-auto pb-1 -mx-4 px-4 [scrollbar-width:none]">
              {cutClips.map((c, idx) => {
                const on = target?.id === c.id;
                const label = TRANSITION_REGISTRY.find((e) => e.id === c.transitionIn)?.label ?? 'Hard Cut';
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => {
                      setNote(null);
                      onSelectCut(c.id);
                    }}
                    className={`shrink-0 min-h-[40px] px-3 rounded-xl border text-left ${
                      on ? 'bg-violet-600/30 border-violet-400 text-white' : 'bg-white/[0.04] border-white/10 text-[#c7bfe3]'
                    }`}
                  >
                    <span className="block text-[11px] font-semibold whitespace-nowrap">{cutName(idx + 1)}</span>
                    <span className="block text-[10px] text-violet-300 whitespace-nowrap">{label}</span>
                  </button>
                );
              })}
            </div>
          )}
          <label className="relative block">
            <span className="sr-only">Search transitions</span>
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8f86ad]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search transitions (fade, glitch, zoom…)"
              className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-white/[0.06] border border-white/10 text-sm text-white placeholder:text-[#8f86ad] focus:outline-none focus:border-violet-400"
            />
          </label>
          <div role="tablist" aria-label="Transition categories" className="flex gap-1.5 overflow-x-auto pb-1 -mx-4 px-4 [scrollbar-width:none]">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`shrink-0 min-h-[34px] px-3 rounded-full text-[12px] font-semibold whitespace-nowrap inline-flex items-center gap-1 transition-colors ${
                  tab === t.id ? 'bg-white text-[#100c1c]' : 'bg-white/[0.06] text-[#c7bfe3] hover:bg-white/[0.1]'
                }`}
              >
                {t.id === 'favorites' && <Star className="w-3.5 h-3.5" />}
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {note && (
          <p role="status" aria-live="polite" className="shrink-0 mx-4 mt-1 rounded-xl bg-violet-500/15 border border-violet-400/30 px-3 py-2 text-[12px] text-violet-100">
            {note}
          </p>
        )}

        <div className="flex-1 overflow-y-auto px-4 pt-2 pb-3">
          {results.length === 0 ? (
            <p className="py-10 text-center text-sm text-[#a39bc0]">
              {tab === 'favorites' && !query ? 'No favorites yet. Tap the star on a transition to keep it here.' : 'No transitions match your search.'}
            </p>
          ) : (
            <ul className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-2">
              {results.map((entry) => {
                const active = !!target && target.transitionIn === entry.id;
                return (
                  <li key={entry.id} className="relative">
                    <button
                      type="button"
                      onClick={() => pick(entry.id, entry.label)}
                      aria-pressed={active}
                      aria-label={`${entry.label}${active ? ', on' : ''}. ${entry.description}`}
                      className={`w-full h-full text-left rounded-2xl border p-2 pb-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                        active ? 'bg-violet-600/25 border-violet-400' : 'bg-white/[0.04] border-white/[0.08] hover:bg-white/[0.08]'
                      }`}
                    >
                      <span aria-hidden="true" className="relative block w-full aspect-[4/3] rounded-xl overflow-hidden mb-2 bg-[#14101f]">
                        <TransitionThumbnail id={entry.id} className="absolute inset-0 w-full h-full" />
                        {active && (
                          <span className="absolute left-1.5 top-1.5 w-5 h-5 rounded-full bg-violet-500 flex items-center justify-center">
                            <Check className="w-3 h-3 text-white" strokeWidth={3} />
                          </span>
                        )}
                      </span>
                      <span className="block text-[12.5px] font-semibold text-white leading-tight truncate">{entry.label}</span>
                      <span className="block text-[10.5px] text-[#8f86ad] truncate">{active ? 'On this cut' : entry.description}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(entry.id)}
                      aria-label={fav(entry.id) ? `Remove ${entry.label} from favorites` : `Add ${entry.label} to favorites`}
                      aria-pressed={fav(entry.id)}
                      className="absolute right-1.5 top-1.5 w-8 h-8 rounded-full bg-black/45 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                    >
                      <Star className={`w-4 h-4 ${fav(entry.id) ? 'text-amber-300 fill-amber-300' : 'text-white/80'}`} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {target && (
          <div className="shrink-0 px-4 pt-2 pb-[calc(0.75rem+var(--app-safe-bottom))] flex gap-2 border-t border-white/[0.06]">
            <button
              type="button"
              onClick={() => {
                onPreviewCut(target.id);
                onClose();
              }}
              disabled={target.transitionIn === 'none'}
              className="flex-1 min-h-[46px] rounded-xl bg-white/[0.06] border border-white/10 text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              <Play className="w-4 h-4 fill-current" />
              Preview cut
            </button>
            {cutClips.length > 1 && (
              <button
                type="button"
                onClick={applyAll}
                className="flex-1 min-h-[46px] rounded-xl bg-white/[0.06] border border-white/10 text-[13px] font-semibold inline-flex items-center justify-center gap-1.5"
                title={`Use ${targetLabel} on every cut`}
              >
                <Layers className="w-4 h-4" />
                All cuts
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="flex-[1.2] min-h-[46px] rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-[13px] font-bold shadow-[0_0_20px_rgba(139,92,246,0.4)]"
            >
              Done
            </button>
          </div>
        )}
      </motion.div>
    </>
  );
};
