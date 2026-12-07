import { describe, expect, it } from 'vitest';
import { LraMeter } from '../../src/dsp/analysis/lra-meter';
import { lufsToPower } from '../../src/dsp/analysis/loudness-gate';
import { LoudnessHistogram } from '../../src/dsp/analysis/loudness-histogram';

describe('LoudnessHistogram', () => {
  it('empty and silent input give null', () => {
    const h = new LoudnessHistogram();
    expect(h.gatedLufs()).toBeNull();
    expect(h.lraLu()).toBeNull();
    h.add(0);
    h.add(lufsToPower(-80)); // below the absolute gate
    expect(h.count).toBe(0);
    expect(h.gatedLufs()).toBeNull();
  });

  it('a steady signal reads its own loudness (within a bin)', () => {
    const h = new LoudnessHistogram();
    for (let i = 0; i < 500; i++) h.add(lufsToPower(-23));
    expect(h.gatedLufs()!).toBeCloseTo(-23, 6);
    expect(h.lraLu()!).toBeCloseTo(0, 6);
  });

  it('relative gate drops material more than 10 LU below the gated mean', () => {
    const h = new LoudnessHistogram();
    for (let i = 0; i < 300; i++) h.add(lufsToPower(-20));
    for (let i = 0; i < 300; i++) h.add(lufsToPower(-45));
    expect(h.gatedLufs()!).toBeCloseTo(-20, 1);
  });

  it('keeps blocks within 10 LU (power average)', () => {
    const h = new LoudnessHistogram();
    for (let i = 0; i < 100; i++) h.add(lufsToPower(-20));
    for (let i = 0; i < 100; i++) h.add(lufsToPower(-26));
    const expected = 10 * Math.log10((lufsToPower(-20) + lufsToPower(-26)) / 2) - 0.691;
    expect(h.gatedLufs()!).toBeCloseTo(expected, 1);
  });

  it('LRA of two levels 10 LU apart is about 10 and matches LraMeter', () => {
    const h = new LoudnessHistogram();
    const lra = new LraMeter(100000, 50);
    for (let rep = 0; rep < 6; rep++) {
      for (let i = 0; i < 100; i++) { h.add(lufsToPower(-33)); lra.push(lufsToPower(-33)); }
      for (let i = 0; i < 100; i++) { h.add(lufsToPower(-23)); lra.push(lufsToPower(-23)); }
    }
    expect(h.lraLu()!).toBeCloseTo(10, 0);
    expect(Math.abs(h.lraLu()! - lra.lra()!)).toBeLessThan(0.2);
  });

  it('LRA needs enough data and reset clears everything', () => {
    const h = new LoudnessHistogram();
    for (let i = 0; i < 49; i++) h.add(lufsToPower(-23));
    expect(h.lraLu()).toBeNull();
    h.add(lufsToPower(-23));
    expect(h.lraLu()).not.toBeNull();
    h.reset();
    expect(h.count).toBe(0);
    expect(h.gatedLufs()).toBeNull();
  });
});
