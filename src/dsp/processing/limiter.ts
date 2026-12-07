/**
 * Lookahead true-peak limiter (brickwall).
 *
 * Scheme (linear domain, channels linked by a common gain):
 *   1. true-peak estimate of the input -> required gain req = ceiling / peak (≤ 1);
 *   2. sliding minimum of req over a window W (looking “ahead” of the audio);
 *   3. sliding mean of that minimum over W -> a smooth gain dip BEFORE the peak arrives;
 *   4. gain recovery is limited by the release time constant.
 * Audio is delayed by latencySamples = LAG + W − 1, so at the peak the gain
 * is guaranteed to be ≤ the required one: the output does not exceed the ceiling (by the true-peak estimate).
 */
import { TRUE_PEAK_LAG, TruePeakEstimator } from '../analysis/true-peak-analyzer';

export interface LimiterParams {
  /** Ceiling, dBTP. */
  ceilingDb: number;
  /** Gain recovery time, s. */
  releaseS: number;
  /** false — the limiter is transparent (gain smoothly returns to 1). */
  enabled: boolean;
}

export const DEFAULT_LIMITER_PARAMS: LimiterParams = { ceilingDb: -1, releaseS: 0.1, enabled: true };

const RECALC_EVERY = 8192;

export class Limiter {
  /** Lookahead window, samples. */
  readonly lookaheadSamples: number;
  /** Audio delay, samples. */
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

  /** Maximum gain reduction since the last call, dB (≥ 0). Resets the counter. */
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
      // 1. Required gain from the true peak (linked channels).
      let peak = 0;
      for (let c = 0; c < channels; c++) {
        const p = this.estimators[c]!.push(inputs[c]![i]!);
        if (p > peak) peak = p;
      }
      const req = this.params.enabled && peak > this.ceilingLin ? this.ceilingLin / peak : 1;

      // 2. Sliding minimum over W.
      this.reqRing[this.reqPos] = req;
      this.reqPos = (this.reqPos + 1) % W;
      let gm = 1;
      for (let k = 0; k < W; k++) {
        const v = this.reqRing[k]!;
        if (v < gm) gm = v;
      }

      // 3. Sliding mean of the minimum over W.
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

      // 4. Instantly down (already smoothed), slowly up.
      this.gain = smoothed < this.gain ? smoothed : this.gain + this.releaseCoef * (smoothed - this.gain);
      if (this.gain < this.minGain) this.minGain = this.gain;

      // 5. Delayed audio × gain.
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
