import type {
  AnimePresetItem,
  AspectRatio,
  Project,
  VideoClip,
} from '../types/editor';
import {
  ASSET_IMAGES,
  BUILTIN_AUDIO_TRACKS,
  DEFAULT_ANIME_FX,
  DEFAULT_COLOR_GRADE,
  TEMPLATE_PRESETS,
} from '../data/presets';
import { deleteMediaBlob, loadMediaBlob, saveMediaBlob } from './mediaDb';
import { decodeAudioPeaksFromFile } from './audioWaveform';

const STORAGE_KEY = 'edit_easygame_projects_v1';
const STORAGE_BACKUP_KEY = 'edit_easygame_projects_v1_backup';

export interface SaveProjectsResult {
  ok: boolean;
  errorReason?: 'quota_exceeded' | 'storage_error';
  savedCount: number;
  backupOk: boolean;
  compactedThumbnails?: boolean;
  message?: string;
}

export interface LoadProjectsResult {
  projects: Project[];
  recoveredFromBackup: boolean;
  hadParseError: boolean;
  storageWarning?: string;
}

export interface ProjectMediaIssues {
  missingVideoClips: VideoClip[];
  missingAudioClips: Project['audioClips'];
  sessionOnlyLargeItems: Array<{
    id: string;
    name: string;
    sizeBytes?: number;
    kind: 'video' | 'audio';
    hasLiveUrl: boolean;
  }>;
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number; message?: string };
  if (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
  if (e.code === 22 || e.code === 1014) return true;
  return typeof e.message === 'string' && /quota/i.test(e.message);
}

export function createStarterProjects(): Project[] {
  const firstTemplate = TEMPLATE_PRESETS[0].buildProject();
  firstTemplate.id = 'proj_starter_clutch';
  firstTemplate.updatedAt = Date.now() - 1000 * 60 * 24;

  const secondTemplate = TEMPLATE_PRESETS[1].buildProject();
  secondTemplate.id = 'proj_starter_amv';
  secondTemplate.updatedAt = Date.now() - 1000 * 60 * 120;

  return [firstTemplate, secondTemplate];
}

export function loadProjectsWithStatus(): LoadProjectsResult {
  let hadParseError = false;
  const tryReadKey = (key: string): Project[] | null => {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(key);
      if (raw === null) return null;
      const parsed = JSON.parse(raw) as Project[];
      if (Array.isArray(parsed)) return parsed;
    } catch {
      hadParseError = true;
    }
    return null;
  };

  const primary = tryReadKey(STORAGE_KEY);
  if (primary !== null) {
    return {
      projects: primary,
      recoveredFromBackup: false,
      hadParseError: false,
    };
  }

  const backup = tryReadKey(STORAGE_BACKUP_KEY);
  if (backup !== null) {
    const resave = saveProjects(backup);
    return {
      projects: backup,
      recoveredFromBackup: true,
      hadParseError,
      storageWarning: resave.ok
        ? 'Recovered your saved projects from local backup after primary storage read failed.'
        : 'Recovered your projects from backup, but browser storage is full — changes could not be re-saved.',
    };
  }

  const initial = createStarterProjects();
  const initSave = saveProjects(initial);
  return {
    projects: initial,
    recoveredFromBackup: false,
    hadParseError,
    storageWarning: hadParseError
      ? 'Saved project data was unreadable and starter templates were loaded.'
      : initSave.ok
        ? undefined
        : initSave.message,
  };
}

export function loadProjects(): Project[] {
  return loadProjectsWithStatus().projects;
}

export function saveProjects(projects: Project[]): SaveProjectsResult {
  if (typeof localStorage === 'undefined') {
    return {
      ok: false,
      errorReason: 'storage_error',
      savedCount: 0,
      backupOk: false,
      message: 'Browser local storage is unavailable.',
    };
  }

  const serializeVideo = (c: VideoClip, stripDataThumb: boolean): VideoClip => ({
    ...c,
    srcUrl: c.srcUrl?.startsWith('blob:') ? undefined : c.srcUrl,
    thumbnailUrl:
      c.thumbnailUrl.startsWith('blob:') || (stripDataThumb && c.thumbnailUrl.startsWith('data:'))
        ? ASSET_IMAGES.cyberClutch
        : c.thumbnailUrl,
  });

  const toSerializable = (list: Project[], stripDataThumbs: boolean): Project[] =>
    list.map((proj) => ({
      ...proj,
      coverImage:
        proj.coverImage.startsWith('blob:') ||
        (stripDataThumbs && proj.coverImage.startsWith('data:'))
          ? ASSET_IMAGES.cyberClutch
          : proj.coverImage,
      videoClips: proj.videoClips.map((c) => serializeVideo(c, stripDataThumbs)),
      audioClips: proj.audioClips.map((a) => ({
        ...a,
        srcUrl: a.srcUrl?.startsWith('blob:') ? undefined : a.srcUrl,
      })),
      nestedSequences: proj.nestedSequences?.map((seq) => ({
        ...seq,
        thumbnailUrl:
          seq.thumbnailUrl.startsWith('blob:') ||
          (stripDataThumbs && seq.thumbnailUrl.startsWith('data:'))
            ? ASSET_IMAGES.cyberClutch
            : seq.thumbnailUrl,
        videoClips: seq.videoClips.map((c) => serializeVideo(c, stripDataThumbs)),
        audioClips: seq.audioClips.map((a) => ({
          ...a,
          srcUrl: a.srcUrl?.startsWith('blob:') ? undefined : a.srcUrl,
        })),
      })),
    }));

  const tryPersistSerialized = (serialized: string, compacted: boolean): SaveProjectsResult | null => {
    try {
      localStorage.setItem(STORAGE_KEY, serialized);
      let backupOk = false;
      try {
        localStorage.setItem(STORAGE_BACKUP_KEY, serialized);
        backupOk = true;
      } catch {
        backupOk = false;
      }
      return {
        ok: true,
        savedCount: projects.length,
        backupOk,
        compactedThumbnails: compacted,
      };
    } catch {
      return null;
    }
  };

  try {
    const fullSerialized = JSON.stringify(toSerializable(projects, false));
    const fullAttempt = tryPersistSerialized(fullSerialized, false);
    if (fullAttempt) return fullAttempt;
  } catch (serializeErr) {
    return {
      ok: false,
      errorReason: isQuotaExceededError(serializeErr) ? 'quota_exceeded' : 'storage_error',
      savedCount: 0,
      backupOk: false,
      message: 'Could not serialize projects cleanly. Existing saved data was preserved.',
    };
  }

  // Non-destructive fallback: compact cached data-URL thumbnails only, never delete user projects
  try {
    const compactSerialized = JSON.stringify(toSerializable(projects, true));
    const compactAttempt = tryPersistSerialized(compactSerialized, true);
    if (compactAttempt) return compactAttempt;
    return {
      ok: false,
      errorReason: 'quota_exceeded',
      savedCount: 0,
      backupOk: false,
      message:
        'Storage quota exceeded — latest edits could not be saved locally. Existing saved projects were preserved; remove old projects or export your edit.',
    };
  } catch (compactErr) {
    const quota = isQuotaExceededError(compactErr);
    return {
      ok: false,
      errorReason: quota ? 'quota_exceeded' : 'storage_error',
      savedCount: 0,
      backupOk: false,
      message: quota
        ? 'Storage quota exceeded — latest edits could not be saved locally. Existing saved projects were preserved.'
        : 'Browser storage save failed. Existing saved projects were preserved.',
    };
  }
}

export function getProjectMediaIssues(project: Project): ProjectMediaIssues {
  const missingVideoClips: VideoClip[] = [];
  const missingAudioClips: Project['audioClips'] = [];
  const sessionOnlyLargeItems: ProjectMediaIssues['sessionOnlyLargeItems'] = [];

  for (const clip of project.videoClips) {
    const needsFile = clip.sourceType === 'video' || clip.sourceType === 'image';
    if (needsFile && !clip.srcUrl) {
      missingVideoClips.push(clip);
    }
    if (clip.mediaStorageStatus === 'session_only_too_large') {
      sessionOnlyLargeItems.push({
        id: clip.id,
        name: clip.mediaFileName || clip.name,
        sizeBytes: clip.mediaFileSizeBytes,
        kind: 'video',
        hasLiveUrl: Boolean(clip.srcUrl),
      });
    }
  }

  for (const aud of project.audioClips) {
    if (aud.sourceType === 'file' && !aud.srcUrl) {
      missingAudioClips.push(aud);
    }
    if (aud.mediaStorageStatus === 'session_only_too_large') {
      sessionOnlyLargeItems.push({
        id: aud.id,
        name: aud.mediaFileName || aud.name,
        sizeBytes: aud.mediaFileSizeBytes,
        kind: 'audio',
        hasLiveUrl: Boolean(aud.srcUrl),
      });
    }
  }

  return { missingVideoClips, missingAudioClips, sessionOnlyLargeItems };
}

export async function rehydrateProjectsMedia(projects: Project[]): Promise<Project[]> {
  const urlCache = new Map<string, string>();

  const resolveMediaUrl = async (mediaId?: string, existing?: string): Promise<string | undefined> => {
    if (existing && !existing.startsWith('blob:')) return existing;
    if (existing && existing.startsWith('blob:')) return existing;
    if (!mediaId) return existing;
    if (urlCache.has(mediaId)) return urlCache.get(mediaId);
    const blob = await loadMediaBlob(mediaId);
    if (!blob) return undefined;
    const url = URL.createObjectURL(blob);
    urlCache.set(mediaId, url);
    return url;
  };

  const rehydrateVideoList = async (list: VideoClip[]) =>
    Promise.all(
      list.map(async (clip) => {
        if (clip.sourceType === 'procedural' || clip.sourceType === 'sequence') return clip;
        const url = await resolveMediaUrl(clip.mediaId, clip.srcUrl);
        const mediaStorageStatus: VideoClip['mediaStorageStatus'] = url
          ? clip.mediaStorageStatus === 'session_only_too_large' ||
            clip.mediaStorageStatus === 'session_only_error'
            ? clip.mediaStorageStatus
            : 'persisted'
          : clip.mediaStorageStatus === 'session_only_too_large'
            ? 'session_only_too_large'
            : 'missing';
        return {
          ...clip,
          srcUrl: url,
          mediaStorageStatus,
          thumbnailUrl:
            clip.sourceType === 'image' && url && clip.thumbnailUrl === ASSET_IMAGES.cyberClutch
              ? url
              : clip.thumbnailUrl,
        };
      })
    );

  const rehydrateAudioList = async (list: Project['audioClips']) =>
    Promise.all(
      list.map(async (aud) => {
        if (aud.sourceType !== 'file') return aud;
        const url = await resolveMediaUrl(aud.mediaId, aud.srcUrl);
        const mediaStorageStatus: NonNullable<Project['audioClips'][number]['mediaStorageStatus']> = url
          ? aud.mediaStorageStatus === 'session_only_too_large' ||
            aud.mediaStorageStatus === 'session_only_error'
            ? aud.mediaStorageStatus
            : 'persisted'
          : aud.mediaStorageStatus === 'session_only_too_large'
            ? 'session_only_too_large'
            : 'missing';
        return { ...aud, srcUrl: url, mediaStorageStatus };
      })
    );

  return Promise.all(
    projects.map(async (proj) => {
      const videoClips = await rehydrateVideoList(proj.videoClips);
      const audioClips = await rehydrateAudioList(proj.audioClips);
      const nestedSequences = proj.nestedSequences
        ? await Promise.all(
            proj.nestedSequences.map(async (seq) => ({
              ...seq,
              videoClips: await rehydrateVideoList(seq.videoClips),
              vfxLayers: seq.vfxLayers ?? [],
              textOverlays: seq.textOverlays ?? [],
              audioClips: await rehydrateAudioList(seq.audioClips),
              motionTracks: seq.motionTracks ?? [],
              stickerOverlays: seq.stickerOverlays ?? [],
            }))
          )
        : undefined;

      return {
        ...proj,
        videoClips,
        vfxLayers: proj.vfxLayers ?? [],
        audioClips,
        motionTracks: proj.motionTracks ?? [],
        stickerOverlays: proj.stickerOverlays ?? [],
        lockedTracks: proj.lockedTracks ?? [],
        extraTracks: proj.extraTracks ?? [],
        ...(nestedSequences ? { nestedSequences } : {}),
      };
    })
  );
}

export function createBlankProject(aspectRatio: AspectRatio = '9:16'): Project {
  return {
    id: `proj_${Date.now()}`,
    title: 'Untitled Edit',
    updatedAt: Date.now(),
    aspectRatio,
    coverImage: ASSET_IMAGES.cyberClutch,
    category: 'custom',
    videoClips: [
      {
        id: `clip_${Date.now()}_1`,
        name: 'Neon Arena Intro',
        sourceType: 'procedural',
        proceduralSceneId: 'cyber_clutch',
        thumbnailUrl: ASSET_IMAGES.cyberClutch,
        originalDuration: 6,
        trimStart: 0,
        trimEnd: 5,
        speed: 1,
        filter: 'violet_neon',
        filterIntensity: 75,
        transitionIn: 'none',
        transitionDuration: 0.35,
        volume: 100,
        animeFx: { ...DEFAULT_ANIME_FX },
        colorGrade: { ...DEFAULT_COLOR_GRADE },
      },
    ],
    vfxLayers: [],
    textOverlays: [],
    audioClips: [],
  };
}

export function createProjectFromAnimePreset(
  preset: AnimePresetItem,
  aspectRatio: AspectRatio = '9:16'
): Project {
  const track = BUILTIN_AUDIO_TRACKS.find((t) => t.id === preset.trackId);
  return {
    id: `proj_${Date.now()}`,
    title: preset.title,
    updatedAt: Date.now(),
    aspectRatio,
    coverImage: preset.coverImage,
    category: 'anime',
    videoClips: [
      {
        id: `clip_${Date.now()}_1`,
        name: preset.title,
        sourceType: 'procedural',
        proceduralSceneId: preset.sceneId,
        thumbnailUrl: preset.coverImage,
        originalDuration: 8,
        trimStart: 0,
        trimEnd: 6,
        speed: 1,
        filter: preset.filter,
        filterIntensity: 95,
        transitionIn: 'none',
        transitionDuration: 0.4,
        volume: 100,
        animeFx: { ...preset.animeFx },
        colorGrade: preset.colorGrade
          ? { ...preset.colorGrade }
          : { ...DEFAULT_COLOR_GRADE },
      },
    ],
    vfxLayers: [],
    textOverlays: [
      {
        id: `txt_${Date.now()}_1`,
        text: preset.sampleText,
        startTime: 0.8,
        duration: 3.5,
        stylePreset: 'manga',
        color: '#f4f1ff',
        fontSize: 40,
        positionY: 'center',
      },
    ],
    audioClips: track
      ? [
          {
            id: `aud_${Date.now()}_1`,
            name: track.title,
            sourceType: 'builtin',
            builtinTrackId: track.id,
            startTime: 0,
            duration: 6,
            volume: 85,
          },
        ]
      : [],
  };
}

/**
 * Thrown when a picked file cannot be decoded by this browser (unsupported codec/format or a
 * damaged file). Importers catch it, skip the file and tell the user instead of adding a
 * placeholder clip that would render black or silent.
 */
export class UnsupportedMediaError extends Error {
  readonly fileName: string;
  constructor(fileName: string) {
    super(`This device's browser cannot play "${fileName}"`);
    this.name = 'UnsupportedMediaError';
    this.fileName = fileName;
  }
}

export function isUnsupportedMediaError(err: unknown): err is UnsupportedMediaError {
  return err instanceof UnsupportedMediaError;
}

/** User-facing summary for files skipped during import. */
export function describeSkippedImports(fileNames: string[], kind: 'media' | 'audio' = 'media'): string {
  if (fileNames.length === 0) return '';
  const shown = fileNames.slice(0, 3).join(', ');
  const more = fileNames.length > 3 ? ` and ${fileNames.length - 3} more` : '';
  const advice =
    kind === 'audio'
      ? 'Try MP3, M4A (AAC) or WAV.'
      : 'Try MP4 (H.264) or WebM video, or JPG/PNG/WebP photos.';
  return `Skipped ${fileNames.length === 1 ? 'a file' : `${fileNames.length} files`} this browser can't play: ${shown}${more}. ${advice}`;
}

function discardUnplayableUpload(mediaId: string | undefined, objectUrl: string) {
  URL.revokeObjectURL(objectUrl);
  if (mediaId) void deleteMediaBlob(mediaId);
}

const THUMB_WIDTH = 320;
const THUMB_HEIGHT = 180;

/**
 * Draw media into a 16:9 thumbnail without stretching it. Media close to 16:9 fills the frame;
 * other shapes (portrait phone video, square photos) are shown whole over a dimmed, blurred
 * fill of the same frame.
 */
function drawThumbnailFrame(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number
) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  if (!sourceWidth || !sourceHeight) {
    ctx.drawImage(source, 0, 0, W, H);
    return;
  }
  const srcAspect = sourceWidth / sourceHeight;
  const dstAspect = W / H;
  const cover = Math.max(W / sourceWidth, H / sourceHeight);
  const drawCover = () => {
    const w = sourceWidth * cover;
    const h = sourceHeight * cover;
    ctx.drawImage(source, (W - w) / 2, (H - h) / 2, w, h);
  };
  if (Math.abs(srcAspect - dstAspect) / dstAspect < 0.12) {
    drawCover();
    return;
  }
  ctx.save();
  ctx.filter = 'blur(10px) brightness(0.45)';
  drawCover();
  ctx.restore();
  const contain = Math.min(W / sourceWidth, H / sourceHeight);
  const w = sourceWidth * contain;
  const h = sourceHeight * contain;
  ctx.drawImage(source, (W - w) / 2, (H - h) / 2, w, h);
}

/** Resolves a thumbnail data URL, or null when the image cannot be decoded at all. */
function createImageThumbnailDataUrl(objectUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = THUMB_WIDTH;
        canvas.height = THUMB_HEIGHT;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          drawThumbnailFrame(ctx, img, img.naturalWidth, img.naturalHeight);
          resolve(canvas.toDataURL('image/jpeg', 0.72));
          return;
        }
      } catch {
        // Ignore canvas export error
      }
      resolve(ASSET_IMAGES.cyberClutch);
    };
    img.onerror = () => resolve(null);
    img.src = objectUrl;
  });
}

/** Longest video accepted at full length on import (3 hours). */
const MAX_IMPORT_VIDEO_SECONDS = 3 * 60 * 60;

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i.test(file.name);
}

export async function extractMediaClipFromFile(file: File): Promise<VideoClip> {
  const generatedMediaId = `media_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const saveResult = await saveMediaBlob(generatedMediaId, file);
  const mediaId = saveResult.persisted ? generatedMediaId : undefined;
  const mediaStorageStatus: VideoClip['mediaStorageStatus'] = saveResult.persisted
    ? 'persisted'
    : saveResult.reason === 'too_large'
      ? 'session_only_too_large'
      : 'session_only_error';
  const objectUrl = URL.createObjectURL(file);
  const isImage = isImageFile(file);

  if (isImage) {
    const thumbDataUrl = await createImageThumbnailDataUrl(objectUrl);
    if (thumbDataUrl === null) {
      discardUnplayableUpload(mediaId, objectUrl);
      throw new UnsupportedMediaError(file.name);
    }
    return {
      id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: file.name.replace(/\.[^/.]+$/, '') || 'Photo Clip',
      sourceType: 'image',
      mediaId,
      srcUrl: objectUrl,
      mediaStorageStatus,
      mediaFileName: file.name,
      mediaFileSizeBytes: file.size,
      thumbnailUrl: thumbDataUrl,
      originalDuration: 60,
      trimStart: 0,
      trimEnd: 3,
      speed: 1,
      filter: 'none',
      filterIntensity: 100,
      colorGrade: { ...DEFAULT_COLOR_GRADE },
      transitionIn: 'crossfade',
      transitionDuration: 0.4,
      transitionDirection: 'left',
      volume: 100,
      animeFx: { ...DEFAULT_ANIME_FX },
    };
  }

  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.src = objectUrl;

    let resolved = false;
    let timeoutId = 0;
    let hardTimeoutId = 0;
    let metadataLoaded = false;
    // WebM files from MediaRecorder/screen recorders often report duration = Infinity until the
    // browser is asked to seek to the end; while true we are waiting for the real duration.
    let resolvingDuration = false;

    const cleanupDecoder = () => {
      window.clearTimeout(timeoutId);
      window.clearTimeout(hardTimeoutId);
      video.onloadedmetadata = null;
      video.onloadeddata = null;
      video.ondurationchange = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
    };

    const finish = (duration: number, thumb: string) => {
      if (resolved) return;
      resolved = true;
      cleanupDecoder();
      const safeDur =
        Number.isFinite(duration) && duration > 0.3 ? Math.min(duration, MAX_IMPORT_VIDEO_SECONDS) : 6;
      resolve({
        id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name.replace(/\.[^/.]+$/, '') || 'Imported Clip',
        sourceType: 'video',
        mediaId,
        srcUrl: objectUrl,
        mediaStorageStatus,
        mediaFileName: file.name,
        mediaFileSizeBytes: file.size,
        thumbnailUrl: thumb,
        originalDuration: safeDur,
        trimStart: 0,
        // Use the whole video; users trim it on the timeline.
        trimEnd: safeDur,
        speed: 1,
        filter: 'none',
        filterIntensity: 100,
        transitionIn: 'none',
        transitionDuration: 0.35,
        volume: 100,
        animeFx: { ...DEFAULT_ANIME_FX },
      });
    };

    // The browser cannot decode this file: drop the stored copy and report it.
    const fail = () => {
      if (resolved) return;
      resolved = true;
      cleanupDecoder();
      discardUnplayableUpload(mediaId, objectUrl);
      reject(new UnsupportedMediaError(file.name));
    };

    video.onloadedmetadata = () => {
      metadataLoaded = true;
      // Metadata without a picture track means the video codec is not supported here
      // (e.g. HEVC on browsers without HEVC decoding) or the file is audio-only.
      if (!video.videoWidth || !video.videoHeight) {
        fail();
        return;
      }
      if (!Number.isFinite(video.duration)) {
        resolvingDuration = true;
        try {
          video.currentTime = 1e101;
        } catch {
          resolvingDuration = false;
        }
      }
    };

    video.ondurationchange = () => {
      if (!resolvingDuration || !Number.isFinite(video.duration) || video.duration <= 0) return;
      resolvingDuration = false;
      try {
        // Real duration known: seek back near the start for the thumbnail (handled in onseeked).
        video.currentTime = Math.min(0.4, video.duration * 0.15);
      } catch {
        finish(video.duration, ASSET_IMAGES.cyberClutch);
      }
    };

    video.onloadeddata = () => {
      if (resolvingDuration) return;
      try {
        video.currentTime = Math.min(0.4, (video.duration || 1) * 0.15);
      } catch {
        finish(video.duration, ASSET_IMAGES.cyberClutch);
      }
    };

    video.onseeked = () => {
      if (resolvingDuration) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = THUMB_WIDTH;
        canvas.height = THUMB_HEIGHT;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          drawThumbnailFrame(ctx, video, video.videoWidth, video.videoHeight);
          finish(video.duration, canvas.toDataURL('image/jpeg', 0.72));
          return;
        }
      } catch {
        // Fallback thumbnail
      }
      finish(video.duration, ASSET_IMAGES.cyberClutch);
    };

    video.onerror = () => {
      fail();
    };

    // Thumbnail grab is best-effort: once metadata is known, accept the clip with the
    // stock thumbnail if the first frame is slow. Without any metadata after 15 s
    // (slow storage or very large files get extra time), treat the file as unreadable.
    timeoutId = window.setTimeout(() => {
      if (metadataLoaded) finish(video.duration, ASSET_IMAGES.cyberClutch);
    }, 4500);
    hardTimeoutId = window.setTimeout(() => {
      if (metadataLoaded) finish(video.duration, ASSET_IMAGES.cyberClutch);
      else fail();
    }, 15000);
  });
}

export async function extractAudioFile(file: File): Promise<{
  mediaId?: string;
  srcUrl: string;
  duration: number;
  waveformPeaks: number[];
  mediaStorageStatus: 'persisted' | 'session_only_too_large' | 'session_only_error';
  mediaFileName: string;
  mediaFileSizeBytes: number;
}> {
  const generatedMediaId = `audio_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const saveResult = await saveMediaBlob(generatedMediaId, file);
  const mediaId = saveResult.persisted ? generatedMediaId : undefined;
  const mediaStorageStatus = saveResult.persisted
    ? 'persisted'
    : saveResult.reason === 'too_large'
      ? 'session_only_too_large'
      : 'session_only_error';
  const srcUrl = URL.createObjectURL(file);

  const metaDurationPromise = new Promise<number | null>((resolve) => {
    const audio = new Audio(srcUrl);
    let done = false;
    const finish = (dur: number | null) => {
      if (done) return;
      done = true;
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
      resolve(dur);
    };
    audio.onloadedmetadata = () => {
      const dur =
        Number.isFinite(audio.duration) && audio.duration > 0.2
          ? Math.min(audio.duration, 3600)
          : null;
      finish(dur);
    };
    audio.onerror = () => finish(null);
    window.setTimeout(() => finish(null), 2500);
  });

  const [metaDur, decoded] = await Promise.all([
    metaDurationPromise,
    decodeAudioPeaksFromFile(file, 72),
  ]);

  if (metaDur === null && !(decoded.duration && decoded.duration > 0)) {
    // Neither the media element nor the audio decoder could read this file.
    discardUnplayableUpload(mediaId, srcUrl);
    throw new UnsupportedMediaError(file.name);
  }
  const resolvedDuration = metaDur ?? decoded.duration ?? 15;
  return {
    mediaId,
    srcUrl,
    duration: Number(Math.max(0.5, Math.min(resolvedDuration, 3600)).toFixed(2)),
    waveformPeaks: decoded.peaks,
    mediaStorageStatus,
    mediaFileName: file.name,
    mediaFileSizeBytes: file.size,
  };
}
