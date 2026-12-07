import { describe, expect, it } from 'vitest';
import { KWeightingAccumulator } from '../../src/dsp/analysis/k-weighting';
import { LoudnessMeter } from '../../src/dsp/analysis/loudness-meter';
import { TruePeakAccumulator } from '../../src/dsp/analysis/true-peak-analyzer';
import { Compressor } from '../../src/dsp/processing/compressor';
import { Limiter } from '../../src/dsp/processing/limiter';
import { compressorParamsFor, getModeConfig, limiterParamsFor } from '../../src/dsp/modes';
import type { ModeId } from '../../src/shared/types';

const FS = 48000;
const TARGET = -20;
const BLOCK = 128;

describe('mode tuning invariants', () => {
  const normal = getModeConfig('normal');
  const night = getModeConfig('night');
  const max = getModeConfig('maximum');

  it('ratio and limiter ceiling follow the spec table (1.5/3/5, −1/−6/−3 dBTP)', () => {
    expect([normal, night, max].map((m) => m.compressor.ratio)).toEqual([1.5, 3, 5]);
    expect([normal, night, max].map((m) => m.limiter.ceilingDb)).toEqual([-1, -6, -3]);
  });

  it('compressor threshold is at or above the target (below it the output level cannot converge)', () => {
    for (const m of [normal, night, max]) expect(m.compressor.thresholdOffsetLu).toBeGreaterThanOrEqual(0);
  });

  it('guard releases much faster than the program gain recovers', () => {
    for (const m of [normal, night, max]) {
      expect(m.leveler.guardReleaseS).toBeGreaterThan(m.leveler.guardTauS * 3);
      expect(m.leveler.guardReleaseS).toBeLessThan(m.leveler.tauUpS / 3);
    }
  });

  it('stronger modes react faster', () => {
    expect(night.compressor.attackS).toBeLessThan(normal.compressor.attackS);
    expect(max.compressor.attackS).toBeLessThan(night.compressor.attackS);
  });

  it('threshold is tied to the target; `enabled` switches the stages', () => {
    const c = compressorParamsFor(night, -23, true);
    expect(c.thresholdLufs).toBe(-23 + night.compressor.thresholdOffsetLu);
    expect(c.enabled).toBe(true);
    expect(compressorParamsFor(night, -23, false).enabled).toBe(false);
    expect(limiterParamsFor(night, false).enabled).toBe(false);
    expect(limiterParamsFor(night, true).ceilingDb).toBe(-6);
  });

  it('trim loop time constant is about the program window', () => {
    for (const m of [normal, night, max]) {
      expect(m.leveler.trimTauS / m.programWindowS).toBeGreaterThan(0.8);
      expect(m.leveler.trimTauS / m.programWindowS).toBeLessThan(1.2);
    }
  });
});

// ---------- end-to-end check of the chain on a speech-like signal ----------

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}

/** Low-pass filtered noise × 4 Hz syllable envelope × segment level (LU); `peakBoost` — rare bursts. */
function speechLike(levels: number[], segmentS: number, seed: number, peakBoost = 1): Float32Array {
  const r = rng(seed);
  const seg = Math.round(FS * segmentS);
  const x = new Float32Array(seg * levels.length);
  let lp = 0;
  levels.forEach((lvl, si) => {
    const a = 10 ** (lvl / 20) * 0.1;
    for (let k = 0; k < seg; k++) {
      lp += 0.35 * (r() - lp);
      const env = Math.max(0, Math.sin((2 * Math.PI * 4 * k) / FS)) ** 1.2 * 0.8 + 0.2;
      const spike = peakBoost > 1 && k % 24000 === 0 ? peakBoost : 1;
      x[si * seg + k] = a * env * lp * 3 * spike;
    }
  });
  return x;
}

function measure(l: Float32Array, r: Float32Array) {
  const k = new KWeightingAccumulator(FS);
  const m = new LoudnessMeter({ programWindowS: 20 });
  let last = m.push(0);
  const B = 4800;
  for (let s = 0; s + B <= l.length; s += B) {
    k.push([l.subarray(s, s + B), r.subarray(s, s + B)]);
    last = m.push(k.takePower());
  }
  for (let j = 0; j < 10; j++) last = m.push(0); // catch up with the LRA cache
  return last;
}

function runChain(x: Float32Array, gainDb: number, mode: ModeId) {
  const cfg = getModeConfig(mode);
  const g = 10 ** (gainDb / 20);
  const l = x.map((v) => v * g);
  const r = l.slice();
  const comp = new Compressor(FS, compressorParamsFor(cfg, TARGET, true));
  const lim = new Limiter(FS, limiterParamsFor(cfg, true));
  const cl = new Float32Array(l.length), cr = new Float32Array(l.length);
  const ol = new Float32Array(l.length), or = new Float32Array(l.length);
  let limMax = 0;
  for (let s = 0; s + BLOCK <= l.length; s += BLOCK) {
    const sl = (a: Float32Array) => a.subarray(s, s + BLOCK);
    comp.process([sl(l), sl(r)], [sl(cl), sl(cr)]);
    lim.process([sl(cl), sl(cr)], [sl(ol), sl(or)]);
    limMax = Math.max(limMax, lim.takeReductionDb());
  }
  const tp = new TruePeakAccumulator();
  tp.push([ol, or]);
  return { ol, or, tpDb: tp.truePeakDb(), limMax };
}

describe('compressor + limiter chain on a speech-like program', () => {
  // Three 12 s segments: quiet / loud / medium. Input LRA ≈ 10 LU.
  const x = speechLike([-8, 1, -4], 12, 5);
  const input = measure(x, x);
  const base = TARGET - input.programLufs; // ideal “program-based leveling”

  const results = (['normal', 'night', 'maximum'] as ModeId[]).map((mode) => {
    // Fixed trim: compensation of compression losses (in the app a loop drives it)
    const trim = { normal: 1.5, night: 3, maximum: 4 }[mode];
    const out = runChain(x, base + trim, mode);
    const m = measure(out.ol, out.or);
    const inLeveled = measure(x.map((v) => v * 10 ** (base / 20)), x.map((v) => v * 10 ** (base / 20)));
    return { mode, ratio: m.lraLu! / inLeveled.lraLu!, program: m.programLufs, tp: out.tpDb };
  });
  const byMode = Object.fromEntries(results.map((r) => [r.mode, r]));

  it('input has a wide dynamic range to start with', () => {
    expect(input.lraLu).not.toBeNull();
    expect(input.lraLu!).toBeGreaterThan(6);
  });

  it('stronger modes keep less of the dynamics: normal > night > maximum', () => {
    expect(byMode.normal!.ratio).toBeGreaterThan(byMode.night!.ratio);
    expect(byMode.night!.ratio).toBeGreaterThan(byMode.maximum!.ratio);
  });

  it('dynamics are reduced but not flattened (every mode keeps >25% of LRA)', () => {
    for (const r of results) {
      expect(r.ratio).toBeLessThan(1);
      expect(r.ratio).toBeGreaterThan(0.25);
    }
    expect(byMode.normal!.ratio).toBeGreaterThan(0.6);
  });

  it('program loudness stays within a few LU of the target even before trimming loops converge', () => {
    for (const r of results) expect(Math.abs(r.program - TARGET)).toBeLessThan(3.5);
  });

  it('limiter really engages on hot material and the true peak stays under the mode ceiling (+0.3 dB tolerance)', () => {
    const hot = speechLike([2, 6, 4], 8, 9, 6); // material with bursts
    for (const mode of ['normal', 'night', 'maximum'] as ModeId[]) {
      const ceiling = getModeConfig(mode).limiter.ceilingDb;
      // +24 dB: the peaks are certainly above the ceiling, the limiter must work.
      const out = runChain(hot, 24, mode);
      expect(out.limMax).toBeGreaterThan(1);
      expect(out.tpDb).toBeLessThan(ceiling + 0.3);
      // And the ceiling is reached, not squashed far below it.
      expect(out.tpDb).toBeGreaterThan(ceiling - 3);
    }
  });
});
