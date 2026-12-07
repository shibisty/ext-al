/**
 * Кольцевой буфер истории измерений для графика: 10 отсчётов в секунду,
 * по умолчанию ~30 минут. Структура «массив на колонку» (Float32Array),
 * поэтому снимок дёшево передаётся через порт (structured clone).
 *
 * Тот же класс используется в offscreen (запись) и в popup / side panel
 * (зеркало, собираемое из снимка и потока кадров).
 */
import type { HistorySnapshot, LevelerState } from '../../shared/types';

export const HISTORY_CAPACITY = 18000; // 30 мин × 60 с × 10 Гц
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

  /** Номер отсчёта, который будет записан следующим. */
  get endTick(): number {
    return this._endTick;
  }

  get length(): number {
    return this._length;
  }

  /** Номер самого старого отсчёта в буфере. */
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
   * Запись отсчёта с известным номером (для зеркала). Пропущенные отсчёты
   * заполняются NaN (на графике — разрыв), повторы и опоздавшие игнорируются.
   */
  pushAt(tick: number, sample: ChartSample): void {
    if (tick < this._endTick) return;
    const gap = Math.min(tick - this._endTick, this.capacity);
    for (let g = 0; g < gap; g++) this.pushGap();
    // Если разрыв больше ёмкости — просто сдвигаем начало.
    this._endTick = Math.max(this._endTick, tick);
    this.push(sample);
  }

  /** Значение колонки в отсчёте `tick`; NaN, если отсчёта нет в буфере. */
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

  /** Копия последних `maxSamples` отсчётов (oldest → newest). */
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

  /** Заменить содержимое снимком. */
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
