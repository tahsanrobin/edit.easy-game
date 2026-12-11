import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, Check, Eye, Layers, Palette, Pause, Play, Search, Sparkles, Star, X } from 'lucide-react';
import type { VfxLayer, VideoClip } from '../../types/editor';
import {
  EFFECT_CATEGORIES,
  EFFECT_REGISTRY,
  filterEffects,
  isEffectActiveOnClip,
  type EffectEntry,
  type EffectTab,
} from '../../services/effectRegistry';
import {
  buildEffectDraft,
  buildVfxLayer,
  clipPatchWithAmount,
  defaultEffectSettings,
  type EffectDraft,
  type EffectSettings,
} from '../../services/effectPreview';

interface EffectsLibraryProps {
  /** Clip that clip effects and filters apply to (the selected clip, or the first one). */
  targetClip: VideoClip | null;
  favorites: string[];
  onToggleFavorite: (id: string) => void;
  currentTime: number;
  totalDuration: number;
  isPlaying: boolean;
  onTogglePlay: () => void;
  /** What the preview should draw on top of the timeline right now (null = nothing). */
  onDraftChange: (draft: EffectDraft | null) => void;
  /** Commits a VFX layer on the FX track. */
  onAddLayer: (layer: VfxLayer) => void;
  onUpdateClip: (clipId: string, patch: Partial<VideoClip>) => void;
  onClose: () => void;
}

const KIND_LABEL: Record<EffectEntry['kind'], string> = { layer: 'Layer', clip: 'Clip effect', filter: 'Filter' };
const KIND_ICON: Record<EffectEntry['kind'], React.ComponentType<{ className?: string }>> = {
  layer: Layers,
  clip: Sparkles,
  filter: Palette,
};

function swatchBackground(color: string): string {
  return `radial-gradient(circle at 30% 30%, ${color}cc, transparent 60%), radial-gradient(circle at 75% 75%, ${color}66, transparent 55%), #14101f`;
}

function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      <span className="flex items-center justify-between text-[12px] mb-1">
        <span className="font-semibold text-[#d8d0f2]">{label}</span>
        <span className="font-mono-tabular text-violet-300">{format ? format(value) : Math.round(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-violet-500 h-6"
      />
    </label>
  );
}

export const EffectsLibrary: React.FC<EffectsLibraryProps> = ({
  targetClip,
  favorites,
  onToggleFavorite,
  currentTime,
  totalDuration,
  isPlaying,
  onTogglePlay,
  onDraftChange,
  onAddLayer,
  onUpdateClip,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<EffectTab>('all');
  const [note, setNote] = useState<string | null>(null);
  // Detail view: the effect being tried, its settings, and where a layer would start.
  const [selected, setSelected] = useState<{ entry: EffectEntry; startAt: number } | null>(null);
  const [settings, setSettings] = useState<EffectSettings | null>(null);
  const [comparing, setComparing] = useState(false);

  const results = useMemo(() => filterEffects(EFFECT_REGISTRY, { query, tab, favorites }), [query, tab, favorites]);

  // The live preview: what the editor should draw while this effect is being tried.
  const draft = useMemo(() => {
    if (!selected || !settings) return null;
    return buildEffectDraft(selected.entry, targetClip, settings, { currentTime: selected.startAt, totalDuration });
  }, [selected, settings, targetClip, totalDuration]);

  useEffect(() => {
    onDraftChange(comparing ? null : draft);
  }, [draft, comparing, onDraftChange]);

  // Closing the library always removes the preview.
  useEffect(() => () => onDraftChange(null), [onDraftChange]);

  const openDetail = (entry: EffectEntry) => {
    if (entry.kind !== 'layer' && !targetClip) {
      setNote('Add a video clip first. Clip effects and filters go on a clip.');
      return;
    }
    setNote(null);
    setComparing(false);
    setSettings(defaultEffectSettings(entry, targetClip));
    setSelected({ entry, startAt: currentTime });
  };

  const closeDetail = () => {
    setSelected(null);
    setSettings(null);
    setComparing(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (selected) closeDetail();
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, selected]);

  const apply = () => {
    if (!selected || !settings) return;
    const { entry } = selected;
    if (entry.kind === 'layer') {
      onAddLayer(buildVfxLayer(entry.vfxType, { currentTime: selected.startAt, totalDuration }, settings));
      setNote(`Added ${entry.label} on the FX track.`);
    } else if (targetClip) {
      const patch = clipPatchWithAmount(entry, targetClip, settings.amount);
      if (patch) onUpdateClip(targetClip.id, patch);
      setNote(`Applied ${entry.label} to "${targetClip.name}".`);
    }
    closeDetail();
  };

  const remove = () => {
    if (!selected || !targetClip) return;
    const patch = clipPatchWithAmount(selected.entry, targetClip, 0);
    if (patch) onUpdateClip(targetClip.id, patch);
    setNote(`Removed ${selected.entry.label} from "${targetClip.name}".`);
    closeDetail();
  };

  const startCompare = () => setComparing(true);
  const endCompare = () => setComparing(false);

  const tabs: Array<{ id: EffectTab; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'favorites', label: 'Favorites' },
    ...EFFECT_CATEGORIES,
  ];

  const set = (patch: Partial<EffectSettings>) => setSettings((s) => (s ? { ...s, ...patch } : s));

  // List view covers most of the screen; while trying an effect the sheet shrinks (and the
  // backdrop goes away) so the video preview above stays visible.
  const sheetClass = selected
    ? 'fixed z-50 inset-x-0 bottom-0 max-h-[54dvh] rounded-t-[24px] lg:inset-auto lg:right-6 lg:bottom-6 lg:w-[400px] lg:max-h-[70vh] lg:rounded-[24px]'
    : 'fixed z-50 inset-x-0 bottom-0 h-[82dvh] rounded-t-[24px] lg:inset-auto lg:left-1/2 lg:top-1/2 lg:-translate-x-1/2 lg:-translate-y-1/2 lg:w-[760px] lg:h-[80vh] lg:rounded-[24px]';

  const fav = (id: string) => favorites.includes(id);

  return (
    <>
      {!selected && (
        <motion.div
          aria-hidden="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 z-40 bg-black/60"
        />
      )}
      <motion.div
        role="dialog"
        aria-modal={selected ? 'false' : 'true'}
        aria-labelledby="effects-library-title"
        initial={{ y: 40, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 40, opacity: 0 }}
        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        className={`${sheetClass} bg-[#0f0b1a] border border-white/10 text-[#f4f1ff] flex flex-col shadow-[0_-20px_60px_rgba(0,0,0,0.5)]`}
      >
        <div aria-hidden="true" className="lg:hidden mx-auto mt-2 w-10 h-1 rounded-full bg-white/20 shrink-0" />

        {selected && settings ? (
          // ---------------- Detail view: try, adjust, compare, apply ----------------
          <div className="flex flex-col min-h-0">
            <header className="shrink-0 px-3 pt-2 pb-2 flex items-center gap-2">
              <button
                type="button"
                onClick={closeDetail}
                aria-label="Back to all effects"
                className="w-10 h-10 shrink-0 rounded-xl flex items-center justify-center hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <span aria-hidden="true" className="w-10 h-10 shrink-0 rounded-xl" style={{ background: swatchBackground(selected.entry.swatch) }} />
              <div className="min-w-0 flex-1">
                <h2 id="effects-library-title" className="font-display text-[16px] font-bold text-white truncate">
                  {selected.entry.label}
                </h2>
                <p className="text-[11px] text-[#8f86ad] truncate">
                  {KIND_LABEL[selected.entry.kind]} · {selected.entry.description}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onToggleFavorite(selected.entry.id)}
                aria-label={fav(selected.entry.id) ? `Remove ${selected.entry.label} from favorites` : `Add ${selected.entry.label} to favorites`}
                aria-pressed={fav(selected.entry.id)}
                className="w-10 h-10 shrink-0 rounded-xl flex items-center justify-center hover:bg-white/[0.08]"
              >
                <Star className={`w-5 h-5 ${fav(selected.entry.id) ? 'text-amber-300 fill-amber-300' : 'text-white/80'}`} />
              </button>
            </header>

            <div className="flex-1 min-h-0 overflow-y-auto px-4 space-y-3 pb-2">
              <p className="text-[11.5px] text-violet-200/90 rounded-xl bg-violet-500/10 border border-violet-400/20 px-3 py-2">
                {comparing
                  ? 'Showing the video without this effect.'
                  : selected.entry.kind === 'layer'
                    ? `Previewing on the video from ${selected.startAt.toFixed(1)} s. Not saved until you tap Apply.`
                    : `Previewing on "${targetClip?.name}". Not saved until you tap Apply.`}
              </p>

              {selected.entry.kind === 'layer' ? (
                <>
                  <Slider label="Intensity" value={settings.intensity} min={0} max={100} onChange={(v) => set({ intensity: v })} />
                  <Slider label="Opacity" value={settings.opacity} min={0} max={100} format={(v) => `${Math.round(v)}%`} onChange={(v) => set({ opacity: v })} />
                  <Slider label="Size" value={settings.size} min={10} max={200} format={(v) => `${Math.round(v)}%`} onChange={(v) => set({ size: v })} />
                  <Slider label="Speed" value={settings.speed} min={0.25} max={4} step={0.05} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => set({ speed: v })} />
                </>
              ) : (
                <Slider
                  label={selected.entry.kind === 'filter' ? 'Strength' : 'Amount'}
                  value={settings.amount}
                  min={1}
                  max={100}
                  onChange={(v) => set({ amount: v })}
                />
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={onTogglePlay}
                  className="min-h-[44px] rounded-xl bg-white/[0.06] border border-white/10 text-[13px] font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  {isPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  aria-pressed={comparing}
                  onPointerDown={startCompare}
                  onPointerUp={endCompare}
                  onPointerLeave={endCompare}
                  onPointerCancel={endCompare}
                  onKeyDown={(e) => {
                    if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault();
                      startCompare();
                    }
                  }}
                  onKeyUp={endCompare}
                  onBlur={endCompare}
                  onContextMenu={(e) => e.preventDefault()}
                  className={`min-h-[44px] rounded-xl border text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 select-none touch-none ${
                    comparing ? 'bg-white text-[#100c1c] border-white' : 'bg-white/[0.06] border-white/10'
                  }`}
                >
                  <Eye className="w-4 h-4" />
                  {comparing ? 'Before' : 'Hold to compare'}
                </button>
              </div>
            </div>

            <div className="shrink-0 px-4 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] flex gap-2 border-t border-white/[0.06]">
              {selected.entry.kind !== 'layer' && isEffectActiveOnClip(selected.entry, targetClip) && (
                <button type="button" onClick={remove} className="min-h-[46px] px-3 rounded-xl bg-rose-600/20 border border-rose-400/40 text-[13px] font-semibold text-rose-100">
                  Remove
                </button>
              )}
              <button type="button" onClick={closeDetail} className="flex-1 min-h-[46px] rounded-xl bg-white/[0.06] border border-white/10 text-[13px] font-semibold">
                Cancel
              </button>
              <button
                type="button"
                onClick={apply}
                className="flex-[1.4] min-h-[46px] rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-[13px] font-bold shadow-[0_0_20px_rgba(139,92,246,0.4)]"
              >
                {selected.entry.kind === 'layer' ? 'Add layer' : 'Apply'}
              </button>
            </div>
          </div>
        ) : (
          // ---------------- List view: search, categories, favourites ----------------
          <>
            <header className="shrink-0 px-4 pt-3 pb-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 id="effects-library-title" className="font-display text-lg font-bold text-white">
                  Effects
                </h2>
                <p className="text-[11.5px] text-[#8f86ad] truncate">
                  {targetClip ? (
                    <>
                      Tap an effect to try it on <span className="text-[#d8d0f2] font-semibold">{targetClip.name}</span>
                    </>
                  ) : (
                    'Layers go on the FX track. Add a clip to use clip effects.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close effects"
                className="w-10 h-10 shrink-0 rounded-xl flex items-center justify-center hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
              >
                <X className="w-5 h-5" />
              </button>
            </header>

            <div className="shrink-0 px-4 space-y-2.5">
              <label className="relative block">
                <span className="sr-only">Search effects</span>
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8f86ad]" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search effects (glow, glitch, sakura…)"
                  className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-white/[0.06] border border-white/10 text-sm text-white placeholder:text-[#8f86ad] focus:outline-none focus:border-violet-400"
                />
              </label>
              <div role="tablist" aria-label="Effect categories" className="flex gap-1.5 overflow-x-auto pb-1 -mx-4 px-4 [scrollbar-width:none]">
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

            <div className="flex-1 overflow-y-auto px-4 pt-2 pb-[calc(1rem+env(safe-area-inset-bottom))]">
              {results.length === 0 ? (
                <p className="py-10 text-center text-sm text-[#a39bc0]">
                  {tab === 'favorites' && !query ? 'No favorites yet. Tap the star on an effect to keep it here.' : 'No effects match your search.'}
                </p>
              ) : (
                <ul className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-2">
                  {results.map((entry) => {
                    const Icon = KIND_ICON[entry.kind];
                    const active = isEffectActiveOnClip(entry, targetClip);
                    return (
                      <li key={entry.id} className="relative">
                        <button
                          type="button"
                          onClick={() => openDetail(entry)}
                          aria-label={`${entry.label}, ${KIND_LABEL[entry.kind]}${active ? ', on' : ''}. ${entry.description}`}
                          className={`w-full h-full text-left rounded-2xl border p-2 pb-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                            active ? 'bg-violet-600/25 border-violet-400' : 'bg-white/[0.04] border-white/[0.08] hover:bg-white/[0.08]'
                          }`}
                        >
                          <span aria-hidden="true" className="relative block w-full aspect-[4/3] rounded-xl overflow-hidden mb-2" style={{ background: swatchBackground(entry.swatch) }}>
                            <Icon className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-6 text-white/90" />
                            {active && (
                              <span className="absolute left-1.5 top-1.5 w-5 h-5 rounded-full bg-violet-500 flex items-center justify-center">
                                <Check className="w-3 h-3 text-white" strokeWidth={3} />
                              </span>
                            )}
                          </span>
                          <span className="block text-[12.5px] font-semibold text-white leading-tight truncate">{entry.label}</span>
                          <span className="block text-[10.5px] text-[#8f86ad]">{active ? 'On · tap to adjust' : KIND_LABEL[entry.kind]}</span>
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
          </>
        )}
      </motion.div>
    </>
  );
};
