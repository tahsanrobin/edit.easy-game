import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  Copy,
  History,
  Play,
  ImagePlus,
  LayoutTemplate,
  Pencil,
  Plus,
  RectangleHorizontal,
  RectangleVertical,
  Scissors,
  Settings,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AnimePresetItem,
  AspectRatio,
  Project,
  TemplatePresetItem,
} from '../types/editor';
import { ANIME_PRESETS, ASSET_IMAGES, TEMPLATE_PRESETS } from '../data/presets';
import { formatTimecode, getTotalTimelineDuration } from '../services/videoCompositor';
import { getProjectMediaIssues } from '../services/projectStorage';

interface HomeScreenProps {
  projects: Project[];
  defaultAspectRatio: AspectRatio;
  onChangeDefaultAspectRatio: (ratio: AspectRatio) => void;
  onCreateNewProject: (ratio: AspectRatio) => void;
  onImportFiles: (files: FileList | File[], ratio: AspectRatio) => void;
  onOpenProject: (project: Project) => void;
  onSelectAnimePreset: (preset: AnimePresetItem, ratio: AspectRatio) => void;
  onSelectTemplate: (template: TemplatePresetItem) => void;
  onDeleteProject: (id: string) => void;
  onDuplicateProject: (id: string) => void;
  onRenameProject: (id: string, title: string) => void;
  onOpenDeviceTest: () => void;
  onOpenSettings: () => void;
  onOpenExportHistory: () => void;
  isImporting: boolean;
  storageNotice?: string | null;
  onDismissStorageNotice?: () => void;
}

function formatRelativeTime(timestamp: number): string {
  const diffMin = Math.max(1, Math.floor((Date.now() - timestamp) / 60000));
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  projects,
  defaultAspectRatio,
  onChangeDefaultAspectRatio,
  onCreateNewProject,
  onImportFiles,
  onOpenProject,
  onSelectAnimePreset,
  onSelectTemplate,
  onDeleteProject,
  onDuplicateProject,
  onRenameProject,
  onOpenDeviceTest,
  onOpenSettings,
  onOpenExportHistory,
  isImporting,
  storageNotice,
  onDismissStorageNotice,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activeNavSection, setActiveNavSection] = useState<'edit' | 'anime' | 'templates' | 'import'>('edit');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [pendingDelete, setPendingDelete] = useState<Project | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!pendingDelete) return;
    cancelDeleteRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingDelete(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingDelete]);

  const confirmDelete = () => {
    if (!pendingDelete) return;
    onDeleteProject(pendingDelete.id);
    setPendingDelete(null);
  };

  const handleTriggerImport = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onImportFiles(Array.from(e.target.files), defaultAspectRatio);
      e.target.value = '';
    }
  };

  const startRename = (project: Project, e: React.MouseEvent) => {
    e.stopPropagation();
    setRenamingId(project.id);
    setRenameValue(project.title);
  };

  const commitRename = (id: string) => {
    const trimmed = renameValue.trim();
    if (trimmed) {
      onRenameProject(id, trimmed);
    }
    setRenamingId(null);
  };

  const scrollToSection = (sectionId: string, tab: 'edit' | 'anime' | 'templates') => {
    setActiveNavSection(tab);
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // Most recently edited project, for the "Continue editing" card.
  const lastEdited = projects.reduce<Project | null>(
    (best, p) => (!best || p.updatedAt > best.updatedAt ? p : best),
    null
  );

  const ratioLabel = (ratio: AspectRatio) =>
    ratio === '9:16' ? 'Reels 9:16' : ratio === '16:9' ? 'Wide 16:9' : 'Square 1:1';

  const toolTiles: Array<{
    id: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    onClick: () => void;
  }> = [
    { id: 'reels', label: 'Reels 9:16', icon: RectangleVertical, onClick: () => { onChangeDefaultAspectRatio('9:16'); onCreateNewProject('9:16'); } },
    { id: 'wide', label: 'Wide 16:9', icon: RectangleHorizontal, onClick: () => { onChangeDefaultAspectRatio('16:9'); onCreateNewProject('16:9'); } },
    { id: 'square', label: 'Square 1:1', icon: Square, onClick: () => { onChangeDefaultAspectRatio('1:1'); onCreateNewProject('1:1'); } },
    { id: 'quick', label: 'Quick FX edit', icon: Wand2, onClick: () => onSelectAnimePreset(ANIME_PRESETS[0], defaultAspectRatio) },
    { id: 'anime', label: 'Anime FX', icon: Sparkles, onClick: () => scrollToSection('anime-editing', 'anime') },
    { id: 'templates', label: 'Templates', icon: LayoutTemplate, onClick: () => scrollToSection('templates-section', 'templates') },
    { id: 'import', label: 'Import media', icon: ImagePlus, onClick: handleTriggerImport },
    { id: 'device', label: 'Device test', icon: Smartphone, onClick: onOpenDeviceTest },
  ];

  return (
    <div className="min-h-[100dvh] bg-[#08070d] text-[#f4f1ff] flex flex-col relative">
      {/* Gallery / File Picker Input (explicit extensions + MIME for Android Documents/Photos) */}
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,image/*,.mp4,.mov,.mkv,.webm,.3gp,.m4v,.png,.jpg,.jpeg,.webp"
        multiple
        className="sr-only"
        onChange={handleFileChange}
      />

      {/* Soft glow behind the top of the page */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-violet-700/25 via-violet-900/10 to-transparent"
      />

      {/* Top bar: brand chip + default canvas ratio */}
      <header className="relative z-10 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-[max(0.9rem,var(--app-safe-top))] pb-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => scrollToSection('home-top', 'edit')}
          className="inline-flex items-center gap-2 pl-1.5 pr-3 py-1.5 rounded-xl bg-white/[0.06] border border-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        >
          <img
            src={ASSET_IMAGES.logo}
            alt="Edit EasyGame logo"
            referrerPolicy="no-referrer"
            className="w-6 h-6 rounded-md object-cover"
          />
          <span className="font-display text-[14px] sm:text-[15px] font-bold tracking-tight text-white whitespace-nowrap">Edit EasyGame</span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <div
          role="radiogroup"
          aria-label="Canvas ratio for new projects"
          className="inline-flex items-center p-0.5 rounded-xl bg-white/[0.05] border border-white/10"
        >
          {(['9:16', '16:9', '1:1'] as AspectRatio[]).map((ratio) => (
            <button
              key={ratio}
              type="button"
              role="radio"
              aria-checked={defaultAspectRatio === ratio}
              aria-label={ratioLabel(ratio)}
              onClick={() => onChangeDefaultAspectRatio(ratio)}
              className={`min-h-[32px] px-2 sm:px-2.5 rounded-[10px] text-[11px] font-semibold font-mono-tabular transition-colors ${
                defaultAspectRatio === ratio ? 'bg-white text-[#100c1c]' : 'text-[#a39bc0] hover:text-white'
              }`}
            >
              {ratio}
            </button>
          ))}
          </div>
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Settings"
            className="w-9 h-9 rounded-xl bg-white/[0.06] border border-white/10 flex items-center justify-center text-[#e7e1fb] hover:bg-white/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
          >
            <Settings className="w-[18px] h-[18px]" />
          </button>
        </div>
      </header>

      <main
        id="home-top"
        className="relative z-10 flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-2 pb-[calc(5.5rem+var(--app-safe-bottom))] md:pb-12 space-y-7"
      >
        {storageNotice && (
          <div
            role="alert"
            className="rounded-2xl bg-amber-500/12 border border-amber-400/40 px-4 py-3 flex items-start justify-between gap-3 text-xs sm:text-sm text-amber-100"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <span>{storageNotice}</span>
            </div>
            {onDismissStorageNotice && (
              <button
                type="button"
                aria-label="Dismiss storage notice"
                onClick={onDismissStorageNotice}
                className="p-1 rounded-lg hover:bg-white/10 text-amber-200 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        )}

        {/* Continue editing: the last project touched, one tap away */}
        {lastEdited && (
          <button
            type="button"
            onClick={() => onOpenProject(lastEdited)}
            aria-label={`Continue editing ${lastEdited.title}`}
            className="w-full flex items-center gap-3 p-2.5 pr-3.5 rounded-[20px] bg-[#17122a] border border-violet-400/25 text-left active:scale-[0.99] transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            <span className="relative w-14 h-14 shrink-0 rounded-xl overflow-hidden bg-[#08070d]">
              <img
                src={lastEdited.coverImage || ASSET_IMAGES.cyberClutch}
                alt=""
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-violet-300">Continue editing</span>
              <span className="block font-display text-[15px] font-semibold text-white truncate">{lastEdited.title}</span>
              <span className="block text-[11.5px] text-[#8f86ad]">Edited {formatRelativeTime(lastEdited.updatedAt)}</span>
            </span>
            <span aria-hidden="true" className="w-10 h-10 shrink-0 rounded-full bg-violet-600 flex items-center justify-center">
              <Play className="w-4 h-4 text-white fill-white ml-0.5" />
            </span>
          </button>
        )}

        {/* Two big start cards */}
        <section className="grid grid-cols-[1.45fr_1fr] gap-3">
          <button
            type="button"
            onClick={() => onCreateNewProject(defaultAspectRatio)}
            className="relative min-h-[132px] sm:min-h-[168px] rounded-[22px] overflow-hidden bg-gradient-to-br from-violet-500 via-violet-600 to-fuchsia-600 active:scale-[0.99] transition-transform flex flex-col items-center justify-center gap-3 shadow-[0_14px_36px_rgba(124,58,237,0.35)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <span aria-hidden="true" className="absolute -top-10 -right-8 w-32 h-32 rounded-full bg-white/15 blur-2xl" />
            <span className="relative w-11 h-11 rounded-xl bg-[#0d0a16] flex items-center justify-center">
              <Plus className="w-6 h-6 text-white" strokeWidth={2.75} />
            </span>
            <span className="relative font-display text-lg sm:text-xl font-bold text-white">New video</span>
            <span className="relative -mt-2 text-[11px] font-medium text-white/75">{ratioLabel(defaultAspectRatio)}</span>
          </button>

          <button
            type="button"
            disabled={isImporting}
            onClick={handleTriggerImport}
            className="relative min-h-[132px] sm:min-h-[168px] rounded-[22px] overflow-hidden bg-[#17122a] border border-violet-400/25 active:scale-[0.99] transition-transform flex flex-col items-center justify-center gap-3 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            <span className="w-11 h-11 rounded-xl bg-white/10 flex items-center justify-center">
              <Upload className="w-5 h-5 text-violet-200" />
            </span>
            <span className="font-display text-base sm:text-lg font-bold text-white">
              {isImporting ? 'Loading…' : 'Import'}
            </span>
            <span className="-mt-2 text-[11px] font-medium text-[#a39bc0]">Video &amp; photos</span>
          </button>
        </section>

        {/* Tool grid */}
        <section aria-label="Quick tools" className="grid grid-cols-4 md:grid-cols-8 gap-x-2.5 gap-y-3.5">
          {toolTiles.map((tile) => {
            const Icon = tile.icon;
            return (
              <button
                key={tile.id}
                type="button"
                onClick={tile.onClick}
                className="group flex flex-col items-center gap-1.5 focus-visible:outline-none"
              >
                <span className="w-full h-[60px] rounded-2xl bg-white/[0.05] border border-white/[0.06] group-hover:bg-white/[0.09] group-active:scale-[0.97] group-focus-visible:ring-2 group-focus-visible:ring-violet-500 transition-all flex items-center justify-center">
                  <Icon className="w-6 h-6 text-[#e7e1fb]" />
                </span>
                <span className="text-[11.5px] font-medium text-[#d8d0f2] text-center leading-tight">{tile.label}</span>
              </button>
            );
          })}
        </section>

        {/* Projects */}
        <section id="recent-projects" className="space-y-3 scroll-mt-4">
          <div className="flex items-center justify-between gap-4">
            <h2 className="font-display text-xl font-bold text-white">Projects</h2>
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono-tabular text-[#8f86ad]">
                {projects.length} {projects.length === 1 ? 'project' : 'projects'}
              </span>
              <button
                type="button"
                onClick={onOpenExportHistory}
                className="min-h-[32px] px-2.5 rounded-lg bg-white/[0.05] border border-white/10 inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[#d8d0f2] hover:bg-white/[0.09] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
              >
                <History className="w-3.5 h-3.5" />
                Export history
              </button>
            </div>
          </div>

          {projects.length === 0 ? (
            <div className="py-10 flex flex-col items-center text-center gap-3">
              <span className="w-20 h-14 rounded-xl border-2 border-white/25 flex items-center justify-center">
                <Scissors className="w-6 h-6 text-white/50" />
              </span>
              <p className="text-sm text-[#a39bc0] leading-relaxed">
                Your projects will appear here.
                <br />
                Start creating now.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
              {projects.map((project) => {
                const duration = getTotalTimelineDuration(project.videoClips, project.vfxLayers);
                const issues = getProjectMediaIssues(project);
                const missingCount =
                  issues.missingVideoClips.length + issues.missingAudioClips.length;
                return (
                  <motion.div
                    key={project.id}
                    whileTap={{ scale: 0.99 }}
                    onClick={() => onOpenProject(project)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenProject(project);
                      }
                    }}
                    className="group flex items-center gap-3 p-2 rounded-2xl hover:bg-white/[0.04] cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                  >
                    <div className="relative w-[76px] h-[76px] shrink-0 rounded-xl overflow-hidden bg-[#08070d] border border-white/[0.06]">
                      <img
                        src={project.coverImage || ASSET_IMAGES.cyberClutch}
                        alt={project.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute bottom-1 right-1 text-[10px] font-mono-tabular font-semibold text-white bg-black/70 px-1.5 py-0.5 rounded-md">
                        {formatTimecode(duration)}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      {renamingId === project.id ? (
                        <input
                          type="text"
                          value={renameValue}
                          autoFocus
                          aria-label="Project name"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onBlur={() => commitRename(project.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitRename(project.id);
                            if (e.key === 'Escape') setRenamingId(null);
                          }}
                          className="w-full bg-[#08070d] border border-violet-500 rounded-lg px-2.5 py-1 text-sm text-white focus:outline-none"
                        />
                      ) : (
                        <h3 className="font-display text-[15px] font-semibold text-white truncate">
                          {project.title}
                        </h3>
                      )}
                      <p className="mt-0.5 text-xs text-[#8f86ad] truncate">
                        {project.aspectRatio} · {project.videoClips.length}{' '}
                        {project.videoClips.length === 1 ? 'clip' : 'clips'} · {formatRelativeTime(project.updatedAt)}
                      </p>
                      {missingCount > 0 && (
                        <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-amber-100 bg-amber-600/80 px-1.5 py-0.5 rounded-md">
                          <AlertTriangle className="w-3 h-3" />
                          Relink {missingCount} media
                        </span>
                      )}
                    </div>

                    <div className="flex items-center shrink-0">
                      <button
                        type="button"
                        aria-label={`Rename ${project.title}`}
                        onClick={(e) => startRename(project, e)}
                        className="min-h-[40px] min-w-[32px] rounded-lg flex items-center justify-center text-[#8f86ad] hover:text-white hover:bg-white/[0.06] transition-colors"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Duplicate ${project.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDuplicateProject(project.id);
                        }}
                        className="min-h-[40px] min-w-[32px] rounded-lg flex items-center justify-center text-[#8f86ad] hover:text-white hover:bg-white/[0.06] transition-colors"
                      >
                        <Copy className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${project.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPendingDelete(project);
                        }}
                        className="min-h-[40px] min-w-[32px] rounded-lg flex items-center justify-center text-[#8f86ad] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          )}
        </section>

        {/* Anime FX presets */}
        <section id="anime-editing" className="space-y-3 scroll-mt-4">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="font-display text-xl font-bold text-white">Anime FX</h2>
            <span className="text-xs text-[#8f86ad]">One-tap styles</span>
          </div>
          <div className="-mx-4 px-4 sm:mx-0 sm:px-0 flex sm:grid sm:grid-cols-2 lg:grid-cols-4 gap-3 overflow-x-auto sm:overflow-visible snap-x snap-mandatory studio-scroll pb-1">
            {ANIME_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectAnimePreset(preset, defaultAspectRatio)}
                className="group w-[58vw] max-w-[240px] sm:w-auto sm:max-w-none shrink-0 snap-start text-left rounded-2xl bg-white/[0.04] border border-white/[0.07] hover:border-violet-500/60 overflow-hidden transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
              >
                <div className="relative aspect-video bg-[#08070d] overflow-hidden">
                  <img
                    src={preset.coverImage}
                    alt={preset.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                  />
                  <span className="absolute bottom-1.5 right-1.5 text-[10px] font-mono-tabular text-white bg-black/70 px-1.5 py-0.5 rounded-md">
                    {preset.durationLabel}
                  </span>
                </div>
                <div className="px-3 py-2.5">
                  <h3 className="font-display text-sm font-semibold text-white truncate">{preset.title}</h3>
                  <p className="text-[11px] text-[#8f86ad] truncate">{preset.subtitle}</p>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Templates */}
        <section id="templates-section" className="space-y-3 scroll-mt-4">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="font-display text-xl font-bold text-white">Templates</h2>
            <span className="text-xs text-[#8f86ad]">Pre-timed cuts &amp; music</span>
          </div>
          <div className="-mx-4 px-4 sm:mx-0 sm:px-0 flex sm:grid sm:grid-cols-3 gap-3 overflow-x-auto sm:overflow-visible snap-x snap-mandatory studio-scroll pb-1">
            {TEMPLATE_PRESETS.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => onSelectTemplate(tpl)}
                className="group w-[58vw] max-w-[240px] sm:w-auto sm:max-w-none shrink-0 snap-start text-left rounded-2xl bg-white/[0.04] border border-white/[0.07] hover:border-violet-500/60 overflow-hidden transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
              >
                <div className="relative aspect-video bg-[#08070d] overflow-hidden">
                  <img
                    src={tpl.coverImage}
                    alt={tpl.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                  />
                  <span className="absolute bottom-1.5 right-1.5 text-[10px] font-mono-tabular text-white bg-black/70 px-1.5 py-0.5 rounded-md">
                    {tpl.durationLabel}
                  </span>
                </div>
                <div className="px-3 py-2.5">
                  <h3 className="font-display text-sm font-semibold text-white truncate">{tpl.title}</h3>
                  <p className="text-[11px] text-[#8f86ad] truncate">
                    {tpl.aspectRatio} · {tpl.clipCount} clips
                  </p>
                </div>
              </button>
            ))}
          </div>
        </section>
      </main>

      {/* Bottom navigation (phones) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 pb-[var(--app-safe-bottom)] bg-[#0b0913]/95 backdrop-blur-md border-t border-white/[0.08] grid grid-cols-4"
      >
        {([
          { id: 'edit', label: 'Edit', icon: Scissors, onClick: () => scrollToSection('home-top', 'edit') },
          { id: 'anime', label: 'Anime FX', icon: Sparkles, onClick: () => scrollToSection('anime-editing', 'anime') },
          { id: 'templates', label: 'Templates', icon: LayoutTemplate, onClick: () => scrollToSection('templates-section', 'templates') },
          { id: 'import', label: 'Import', icon: Upload, onClick: handleTriggerImport },
        ] as const).map((item) => {
          const Icon = item.icon;
          const active = activeNavSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              aria-current={active ? 'page' : undefined}
              className={`min-h-[60px] flex flex-col items-center justify-center gap-1 transition-colors ${
                active ? 'text-white' : 'text-[#7f7799]'
              }`}
            >
              <Icon className="w-[22px] h-[22px]" />
              <span className="text-[11px] font-semibold">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Delete confirmation: deleting also removes this project's imported media from browser storage */}
      {pendingDelete && (
        <div
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-3 pt-[max(0.75rem,var(--app-safe-top))] sm:p-6"
          onClick={() => setPendingDelete(null)}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-project-title"
            aria-describedby="delete-project-desc"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-[#100c1c] border border-white/10 shadow-[0_0_44px_rgba(139,92,246,0.22)] p-5 pb-[max(1.25rem,var(--app-safe-bottom))] sm:pb-5"
          >
            <div className="flex items-start gap-3">
              <span className="w-10 h-10 shrink-0 rounded-xl bg-rose-500/12 border border-rose-400/30 flex items-center justify-center">
                <Trash2 className="w-5 h-5 text-rose-400" />
              </span>
              <div className="min-w-0">
                <h3 id="delete-project-title" className="font-display text-lg font-bold text-white">
                  Delete project?
                </h3>
                <p id="delete-project-desc" className="mt-1 text-sm text-[#b7aed6] break-words">
                  <span className="text-white font-semibold">“{pendingDelete.title}”</span> will be permanently
                  deleted from this device, along with imported media that no other project uses. This can't be
                  undone.
                </p>
              </div>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <button
                ref={cancelDeleteRef}
                type="button"
                onClick={() => setPendingDelete(null)}
                className="min-h-[44px] rounded-xl bg-[#1a1430] hover:bg-[#231b40] border border-white/10 text-sm font-semibold text-white transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDelete}
                className="min-h-[44px] rounded-xl bg-rose-600 hover:bg-rose-500 text-sm font-semibold text-white flex items-center justify-center gap-1.5 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
