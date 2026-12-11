import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import type {
  AnimePresetItem,
  AspectRatio,
  NestedSequence,
  Project,
  TemplatePresetItem,
  UserPreset,
  VideoClip,
} from './types/editor';
import {
  createBlankProject,
  createProjectFromAnimePreset,
  extractMediaClipFromFile,
  describeSkippedImports,
  isUnsupportedMediaError,
  loadProjectsWithStatus,
  rehydrateProjectsMedia,
  saveProjects,
  type SaveProjectsResult,
} from './services/projectStorage';
import {
  addUserPresetToList,
  cloneColorGrade,
  deleteUserPresetFromList,
  loadUserPresets,
  renameUserPresetInList,
} from './services/presetStorage';
import { cloneChromaKey, cloneClipMask } from './services/compositingEngine';
import {
  cloneMotionTrackAttachment,
  cloneMotionTracks,
  cloneStickerOverlays,
} from './services/motionTrackingEngine';
import { deleteMediaBlob } from './services/mediaDb';
import { HomeScreen } from './components/HomeScreen';
import { EditorScreen } from './components/EditorScreen';
import { DeviceCompatibilityModal } from './components/DeviceCompatibilityModal';
import { SettingsScreen } from './components/SettingsScreen';
import { WelcomeScreen } from './components/WelcomeScreen';
import type { ExportCompleteInfo } from './components/editor/ExportModal';
import { loadSettings, saveSettings, type AppSettings } from './services/appSettings';
import {
  addExportHistoryEntry,
  clearExportHistory,
  loadExportHistory,
  type ExportHistoryEntry,
} from './services/exportHistory';

export function collectProjectMediaRefs(project: Project): {
  mediaIds: Set<string>;
  blobUrls: Set<string>;
} {
  const mediaIds = new Set<string>();
  const blobUrls = new Set<string>();

  const addUrl = (url?: string) => {
    if (url && url.startsWith('blob:')) {
      blobUrls.add(url);
    }
  };

  const addVideoClips = (clips?: VideoClip[]) => {
    if (!clips) return;
    for (const clip of clips) {
      if (clip.mediaId) mediaIds.add(clip.mediaId);
      addUrl(clip.srcUrl);
      addUrl(clip.thumbnailUrl);
    }
  };

  const addAudioClips = (clips?: Project['audioClips']) => {
    if (!clips) return;
    for (const aud of clips) {
      if (aud.mediaId) mediaIds.add(aud.mediaId);
      addUrl(aud.srcUrl);
    }
  };

  addUrl(project.coverImage);
  addVideoClips(project.videoClips);
  addAudioClips(project.audioClips);

  if (project.nestedSequences) {
    for (const seq of project.nestedSequences) {
      addUrl(seq.thumbnailUrl);
      addVideoClips(seq.videoClips);
      addAudioClips(seq.audioClips);
    }
  }

  return { mediaIds, blobUrls };
}

export function getUnusedProjectMediaCleanup(
  target: Project,
  remainingProjects: Project[]
): { mediaIdsToDelete: string[]; blobUrlsToRevoke: string[] } {
  const targetRefs = collectProjectMediaRefs(target);
  const retainedMediaIds = new Set<string>();
  const retainedBlobUrls = new Set<string>();

  for (const proj of remainingProjects) {
    const refs = collectProjectMediaRefs(proj);
    for (const mediaId of refs.mediaIds) retainedMediaIds.add(mediaId);
    for (const url of refs.blobUrls) retainedBlobUrls.add(url);
  }

  const mediaIdsToDelete: string[] = [];
  for (const mediaId of targetRefs.mediaIds) {
    if (!retainedMediaIds.has(mediaId)) {
      mediaIdsToDelete.push(mediaId);
    }
  }

  const blobUrlsToRevoke: string[] = [];
  for (const url of targetRefs.blobUrls) {
    if (!retainedBlobUrls.has(url)) {
      blobUrlsToRevoke.push(url);
    }
  }

  return { mediaIdsToDelete, blobUrlsToRevoke };
}

export function duplicateProjectRecord(src: Project, ts = Date.now()): Project {
  const groupIdMap = new Map<string, string>();
  let groupCounter = 0;
  const remapGroupId = (gid?: string): string | undefined => {
    if (!gid) return undefined;
    const existing = groupIdMap.get(gid);
    if (existing) return existing;
    const next = `grp_${ts}_dup_${groupCounter++}`;
    groupIdMap.set(gid, next);
    return next;
  };

  const cloneVideoClip = (
    c: VideoClip,
    nextId: string,
    idPrefix: string,
    trackIdMap: Map<string, string>,
    nestedSequenceIdMap?: Map<string, string>
  ): VideoClip => ({
    ...c,
    id: nextId,
    groupId: remapGroupId(c.groupId),
    nestedSequenceId:
      c.nestedSequenceId && nestedSequenceIdMap
        ? (nestedSequenceIdMap.get(c.nestedSequenceId) ?? c.nestedSequenceId)
        : c.nestedSequenceId,
    chromaKey: cloneChromaKey(c.chromaKey),
    mask: cloneClipMask(c.mask),
    colorGrade: c.colorGrade ? cloneColorGrade(c.colorGrade) : undefined,
    animeFx: { ...c.animeFx },
    keyframes: c.keyframes?.map((kf, kIdx) => ({
      ...kf,
      id: `kf_${idPrefix}_${kIdx}`,
    })),
    motionTrackAttachment: cloneMotionTrackAttachment(c.motionTrackAttachment, trackIdMap),
  });

  const clipIdMap = new Map<string, string>();
  const topClipEntries = src.videoClips.map((c, idx) => {
    const nextId = `clip_${ts}_${idx}`;
    clipIdMap.set(c.id, nextId);
    return { c, nextId, idx };
  });

  const { cloned: clonedTopTracks, trackIdMap: topTrackIdMap } = cloneMotionTracks(
    src.motionTracks,
    clipIdMap,
    `projdup_${ts}`
  );

  const nestedSequenceIdMap = new Map<string, string>();
  const rawNestedSequences = src.nestedSequences ?? [];
  rawNestedSequences.forEach((seq, sIdx) => {
    nestedSequenceIdMap.set(seq.id, `seq_${ts}_${sIdx}`);
  });

  const clonedNestedSequences: NestedSequence[] | undefined = src.nestedSequences
    ? rawNestedSequences.map((seq, sIdx) => {
        const nextSeqId = nestedSequenceIdMap.get(seq.id) ?? `seq_${ts}_${sIdx}`;
        const seqPrefix = `${ts}_seq_${sIdx}`;
        const innerClipIdMap = new Map<string, string>();
        const seqClipEntries = seq.videoClips.map((c, cIdx) => {
          const nextClipId = `clip_${seqPrefix}_${cIdx}`;
          innerClipIdMap.set(c.id, nextClipId);
          return { c, nextClipId, cIdx };
        });

        const mergedClipIdMap = new Map<string, string>([...clipIdMap, ...innerClipIdMap]);
        const { cloned: clonedSeqTracks, trackIdMap: seqTrackIdMap } = cloneMotionTracks(
          seq.motionTracks,
          mergedClipIdMap,
          `projdup_${seqPrefix}`
        );
        const mergedTrackIdMap = new Map<string, string>([
          ...topTrackIdMap,
          ...seqTrackIdMap,
        ]);

        return {
          ...seq,
          id: nextSeqId,
          videoClips: seqClipEntries.map(({ c, nextClipId, cIdx }) =>
            cloneVideoClip(
              c,
              nextClipId,
              `${seqPrefix}_${cIdx}`,
              mergedTrackIdMap,
              nestedSequenceIdMap
            )
          ),
          vfxLayers: (seq.vfxLayers ?? []).map((v, vIdx) => ({
            ...v,
            id: `vfx_${seqPrefix}_${vIdx}`,
            groupId: remapGroupId(v.groupId),
            motionTrackAttachment: cloneMotionTrackAttachment(
              v.motionTrackAttachment,
              mergedTrackIdMap
            ),
          })),
          textOverlays: seq.textOverlays.map((t, tIdx) => ({
            ...t,
            id: `txt_${seqPrefix}_${tIdx}`,
            groupId: remapGroupId(t.groupId),
            motionTrackAttachment: cloneMotionTrackAttachment(
              t.motionTrackAttachment,
              mergedTrackIdMap
            ),
          })),
          audioClips: seq.audioClips.map((a, aIdx) => ({
            ...a,
            id: `aud_${seqPrefix}_${aIdx}`,
            groupId: remapGroupId(a.groupId),
            waveformPeaks: a.waveformPeaks ? [...a.waveformPeaks] : undefined,
          })),
          motionTracks: clonedSeqTracks,
          stickerOverlays: cloneStickerOverlays(
            seq.stickerOverlays,
            mergedTrackIdMap,
            `projdup_${seqPrefix}`
          ),
        };
      })
    : undefined;

  return {
    ...src,
    id: `proj_${ts}`,
    title: `${src.title} Copy`,
    updatedAt: ts,
    lockedTracks: src.lockedTracks ? [...src.lockedTracks] : undefined,
    extraTracks: src.extraTracks ? [...src.extraTracks] : undefined,
    videoClips: topClipEntries.map(({ c, nextId, idx }) =>
      cloneVideoClip(c, nextId, `${ts}_${idx}`, topTrackIdMap, nestedSequenceIdMap)
    ),
    vfxLayers: (src.vfxLayers ?? []).map((v, idx) => ({
      ...v,
      id: `vfx_${ts}_${idx}`,
      groupId: remapGroupId(v.groupId),
      motionTrackAttachment: cloneMotionTrackAttachment(v.motionTrackAttachment, topTrackIdMap),
    })),
    textOverlays: src.textOverlays.map((t, idx) => ({
      ...t,
      id: `txt_${ts}_${idx}`,
      groupId: remapGroupId(t.groupId),
      motionTrackAttachment: cloneMotionTrackAttachment(t.motionTrackAttachment, topTrackIdMap),
    })),
    audioClips: src.audioClips.map((a, idx) => ({
      ...a,
      id: `aud_${ts}_${idx}`,
      groupId: remapGroupId(a.groupId),
      waveformPeaks: a.waveformPeaks ? [...a.waveformPeaks] : undefined,
    })),
    motionTracks: clonedTopTracks,
    stickerOverlays: cloneStickerOverlays(
      src.stickerOverlays,
      topTrackIdMap,
      `projdup_${ts}`
    ),
    ...(clonedNestedSequences !== undefined ? { nestedSequences: clonedNestedSequences } : {}),
  };
}

export default function App() {
  const initialLoadRef = useRef<ReturnType<typeof loadProjectsWithStatus> | null>(null);
  if (!initialLoadRef.current) {
    initialLoadRef.current = loadProjectsWithStatus();
  }
  const [projects, setProjects] = useState<Project[]>(() => initialLoadRef.current!.projects);
  const [userPresets, setUserPresets] = useState<UserPreset[]>(() => loadUserPresets());
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [settingsWarning, setSettingsWarning] = useState<string | null>(null);
  const [exportHistory, setExportHistory] = useState<ExportHistoryEntry[]>(() => loadExportHistory());
  const [settingsView, setSettingsView] = useState<null | 'settings' | 'history'>(null);

  const updateSettings = (patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      setSettingsWarning(
        saveSettings(next)
          ? null
          : 'This device did not allow saving settings. They will reset when the app is closed.'
      );
      return next;
    });
  };

  // The ratio chosen on Home is remembered as the default for new projects.
  const defaultAspectRatio = settings.defaultAspectRatio;
  const setDefaultAspectRatio = (ratio: AspectRatio) => updateSettings({ defaultAspectRatio: ratio });

  const handleExportComplete = (projectId: string, projectTitle: string, info: ExportCompleteInfo) => {
    setExportHistory(addExportHistoryEntry({ ...info, projectId, projectTitle }));
  };
  const [isImporting, setIsImporting] = useState(false);
  const [isDeviceTestOpen, setIsDeviceTestOpen] = useState(false);
  const [storageNotice, setStorageNotice] = useState<string | null>(
    () => initialLoadRef.current!.storageWarning ?? null
  );
  const isTrackingActiveRef = useRef(false);
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  const applySaveResult = (res: SaveProjectsResult) => {
    if (!res.ok) {
      setStorageNotice(
        res.message ??
          'Storage quota exceeded — latest edits could not be saved locally. Existing projects were preserved.'
      );
    }
  };

  // Rehydrate persisted video/image/audio blobs from IndexedDB on startup
  useEffect(() => {
    let cancelled = false;
    rehydrateProjectsMedia(projects).then((hydrated) => {
      if (!cancelled) {
        setProjects(hydrated);
      }
    });
    return () => {
      cancelled = true;
    };
    // Run once on mount for initial localStorage projects
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autosave waits for a short pause in editing instead of rewriting every project on each
  // slider tick. Pending edits are flushed immediately when the app is hidden or closed.
  const AUTOSAVE_DELAY_MS = 700;
  const autosaveTimerRef = useRef<number | null>(null);

  const cancelPendingAutosave = () => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (isTrackingActiveRef.current) return;
    cancelPendingAutosave();
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      applySaveResult(saveProjects(projectsRef.current));
    }, AUTOSAVE_DELAY_MS);
  }, [projects]);

  const handleTrackingActiveChange = (active: boolean) => {
    const wasActive = isTrackingActiveRef.current;
    isTrackingActiveRef.current = active;
    if (wasActive && !active) {
      cancelPendingAutosave();
      applySaveResult(saveProjects(projectsRef.current));
    }
  };

  useEffect(() => {
    const flushSave = () => {
      cancelPendingAutosave();
      applySaveResult(saveProjects(projectsRef.current));
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushSave();
    };
    window.addEventListener('pagehide', flushSave);
    window.addEventListener('beforeunload', flushSave);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', flushSave);
      window.removeEventListener('beforeunload', flushSave);
      document.removeEventListener('visibilitychange', handleVisibility);
      flushSave();
    };
  }, []);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const upsertAndOpenProject = (project: Project) => {
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === project.id);
      const next = exists
        ? prev.map((p) => (p.id === project.id ? project : p))
        : [project, ...prev];
      applySaveResult(saveProjects(next));
      return next;
    });
    setActiveProjectId(project.id);
  };

  const handleCreateNewProject = (ratio: AspectRatio) => {
    const fresh = createBlankProject(ratio);
    upsertAndOpenProject(fresh);
  };

  const handleImportFiles = async (files: FileList | File[], ratio: AspectRatio) => {
    // Copy the selection synchronously: a FileList is live and empties when the picker input is reset.
    const fileList = Array.from(files);
    setIsImporting(true);
    try {
      const importedClips: VideoClip[] = [];
      const skippedNames: string[] = [];
      for (let i = 0; i < fileList.length; i++) {
        try {
          importedClips.push(await extractMediaClipFromFile(fileList[i]));
        } catch (err) {
          if (!isUnsupportedMediaError(err)) throw err;
          skippedNames.push(fileList[i].name);
        }
      }
      if (skippedNames.length > 0) {
        setStorageNotice(describeSkippedImports(skippedNames));
      }
      if (importedClips.length > 0) {
        const hasLargeFile = importedClips.some(
          (c) => c.mediaStorageStatus === 'session_only_too_large'
        );
        const hasIdbErr = importedClips.some(
          (c) => c.mediaStorageStatus === 'session_only_error'
        );
        if (skippedNames.length > 0) {
          // Keep the skipped-files notice visible; it matters more than storage mode.
        } else if (hasLargeFile) {
          setStorageNotice(
            'Media over 120 MB stays active in this session only. Your timeline edits save automatically, and you can relink the file after reload.'
          );
        } else if (hasIdbErr) {
          setStorageNotice(
            'Browser media storage could not cache one or more files offline. Keep this tab open or relink after reload.'
          );
        }
        const first = importedClips[0];
        const newProj: Project = {
          id: `proj_${Date.now()}`,
          title: first.name || 'Imported Video',
          updatedAt: Date.now(),
          aspectRatio: ratio,
          coverImage: first.thumbnailUrl,
          category: 'custom',
          videoClips: importedClips,
          vfxLayers: [],
          textOverlays: [],
          audioClips: [],
        };
        upsertAndOpenProject(newProj);
      }
    } catch {
      setStorageNotice('Could not read one or more selected media files.');
    } finally {
      setIsImporting(false);
    }
  };

  const handleSelectAnimePreset = (preset: AnimePresetItem, ratio: AspectRatio) => {
    const proj = createProjectFromAnimePreset(preset, ratio);
    upsertAndOpenProject(proj);
  };

  const handleSelectTemplate = (template: TemplatePresetItem) => {
    const proj = template.buildProject();
    upsertAndOpenProject(proj);
  };

  const handleUpdateProject = (updated: Project) => {
    setProjects((prev) =>
      prev.map((p) => (p.id === updated.id ? updated : p))
    );
  };

  const handleSaveProjectNow = (proj: Project) => {
    setProjects((prev) => {
      const next = prev.map((p) => (p.id === proj.id ? proj : p));
      const res = saveProjects(next);
      applySaveResult(res);
      if (res.ok) {
        setStorageNotice((cur) =>
          cur && /quota|storage/i.test(cur) ? null : cur
        );
      }
      return next;
    });
  };

  const handleDeleteProject = (id: string) => {
    const target = projects.find((p) => p.id === id);
    const others = projects.filter((p) => p.id !== id);
    if (target) {
      const { mediaIdsToDelete, blobUrlsToRevoke } = getUnusedProjectMediaCleanup(
        target,
        others
      );
      for (const mediaId of mediaIdsToDelete) {
        void deleteMediaBlob(mediaId);
      }
      for (const url of blobUrlsToRevoke) {
        URL.revokeObjectURL(url);
      }
    }
    setProjects(others);
    if (activeProjectId === id) {
      setActiveProjectId(null);
    }
  };

  const handleDuplicateProject = (id: string) => {
    const src = projects.find((p) => p.id === id);
    if (!src) return;
    const copy = duplicateProjectRecord(src);
    setProjects((prev) => [copy, ...prev]);
  };

  const handleRenameProject = (id: string, title: string) => {
    setProjects((prev) =>
      prev.map((p) => (p.id === id ? { ...p, title, updatedAt: Date.now() } : p))
    );
  };

  const handleSaveUserPreset = (
    input: Omit<UserPreset, 'id' | 'createdAt' | 'updatedAt'>
  ) => {
    setUserPresets((prev) => addUserPresetToList(prev, input).nextList);
  };

  const handleRenameUserPreset = (id: string, name: string) => {
    setUserPresets((prev) => renameUserPresetInList(prev, id, name));
  };

  const handleDeleteUserPreset = (id: string) => {
    setUserPresets((prev) => deleteUserPresetFromList(prev, id));
  };

  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence mode="wait">
        {activeProject ? (
          <motion.div
            key={`editor-${activeProject.id}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          >
            <EditorScreen
              project={activeProject}
              userPresets={userPresets}
              onSaveUserPreset={handleSaveUserPreset}
              onRenameUserPreset={handleRenameUserPreset}
              onDeleteUserPreset={handleDeleteUserPreset}
              onUpdateProject={handleUpdateProject}
              onSaveProjectNow={handleSaveProjectNow}
              onTrackingActiveChange={handleTrackingActiveChange}
              storageNotice={storageNotice}
              onDismissStorageNotice={() => setStorageNotice(null)}
              onBackHome={() => setActiveProjectId(null)}
              onOpenDeviceTest={() => setIsDeviceTestOpen(true)}
              exportDefaults={{
                quality: settings.defaultExportResolution,
                fps: settings.defaultExportFps,
                bitrateQuality: settings.defaultBitrateQuality,
              }}
              onExportComplete={(info) => handleExportComplete(activeProject.id, activeProject.title, info)}
            />
          </motion.div>
        ) : (
          <motion.div
            key="home-screen"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
          >
            <HomeScreen
              projects={projects}
              defaultAspectRatio={defaultAspectRatio}
              onChangeDefaultAspectRatio={setDefaultAspectRatio}
              onCreateNewProject={handleCreateNewProject}
              onImportFiles={handleImportFiles}
              onOpenProject={(proj) => setActiveProjectId(proj.id)}
              onSelectAnimePreset={handleSelectAnimePreset}
              onSelectTemplate={handleSelectTemplate}
              onDeleteProject={handleDeleteProject}
              onDuplicateProject={handleDuplicateProject}
              onRenameProject={handleRenameProject}
              onOpenDeviceTest={() => setIsDeviceTestOpen(true)}
              onOpenSettings={() => setSettingsView('settings')}
              onOpenExportHistory={() => setSettingsView('history')}
              isImporting={isImporting}
              storageNotice={storageNotice}
              onDismissStorageNotice={() => setStorageNotice(null)}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {settingsView && !activeProject && (
          <SettingsScreen
            key="settings"
            settings={settings}
            onChangeSettings={updateSettings}
            exportHistory={exportHistory}
            onClearExportHistory={() => {
              clearExportHistory();
              setExportHistory([]);
            }}
            onOpenDeviceTest={() => setIsDeviceTestOpen(true)}
            onClose={() => setSettingsView(null)}
            initialSection={settingsView === 'history' ? 'history' : undefined}
            saveWarning={settingsWarning}
          />
        )}
        {!settings.welcomeSeen && (
          <WelcomeScreen key="welcome" onContinueAsGuest={() => updateSettings({ welcomeSeen: true })} />
        )}
      </AnimatePresence>

      <DeviceCompatibilityModal
        isOpen={isDeviceTestOpen}
        onClose={() => setIsDeviceTestOpen(false)}
      />
    </MotionConfig>
  );
}
