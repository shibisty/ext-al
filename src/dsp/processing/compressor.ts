/**
 * Dynamic range compressor (feed-forward, soft knee, linked channels).
 *
 * The detector works on K-weighted power (LUFS scale), so the threshold
 * is set in LUFS and tied to the target loudness: “compress what is noticeably
 * louder than the target”. Gain is computed in dB and smoothed with attack/release.
 * There is no make-up gain here: the overall level is kept by the Program Leveler
 * (its output-based trim compensates for what compression takes away).
 */
import { SILENCE_DB } from '../audio-config';
import { Biquad, channelWeight, kWeightingCoefficients } from '../analysis/k-weighting';
import { LUFS_OFFSET } from '../analysis/loudness-gate';

export interface CompressorParams {
  /** Threshold, LUFS (the detector's K-weighted power scale). */
  thresholdLufs: number;
  ratio: number;
  /** Soft knee width, dB. */
  kneeDb: number;
  attackS: number;
  releaseS: number;
  /** false — the compressor is transparent (gain reduction smoothly returns to 0). */
  enabled: boolean;
}

export const DEFAULT_COMPRESSOR_PARAMS: CompressorParams = {
  thresholdLufs: -20,
  ratio: 2,
  kneeDb: 6,
  attackS: 0.02,
  releaseS: 0.4,
  enabled: true,
};

/** Time constant of the detector's power smoothing, s. */
const DETECTOR_TAU_S = 0.03;

/** Static curve: gain reduction, dB (≤ 0), for level `levelDb`. */
export function gainReductionDb(
  levelDb: number,
  p: Pick<CompressorParams, 'thresholdLufs' | 'ratio' | 'kneeDb'>,
): number {
  if (p.ratio <= 1) return 0;
  const over = levelDb - p.thresholdLufs;
  const slope = 1 / p.ratio - 1; // negative
  const knee = p.kneeDb;
  if (knee > 0 && 2 * over < -knee) return 0;
  if (knee > 0 && Math.abs(2 * over) <= knee) {
    const x = over + knee / 2;
    return (slope * x * x) / (2 * knee);
  }
  return over > 0 ? slope * over : 0;
}

interface DetectorChannel {
  shelf: Biquad;
  highpass: Biquad;
  weight: number;
}

export class Compressor {
  private params: CompressorParams;
  private attackCoef = 0;
  private releaseCoef = 0;
  private readonly detectorCoef: number;
  private readonly coefficients;
  private channels: DetectorChannel[] = [];

  private power = 0;
  private grDb = 0; // current smoothed reduction, ≤ 0
  private maxReductionDb = 0;

  constructor(
    private readonly sampleRate: number,
    params: Partial<CompressorParams> = {},
  ) {
    this.coefficients = kWeightingCoefficients(sampleRate);
    this.detectorCoef = 1 - Math.exp(-1 / (DETECTOR_TAU_S * sampleRate));
    this.params = { ...DEFAULT_COMPRESSOR_PARAMS, ...params };
    this.updateCoefficients();
  }

  setParams(params: Partial<CompressorParams>): void {
    this.params = { ...this.params, ...params };
    this.updateCoefficients();
  }

  /** Maximum gain reduction since the last call, dB (≥ 0). Resets the counter. */
  takeReductionDb(): number {
    const db = this.maxReductionDb;
    this.maxReductionDb = 0;
    return db;
  }

  process(inputs: readonly Float32Array[], outputs: readonly Float32Array[]): void {
    const count = Math.min(inputs.length, outputs.length);
    if (count === 0) return;
    if (count !== this.channels.length) this.configure(count);

    const frames = inputs[0]!.length;
    const p = this.params;
    for (let i = 0; i < frames; i++) {
      // Detector: K-weighted power, weighted sum over channels.
      let instant = 0;
      for (let c = 0; c < count; c++) {
        const ch = this.channels[c]!;
        const y = ch.highpass.process(ch.shelf.process(inputs[c]![i]!));
        instant += ch.weight * y * y;
      }
      this.power += this.detectorCoef * (instant - this.power);
      const levelDb = this.power > 1e-12 ? LUFS_OFFSET + 10 * Math.log10(this.power) : SILENCE_DB - 20;

      const target = p.enabled ? gainReductionDb(levelDb, p) : 0;
      const coef = target < this.grDb ? this.attackCoef : this.releaseCoef;
      this.grDb += coef * (target - this.grDb);
      if (-this.grDb > this.maxReductionDb) this.maxReductionDb = -this.grDb;

      const gain = this.grDb > -1e-6 ? 1 : 10 ** (this.grDb / 20);
      for (let c = 0; c < count; c++) outputs[c]![i] = inputs[c]![i]! * gain;
    }
  }

  reset(): void {
    this.configure(this.channels.length);
    this.power = 0;
    this.grDb = 0;
    this.maxReductionDb = 0;
  }

  private updateCoefficients(): void {
    const fs = this.sampleRate;
    this.attackCoef = 1 - Math.exp(-1 / (Math.max(1e-4, this.params.attackS) * fs));
    this.releaseCoef = 1 - Math.exp(-1 / (Math.max(1e-3, this.params.releaseS) * fs));
  }

  private configure(count: number): void {
    this.channels = Array.from({ length: count }, (_, index) => ({
      shelf: new Biquad(this.coefficients.shelf),
      highpass: new Biquad(this.coefficients.highpass),
      weight: channelWeight(index, count),
    }));
  }
}
