import { describe, expect, it } from 'vitest';
import { LraMeter } from '../../src/dsp/analysis/lra-meter';
import { LoudnessMeter } from '../../src/dsp/analysis/loudness-meter';
import {
  gateThresholdPower,
  gatedMeanPower,
  lufsToPower,
  powerToLufs,
} from '../../src/dsp/analysis/loudness-gate';
import type { LoudnessReading } from '../../src/shared/types';

/** Подаёт `seconds` секунд блоков постоянной громкости, возвращает последнее значение. */
function feed(meter: LoudnessMeter, lufs: number | null, seconds: number): LoudnessReading {
  const power = lufs === null ? 0 : lufsToPower(lufs);
  let last!: LoudnessReading;
  for (let i = 0; i < seconds * 10; i++) last = meter.push(power);
  return last;
}

describe('LUFS conversions', () => {
  it('are inverse of each other', () => {
    for (const l of [-70, -40, -23, -14, 0]) expect(powerToLufs(lufsToPower(l))).toBeCloseTo(l, 9);
  });
  it('silence maps to -100', () => {
    expect(powerToLufs(0)).toBe(-100);
  });
});

describe('gating', () => {
  it('returns null threshold for pure silence', () => {
    expect(gateThresholdPower([0, 0, lufsToPower(-80)], -10)).toBeNull();
    expect(gatedMeanPower([0, 0], -10)).toBe(0);
  });
  it('drops blocks more than 10 LU below the gated mean', () => {
    const loud = lufsToPower(-20);
    const quiet = lufsToPower(-45);
    expect(powerToLufs(gatedMeanPower([loud, loud, quiet, quiet], -10))).toBeCloseTo(-20, 6);
  });
  it('keeps blocks within the relative gate', () => {
    const a = lufsToPower(-20);
    const b = lufsToPower(-25);
    expect(gatedMeanPower([a, b], -10)).toBeCloseTo((a + b) / 2, 12);
  });
});

describe('LoudnessMeter', () => {
  it('steady signal gives equal momentary, short-term and program loudness', () => {
    const r = feed(new LoudnessMeter(), -23, 30);
    expect(r.momentaryLufs).toBeCloseTo(-23, 6);
    expect(r.shortTermLufs).toBeCloseTo(-23, 6);
    expect(r.programLufs).toBeCloseTo(-23, 6);
  });

  it('momentary reacts in 0.4 s, short-term in 3 s', () => {
    const m = new LoudnessMeter();
    feed(m, -40, 10);
    const after1 = feed(m, -20, 0.4);
    expect(after1.momentaryLufs).toBeCloseTo(-20, 6);
    // Short-term усредняет мощность: 4 громких блока из 30 поднимают его
    // примерно до −28.5, но он заметно ниже momentary.
    expect(after1.shortTermLufs).toBeLessThan(-25);
    expect(after1.shortTermLufs).toBeGreaterThan(-40);
    const after3 = feed(m, -20, 2.6);
    expect(after3.shortTermLufs).toBeCloseTo(-20, 6);
  });

  it('silence is reported as -100 and does not drag program loudness down (gating)', () => {
    const m = new LoudnessMeter();
    feed(m, -23, 15);
    const r = feed(m, null, 4);
    expect(r.momentaryLufs).toBe(-100);
    // Блоки на границе «громко → тишина» частично заполнены и проходят гейт
    // (так задано в BS.1770), поэтому допускаем небольшое отклонение.
    expect(Math.abs(r.programLufs + 23)).toBeLessThan(0.2);
  });

  it('quiet passages 10+ LU below do not lower program loudness', () => {
    const m = new LoudnessMeter();
    feed(m, -23, 10);
    const r = feed(m, -40, 8);
    expect(Math.abs(r.programLufs + 23)).toBeLessThan(0.2);
  });

  it('program loudness forgets old material after the window passes', () => {
    const m = new LoudnessMeter({ programWindowS: 10 });
    feed(m, -14, 15);
    const r = feed(m, -30, 15);
    expect(r.programLufs).toBeCloseTo(-30, 1);
  });

  it('reset clears all state', () => {
    const m = new LoudnessMeter();
    feed(m, -20, 20);
    m.reset();
    const r = m.push(0);
    expect(r.programLufs).toBe(-100);
    expect(r.lraLu).toBeNull();
  });

  it('LRA is null at first and ~0 for a steady signal', () => {
    const m = new LoudnessMeter();
    expect(feed(m, -23, 5).lraLu).toBeNull();
    const r = feed(m, -23, 30);
    expect(r.lraLu).not.toBeNull();
    expect(r.lraLu!).toBeCloseTo(0, 3);
  });

  it('LRA of alternating -33 / -23 LUFS segments is about 10 LU', () => {
    const m = new LoudnessMeter();
    let r!: LoudnessReading;
    for (let i = 0; i < 6; i++) {
      feed(m, -33, 10);
      r = feed(m, -23, 10);
    }
    expect(r.lraLu).not.toBeNull();
    expect(Math.abs(r.lraLu! - 10)).toBeLessThan(0.6);
  });
});

describe('LraMeter', () => {
  it('needs enough values', () => {
    const lra = new LraMeter(3000, 50);
    for (let i = 0; i < 49; i++) lra.push(lufsToPower(-23));
    expect(lra.lra()).toBeNull();
    lra.push(lufsToPower(-23));
    expect(lra.lra()).toBeCloseTo(0, 6);
  });

  it('ignores material 20 LU below the gated mean', () => {
    const lra = new LraMeter(3000, 50);
    for (let i = 0; i < 300; i++) lra.push(lufsToPower(-20));
    for (let i = 0; i < 100; i++) lra.push(lufsToPower(-50));
    expect(lra.lra()).toBeCloseTo(0, 6);
  });
});
