import { describe, expect, it } from 'vitest';
import { amplitudeToDb } from '../../src/dsp/analysis/db';
import { Limiter } from '../../src/dsp/processing/limiter';

const FS = 48000;

function run(limiter: Limiter, channels: Float32Array[], block = 128): Float32Array[] {
  const out = channels.map((c) => new Float32Array(c.length));
  for (let s = 0; s + block <= channels[0]!.length; s += block) {
    limiter.process(
      channels.map((c) => c.subarray(s, s + block)),
      out.map((c) => c.subarray(s, s + block)),
    );
  }
  return out;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}

/** Independent true peak: 8× interpolation with a long sinc. */
function truePeakReference(x: Float32Array, from: number, to: number): number {
  let max = 0;
  for (let n = from; n < to; n++) {
    for (let p = 0; p < 8; p++) {
      const frac = p / 8;
      let acc = 0;
      for (let k = -100; k <= 100; k++) {
        const t = k - frac;
        const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
        acc += x[n + k]! * sinc * (0.5 + 0.5 * Math.cos((Math.PI * t) / 101));
      }
      max = Math.max(max, Math.abs(acc));
    }
  }
  return max;
}

describe('Limiter', () => {
  it('is transparent below the ceiling (pure delay, bit-exact gain 1)', () => {
    const lim = new Limiter(FS, { ceilingDb: -1 });
    const rnd = lcg(1);
    const x = Float32Array.from({ length: 12800 }, () => 0.3 * rnd());
    const [y] = run(lim, [x]);
    const D = lim.latencySamples;
    let maxErr = 0;
    for (let i = D; i < x.length; i++) maxErr = Math.max(maxErr, Math.abs(y![i]! - x[i - D]!));
    expect(maxErr).toBeLessThan(1e-9);
    expect(lim.takeReductionDb()).toBe(0);
  });

  it('latency is lookahead + 5 samples (≈ 2.1 ms at 48 kHz)', () => {
    const lim = new Limiter(FS);
    expect(lim.lookaheadSamples).toBe(96);
    expect(lim.latencySamples).toBe(101);
  });

  it('never exceeds the sample ceiling on hot noise (+12 dB over full scale)', () => {
    const lim = new Limiter(FS, { ceilingDb: -1 });
    const rnd = lcg(7);
    const x = Float32Array.from({ length: 48000 }, () => 4 * rnd());
    const [y] = run(lim, [x]);
    const ceiling = 10 ** (-1 / 20);
    const peak = Math.max(...Array.from(y!, Math.abs));
    expect(peak).toBeLessThanOrEqual(ceiling * (1 + 1e-6));
    expect(lim.takeReductionDb()).toBeGreaterThan(6);
  });

  it('keeps the TRUE peak within 0.3 dB of the ceiling (independent reference)', () => {
    const lim = new Limiter(FS, { ceilingDb: -1 });
    // A tone near fs/4 with a phase that understates the sample peak: the hardest case for the limiter.
    const x = Float32Array.from({ length: 9600 }, (_, i) => 2 * Math.sin(2 * Math.PI * 0.25 * i + Math.PI / 4));
    const [y] = run(lim, [x]);
    const tp = amplitudeToDb(truePeakReference(y!, 2000, 7000));
    expect(tp).toBeLessThan(-1 + 0.3);
  });

  it('a single loud click is attenuated exactly to the ceiling, without clipping other samples', () => {
    const lim = new Limiter(FS, { ceilingDb: -6 });
    const x = new Float32Array(9600);
    x[5000] = 1; // a +0 dBFS click with a −6 ceiling
    const [y] = run(lim, [x]);
    const peak = Math.max(...Array.from(y!, Math.abs));
    expect(peak).toBeLessThanOrEqual(10 ** (-6 / 20) * (1 + 1e-6));
    expect(peak).toBeGreaterThan(10 ** (-6 / 20) * 0.5); // not “killed” to zero
  });

  it('gain recovers after a peak with the release time constant (~100 ms)', () => {
    const lim = new Limiter(FS, { ceilingDb: -6, releaseS: 0.1 });
    const x = Float32Array.from({ length: 48000 }, (_, i) => (i < 4800 ? 1 : 0.1) * Math.sin(2 * Math.PI * 440 * i / FS));
    const [y] = run(lim, [x]);
    // A 0.1-amplitude tone below the ceiling: after 5·τ the gain ≈ 1.
    const tail = Array.from(y!.subarray(30000, 40000), Math.abs);
    const peakTail = Math.max(...tail);
    expect(peakTail).toBeGreaterThan(0.1 * 0.995);
    expect(peakTail).toBeLessThanOrEqual(0.1 * 1.0001);
  });

  it('links channels: the quiet channel is attenuated by the same factor', () => {
    const lim = new Limiter(FS, { ceilingDb: -6 });
    const n = 9600;
    const loud = Float32Array.from({ length: n }, (_, i) => 1.5 * Math.sin(2 * Math.PI * 100 * i / FS));
    const quiet = Float32Array.from({ length: n }, (_, i) => 0.05 * Math.sin(2 * Math.PI * 100 * i / FS));
    const [yl, yq] = run(lim, [loud, quiet]);
    const D = lim.latencySamples;
    let checked = 0;
    for (let i = 3000; i < 8000; i++) {
      if (Math.abs(loud[i - D]!) > 0.5) {
        expect(Math.abs(yl![i]! / loud[i - D]! - yq![i]! / quiet[i - D]!)).toBeLessThan(1e-6);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('disabled limiter lets the signal through (after smooth release)', () => {
    const lim = new Limiter(FS, { ceilingDb: -6, releaseS: 0.02 });
    const x = Float32Array.from({ length: 48000 }, (_, i) => 1.2 * Math.sin(2 * Math.PI * 200 * i / FS));
    run(lim, [x.subarray(0, 4800)]);
    lim.setParams({ enabled: false });
    const [y] = run(lim, [x.subarray(4800)]);
    const tail = Math.max(...Array.from(y!.subarray(30000), Math.abs));
    expect(tail).toBeGreaterThan(1.19);
  });

  it('handles channel count changes and empty input without throwing', () => {
    const lim = new Limiter(FS);
    expect(() => lim.process([], [])).not.toThrow();
    run(lim, [new Float32Array(256).fill(0.2)]);
    run(lim, [new Float32Array(256).fill(0.2), new Float32Array(256).fill(0.2)]);
  });
});
