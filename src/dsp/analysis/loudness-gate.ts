/**
 * Преобразования LUFS и гейтинг по ITU-R BS.1770-4 / EBU Tech 3342.
 * Все функции чистые, работают с линейной мощностью.
 */
import { SILENCE_DB } from '../audio-config';

/** Константа BS.1770: смещение шкалы LUFS. */
export const LUFS_OFFSET = -0.691;

/** Абсолютный порог гейтинга, LUFS. */
export const ABSOLUTE_GATE_LUFS = -70;

/** Относительный порог для громкости программы, LU. */
export const PROGRAM_RELATIVE_GATE_LU = -10;

/** Относительный порог для LRA, LU. */
export const LRA_RELATIVE_GATE_LU = -20;

export function powerToLufs(power: number): number {
  if (!(power > 0)) return SILENCE_DB;
  const lufs = LUFS_OFFSET + 10 * Math.log10(power);
  return lufs > SILENCE_DB ? lufs : SILENCE_DB;
}

export function lufsToPower(lufs: number): number {
  return 10 ** ((lufs - LUFS_OFFSET) / 10);
}

/**
 * Порог гейтинга в линейной мощности: max(абсолютный, средняя мощность
 * блоков выше абсолютного порога + относительный порог).
 * null — нет ни одного блока выше абсолютного порога (тишина).
 */
export function gateThresholdPower(powers: readonly number[], relativeGateLu: number): number | null {
  const absolute = lufsToPower(ABSOLUTE_GATE_LUFS);
  let sum = 0;
  let count = 0;
  for (const p of powers) {
    if (p > absolute) {
      sum += p;
      count++;
    }
  }
  if (count === 0) return null;
  return Math.max(absolute, (sum / count) * 10 ** (relativeGateLu / 10));
}

/** Средняя мощность блоков, прошедших оба порога. 0, если таких нет. */
export function gatedMeanPower(powers: readonly number[], relativeGateLu: number): number {
  const threshold = gateThresholdPower(powers, relativeGateLu);
  if (threshold === null) return 0;
  let sum = 0;
  let count = 0;
  for (const p of powers) {
    if (p > threshold) {
      sum += p;
      count++;
    }
  }
  return count === 0 ? 0 : sum / count;
}
