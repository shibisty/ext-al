/**
 * Lookahead true-peak лимитер (brickwall).
 *
 * Схема (линейная область, каналы связаны общим усилением):
 *   1. true-peak оценка входа -> требуемое усиление req = ceiling / peak (≤ 1);
 *   2. скользящий минимум req за окно W (смотрим «вперёд» относительно звука);
 *   3. скользящее среднее минимума за W -> гладкий спад усиления ДО прихода пика;
 *   4. возврат усиления ограничен постоянной времени release.
 * Звук задержан на latencySamples = LAG + W − 1, так что на пике усиление
 * гарантированно ≤ требуемого: выход не превышает ceiling (по оценке true peak).
 */
import { TRUE_PEAK_LAG, TruePeakEstimator } from '../analysis/true-peak-analyzer';

export interface LimiterParams {
  /** Потолок, dBTP. */
  ceilingDb: number;
  /** Время возврата усиления, с. */
  releaseS: number;
  /** false — лимитер прозрачен (усиление плавно возвращается к 1). */
  enabled: boolean;
}

export const DEFAULT_LIMITER_PARAMS: LimiterParams = { ceilingDb: -1, releaseS: 0.1, enabled: true };

const RECALC_EVERY = 8192;

export class Limiter {
  /** Окно упреждения, отсчётов. */
  readonly lookaheadSamples: number;
  /** Задержка звука, отсчётов. */
  readonly latencySamples: number;

  private params: LimiterParams;
  private ceilingLin: number;
  private releaseCoef: number;

  private estimators: TruePeakEstimator[] = [];
  private delays: Float32Array[] = [];
  private delayPos = 0;

  private readonly reqRing: Float64Array;
  private reqPos = 0;
  private readonly gmRing: Float64Array;
  private gmPos = 0;
  private gmSum: number;
  private sinceRecalc = 0;

  private gain = 1;
  private minGain = 1;

  constructor(
    private readonly sampleRate: number,
    params: Partial<LimiterParams> = {},
    lookaheadS = 0.002,
  ) {
    this.lookaheadSamples = Math.max(2, Math.round(sampleRate * lookaheadS));
    this.latencySamples = TRUE_PEAK_LAG + this.lookaheadSamples - 1;
    this.reqRing = new Float64Array(this.lookaheadSamples).fill(1);
    this.gmRing = new Float64Array(this.lookaheadSamples).fill(1);
    this.gmSum = this.lookaheadSamples;
    this.params = { ...DEFAULT_LIMITER_PARAMS, ...params };
    this.ceilingLin = 10 ** (this.params.ceilingDb / 20);
    this.releaseCoef = 1 - Math.exp(-1 / (Math.max(1e-4, this.params.releaseS) * sampleRate));
  }

  setParams(params: Partial<LimiterParams>): void {
    this.params = { ...this.params, ...params };
    this.ceilingLin = 10 ** (this.params.ceilingDb / 20);
    this.releaseCoef = 1 - Math.exp(-1 / (Math.max(1e-4, this.params.releaseS) * this.sampleRate));
  }

  /** Максимальное снижение усиления с прошлого вызова, дБ (≥ 0). Сбрасывает счётчик. */
  takeReductionDb(): number {
    const db = this.minGain >= 1 ? 0 : -20 * Math.log10(this.minGain);
    this.minGain = 1;
    return db;
  }

  process(inputs: readonly Float32Array[], outputs: readonly Float32Array[]): void {
    const channels = Math.min(inputs.length, outputs.length);
    if (channels === 0) return;
    if (channels !== this.estimators.length) this.configure(channels);

    const frames = inputs[0]!.length;
    const W = this.lookaheadSamples;
    const D = this.latencySamples;

    for (let i = 0; i < frames; i++) {
      // 1. Требуемое усиление по true peak (связанные каналы).
      let peak = 0;
      for (let c = 0; c < channels; c++) {
        const p = this.estimators[c]!.push(inputs[c]![i]!);
        if (p > peak) peak = p;
      }
      const req = this.params.enabled && peak > this.ceilingLin ? this.ceilingLin / peak : 1;

      // 2. Скользящий минимум за W.
      this.reqRing[this.reqPos] = req;
      this.reqPos = (this.reqPos + 1) % W;
      let gm = 1;
      for (let k = 0; k < W; k++) {
        const v = this.reqRing[k]!;
        if (v < gm) gm = v;
      }

      // 3. Скользящее среднее минимума за W.
      this.gmSum += gm - this.gmRing[this.gmPos]!;
      this.gmRing[this.gmPos] = gm;
      this.gmPos = (this.gmPos + 1) % W;
      if (++this.sinceRecalc >= RECALC_EVERY) {
        this.sinceRecalc = 0;
        let sum = 0;
        for (let k = 0; k < W; k++) sum += this.gmRing[k]!;
        this.gmSum = sum;
      }
      const smoothed = Math.min(1, Math.max(0, this.gmSum / W));

      // 4. Мгновенно вниз (уже сглажено), медленно вверх.
      this.gain = smoothed < this.gain ? smoothed : this.gain + this.releaseCoef * (smoothed - this.gain);
      if (this.gain < this.minGain) this.minGain = this.gain;

      // 5. Задержанный звук × усиление.
      for (let c = 0; c < channels; c++) {
        const delay = this.delays[c]!;
        const delayed = delay[this.delayPos]!;
        delay[this.delayPos] = inputs[c]![i]!;
        outputs[c]![i] = delayed * this.gain;
      }
      this.delayPos = (this.delayPos + 1) % D;
    }
  }

  reset(): void {
    this.configure(this.estimators.length);
    this.gain = 1;
    this.minGain = 1;
    this.reqRing.fill(1);
    this.gmRing.fill(1);
    this.gmSum = this.lookaheadSamples;
  }

  private configure(channels: number): void {
    this.estimators = Array.from({ length: channels }, () => new TruePeakEstimator());
    this.delays = Array.from({ length: channels }, () => new Float32Array(this.latencySamples));
    this.delayPos = 0;
  }
}
