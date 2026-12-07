/**
 * LUFS conversions and gating per ITU-R BS.1770-4 / EBU Tech 3342.
 * All functions are pure and work on linear power.
 */
import { SILENCE_DB } from '../audio-config';

/** BS.1770 constant: LUFS scale offset. */
export const LUFS_OFFSET = -0.691;

/** Absolute gating threshold, LUFS. */
export const ABSOLUTE_GATE_LUFS = -70;

/** Relative threshold for program loudness, LU. */
export const PROGRAM_RELATIVE_GATE_LU = -10;

/** Relative threshold for LRA, LU. */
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
 * Gating threshold as linear power: max(absolute, mean power of the
 * blocks above the absolute threshold + relative threshold).
 * null — no block is above the absolute threshold (silence).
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

/** Mean power of the blocks that pass both thresholds. 0 if there are none. */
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
