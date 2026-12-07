/**
 * BS.1770 / R128 loudness meter on top of 100 ms blocks.
 *
 * Input: K-weighted power of each 100 ms block (kPower from the worklet).
 *   momentary  = mean of the last 4 blocks (400 ms)
 *   short-term = mean of the last 30 blocks (3 s)
 *   program    = loudness of a sliding window with double gating
 *                (400 ms blocks, 100 ms hop, −70 LUFS and −10 LU)
 *   LRA        = loudness range (see lra-meter.ts)
 *
 * Runs on the main thread of the offscreen document (10 Hz), not on the audio thread.
 */
import { LRA_WINDOW_S, PROGRAM_WINDOW_S } from '../audio-config';
import type { LoudnessReading } from '../../shared/types';
import { LraMeter } from './lra-meter';
import { gatedMeanPower, PROGRAM_RELATIVE_GATE_LU, powerToLufs } from './loudness-gate';

const BLOCKS_PER_SECOND = 10;
const MOMENTARY_BLOCKS = 4;
const SHORT_TERM_BLOCKS = 30;
/** LRA is recomputed every N blocks (1 Hz): sorting is not cheap. */
const LRA_UPDATE_EVERY = 10;

export interface LoudnessMeterOptions {
  /** Program loudness window, s. Defaults to PROGRAM_WINDOW_S. */
  programWindowS?: number;
  /** LRA accumulation window, s. Defaults to LRA_WINDOW_S. */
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
    // programBlocks overlapping 400 ms blocks need programBlocks + 3 source blocks.
    this.capacity = Math.max(SHORT_TERM_BLOCKS, programBlocks + MOMENTARY_BLOCKS - 1);
    this.lra = new LraMeter(Math.round((options.lraWindowS ?? LRA_WINDOW_S) * BLOCKS_PER_SECOND));
  }

  /** Add the power of the next 100 ms block and get fresh values. */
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

    // 400 ms blocks with a 100 ms hop (75% overlap).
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
