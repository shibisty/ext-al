import { describe, expect, it } from 'vitest';
import { TruePeakAccumulator, TruePeakEstimator } from '../../src/dsp/analysis/true-peak-analyzer';
import { amplitudeToDb } from '../../src/dsp/analysis/db';

/** Reference: brute-force interpolation with a long sinc (±200 taps) at an arbitrary point. */
function referenceTruePeak(x: Float32Array, factor = 16): number {
  let max = 0;
  for (let n = 250; n < x.length - 250; n++) {
    for (let p = 0; p < factor; p++) {
      const frac = p / factor;
      let acc = 0;
      for (let k = -200; k <= 200; k++) {
        const t = k - frac;
        const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
        const w = 0.5 + 0.5 * Math.cos((Math.PI * t) / 201);
        acc += x[n + k]! * sinc * w;
      }
      max = Math.max(max, Math.abs(acc));
    }
  }
  return max;
}

function tone(freqOverFs: number, phase: number, amplitude: number, n: number): Float32Array {
  return Float32Array.from({ length: n }, (_, i) => amplitude * Math.sin(2 * Math.PI * freqOverFs * i + phase));
}

/** Estimate over the steady-state part (as in the reference: without filter ramp-up at the edges). */
function estimate(x: Float32Array, skip = 250): number {
  const e = new TruePeakEstimator();
  let max = 0;
  let i = 0;
  for (const s of x) {
    const p = e.push(s);
    if (i++ >= skip && i < x.length - 250) max = Math.max(max, p);
  }
  return max;
}

describe('TruePeakEstimator', () => {
  it('fs/4 sine at 45° has sample peak -3 dB but true peak ~0 dBTP', () => {
    const x = tone(0.25, Math.PI / 4, 1, 2000);
    const samplePeak = Math.max(...Array.from(x, Math.abs));
    expect(amplitudeToDb(samplePeak)).toBeCloseTo(-3.01, 1);
    const tp = amplitudeToDb(estimate(x));
    expect(tp).toBeGreaterThan(-0.4);
    expect(tp).toBeLessThan(0.1);
  });

  it('never reports less than the sample peak', () => {
    const x = tone(0.1, 0.3, 0.5, 3000);
    const samplePeak = Math.max(...Array.from(x.subarray(10, 2990), Math.abs));
    expect(estimate(x)).toBeGreaterThanOrEqual(samplePeak - 1e-9);
  });

  it('is close to a high-precision reference: never over by >0.05 dB, under by ≤0.25 dB (4× grid limit)', () => {
    for (const f of [0.05, 0.17, 0.25, 0.33, 0.4, 0.45]) {
      for (const ph of [0.1, 0.9, 2.3]) {
        const x = tone(f, ph, 0.8, 1200);
        const ref = amplitudeToDb(referenceTruePeak(x));
        const est = amplitudeToDb(estimate(x));
        expect(est - ref).toBeLessThan(0.05);
        expect(ref - est).toBeLessThan(0.25);
      }
    }
  });

  it('silence gives silence', () => {
    const acc = new TruePeakAccumulator();
    acc.push([new Float32Array(1000), new Float32Array(1000)]);
    expect(acc.truePeakDb()).toBe(-100);
  });

  it('accumulator tracks the maximum across channels and resets', () => {
    const acc = new TruePeakAccumulator();
    acc.push([tone(0.05, 0, 0.25, 500), tone(0.05, 0, 0.5, 500)]);
    expect(acc.truePeakDb()).toBeGreaterThan(-6.5);
    expect(acc.truePeakDb()).toBeLessThan(-5.5);
    acc.reset();
    expect(acc.truePeakDb()).toBe(-100);
  });
});
