/**
 * Оценка true peak (межсемпловых пиков) через 4-кратную передискретизацию,
 * по идее Annex 2 ITU-R BS.1770: 12 отсчётов на фазу. Коэффициенты
 * генерируются при загрузке (sinc с окном Кайзера), а не зашиты таблицей.
 *
 * Оценка — приближение: пик синуса может лежать между точками 4× сетки,
 * поэтому вблизи 0.4·fs результат занижен до ~0.2 дБ (проверено против
 * эталона с 16× интерполяцией). Завышение — не более сотых долей дБ.
 * Потолки лимитера (−1…−6 dBTP) оставляют этому запас.
 */
import { SILENCE_DB } from '../audio-config';
import { amplitudeToDb } from './db';

export const TRUE_PEAK_TAPS = 12;
/** Запаздывание оценки: результат относится к отсчёту n − 6 и интервалу после него. */
export const TRUE_PEAK_LAG = 6;

const KAISER_BETA = 8;

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 40; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

/** Фазы 1..3 из 4: коэффициенты интерполяции между отсчётами b и b+1. */
function buildPhases(): Float64Array[] {
  const norm = besselI0(KAISER_BETA);
  const phases: Float64Array[] = [];
  for (let p = 1; p <= 3; p++) {
    const frac = p / 4;
    const taps = new Float64Array(TRUE_PEAK_TAPS);
    let sum = 0;
    for (let i = 0; i < TRUE_PEAK_TAPS; i++) {
      const t = i - 5 - frac; // позиция отсчёта относительно точки интерполяции
      const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      const r = t / 6;
      const window = Math.abs(r) < 1 ? besselI0(KAISER_BETA * Math.sqrt(1 - r * r)) / norm : 0;
      taps[i] = sinc * window;
      sum += taps[i]!;
    }
    for (let i = 0; i < TRUE_PEAK_TAPS; i++) taps[i] = taps[i]! / sum; // единичное усиление на DC
    phases.push(taps);
  }
  return phases;
}

const PHASES = buildPhases();

/** Потоковый оценщик для одного канала. Без аллокаций в push(). */
export class TruePeakEstimator {
  private readonly buffer = new Float64Array(TRUE_PEAK_TAPS * 2);
  private pos = 0;

  /**
   * Добавить отсчёт. Возвращает максимум |x| среди отсчёта b = n − 6
   * и трёх интерполированных точек между b и b + 1 (линейная амплитуда).
   */
  push(x: number): number {
    this.pos = (this.pos + 1) % TRUE_PEAK_TAPS;
    this.buffer[this.pos] = x;
    this.buffer[this.pos + TRUE_PEAK_TAPS] = x;
    const start = this.pos + 1; // самый старый отсчёт окна

    let peak = Math.abs(this.buffer[start + 5]!);
    for (let p = 0; p < 3; p++) {
      const taps = PHASES[p]!;
      let acc = 0;
      for (let i = 0; i < TRUE_PEAK_TAPS; i++) acc += taps[i]! * this.buffer[start + i]!;
      const a = Math.abs(acc);
      if (a > peak) peak = a;
    }
    return peak;
  }

  reset(): void {
    this.buffer.fill(0);
    this.pos = 0;
  }
}

/** Накопитель true peak за окно по всем каналам (для измерителя). */
export class TruePeakAccumulator {
  private estimators: TruePeakEstimator[] = [];
  private peak = 0;

  push(channels: readonly Float32Array[]): void {
    if (channels.length !== this.estimators.length) {
      this.estimators = channels.map(() => new TruePeakEstimator());
    }
    let max = this.peak;
    for (let c = 0; c < channels.length; c++) {
      const data = channels[c]!;
      const estimator = this.estimators[c]!;
      for (let i = 0; i < data.length; i++) {
        const p = estimator.push(data[i]!);
        if (p > max) max = p;
      }
    }
    this.peak = max;
  }

  truePeakDb(): number {
    return this.peak > 0 ? amplitudeToDb(this.peak) : SILENCE_DB;
  }

  reset(): void {
    this.peak = 0;
  }
}
