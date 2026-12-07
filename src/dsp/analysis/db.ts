import { SILENCE_DB } from '../audio-config';

/** Линейная амплитуда -> dBFS (с нижней границей SILENCE_DB). */
export function amplitudeToDb(amplitude: number): number {
  const db = 20 * Math.log10(amplitude);
  return amplitude > 0 && db > SILENCE_DB ? db : SILENCE_DB;
}

/** Линейная мощность (амплитуда в квадрате) -> dBFS. */
export function powerToDb(power: number): number {
  const db = 10 * Math.log10(power);
  return power > 0 && db > SILENCE_DB ? db : SILENCE_DB;
}
