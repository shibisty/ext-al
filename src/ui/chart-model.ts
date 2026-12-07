/**
 * Чистая модель графика (без DOM): окно времени, децимация колонок истории под
 * ширину графика, масштабы осей и подписи. Рисует поверх неё loudness-graph.ts.
 */
import { TICKS_PER_SECOND, type HistoryBuffer, type NumericColumn } from '../dsp/analysis/history-buffer';
import { t } from '../shared/i18n';
import type { ChartEvent } from '../shared/types';

/** Всё, что тише, на графике считается тишиной (разрыв линии). */
export const SILENCE_THRESHOLD_LUFS = -99;

export interface TickRange {
  startTick: number;
  endTick: number;
}

/** Окно последних `seconds` секунд, заканчивающееся «сейчас». */
export function visibleRange(history: HistoryBuffer, seconds: number): TickRange {
  const endTick = history.endTick;
  return { startTick: endTick - Math.round(seconds * TICKS_PER_SECOND), endTick };
}

/**
 * Среднее значение колонки в каждом из `buckets` равных отрезков окна.
 * NaN — в отрезке нет подходящих значений. Для колонок громкости (`skipSilence`)
 * тишина (≤ −99) не усредняется, а даёт разрыв.
 */
export function decimateColumn(
  history: HistoryBuffer,
  column: NumericColumn,
  range: TickRange,
  buckets: number,
  skipSilence: boolean,
): Float32Array {
  const out = new Float32Array(buckets).fill(NaN);
  const span = range.endTick - range.startTick;
  if (span <= 0 || buckets <= 0) return out;

  for (let i = 0; i < buckets; i++) {
    const t0 = range.startTick + Math.floor((i * span) / buckets);
    const t1 = Math.max(t0 + 1, range.startTick + Math.floor(((i + 1) * span) / buckets));
    let sum = 0;
    let n = 0;
    for (let t = t0; t < t1; t++) {
      const v = history.get(column, t);
      if (Number.isNaN(v) || (skipSilence && v <= SILENCE_THRESHOLD_LUFS)) continue;
      sum += v;
      n++;
    }
    if (n > 0) out[i] = sum / n;
  }
  return out;
}

/** Диапазон шкалы LUFS по видимым линиям и цели: поля, минимальный размах, кратность 3 LU. */
export function loudnessRange(series: readonly ArrayLike<number>[], targets: readonly number[]): { min: number; max: number } {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (v: number) => {
    if (Number.isFinite(v) && v > SILENCE_THRESHOLD_LUFS) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  };
  for (const s of series) for (let i = 0; i < s.length; i++) take(s[i]!);
  for (const t of targets) take(t);
  if (!Number.isFinite(lo)) return { min: -40, max: -10 };

  let min = Math.floor((lo - 2) / 3) * 3;
  let max = Math.ceil((hi + 2) / 3) * 3;
  const MIN_SPAN = 18;
  if (max - min < MIN_SPAN) {
    const mid = (max + min) / 2;
    min = Math.floor((mid - MIN_SPAN / 2) / 3) * 3;
    max = min + MIN_SPAN;
  }
  if (max > 3) {
    max = 3;
    min = Math.min(min, max - MIN_SPAN);
  }
  return { min, max };
}

/** Симметричный диапазон усиления: не уже ±6 дБ, кратен 3. */
export function gainRange(values: ArrayLike<number>): { min: number; max: number } {
  let maxAbs = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (Number.isFinite(v)) maxAbs = Math.max(maxAbs, Math.abs(v));
  }
  const half = Math.max(6, Math.ceil(maxAbs / 3) * 3);
  return { min: -half, max: half };
}

/** «Красивые» значения оси в [min, max]: не больше `maxCount` штук. */
export function niceTicks(min: number, max: number, maxCount: number): number[] {
  const steps = [1, 2, 3, 5, 6, 10, 15, 20, 30];
  const span = max - min;
  let step = steps[steps.length - 1]!;
  for (const s of steps) {
    if (span / s <= maxCount) {
      step = s;
      break;
    }
  }
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(v);
  return ticks;
}

export interface TimeLabel {
  /** Положение в окне: 0 — левый край, 1 — «сейчас». */
  fraction: number;
  text: string;
}

const LABEL_STEPS_S = [10, 15, 30, 60, 120, 300, 600, 900];

export function timeLabels(windowSeconds: number, maxLabels = 5): TimeLabel[] {
  const step = LABEL_STEPS_S.find((s) => windowSeconds / s <= maxLabels - 1) ?? LABEL_STEPS_S[LABEL_STEPS_S.length - 1]!;
  const labels: TimeLabel[] = [{ fraction: 1, text: t('graph.now') }];
  for (let k = 1; k * step <= windowSeconds; k++) {
    const seconds = k * step;
    const text = seconds < 60 ? t('graph.seconds', { n: seconds }) : t('graph.minutes', { n: seconds / 60 });
    labels.push({ fraction: 1 - seconds / windowSeconds, text });
  }
  return labels;
}

export function eventsInRange(events: readonly ChartEvent[], range: TickRange): ChartEvent[] {
  return events.filter((e) => e.tick >= range.startTick && e.tick < range.endTick);
}
