/**
 * Разбор и форматирование значения целевой громкости из текстового поля.
 * Поле текстовое (не type=number), чтобы можно было вставить «−23,5», «-23.5 LUFS»
 * и т. п. из любого источника.
 */
import { TARGET_LUFS_MAX, TARGET_LUFS_MIN } from '../shared/settings';

/**
 * Достаёт число из строки. Понимает юникодный минус и запятую как разделитель.
 * Положительное число считается отрицательным по модулю: «14» → −14 LUFS
 * (положительной громкости в LUFS для целевого уровня не бывает).
 * Возвращает null, если числа в строке нет (например, пользователь ввёл только «−»).
 */
export function parseLufsInput(text: string): number | null {
  const normalized = text.replace(/[\u2212\u2012\u2013\u2014]/g, '-').replace(',', '.');
  const match = /-?\s*\d+(?:\.\d+)?/.exec(normalized);
  if (!match) return null;
  const value = Number.parseFloat(match[0].replace(/\s+/g, ''));
  if (!Number.isFinite(value)) return null;
  return value > 0 ? -value : value;
}

export function clampTarget(value: number): number {
  return Math.round(Math.min(TARGET_LUFS_MAX, Math.max(TARGET_LUFS_MIN, value)) * 10) / 10;
}

/** Значение для поля ввода: ASCII-минус, без лишних нулей («-23», «-23.5»). */
export function formatTargetForInput(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
