import { describe, expect, it } from 'vitest';
import { Biquad, KWeightingAccumulator, channelWeight, kWeightingCoefficients } from '../../src/dsp/analysis/k-weighting';
import { powerToLufs } from '../../src/dsp/analysis/loudness-gate';

const FS = 48000;

function sine(freq: number, amplitude: number, seconds = 2, fs = FS): Float32Array {
  const n = Math.round(fs * seconds);
  return Float32Array.from({ length: n }, (_, i) => amplitude * Math.sin((2 * Math.PI * freq * i) / fs));
}

/** Loudness of the signal over the whole time, in 128-frame blocks; the first 0.5 s are discarded (filter warm-up). */
function lufsOf(channels: Float32Array[], fs = FS): number {
  const acc = new KWeightingAccumulator(fs);
  const warm = Math.round(fs * 0.5);
  const total = channels[0]!.length;
  let sum = 0;
  let blocks = 0;
  for (let start = 0; start + 128 <= total; start += 128) {
    acc.push(channels.map((c) => c.subarray(start, start + 128)));
    const p = acc.takePower();
    if (start >= warm) {
      sum += p;
      blocks++;
    }
  }
  return powerToLufs(sum / blocks);
}

describe('K-weighting coefficients', () => {
  it('match the standard BS.1770 values at 48 kHz', () => {
    const { shelf, highpass } = kWeightingCoefficients(48000);
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 9);
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 9);
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 9);
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 9);
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 9);
    expect([highpass.b0, highpass.b1, highpass.b2]).toEqual([1, -2, 1]);
    expect(highpass.a1).toBeCloseTo(-1.99004745483398, 7);
    expect(highpass.a2).toBeCloseTo(0.99007225036621, 7);
  });

  it('high-pass has zero DC gain, shelf has unity DC gain', () => {
    const { shelf, highpass } = kWeightingCoefficients(44100);
    const dc = (c: typeof shelf) => (c.b0 + c.b1 + c.b2) / (1 + c.a1 + c.a2);
    expect(dc(shelf)).toBeCloseTo(1, 9);
    expect(dc(highpass)).toBeCloseTo(0, 9);
  });

  it('Biquad passes a constant through unity-DC filter', () => {
    const b = new Biquad(kWeightingCoefficients(FS).shelf);
    let y = 0;
    for (let i = 0; i < 5000; i++) y = b.process(1);
    expect(y).toBeCloseTo(1, 6);
  });
});

describe('K-weighted loudness of reference signals (EBU Tech 3341)', () => {
  it('stereo 997 Hz sine at -23 dBFS reads -23.0 LUFS', () => {
    const a = 10 ** (-23 / 20);
    expect(lufsOf([sine(997, a), sine(997, a)])).toBeCloseTo(-23.0, 2);
  });

  it('full-scale stereo 997 Hz sine reads 0 LUFS', () => {
    expect(lufsOf([sine(997, 1), sine(997, 1)])).toBeCloseTo(0, 1);
  });

  it('mono (one channel only) is 3 dB quieter than stereo', () => {
    const a = 10 ** (-23 / 20);
    expect(lufsOf([sine(997, a), new Float32Array(FS * 2)])).toBeCloseTo(-26.0, 1);
  });

  it('works at other sample rates (44.1 kHz)', () => {
    const a = 10 ** (-23 / 20);
    const l = sine(997, a, 2, 44100);
    expect(lufsOf([l, l], 44100)).toBeCloseTo(-23.0, 1);
  });

  it('weights low frequencies down (50 Hz quieter than 1 kHz at equal level)', () => {
    const a = 0.1;
    const low = lufsOf([sine(50, a), sine(50, a)]);
    const mid = lufsOf([sine(1000, a), sine(1000, a)]);
    expect(low).toBeLessThan(mid - 2);
  });

  it('boosts high frequencies (~+4 dB at 10 kHz vs 1 kHz)', () => {
    const a = 0.1;
    const high = lufsOf([sine(10000, a), sine(10000, a)]);
    const mid = lufsOf([sine(1000, a), sine(1000, a)]);
    expect(high - mid).toBeGreaterThan(3);
    expect(high - mid).toBeLessThan(5);
  });
});

describe('channelWeight', () => {
  it('is 1 for stereo and handles 5.1', () => {
    expect(channelWeight(0, 2)).toBe(1);
    expect(channelWeight(1, 2)).toBe(1);
    expect([0, 1, 2, 3, 4, 5].map((i) => channelWeight(i, 6))).toEqual([1, 1, 1, 0, 1.41, 1.41]);
  });
});
