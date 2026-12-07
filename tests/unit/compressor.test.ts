import { describe, expect, it } from 'vitest';
import { Compressor, gainReductionDb } from '../../src/dsp/processing/compressor';

const FS = 48000;

function stereoSine(lufs: number, seconds: number, freq = 997): Float32Array[] {
  // Stereo sine of equal amplitude: level in LUFS ≈ 20·log10(A) (EBU Tech 3341).
  const a = 10 ** (lufs / 20);
  const x = Float32Array.from({ length: Math.round(FS * seconds) }, (_, i) => a * Math.sin((2 * Math.PI * freq * i) / FS));
  return [x, x.slice()];
}

function run(c: Compressor, ch: Float32Array[], block = 128): Float32Array[] {
  const out = ch.map((x) => new Float32Array(x.length));
  for (let s = 0; s + block <= ch[0]!.length; s += block) {
    c.process(ch.map((x) => x.subarray(s, s + block)), out.map((x) => x.subarray(s, s + block)));
  }
  return out;
}

const rmsDb = (x: Float32Array, from: number, to: number): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return 10 * Math.log10(s / (to - from));
};

describe('gainReductionDb (static curve)', () => {
  const p = { thresholdLufs: -20, ratio: 4, kneeDb: 0 };
  it('is 0 below the threshold and follows the slope above it', () => {
    expect(gainReductionDb(-30, p)).toBe(0);
    expect(gainReductionDb(-20, p)).toBeCloseTo(0, 9);
    expect(gainReductionDb(-10, p)).toBeCloseTo(-7.5, 9); // 10 over the threshold, 4:1 → −10·(1−1/4)
  });
  it('soft knee is continuous and starts below the threshold', () => {
    const k = { thresholdLufs: -20, ratio: 4, kneeDb: 10 };
    expect(gainReductionDb(-26, k)).toBe(0);
    expect(gainReductionDb(-24, k)).toBeLessThan(0);
    const left = gainReductionDb(-15 - 1e-9, k);
    const right = gainReductionDb(-15 + 1e-9, k);
    expect(Math.abs(left - right)).toBeLessThan(1e-6);
    expect(gainReductionDb(-20, k)).toBeGreaterThan(gainReductionDb(-10, k));
  });
  it('ratio ≤ 1 does nothing', () => {
    expect(gainReductionDb(0, { thresholdLufs: -20, ratio: 1, kneeDb: 6 })).toBe(0);
  });
});

describe('Compressor', () => {
  it('leaves a signal below the threshold untouched', () => {
    const c = new Compressor(FS, { thresholdLufs: -20, ratio: 4, kneeDb: 0 });
    const [x] = stereoSine(-30, 2);
    const [y] = run(c, [x!, x!.slice()]);
    expect(Math.abs(rmsDb(y!, 48000, 96000) - rmsDb(x!, 48000, 96000))).toBeLessThan(0.05);
    expect(c.takeReductionDb()).toBeLessThan(0.05);
  });

  it('steady tone above the threshold is reduced by the theoretical amount (±0.3 dB)', () => {
    const c = new Compressor(FS, { thresholdLufs: -20, ratio: 4, kneeDb: 0, attackS: 0.01, releaseS: 0.2 });
    const ch = stereoSine(-8, 3); // 12 over the threshold → −9 dB
    const out = run(c, ch);
    const reduction = rmsDb(ch[0]!, 100000, 140000) - rmsDb(out[0]!, 100000, 140000);
    expect(Math.abs(reduction - 9)).toBeLessThan(0.3);
  });

  it('attack: ~63% of the reduction within one attack time constant', () => {
    const attack = 0.1;
    const c = new Compressor(FS, { thresholdLufs: -20, ratio: 4, kneeDb: 0, attackS: attack, releaseS: 0.5 });
    const quiet = stereoSine(-40, 1)[0]!;
    const loud = stereoSine(-8, 1)[0]!;
    const x = new Float32Array(quiet.length + loud.length);
    x.set(quiet); x.set(loud, quiet.length);
    const out = run(c, [x, x.slice()])[0]!;
    // Reduction (dB) in a window around t = attack after the step (the detector adds ~30 ms).
    const t0 = quiet.length;
    const at = (t: number) => rmsDb(x, t0 + t - 480, t0 + t + 480) - rmsDb(out, t0 + t - 480, t0 + t + 480);
    const final = at(40000);
    const mid = at(Math.round(attack * FS) + 1440);
    expect(final).toBeGreaterThan(8);
    expect(mid / final).toBeGreaterThan(0.5);
    expect(mid / final).toBeLessThan(0.85);
  });

  it('release: gain returns to unity after the loud part', () => {
    const c = new Compressor(FS, { thresholdLufs: -20, ratio: 4, kneeDb: 0, attackS: 0.01, releaseS: 0.2 });
    const loud = stereoSine(-8, 1)[0]!;
    const quiet = stereoSine(-40, 2)[0]!;
    const x = new Float32Array(loud.length + quiet.length);
    x.set(loud); x.set(quiet, loud.length);
    const out = run(c, [x, x.slice()])[0]!;
    const start = loud.length + 1.5 * FS; // 1.5 s ≈ 7.5·τ
    expect(Math.abs(rmsDb(out, start, start + 9600) - rmsDb(x, start, start + 9600))).toBeLessThan(0.1);
  });

  it('applies the same gain to both channels (stereo image preserved)', () => {
    const c = new Compressor(FS, { thresholdLufs: -20, ratio: 4, kneeDb: 0 });
    const [l] = stereoSine(-6, 2);
    const r = l!.map((v) => v * 0.25);
    const out = run(c, [l!, r]);
    for (let i = 60000; i < 60100; i++) {
      if (Math.abs(l![i]!) > 0.1) expect(out[1]![i]! / out[0]![i]!).toBeCloseTo(0.25, 5);
    }
  });

  it('disabled compressor releases back to transparent', () => {
    const c = new Compressor(FS, { thresholdLufs: -20, ratio: 4, kneeDb: 0, releaseS: 0.1 });
    run(c, stereoSine(-8, 1));
    c.setParams({ enabled: false });
    const ch = stereoSine(-8, 2);
    const out = run(c, ch);
    expect(Math.abs(rmsDb(out[0]!, 70000, 90000) - rmsDb(ch[0]!, 70000, 90000))).toBeLessThan(0.05);
  });

  it('silence yields silence and no NaN', () => {
    const c = new Compressor(FS);
    const out = run(c, [new Float32Array(4800), new Float32Array(4800)]);
    for (const v of out[0]!) expect(Number.isFinite(v)).toBe(true);
    expect(c.takeReductionDb()).toBe(0);
  });
});
