/**
 * A local list of finished exports (newest first). Only the details are kept, not the video:
 * the file itself is wherever the user downloaded or saved it.
 */
import { type KeyValueStorage } from './appSettings';

export const EXPORT_HISTORY_STORAGE_KEY = 'edit_easygame_export_history_v1';
export const EXPORT_HISTORY_LIMIT = 50;

export interface ExportHistoryEntry {
  id: string;
  projectId: string;
  projectTitle: string;
  resolution: string;
  width: number;
  height: number;
  fps: number;
  container: 'mp4' | 'webm';
  durationSec: number;
  sizeBytes: number;
  /** 'precise' = frame-accurate engine, 'legacy' = real-time compatibility engine. */
  engine: 'precise' | 'legacy';
  createdAt: number;
}

function isEntry(v: unknown): v is ExportHistoryEntry {
  const e = v as Record<string, unknown> | null;
  return (
    !!e &&
    typeof e.id === 'string' &&
    typeof e.projectTitle === 'string' &&
    typeof e.resolution === 'string' &&
    typeof e.createdAt === 'number' &&
    typeof e.sizeBytes === 'number' &&
    typeof e.durationSec === 'number' &&
    (e.container === 'mp4' || e.container === 'webm')
  );
}

function browserStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadExportHistory(storage: KeyValueStorage | null = browserStorage()): ExportHistoryEntry[] {
  try {
    const raw = storage?.getItem(EXPORT_HISTORY_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry).sort((a, b) => b.createdAt - a.createdAt).slice(0, EXPORT_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function write(list: ExportHistoryEntry[], storage: KeyValueStorage | null): boolean {
  try {
    if (!storage) return false;
    storage.setItem(EXPORT_HISTORY_STORAGE_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** Adds an entry at the top, keeps the newest EXPORT_HISTORY_LIMIT, and returns the new list. */
export function addExportHistoryEntry(
  input: Omit<ExportHistoryEntry, 'id' | 'createdAt'> & { createdAt?: number },
  storage: KeyValueStorage | null = browserStorage()
): ExportHistoryEntry[] {
  const createdAt = input.createdAt ?? Date.now();
  const entry: ExportHistoryEntry = {
    ...input,
    createdAt,
    id: `exp_${createdAt}_${Math.random().toString(36).slice(2, 8)}`,
  };
  const next = [entry, ...loadExportHistory(storage)].slice(0, EXPORT_HISTORY_LIMIT);
  write(next, storage);
  return next;
}

export function clearExportHistory(storage: KeyValueStorage | null = browserStorage()): boolean {
  return write([], storage);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
