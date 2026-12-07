import { describe, expect, it } from 'vitest';
import { setLocale } from '../../src/shared/i18n';
import { HistoryBuffer, type ChartSample } from '../../src/dsp/analysis/history-buffer';
import {
  decimateColumn,
  eventsInRange,
  gainRange,
  loudnessRange,
  niceTicks,
  timeLabels,
  visibleRange,
} from '../../src/ui/chart-model';

const sample = (inL: number, gain = 0): ChartSample => ({
  inShortLufs: inL,
  outShortLufs: -20,
  gainDb: gain,
  targetLufs: -20,
  compressorGrDb: 0,
  limiterGrDb: 0,
  state: 'tracking',
});

function filled(values: number[]): HistoryBuffer {
  const h = new HistoryBuffer(1000);
  for (const v of values) h.push(sample(v));
  return h;
}

describe('visibleRange', () => {
  it('is the last N seconds ending now (10 ticks per second)', () => {
    const h = filled(Array(300).fill(-20));
    expect(visibleRange(h, 60)).toEqual({ startTick: -300, endTick: 300 });
    expect(visibleRange(h, 10)).toEqual({ startTick: 200, endTick: 300 });
  });
});

describe('decimateColumn', () => {
  it('averages samples inside each bucket', () => {
    const h = filled([-30, -30, -20, -20]);
    const d = decimateColumn(h, 'inShortLufs', { startTick: 0, endTick: 4 }, 2, true);
    expect(Array.from(d)).toEqual([-30, -20]);
    const d1 = decimateColumn(h, 'inShortLufs', { startTick: 0, endTick: 4 }, 1, true);
    expect(d1[0]).toBeCloseTo(-25, 6);
  });

  it('skips silence for loudness columns but not for gain', () => {
    const h = new HistoryBuffer(100);
    h.push(sample(-20, 0));
    h.push(sample(-100, 0));
    const loud = decimateColumn(h, 'inShortLufs', { startTick: 0, endTick: 2 }, 1, true);
    expect(loud[0]).toBeCloseTo(-20, 6);
    const gain = decimateColumn(h, 'gainDb', { startTick: 0, endTick: 2 }, 1, false);
    expect(gain[0]).toBe(0);
  });

  it('gives NaN for buckets with no data (silence, before the buffer, gaps)', () => {
    const h = filled([-100, -100, -20, -20]);
    const d = decimateColumn(h, 'inShortLufs', { startTick: -4, endTick: 4 }, 4, true);
    expect(Number.isNaN(d[0]!)).toBe(true); // before the buffer start
    expect(Number.isNaN(d[1]!)).toBe(true); // silence
    expect(d[3]).toBeCloseTo(-20, 6);
  });

  it('handles more buckets than ticks and empty ranges', () => {
    const h = filled([-25, -15]);
    const d = decimateColumn(h, 'inShortLufs', { startTick: 0, endTick: 2 }, 8, true);
    expect(d.filter((v) => !Number.isNaN(v))).toHaveLength(8);
    expect(decimateColumn(h, 'inShortLufs', { startTick: 5, endTick: 5 }, 4, true).every(Number.isNaN)).toBe(true);
  });
});

describe('loudnessRange', () => {
  it('pads, snaps to multiples of 3 and enforces a minimum span', () => {
    const r = loudnessRange([Float32Array.from([-24, -22])], [-23]);
    expect(r.max - r.min).toBeGreaterThanOrEqual(18);
    expect(r.min % 3).toBeCloseTo(0, 9);
    expect(r.min).toBeLessThan(-24);
    expect(r.max).toBeGreaterThan(-22);
  });

  it('covers a wide dynamic range and ignores silence and NaN', () => {
    const r = loudnessRange([Float32Array.from([-100, -45, NaN, -8])], [-20]);
    expect(r.min).toBeLessThanOrEqual(-45);
    expect(r.max).toBeGreaterThanOrEqual(-8);
  });

  it('falls back to a sane default when there is no data', () => {
    expect(loudnessRange([Float32Array.from([NaN, -100])], [])).toEqual({ min: -40, max: -10 });
  });

  it('never goes above +3 LUFS', () => {
    expect(loudnessRange([Float32Array.from([0, -1])], []).max).toBeLessThanOrEqual(3);
  });
});

describe('gainRange / niceTicks / timeLabels / eventsInRange', () => {
  it('gain range is symmetric and at least ±6', () => {
    expect(gainRange(Float32Array.from([1, -2]))).toEqual({ min: -6, max: 6 });
    expect(gainRange(Float32Array.from([10.5, -2]))).toEqual({ min: -12, max: 12 });
    expect(gainRange(Float32Array.from([NaN]))).toEqual({ min: -6, max: 6 });
  });

  it('niceTicks stays within the range and the count limit', () => {
    const t = niceTicks(-48, -12, 6);
    expect(t.length).toBeLessThanOrEqual(7);
    expect(Math.min(...t)).toBeGreaterThanOrEqual(-48);
    expect(Math.max(...t)).toBeLessThanOrEqual(-12);
    const step = t[1]! - t[0]!;
    for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBeCloseTo(step, 9);
  });

  it('time labels for 1, 5 and 30 minutes', () => {
    setLocale('ru');
    const one = timeLabels(60);
    expect(one[0]).toEqual({ fraction: 1, text: 'сейчас' });
    expect(one.map((l) => l.text)).toContain('−30 с');
    const five = timeLabels(300);
    expect(five.some((l) => l.text.includes('мин'))).toBe(true);
    expect(five.length).toBeLessThanOrEqual(6);
    const thirty = timeLabels(1800);
    expect(thirty.length).toBeLessThanOrEqual(6);
    for (const l of thirty) {
      expect(l.fraction).toBeGreaterThanOrEqual(0);
      expect(l.fraction).toBeLessThanOrEqual(1);
    }
    setLocale('en');
    expect(timeLabels(60)[0]!.text).toBe('now');
    expect(timeLabels(60).map((l) => l.text)).toContain('−30 s');
    expect(timeLabels(300).some((l) => l.text.endsWith(' min'))).toBe(true);
  });

  it('filters events to the visible range', () => {
    const events = [
      { tick: 5, kind: 'new-media' as const },
      { tick: 50, kind: 'seek' as const },
      { tick: 120, kind: 'limiter' as const },
    ];
    expect(eventsInRange(events, { startTick: 10, endTick: 100 })).toEqual([events[1]]);
  });
});
