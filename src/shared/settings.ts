import type { ModeId, Settings } from './types';

export const MODE_IDS: readonly ModeId[] = ['normal', 'night', 'maximum'];

export const TARGET_LUFS_MIN = -40;
export const TARGET_LUFS_MAX = -5;

export const DEFAULT_SETTINGS: Settings = {
  mode: 'normal',
  targetLufs: -20,
  bypass: false,
  bypassMatch: true,
};

/** Приводит произвольное значение (из storage или сообщения) к валидным настройкам. */
export function normalizeSettings(value: unknown): Settings {
  const v = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const mode = MODE_IDS.find((m) => m === v.mode) ?? DEFAULT_SETTINGS.mode;
  const rawTarget = typeof v.targetLufs === 'number' && Number.isFinite(v.targetLufs) ? v.targetLufs : DEFAULT_SETTINGS.targetLufs;
  // Шаг 0.1 LU: больше точности в цели не нужно, а значения в UI остаются «чистыми».
  const targetLufs = Math.round(Math.min(TARGET_LUFS_MAX, Math.max(TARGET_LUFS_MIN, rawTarget)) * 10) / 10;
  const bypass = typeof v.bypass === 'boolean' ? v.bypass : DEFAULT_SETTINGS.bypass;
  const bypassMatch = typeof v.bypassMatch === 'boolean' ? v.bypassMatch : DEFAULT_SETTINGS.bypassMatch;
  return { mode, targetLufs, bypass, bypassMatch };
}
