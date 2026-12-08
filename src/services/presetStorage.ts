import type { ColorGradingSettings, UserPreset } from '../types/editor';
import { DEFAULT_COLOR_GRADE } from '../data/presets';

const USER_PRESETS_KEY = 'edit_easygame_user_presets_v1';
const USER_PRESETS_BACKUP_KEY = 'edit_easygame_user_presets_v1_backup';

export function cloneColorGrade(grade?: Partial<ColorGradingSettings> | null): ColorGradingSettings {
  const base: ColorGradingSettings = {
    ...DEFAULT_COLOR_GRADE,
    ...(grade ?? {}),
  };
  if (grade?.curves) {
    base.curves = {
      rgb: grade.curves.rgb?.map((p) => ({ x: p.x, y: p.y })) ?? [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      r: grade.curves.r?.map((p) => ({ x: p.x, y: p.y })) ?? [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      g: grade.curves.g?.map((p) => ({ x: p.x, y: p.y })) ?? [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      b: grade.curves.b?.map((p) => ({ x: p.x, y: p.y })) ?? [{ x: 0, y: 0 }, { x: 1, y: 1 }],
    };
  }
  if (grade?.colorWheels) {
    base.colorWheels = {
      shadows: { ...(grade.colorWheels.shadows ?? { x: 0, y: 0, luma: 0 }) },
      midtones: { ...(grade.colorWheels.midtones ?? { x: 0, y: 0, luma: 0 }) },
      highlights: { ...(grade.colorWheels.highlights ?? { x: 0, y: 0, luma: 0 }) },
    };
  }
  if (grade?.hsl) {
    base.hsl = {
      luminance: typeof grade.hsl.luminance === 'number' ? grade.hsl.luminance : 0,
      bands: {
        reds: { ...(grade.hsl.bands?.reds ?? { hue: 0, saturation: 0, luminance: 0 }) },
        yellows: { ...(grade.hsl.bands?.yellows ?? { hue: 0, saturation: 0, luminance: 0 }) },
        greens: { ...(grade.hsl.bands?.greens ?? { hue: 0, saturation: 0, luminance: 0 }) },
        cyans: { ...(grade.hsl.bands?.cyans ?? { hue: 0, saturation: 0, luminance: 0 }) },
        blues: { ...(grade.hsl.bands?.blues ?? { hue: 0, saturation: 0, luminance: 0 }) },
        magentas: { ...(grade.hsl.bands?.magentas ?? { hue: 0, saturation: 0, luminance: 0 }) },
      },
    };
  }
  if (grade?.lut) {
    base.lut = {
      ...grade.lut,
      domainMin: [...grade.lut.domainMin] as [number, number, number],
      domainMax: [...grade.lut.domainMax] as [number, number, number],
    };
  }
  return base;
}

function isValidUserPreset(item: unknown): item is UserPreset {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Partial<UserPreset>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.name === 'string' &&
    typeof candidate.filter === 'string' &&
    typeof candidate.filterIntensity === 'number' &&
    Boolean(candidate.colorGrade && typeof candidate.colorGrade === 'object')
  );
}

function normalizeUserPresets(rawList: unknown): UserPreset[] {
  if (!Array.isArray(rawList)) return [];
  return rawList.filter(isValidUserPreset).map((p) => ({
    ...p,
    name: p.name.trim() || 'Untitled Look',
    createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
    updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : Date.now(),
    colorGrade: cloneColorGrade(p.colorGrade),
  }));
}

export function loadUserPresets(): UserPreset[] {
  const tryRead = (key: string): UserPreset[] | null => {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as unknown;
      return normalizeUserPresets(parsed);
    } catch {
      return null;
    }
  };

  const primary = tryRead(USER_PRESETS_KEY);
  if (primary !== null) return primary;

  const backup = tryRead(USER_PRESETS_BACKUP_KEY);
  if (backup !== null) {
    saveUserPresets(backup);
    return backup;
  }

  return [];
}

export interface SavePresetsResult {
  ok: boolean;
  errorReason?: 'quota_exceeded' | 'storage_error';
}

export function saveUserPresets(presets: UserPreset[]): SavePresetsResult {
  if (typeof localStorage === 'undefined') {
    return { ok: false, errorReason: 'storage_error' };
  }
  try {
    const serialized = JSON.stringify(presets.slice(0, 50));
    localStorage.setItem(USER_PRESETS_KEY, serialized);
    try {
      localStorage.setItem(USER_PRESETS_BACKUP_KEY, serialized);
    } catch {
      // Backup write is best-effort
    }
    return { ok: true };
  } catch (err) {
    const name = err && typeof err === 'object' ? (err as { name?: string }).name : undefined;
    const isQuota = name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
    return { ok: false, errorReason: isQuota ? 'quota_exceeded' : 'storage_error' };
  }
}

export function addUserPresetToList(
  list: UserPreset[],
  input: Omit<UserPreset, 'id' | 'createdAt' | 'updatedAt'>
): { nextList: UserPreset[]; created: UserPreset } {
  const now = Date.now();
  const created: UserPreset = {
    ...input,
    id: `preset_${now}_${Math.random().toString(36).slice(2, 6)}`,
    name: input.name.trim() || `Custom Look ${list.length + 1}`,
    createdAt: now,
    updatedAt: now,
    colorGrade: cloneColorGrade(input.colorGrade),
    animeFx: input.animeFx ? { ...input.animeFx } : undefined,
  };
  const nextList = [created, ...list];
  saveUserPresets(nextList);
  return { nextList, created };
}

export function renameUserPresetInList(
  list: UserPreset[],
  presetId: string,
  nextName: string
): UserPreset[] {
  const trimmed = nextName.trim();
  if (!trimmed) return list;
  const nextList = list.map((p) =>
    p.id === presetId ? { ...p, name: trimmed, updatedAt: Date.now() } : p
  );
  saveUserPresets(nextList);
  return nextList;
}

export function deleteUserPresetFromList(list: UserPreset[], presetId: string): UserPreset[] {
  const nextList = list.filter((p) => p.id !== presetId);
  saveUserPresets(nextList);
  return nextList;
}
