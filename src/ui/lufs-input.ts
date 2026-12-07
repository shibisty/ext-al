/**
 * Parsing and formatting the target loudness value from the text field.
 * The field is plain text (not type=number) so that “−23,5”, “-23.5 LUFS”
 * and the like can be pasted from anywhere.
 */
import { TARGET_LUFS_MAX, TARGET_LUFS_MIN } from '../shared/settings';

/**
 * Extracts a number from a string. Understands the Unicode minus and a comma as the decimal separator.
 * A positive number is treated as negative: “14” → −14 LUFS
 * (a target level is never a positive LUFS value).
 * Returns null if there is no number in the string (e.g. the user typed only “−”).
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

/** Value for the input field: ASCII minus, no trailing zeros (“-23”, “-23.5”). */
export function formatTargetForInput(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
