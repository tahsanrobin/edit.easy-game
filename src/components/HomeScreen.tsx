import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  Copy,
  Film,
  FolderOpen,
  Layers,
  Pencil,
  Play,
  Plus,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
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
  isImporting,
  storageNotice,
  onDismissStorageNotice,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activeNavSection, setActiveNavSection] = useState<'studio' | 'anime' | 'templates'>('studio');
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

  const scrollToSection = (sectionId: string, tab: 'studio' | 'anime' | 'templates') => {
    setActiveNavSection(tab);
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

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

      {/* Top Bar Contract: 3 zones (Brand — Nav Links — Primary CTA) */}
      <header className="sticky top-0 z-30 h-14 bg-[#08070d]/90 backdrop-blur-md border-b border-white/8">
        <div className="max-w-7xl mx-auto h-full px-3 sm:px-6 flex items-center justify-between gap-3 md:gap-8">
          <button
            type="button"
            onClick={() => scrollToSection('home-top', 'studio')}
            className="flex items-center gap-2 text-left whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 rounded-lg"
          >
            <img
              src={ASSET_IMAGES.logo}
              alt="Edit EasyGame logo"
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-lg object-cover border border-violet-500/50 shadow-[0_0_12px_rgba(139,92,246,0.35)]"
            />
            <div className="leading-tight">
              <span className="font-display text-base sm:text-lg font-bold tracking-tight text-white block">
                Edit EasyGame
              </span>
              <span className="hidden sm:block text-[9px] font-semibold tracking-[0.2em] uppercase text-violet-300/80">
                EDIT SMART. EDIT EASY.
              </span>
            </div>
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#b5add1]">
            <button
              type="button"
              onClick={() => scrollToSection('recent-projects', 'studio')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0 min-h-[44px] px-1"
            >
              Projects
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('anime-editing', 'anime')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0 min-h-[44px] px-1"
            >
              Anime Editing
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('templates-section', 'templates')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0 min-h-[44px] px-1"
            >
              Templates
            </button>
          </nav>

          <button
            type="button"
            onClick={() => onCreateNewProject(defaultAspectRatio)}
            className="min-h-[40px] px-3 sm:px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 active:scale-[0.98] text-white text-xs sm:text-sm font-semibold transition-all shadow-[0_0_20px_rgba(139,92,246,0.35)] whitespace-nowrap shrink-0 flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>New Project</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main id="home-top" className="flex-1 max-w-7xl w-full mx-auto px-3.5 sm:px-6 pt-4 sm:pt-5 pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-12 space-y-8 sm:space-y-10">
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

        {/* Hero Action Workspace */}
        <section className="rounded-3xl bg-gradient-to-br from-[#130e20] via-[#100c1b] to-[#0c0914] border border-violet-500/20 p-5 sm:p-8 relative overflow-hidden shadow-[0_18px_50px_rgba(0,0,0,0.55)]">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full bg-violet-600/25 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 -left-24 w-64 h-64 rounded-full bg-purple-700/15 blur-3xl"
          />

          <div className="relative grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
            <div className="lg:col-span-7 space-y-4">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-violet-500/10 border border-violet-500/30 text-[11px] font-semibold tracking-wider text-violet-200 uppercase">
                <Sparkles className="w-3.5 h-3.5 text-violet-300" />
                <span>EDIT SMART. EDIT EASY.</span>
              </div>

              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white leading-tight [text-wrap:balance]">
                Cut highlights, layer anime VFX, and export fast.
              </h1>

              <p className="text-sm sm:text-base text-[#b5add1] max-w-xl leading-relaxed">
                Start from your phone gallery or open an anime or gaming template. Trim clips, sync beats, stack speedlines, and render straight from your browser.
              </p>

              {/* Aspect Ratio Segmented Control */}
              <div className="pt-1 flex flex-wrap items-center gap-3">
                <span className="text-xs font-medium text-[#8f86ad]">Canvas Ratio</span>
                <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#08070d] border border-white/8">
                  {(['9:16', '16:9', '1:1'] as AspectRatio[]).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => onChangeDefaultAspectRatio(ratio)}
                      className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        defaultAspectRatio === ratio
                          ? 'bg-violet-600 text-white shadow-[0_0_12px_rgba(139,92,246,0.45)]'
                          : 'text-[#a39bc0] hover:text-white'
                      }`}
                    >
                      {ratio === '9:16' ? '9:16 Reels' : ratio === '16:9' ? '16:9 Wide' : '1:1 Square'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Primary & Secondary Action Buttons */}
              <div className="pt-2 flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => onCreateNewProject(defaultAspectRatio)}
                  className="min-h-[48px] px-6 py-3 rounded-2xl bg-violet-600 hover:bg-violet-500 active:scale-[0.98] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all shadow-[0_0_28px_rgba(139,92,246,0.4)] whitespace-nowrap"
                >
                  <Plus className="w-5 h-5" />
                  <span>Create New Project</span>
                </button>

                <button
                  type="button"
                  disabled={isImporting}
                  onClick={handleTriggerImport}
                  className="min-h-[48px] px-6 py-3 rounded-2xl bg-[#1b152d] hover:bg-[#241c3b] active:scale-[0.98] border border-violet-500/35 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all whitespace-nowrap disabled:opacity-60"
                >
                  <Upload className="w-5 h-5 text-violet-300" />
                  <span>{isImporting ? 'Loading Media...' : 'Import Video / Photos'}</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenDeviceTest}
                  className="min-h-[48px] px-4 py-3 rounded-2xl bg-[#0e0b18] hover:bg-[#19132b] active:scale-[0.98] border border-white/12 text-[#d8d0f2] font-semibold text-sm flex items-center justify-center gap-2 transition-all whitespace-nowrap"
                >
                  <Smartphone className="w-4 h-4 text-violet-400" />
                  <span>Device Test</span>
                </button>
              </div>
            </div>

            {/* Hero Visual Showcase */}
            <div className="lg:col-span-5">
              <button
                type="button"
                onClick={() => onSelectAnimePreset(ANIME_PRESETS[0], defaultAspectRatio)}
                className="group w-full text-left rounded-2xl overflow-hidden bg-[#08070d] border border-white/10 hover:border-violet-500/60 transition-all block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
              >
                <div className="relative aspect-video w-full overflow-hidden">
                  <img
                    src={ASSET_IMAGES.domainClash}
                    alt="Domain Clash anime preset preview"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#08070d] via-[#08070d]/35 to-transparent" />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <span className="w-12 h-12 rounded-full bg-violet-600/90 text-white flex items-center justify-center shadow-[0_0_24px_rgba(168,85,247,0.6)] group-hover:scale-105 transition-transform">
                      <Play className="w-5 h-5 ml-0.5 fill-current" />
                    </span>
                  </div>
                  <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between gap-3">
                    <div>
                      <p className="font-display text-base font-semibold text-white">
                        Try Domain Clash Preset
                      </p>
                      <p className="text-xs text-[#c7bfe3]">
                        Violet aura · Speedlines · 148 BPM Drop
                      </p>
                    </div>
                    <span className="text-xs font-mono-tabular text-violet-300 shrink-0">
                      0:06
                    </span>
                  </div>
                </div>
              </button>
            </div>
          </div>
        </section>

        {/* Recent Projects Section */}
        <section id="recent-projects" className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                Recent Projects
              </h2>
              <p className="text-xs sm:text-sm text-[#8f86ad]">
                Tap any project to resume editing on the multi-track timeline
              </p>
            </div>
            <span className="text-xs font-mono-tabular text-[#8f86ad] shrink-0">
              {projects.length} {projects.length === 1 ? 'project' : 'projects'}
            </span>
          </div>

          {projects.length === 0 ? (
            <div className="rounded-2xl bg-[#110d1c] border border-white/8 p-8 text-center space-y-3">
              <FolderOpen className="w-8 h-8 text-violet-400 mx-auto" />
              <p className="text-sm text-[#b5add1]">No projects yet. Import a video or create a new project to begin.</p>
              <button
                type="button"
                onClick={handleTriggerImport}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-violet-600 text-white text-sm font-semibold inline-flex items-center gap-2"
              >
                <Upload className="w-4 h-4" />
                <span>Import Video</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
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
                    className="group rounded-2xl bg-[#110d1c] border border-white/10 hover:border-violet-500/60 hover:shadow-[0_10px_30px_rgba(139,92,246,0.16)] overflow-hidden cursor-pointer transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                  >
                    <div className="relative aspect-video bg-[#08070d] overflow-hidden">
                      <img
                        src={project.coverImage || ASSET_IMAGES.cyberClutch}
                        alt={project.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-[#110d1c] via-transparent to-black/25" />
                      {missingCount > 0 && (
                        <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 text-[10px] font-semibold text-amber-100 bg-amber-600/85 px-2 py-0.5 rounded-md">
                          <AlertTriangle className="w-3 h-3" />
                          <span>Relink {missingCount} media</span>
                        </span>
                      )}
                      <span className="absolute bottom-2.5 right-3 text-xs font-mono-tabular font-semibold text-white bg-black/70 px-2 py-0.5 rounded-md">
                        {formatTimecode(duration)}
                      </span>
                    </div>

                    <div className="p-4 flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        {renamingId === project.id ? (
                          <input
                            type="text"
                            value={renameValue}
                            autoFocus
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
                          <h3 className="font-display text-base font-semibold text-white truncate">
                            {project.title}
                          </h3>
                        )}
                        <div className="mt-1 flex items-center gap-1.5 text-xs text-[#8f86ad] truncate">
                          <span>{project.aspectRatio}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {project.videoClips.length}{' '}
                            {project.videoClips.length === 1 ? 'clip' : 'clips'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatRelativeTime(project.updatedAt)}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          aria-label={`Rename ${project.title}`}
                          onClick={(e) => startRename(project, e)}
                          className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-[#8f86ad] hover:text-white hover:bg-white/6 transition-colors"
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
                          className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-[#8f86ad] hover:text-white hover:bg-white/6 transition-colors"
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
                          className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-[#8f86ad] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          )}
        </section>

        {/* Anime Editing Section */}
        <section id="anime-editing" className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                Anime Editing
              </h2>
              <p className="text-xs sm:text-sm text-[#8f86ad]">
                One-tap speedlines, purple ki aura, chromatic split, and manga impact frames
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {ANIME_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectAnimePreset(preset, defaultAspectRatio)}
                className="group text-left rounded-2xl bg-[#110d1c] border border-white/8 hover:border-violet-500/60 overflow-hidden transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
              >
                <div className="relative aspect-video bg-[#08070d] overflow-hidden">
                  <img
                    src={preset.coverImage}
                    alt={preset.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#110d1c] via-black/20 to-transparent" />
                  <span className="absolute bottom-2.5 right-3 text-xs font-mono-tabular text-violet-200 bg-black/70 px-2 py-0.5 rounded-md">
                    {preset.durationLabel}
                  </span>
                </div>
                <div className="p-4 space-y-1">
                  <h3 className="font-display text-base font-semibold text-white group-hover:text-violet-300 transition-colors">
                    {preset.title}
                  </h3>
                  <p className="text-xs text-[#8f86ad] line-clamp-1">{preset.subtitle}</p>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Templates Section */}
        <section id="templates-section" className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                Templates
              </h2>
              <p className="text-xs sm:text-sm text-[#8f86ad]">
                Pre-timed cuts, transitions, synced music, and gaming typography
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {TEMPLATE_PRESETS.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => onSelectTemplate(tpl)}
                className="group text-left rounded-2xl bg-[#110d1c] border border-white/8 hover:border-violet-500/60 overflow-hidden transition-all active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
              >
                <div className="relative aspect-video bg-[#08070d] overflow-hidden">
                  <img
                    src={tpl.coverImage}
                    alt={tpl.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#110d1c] via-black/25 to-transparent" />
                  <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between text-xs font-mono-tabular text-violet-200">
                    <span>{tpl.aspectRatio} · {tpl.clipCount} clips</span>
                    <span>{tpl.durationLabel}</span>
                  </div>
                </div>
                <div className="p-4 space-y-1">
                  <h3 className="font-display text-base font-semibold text-white group-hover:text-violet-300 transition-colors">
                    {tpl.title}
                  </h3>
                  <p className="text-xs text-[#8f86ad]">{tpl.subtitle}</p>
                </div>
              </button>
            ))}
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="hidden md:block border-t border-white/6 py-6 px-6 text-center text-xs text-[#7c7399]">
        Edit EasyGame · EDIT SMART. EDIT EASY.
      </footer>

      {/* Mobile Bottom Thumb Navigation Bar (Fixed <= 15% height) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 min-h-16 pb-[env(safe-area-inset-bottom)] bg-[#0b0913]/95 backdrop-blur-md border-t border-white/10 grid grid-cols-4 items-center px-2"
      >
        <button
          type="button"
          onClick={() => scrollToSection('recent-projects', 'studio')}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-1 transition-colors ${
            activeNavSection === 'studio' ? 'text-violet-400' : 'text-[#8f86ad]'
          }`}
        >
          <Film className="w-5 h-5" />
          <span className="text-[11px] font-medium whitespace-nowrap">Projects</span>
        </button>

        <button
          type="button"
          onClick={() => scrollToSection('anime-editing', 'anime')}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-1 transition-colors ${
            activeNavSection === 'anime' ? 'text-violet-400' : 'text-[#8f86ad]'
          }`}
        >
          <Sparkles className="w-5 h-5" />
          <span className="text-[11px] font-medium whitespace-nowrap">Anime FX</span>
        </button>

        <button
          type="button"
          onClick={() => scrollToSection('templates-section', 'templates')}
          className={`min-h-[44px] flex flex-col items-center justify-center gap-1 transition-colors ${
            activeNavSection === 'templates' ? 'text-violet-400' : 'text-[#8f86ad]'
          }`}
        >
          <Layers className="w-5 h-5" />
          <span className="text-[11px] font-medium whitespace-nowrap">Templates</span>
        </button>

        <button
          type="button"
          onClick={handleTriggerImport}
          className="min-h-[44px] flex flex-col items-center justify-center gap-1 text-white"
        >
          <span className="w-7 h-7 rounded-lg bg-violet-600 flex items-center justify-center shadow-[0_0_12px_rgba(139,92,246,0.5)]">
            <Plus className="w-4 h-4" />
          </span>
          <span className="text-[11px] font-medium whitespace-nowrap">Import</span>
        </button>
      </nav>

      {/* Delete confirmation: deleting also removes this project's imported media from browser storage */}
      {pendingDelete && (
        <div
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-3 sm:p-6"
          onClick={() => setPendingDelete(null)}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-project-title"
            aria-describedby="delete-project-desc"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-[#100c1c] border border-white/10 shadow-[0_0_44px_rgba(139,92,246,0.22)] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pb-5"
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
