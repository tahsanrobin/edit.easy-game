import React, { useState } from 'react';
import { ChevronDown, RotateCcw } from 'lucide-react';
import type { TextOverlay, TextStyleSettings } from '../../types/editor';
import {
  DEFAULT_GLOW_COLOR,
  DEFAULT_OUTLINE_COLOR,
  DEFAULT_SHADOW_COLOR,
  TEXT_STYLE_COLORS,
  TEXT_STYLE_LIMITS,
  isHexColor,
  patchTextStyle,
  presetBackground,
} from '../../services/textStyle';
import { TEXT_FONTS, getTextFont } from '../../data/textFonts';

interface TextStylePanelProps {
  text: TextOverlay;
  onChange: (style: TextStyleSettings | undefined) => void;
}

/** Stage 4 per-text styling: outline, shadow, glow, background, spacing, rotation and bold. */
export default function TextStylePanel({ text, onChange }: TextStylePanelProps) {
  const [open, setOpen] = useState(true);
  const style = text.style ?? {};
  const set = (patch: Partial<TextStyleSettings>) => onChange(patchTextStyle(text.style, patch));
  const presetBg = presetBackground(text.stylePreset);
  const hasStyle = text.style !== undefined;

  return (
    <div className="rounded-xl bg-[#0e0b18] border border-white/8">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left"
      >
        <span className="text-[12px] font-semibold text-[#d8d0f2]">Text style</span>
        <span className="flex items-center gap-2">
          {hasStyle && <span className="text-[10px] text-violet-300">Customised</span>}
          <ChevronDown className={`w-4 h-4 text-[#b5add1] transition-transform ${open ? 'rotate-180' : ''}`} />
        </span>
      </button>

      {open && (
        <div className="px-3 pb-3 space-y-3">
          <FontPicker value={style.font} onChange={(font) => set({ font })} />

          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-pressed={style.bold === true}
              onClick={() => set({ bold: style.bold ? undefined : true })}
              className={`px-3 h-8 rounded-lg text-[12px] font-extrabold border ${
                style.bold ? 'bg-violet-600 border-violet-400 text-white' : 'bg-white/5 border-white/10 text-[#d8d0f2]'
              }`}
            >
              Bold
            </button>
            <button
              type="button"
              disabled={!hasStyle}
              onClick={() => onChange(undefined)}
              className="ml-auto inline-flex items-center gap-1.5 px-3 h-8 rounded-lg text-[12px] bg-white/5 border border-white/10 text-[#d8d0f2] disabled:opacity-40"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset style
            </button>
          </div>

          <StyleSlider
            label="Outline"
            value={style.outlineWidth ?? 0}
            limits={TEXT_STYLE_LIMITS.outlineWidth}
            onChange={(v) => set({ outlineWidth: v === 0 ? undefined : v })}
          />
          {(style.outlineWidth ?? 0) > 0 && (
            <ColorRow
              label="Outline colour"
              value={style.outlineColor ?? DEFAULT_OUTLINE_COLOR}
              onChange={(c) => set({ outlineColor: c })}
            />
          )}

          <StyleSlider
            label="Shadow"
            value={style.shadow ?? 0}
            limits={TEXT_STYLE_LIMITS.shadow}
            onChange={(v) => set({ shadow: v === 0 ? undefined : v })}
          />
          {(style.shadow ?? 0) > 0 && (
            <ColorRow
              label="Shadow colour"
              value={style.shadowColor ?? DEFAULT_SHADOW_COLOR}
              onChange={(c) => set({ shadowColor: c })}
            />
          )}

          <StyleSlider
            label="Glow"
            value={style.glow ?? 0}
            limits={TEXT_STYLE_LIMITS.glow}
            onChange={(v) => set({ glow: v === 0 ? undefined : v })}
          />
          {(style.glow ?? 0) > 0 && (
            <ColorRow
              label="Glow colour"
              value={style.glowColor ?? DEFAULT_GLOW_COLOR}
              onChange={(c) => set({ glowColor: c })}
            />
          )}

          <StyleSlider
            label="Background"
            unit="%"
            value={style.backgroundOpacity ?? presetBg.opacity}
            limits={TEXT_STYLE_LIMITS.backgroundOpacity}
            onChange={(v) => set({ backgroundOpacity: v === presetBg.opacity && !style.backgroundColor ? undefined : v })}
          />
          {(style.backgroundOpacity ?? presetBg.opacity) > 0 && (
            <ColorRow
              label="Background colour"
              value={style.backgroundColor ?? presetBg.color}
              onChange={(c) => set({ backgroundColor: c })}
            />
          )}

          <StyleSlider
            label="Letter spacing"
            value={style.letterSpacing ?? 0}
            limits={TEXT_STYLE_LIMITS.letterSpacing}
            onChange={(v) => set({ letterSpacing: v === 0 ? undefined : v })}
          />
          <StyleSlider
            label="Line spacing"
            unit="%"
            value={style.lineHeight ?? 100}
            limits={TEXT_STYLE_LIMITS.lineHeight}
            step={5}
            onChange={(v) => set({ lineHeight: v === 100 ? undefined : v })}
          />
          <StyleSlider
            label="Rotation"
            unit="°"
            value={style.rotation ?? 0}
            limits={TEXT_STYLE_LIMITS.rotation}
            onChange={(v) => set({ rotation: v === 0 ? undefined : v })}
          />
        </div>
      )}
    </div>
  );
}

/** Horizontal list of fonts, each shown in its own font. */
function FontPicker({ value, onChange }: { value: string | undefined; onChange: (font: string | undefined) => void }) {
  const current = getTextFont(value);
  return (
    <div className="space-y-1.5">
      <span className="flex justify-between text-[11px]">
        <span className="text-[#b5add1]">Font</span>
        <span className="text-violet-300">{current?.label ?? 'Style default'}</span>
      </span>
      <div role="radiogroup" aria-label="Font" className="flex gap-2 overflow-x-auto studio-scroll pb-1 -mx-1 px-1">
        <FontChip label="Default" selected={!current} onClick={() => onChange(undefined)} />
        {TEXT_FONTS.map((font) => (
          <FontChip
            key={font.id}
            label={font.label}
            fontFamily={`"${font.family}", ${font.fallback}`}
            fontWeight={font.weight}
            selected={current?.id === font.id}
            onClick={() => onChange(font.id)}
          />
        ))}
      </div>
    </div>
  );
}

function FontChip({
  label,
  fontFamily,
  fontWeight,
  selected,
  onClick,
}: {
  label: string;
  fontFamily?: string;
  fontWeight?: number;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={`Font ${label}`}
      onClick={onClick}
      className={`shrink-0 h-14 min-w-[72px] px-2.5 rounded-lg border flex flex-col items-center justify-center gap-0.5 ${
        selected ? 'bg-violet-600/30 border-violet-400 text-white' : 'bg-white/5 border-white/10 text-[#d8d0f2]'
      }`}
    >
      <span style={{ fontFamily, fontWeight }} className="text-[17px] leading-none">
        Aa
      </span>
      <span className="text-[10px] leading-none text-[#b5add1] whitespace-nowrap">{label}</span>
    </button>
  );
}

function StyleSlider({
  label,
  value,
  limits,
  unit = '',
  step = 1,
  onChange,
}: {
  label: string;
  value: number;
  limits: { min: number; max: number };
  unit?: string;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block space-y-1">
      <span className="flex justify-between text-[11px]">
        <span className="text-[#b5add1]">{label}</span>
        <span className="font-mono-tabular text-violet-300">
          {value}
          {unit}
        </span>
      </span>
      <input
        type="range"
        aria-label={label}
        min={limits.min}
        max={limits.max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full neon-range"
      />
    </label>
  );
}

function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (color: string) => void }) {
  return (
    <div className="flex items-center gap-2 -mt-1" role="group" aria-label={label}>
      {TEXT_STYLE_COLORS.map((col) => (
        <button
          key={col}
          type="button"
          aria-label={`${label} ${col}`}
          aria-pressed={value.toLowerCase() === col}
          onClick={() => onChange(col)}
          style={{ backgroundColor: col }}
          className={`w-6 h-6 rounded-full border-2 ${
            value.toLowerCase() === col ? 'border-violet-300 scale-110' : 'border-white/20'
          }`}
        />
      ))}
      <input
        type="color"
        aria-label={`${label}, custom`}
        value={isHexColor(value) ? value : '#000000'}
        onChange={(e) => onChange(e.target.value)}
        className="w-7 h-7 rounded-md bg-transparent border border-white/15 cursor-pointer"
      />
    </div>
  );
}
