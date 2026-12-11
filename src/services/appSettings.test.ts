import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY, loadSettings, normalizeSettings, saveSettings, type KeyValueStorage } from './appSettings.ts';
import {
  EXPORT_HISTORY_LIMIT,
  addExportHistoryEntry,
  clearExportHistory,
  formatFileSize,
  loadExportHistory,
} from './exportHistory.ts';

function memStorage(initial: Record<string, string> = {}, opts: { failWrites?: boolean } = {}) {
  const data = new Map(Object.entries(initial));
  const s: KeyValueStorage & { data: Map<string, string> } = {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      if (opts.failWrites) throw new Error('QuotaExceededError');
      data.set(k, v);
    },
  };
  return s;
}

test('settings: defaults when nothing is stored, and a round trip keeps values', () => {
  const s = memStorage();
  assert.deepEqual(loadSettings(s), DEFAULT_SETTINGS);
  const changed = { ...DEFAULT_SETTINGS, defaultExportResolution: '1080p' as const, defaultExportFps: 60 as const, welcomeSeen: true };
  assert.equal(saveSettings(changed, s), true);
  assert.deepEqual(loadSettings(s), changed);
});

test('settings: broken or unknown values fall back to defaults field by field', () => {
  assert.deepEqual(loadSettings(memStorage({ [SETTINGS_STORAGE_KEY]: '{not json' })), DEFAULT_SETTINGS);
  const n = normalizeSettings({ defaultAspectRatio: '4:3', defaultExportResolution: '480p', defaultExportFps: 24, welcomeSeen: 'yes' });
  assert.equal(n.defaultAspectRatio, '9:16');
  assert.equal(n.defaultExportResolution, '480p');
  assert.equal(n.defaultExportFps, 30);
  assert.equal(n.welcomeSeen, false);
});

test('settings: a full or blocked storage reports false instead of throwing', () => {
  assert.equal(saveSettings(DEFAULT_SETTINGS, memStorage({}, { failWrites: true })), false);
  assert.equal(saveSettings(DEFAULT_SETTINGS, null), false);
  assert.deepEqual(loadSettings(null), DEFAULT_SETTINGS);
});

const sample = {
  projectId: 'p1',
  projectTitle: 'Clip',
  resolution: '720p',
  width: 720,
  height: 1280,
  fps: 30,
  container: 'mp4' as const,
  durationSec: 11.7,
  sizeBytes: 4_000_000,
  engine: 'precise' as const,
};

test('history: newest first, limited, and cleared', () => {
  const s = memStorage();
  addExportHistoryEntry({ ...sample, projectTitle: 'old', createdAt: 1000 }, s);
  const list = addExportHistoryEntry({ ...sample, projectTitle: 'new', createdAt: 2000 }, s);
  assert.deepEqual(list.map((e) => e.projectTitle), ['new', 'old']);
  assert.deepEqual(loadExportHistory(s).map((e) => e.projectTitle), ['new', 'old']);
  for (let i = 0; i < EXPORT_HISTORY_LIMIT + 5; i++) addExportHistoryEntry({ ...sample, createdAt: 3000 + i }, s);
  assert.equal(loadExportHistory(s).length, EXPORT_HISTORY_LIMIT);
  assert.equal(clearExportHistory(s), true);
  assert.deepEqual(loadExportHistory(s), []);
});

test('history: damaged entries are dropped, the rest survive', () => {
  const s = memStorage({
    edit_easygame_export_history_v1: JSON.stringify([{ id: 'x' }, { ...sample, id: 'ok', createdAt: 5 }, 'junk']),
  });
  assert.deepEqual(loadExportHistory(s).map((e) => e.id), ['ok']);
  assert.deepEqual(loadExportHistory(memStorage({ edit_easygame_export_history_v1: '{' })), []);
});

test('file sizes read naturally', () => {
  assert.equal(formatFileSize(0), '0 KB');
  assert.equal(formatFileSize(500), '1 KB');
  assert.equal(formatFileSize(4_011_378), '3.8 MB');
  assert.equal(formatFileSize(3 * 1024 ** 3), '3.00 GB');
});
