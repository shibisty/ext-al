/**
 * Ring buffer of measurement history for the graph: 10 samples per second,
 * ~30 minutes by default. Column-oriented storage (one Float32Array per column),
 * so a snapshot is cheap to copy (over extension ports it travels as plain arrays, see encodeHistory).
 *
 * The same class is used in the offscreen document (writer) and in the popup / side panel
 * (a mirror rebuilt from a snapshot plus the stream of frames).
 */
import type { HistorySnapshot, LevelerState } from '../../shared/types';

export const HISTORY_CAPACITY = 18000; // 30 min × 60 s × 10 Hz
export const TICKS_PER_SECOND = 10;

export const LEVELER_STATE_CODES: readonly LevelerState[] = [
  'tracking',
  'fast-lock',
  'frozen',
  'guard',
  'bypass',
  'bypass-matched',
];

export interface ChartSample {
  inShortLufs: number;
  outShortLufs: number;
  gainDb: number;
  targetLufs: number;
  compressorGrDb: number;
  limiterGrDb: number;
  state: LevelerState;
}

export type NumericColumn = Exclude<keyof HistorySnapshot, 'endTick' | 'length' | 'state'>;

const NUMERIC_COLUMNS: readonly NumericColumn[] = [
  'inShortLufs',
  'outShortLufs',
  'gainDb',
  'targetLufs',
  'compressorGrDb',
  'limiterGrDb',
];

function stateCode(state: LevelerState): number {
  const i = LEVELER_STATE_CODES.indexOf(state);
  return i < 0 ? 0 : i;
}

export class HistoryBuffer {
  private readonly columns: Record<NumericColumn, Float32Array>;
  private readonly states: Uint8Array;
  private _endTick = 0;
  private _length = 0;

  constructor(readonly capacity = HISTORY_CAPACITY) {
    this.columns = {
      inShortLufs: new Float32Array(capacity),
      outShortLufs: new Float32Array(capacity),
      gainDb: new Float32Array(capacity),
      targetLufs: new Float32Array(capacity),
      compressorGrDb: new Float32Array(capacity),
      limiterGrDb: new Float32Array(capacity),
    };
    this.states = new Uint8Array(capacity);
  }

  /** Index of the sample that will be written next. */
  get endTick(): number {
    return this._endTick;
  }

  get length(): number {
    return this._length;
  }

  /** Index of the oldest sample in the buffer. */
  get startTick(): number {
    return this._endTick - this._length;
  }

  push(sample: ChartSample): void {
    const i = this._endTick % this.capacity;
    for (const column of NUMERIC_COLUMNS) this.columns[column][i] = sample[column];
    this.states[i] = stateCode(sample.state);
    this._endTick++;
    if (this._length < this.capacity) this._length++;
  }

  /**
   * Write a sample with a known index (for the mirror). Skipped samples
   * are filled with NaN (a gap on the graph); duplicates and late samples are ignored.
   */
  pushAt(tick: number, sample: ChartSample): void {
    if (tick < this._endTick) return;
    const gap = Math.min(tick - this._endTick, this.capacity);
    for (let g = 0; g < gap; g++) this.pushGap();
    // If the gap is larger than the capacity, just move the start.
    this._endTick = Math.max(this._endTick, tick);
    this.push(sample);
  }

  /** Column value at sample `tick`; NaN if the sample is not in the buffer. */
  get(column: NumericColumn, tick: number): number {
    if (tick < this.startTick || tick >= this._endTick) return NaN;
    return this.columns[column][tick % this.capacity]!;
  }

  stateAt(tick: number): LevelerState | null {
    if (tick < this.startTick || tick >= this._endTick) return null;
    return LEVELER_STATE_CODES[this.states[tick % this.capacity]!] ?? null;
  }

  reset(): void {
    this._endTick = 0;
    this._length = 0;
  }

  /** Copy of the last `maxSamples` samples (oldest → newest). */
  toSnapshot(maxSamples = this.capacity): HistorySnapshot {
    const length = Math.min(this._length, maxSamples);
    const first = this._endTick - length;
    const snapshot: HistorySnapshot = {
      endTick: this._endTick,
      length,
      inShortLufs: new Float32Array(length),
      outShortLufs: new Float32Array(length),
      gainDb: new Float32Array(length),
      targetLufs: new Float32Array(length),
      compressorGrDb: new Float32Array(length),
      limiterGrDb: new Float32Array(length),
      state: new Uint8Array(length),
    };
    for (let k = 0; k < length; k++) {
      const i = (first + k) % this.capacity;
      for (const column of NUMERIC_COLUMNS) snapshot[column][k] = this.columns[column][i]!;
      snapshot.state[k] = this.states[i]!;
    }
    return snapshot;
  }

  /** Replace the contents with a snapshot. */
  loadSnapshot(snapshot: HistorySnapshot): void {
    this.reset();
    const length = Math.min(snapshot.length, this.capacity);
    const skip = snapshot.length - length;
    this._endTick = snapshot.endTick - length;
    for (let k = 0; k < length; k++) {
      const i = this._endTick % this.capacity;
      for (const column of NUMERIC_COLUMNS) this.columns[column][i] = snapshot[column][skip + k]!;
      this.states[i] = snapshot.state[skip + k]!;
      this._endTick++;
      this._length++;
    }
  }

  private pushGap(): void {
    const i = this._endTick % this.capacity;
    for (const column of NUMERIC_COLUMNS) this.columns[column][i] = NaN;
    this.states[i] = 0;
    this._endTick++;
    if (this._length < this.capacity) this._length++;
  }
}
