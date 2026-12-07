/**
 * Короткий soak в составе npm test: те же инварианты, что в bench/soak.ts, на нескольких
 * минутах синтетической «жизни плеера». Длинные прогоны (часы): node bench/run.cjs soak 7200 1
 */
import { describe, expect, it } from 'vitest';
import { runSoak } from '../../bench/soak';

const LONG = 180_000;

describe('soak (short)', () => {
  it('chaotic scenario: no invariant violations, frames exact, memory structures bounded', () => {
    const r = runSoak({ seconds: 300, seed: 3 });
    expect(r.violations).toEqual([]);
    expect(r.frames).toBe(3000);
    expect(r.maxHistoryLength).toBeLessThanOrEqual(18000);
    expect(r.maxArchivedVideos).toBeLessThanOrEqual(31);
    expect(r.maxGainStepDb).toBeLessThan(6);
  }, LONG);

  it('calm scenario: each mode levels videos to within 2 LU of the target', () => {
    for (const mode of ['normal', 'night', 'maximum'] as const) {
      const r = runSoak({ seconds: 420, seed: 7, mode, target: -20, calm: true });
      expect(r.violations).toEqual([]);
      const e = r.errorsByMode[mode];
      expect(e.n).toBeGreaterThanOrEqual(2);
      expect(e.max).toBeLessThan(2);
    }
  }, LONG);

  it('is deterministic for a given seed', () => {
    const a = runSoak({ seconds: 60, seed: 5, calm: true });
    const b = runSoak({ seconds: 60, seed: 5, calm: true });
    expect(a.frames).toBe(b.frames);
    expect(a.videos).toBe(b.videos);
    expect(a.maxGainStepDb).toBe(b.maxGainStepDb);
    expect(a.limiterEvents).toBe(b.limiterEvents);
  }, LONG);
});
