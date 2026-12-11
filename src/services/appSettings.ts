/**
 * App settings kept on this device (localStorage). Separate from projects, so a damaged
 * settings entry can never affect saved projects: anything unreadable falls back to defaults.
 */
import type { AspectRatio } from '../types/editor';

export const SETTINGS_STORAGE_KEY = 'edit_easygame_settings_v1';

export type SettingsExportResolution = '480p' | '720p' | '1080p';
export type SettingsExportFps = 30 | 60;
export type SettingsBitrateQuality = 'data_saver' | 'balanced' | 'high';

export interface AppSettings {
  /** Canvas ratio pre-selected for new projects. */
  defaultAspectRatio: AspectRatio;
  /** Export panel starts with these values; each export can still change them. */
  defaultExportResolution: SettingsExportResolution;
  defaultExportFps: SettingsExportFps;
  defaultBitrateQuality: SettingsBitrateQuality;
  /** Whether the first-launch welcome screen has been closed. */
  welcomeSeen: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  defaultAspectRatio: '9:16',
  defaultExportResolution: '720p',
  defaultExportFps: 30,
  defaultBitrateQuality: 'balanced',
  welcomeSeen: false,
};

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function pick<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/** Turns any stored value (old, partial, hand-edited or broken) into valid settings. */
export function normalizeSettings(raw: unknown): AppSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_SETTINGS;
  return {
    defaultAspectRatio: pick(r.defaultAspectRatio, ['9:16', '16:9', '1:1'] as const, d.defaultAspectRatio),
    defaultExportResolution: pick(r.defaultExportResolution, ['480p', '720p', '1080p'] as const, d.defaultExportResolution),
    defaultExportFps: pick(r.defaultExportFps, [30, 60] as const, d.defaultExportFps),
    defaultBitrateQuality: pick(r.defaultBitrateQuality, ['data_saver', 'balanced', 'high'] as const, d.defaultBitrateQuality),
    welcomeSeen: r.welcomeSeen === true,
  };
}

function browserStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadSettings(storage: KeyValueStorage | null = browserStorage()): AppSettings {
  try {
    const raw = storage?.getItem(SETTINGS_STORAGE_KEY);
    return normalizeSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** Returns false when the device refused to save (storage full or blocked); never throws. */
export function saveSettings(settings: AppSettings, storage: KeyValueStorage | null = browserStorage()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalizeSettings(settings)));
    return true;
  } catch {
    return false;
  }
}
