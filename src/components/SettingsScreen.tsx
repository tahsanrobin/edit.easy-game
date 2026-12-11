import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, Film, HardDrive, History, Info, Settings2, Shield, Smartphone, Trash2 } from 'lucide-react';
import type { AspectRatio } from '../types/editor';
import type {
  AppSettings,
  SettingsBitrateQuality,
  SettingsExportFps,
  SettingsExportResolution,
} from '../services/appSettings';
import { formatFileSize, type ExportHistoryEntry } from '../services/exportHistory';
import { cleanupStaleExportFiles } from '../services/export/exportStorage';
import { formatTimecode } from '../services/videoCompositor';

/** Shown in About. Keep in step with the GitHub release tag. */
export const APP_VERSION_LABEL = '0.4.0-beta';

interface SettingsScreenProps {
  settings: AppSettings;
  onChangeSettings: (patch: Partial<AppSettings>) => void;
  exportHistory: ExportHistoryEntry[];
  onClearExportHistory: () => void;
  onOpenDeviceTest: () => void;
  onClose: () => void;
  /** Scroll straight to a section when opened (e.g. from the Home "Export history" tile). */
  initialSection?: 'history';
  /** Shown when the device refused to save settings. */
  saveWarning?: string | null;
}

function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string; sub?: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-[12px] font-semibold text-[#c7bfe3]">{label}</p>
      <div role="radiogroup" aria-label={label} className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
        {options.map((o) => {
          const active = o.value === value;
          return (
            <button
              key={String(o.value)}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(o.value)}
              className={`min-h-[44px] px-2 rounded-xl border text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                active ? 'bg-violet-600 border-violet-400 text-white' : 'bg-white/[0.04] border-white/10 text-[#d8d0f2] hover:bg-white/[0.08]'
              }`}
            >
              <span className="block text-[13px] font-semibold">{o.label}</span>
              {o.sub && <span className={`block text-[10.5px] ${active ? 'text-white/80' : 'text-[#8f86ad]'}`}>{o.sub}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Section({ id, icon: Icon, title, children }: { id?: string; icon: React.ComponentType<{ className?: string }>; title: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={id ? `${id}-title` : undefined} className="rounded-[20px] bg-[#120e20] border border-white/[0.07] p-4 space-y-4 scroll-mt-20">
      <h2 id={id ? `${id}-title` : undefined} className="flex items-center gap-2 font-display text-[15px] font-bold text-white">
        <Icon className="w-4 h-4 text-violet-300" />
        {title}
      </h2>
      {children}
    </section>
  );
}

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch {
    return new Date(ts).toISOString();
  }
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  settings,
  onChangeSettings,
  exportHistory,
  onClearExportHistory,
  onOpenDeviceTest,
  onClose,
  initialSection,
  saveWarning,
}) => {
  const [storage, setStorage] = useState<{ usage: number; quota: number } | null | 'unavailable'>(null);
  const [cleanupNote, setCleanupNote] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const refreshStorage = () => {
    const est = typeof navigator !== 'undefined' ? navigator.storage?.estimate : undefined;
    if (!est) {
      setStorage('unavailable');
      return;
    }
    navigator.storage
      .estimate()
      .then((e) => setStorage({ usage: e.usage ?? 0, quota: e.quota ?? 0 }))
      .catch(() => setStorage('unavailable'));
  };

  useEffect(() => {
    refreshStorage();
    if (initialSection === 'history') {
      requestAnimationFrame(() => document.getElementById('settings-history')?.scrollIntoView({ block: 'start' }));
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCleanup = async () => {
    setCleaning(true);
    setCleanupNote(null);
    // Age 0: every finished export file not in use right now. Videos already downloaded or
    // shared are not affected; only the app's own temporary copies are removed.
    const removed = await cleanupStaleExportFiles(undefined, 0);
    setCleaning(false);
    setCleanupNote(removed.length === 0 ? 'No leftover export files were found.' : `Removed ${removed.length} leftover export file${removed.length === 1 ? '' : 's'}.`);
    refreshStorage();
  };

  const usagePct = storage && storage !== 'unavailable' && storage.quota > 0 ? Math.min(100, (storage.usage / storage.quota) * 100) : null;

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 12 }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
      className="fixed inset-0 z-50 bg-[#08070d] text-[#f4f1ff] flex flex-col"
    >
      <header className="shrink-0 max-w-2xl w-full mx-auto px-3 sm:px-6 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2 flex items-center gap-2">
        <button
          type="button"
          onClick={onClose}
          aria-label="Back to home"
          className="w-11 h-11 rounded-xl flex items-center justify-center hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <h1 className="font-display text-lg font-bold text-white">Settings</h1>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-2xl w-full mx-auto px-4 sm:px-6 pb-[calc(2rem+env(safe-area-inset-bottom))] space-y-4">
          {saveWarning && (
            <p role="alert" className="rounded-xl bg-amber-500/12 border border-amber-400/40 px-3 py-2 text-xs text-amber-100">
              {saveWarning}
            </p>
          )}

          <Section icon={Film} title="Export defaults">
            <p className="text-[11.5px] text-[#8f86ad] -mt-2">The Export panel starts with these. You can still change them for each video.</p>
            <Segmented<SettingsExportResolution>
              label="Resolution"
              value={settings.defaultExportResolution}
              onChange={(v) => onChangeSettings({ defaultExportResolution: v })}
              options={[
                { value: '480p', label: '480p', sub: 'Fast, small' },
                { value: '720p', label: '720p', sub: 'Balanced' },
                { value: '1080p', label: '1080p', sub: 'Sharpest' },
              ]}
            />
            <Segmented<SettingsExportFps>
              label="Frame rate"
              value={settings.defaultExportFps}
              onChange={(v) => onChangeSettings({ defaultExportFps: v })}
              options={[
                { value: 30, label: '30 FPS' },
                { value: 60, label: '60 FPS', sub: 'Smoother, bigger' },
              ]}
            />
            <Segmented<SettingsBitrateQuality>
              label="Quality"
              value={settings.defaultBitrateQuality}
              onChange={(v) => onChangeSettings({ defaultBitrateQuality: v })}
              options={[
                { value: 'data_saver', label: 'Saver' },
                { value: 'balanced', label: 'Standard' },
                { value: 'high', label: 'High' },
              ]}
            />
          </Section>

          <Section icon={Settings2} title="New projects">
            <Segmented<AspectRatio>
              label="Canvas ratio"
              value={settings.defaultAspectRatio}
              onChange={(v) => onChangeSettings({ defaultAspectRatio: v })}
              options={[
                { value: '9:16', label: '9:16', sub: 'Reels' },
                { value: '16:9', label: '16:9', sub: 'Wide' },
                { value: '1:1', label: '1:1', sub: 'Square' },
              ]}
            />
          </Section>

          <Section id="settings-history" icon={History} title="Export history">
            {exportHistory.length === 0 ? (
              <p className="text-[12.5px] text-[#a39bc0]">No exports yet. Finished exports will be listed here.</p>
            ) : (
              <>
                <p className="text-[11.5px] text-[#8f86ad] -mt-2">
                  This list only records details. The videos are wherever you downloaded or saved them.
                </p>
                <ul className="divide-y divide-white/[0.06]">
                  {exportHistory.map((e) => (
                    <li key={e.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[13px] font-semibold text-white truncate">{e.projectTitle}</p>
                        <p className="text-[11px] text-[#8f86ad]">{formatDate(e.createdAt)}</p>
                      </div>
                      <p className="shrink-0 text-right text-[11px] font-mono-tabular text-[#c7bfe3] leading-snug">
                        {e.width}×{e.height} · {e.fps} fps
                        <br />
                        {e.container.toUpperCase()} · {formatTimecode(e.durationSec)} · {formatFileSize(e.sizeBytes)}
                      </p>
                    </li>
                  ))}
                </ul>
                {confirmClearHistory ? (
                  <div className="flex items-center gap-2">
                    <p className="flex-1 text-[12px] text-[#d8d0f2]">Clear the list? Your videos are not deleted.</p>
                    <button type="button" onClick={() => setConfirmClearHistory(false)} className="min-h-[40px] px-3 rounded-xl bg-white/[0.06] text-xs font-semibold">
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onClearExportHistory();
                        setConfirmClearHistory(false);
                      }}
                      className="min-h-[40px] px-3 rounded-xl bg-rose-600 text-white text-xs font-semibold"
                    >
                      Clear
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearHistory(true)}
                    className="min-h-[40px] px-3 rounded-xl bg-white/[0.06] border border-white/10 text-xs font-semibold text-[#d8d0f2] inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear history
                  </button>
                )}
              </>
            )}
          </Section>

          <Section icon={HardDrive} title="Storage">
            {storage === null ? (
              <p className="text-[12.5px] text-[#a39bc0]">Checking…</p>
            ) : storage === 'unavailable' ? (
              <p className="text-[12.5px] text-[#a39bc0]">This browser does not report how much space the app uses.</p>
            ) : (
              <div className="space-y-1.5">
                <div className="h-2 rounded-full bg-white/[0.08] overflow-hidden" aria-hidden="true">
                  <div className="h-full bg-violet-500" style={{ width: `${Math.max(1, usagePct ?? 0)}%` }} />
                </div>
                <p className="text-[12.5px] text-[#d8d0f2]">
                  Using {formatFileSize(storage.usage)} of about {formatFileSize(storage.quota)} available to the app.
                </p>
              </div>
            )}
            <p className="text-[11.5px] text-[#8f86ad]">
              Projects and imported media are stored on this device only. Deleting a project from Home frees its media.
            </p>
            <button
              type="button"
              disabled={cleaning}
              onClick={() => void handleCleanup()}
              className="min-h-[44px] px-4 rounded-xl bg-white/[0.06] border border-white/10 text-[13px] font-semibold text-white disabled:opacity-60"
            >
              {cleaning ? 'Cleaning…' : 'Remove leftover export files'}
            </button>
            {cleanupNote && (
              <p role="status" className="text-[12px] text-violet-300">
                {cleanupNote}
              </p>
            )}
          </Section>

          <Section icon={Smartphone} title="This device">
            <p className="text-[12.5px] text-[#a39bc0] -mt-1">Check which resolutions and frame rates this phone can export.</p>
            <button
              type="button"
              onClick={onOpenDeviceTest}
              className="min-h-[44px] px-4 rounded-xl bg-violet-600 hover:bg-violet-500 text-[13px] font-semibold text-white"
            >
              Run device test
            </button>
          </Section>

          <Section icon={Shield} title="Privacy">
            <p className="text-[12.5px] text-[#d8d0f2] leading-relaxed">
              Edit EasyGame works without an account. Your projects, media and settings stay on this device and are not uploaded anywhere. Accounts and cloud backup are not available yet.
            </p>
          </Section>

          <Section icon={Info} title="About">
            <p className="text-[12.5px] text-[#d8d0f2]">
              Edit EasyGame <span className="font-mono-tabular text-[#a39bc0]">v{APP_VERSION_LABEL}</span>
            </p>
            <p className="text-[11.5px] text-[#8f86ad]">Beta build. Please report problems with a screenshot.</p>
          </Section>
        </div>
      </div>
    </motion.div>
  );
};
