/**
 * Измеритель громкости по BS.1770 / R128 поверх блоков по 100 мс.
 *
 * На вход — K-взвешенная мощность каждого 100-мс блока (kPower из worklet).
 *   momentary  = среднее по последним 4 блокам (400 мс)
 *   short-term = среднее по последним 30 блокам (3 с)
 *   program    = громкость скользящего окна с двойным гейтингом
 *                (400-мс блоки с шагом 100 мс, −70 LUFS и −10 LU)
 *   LRA        = диапазон громкости (см. lra-meter.ts)
 *
 * Работает в основном потоке offscreen-документа (10 Гц), не в аудиопотоке.
 */
import { LRA_WINDOW_S, PROGRAM_WINDOW_S } from '../audio-config';
import type { LoudnessReading } from '../../shared/types';
import { LraMeter } from './lra-meter';
import { gatedMeanPower, PROGRAM_RELATIVE_GATE_LU, powerToLufs } from './loudness-gate';

const BLOCKS_PER_SECOND = 10;
const MOMENTARY_BLOCKS = 4;
const SHORT_TERM_BLOCKS = 30;
/** LRA пересчитывается раз в N блоков (1 Гц): сортировка недешёвая. */
const LRA_UPDATE_EVERY = 10;

export interface LoudnessMeterOptions {
  /** Окно громкости программы, с. По умолчанию PROGRAM_WINDOW_S. */
  programWindowS?: number;
  /** Окно накопления для LRA, с. По умолчанию LRA_WINDOW_S. */
  lraWindowS?: number;
}

function meanOfLast(values: readonly number[], count: number): number {
  const n = Math.min(count, values.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = values.length - n; i < values.length; i++) sum += values[i]!;
  return sum / n;
}

export class LoudnessMeter {
  private readonly history: number[] = [];
  private readonly capacity: number;
  private readonly lra: LraMeter;
  private pushes = 0;
  private cachedLra: number | null = null;

  constructor(options: LoudnessMeterOptions = {}) {
    const programBlocks = Math.max(
      MOMENTARY_BLOCKS,
      Math.round((options.programWindowS ?? PROGRAM_WINDOW_S) * BLOCKS_PER_SECOND),
    );
    // programBlocks перекрывающихся 400-мс блоков требуют programBlocks + 3 исходных.
    this.capacity = Math.max(SHORT_TERM_BLOCKS, programBlocks + MOMENTARY_BLOCKS - 1);
    this.lra = new LraMeter(Math.round((options.lraWindowS ?? LRA_WINDOW_S) * BLOCKS_PER_SECOND));
  }

  /** Добавить мощность очередного 100-мс блока и получить свежие значения. */
  push(blockPower: number): LoudnessReading {
    const history = this.history;
    history.push(blockPower > 0 ? blockPower : 0);
    if (history.length > this.capacity) history.shift();

    const shortTermPower = meanOfLast(history, SHORT_TERM_BLOCKS);
    if (history.length >= SHORT_TERM_BLOCKS) this.lra.push(shortTermPower);
    if (++this.pushes % LRA_UPDATE_EVERY === 0) this.cachedLra = this.lra.lra();

    return {
      momentaryLufs: powerToLufs(meanOfLast(history, MOMENTARY_BLOCKS)),
      shortTermLufs: powerToLufs(shortTermPower),
      programLufs: powerToLufs(this.programPower()),
      lraLu: this.cachedLra,
    };
  }

  reset(): void {
    this.history.length = 0;
    this.lra.reset();
    this.pushes = 0;
    this.cachedLra = null;
  }

  private programPower(): number {
    const history = this.history;
    if (history.length < MOMENTARY_BLOCKS) return 0;

    // 400-мс блоки с шагом 100 мс (перекрытие 75%).
    const blocks: number[] = [];
    let sum = 0;
    for (let i = 0; i < history.length; i++) {
      sum += history[i]!;
      if (i >= MOMENTARY_BLOCKS) sum -= history[i - MOMENTARY_BLOCKS]!;
      if (i >= MOMENTARY_BLOCKS - 1) blocks.push(sum / MOMENTARY_BLOCKS);
    }
    return gatedMeanPower(blocks, PROGRAM_RELATIVE_GATE_LU);
  }
}
