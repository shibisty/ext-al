import { describe, expect, it } from 'vitest';
import { HistoryBuffer, type ChartSample } from '../../src/dsp/analysis/history-buffer';

const sample = (n: number, state: ChartSample['state'] = 'tracking'): ChartSample => ({
  inShortLufs: -30 + n,
  outShortLufs: -20 + n / 10,
  gainDb: n / 2,
  targetLufs: -20,
  compressorGrDb: 0,
  limiterGrDb: 0,
  state,
});

describe('HistoryBuffer', () => {
  it('stores samples with consecutive ticks', () => {
    const h = new HistoryBuffer(100);
    for (let i = 0; i < 10; i++) h.push(sample(i));
    expect(h.length).toBe(10);
    expect(h.startTick).toBe(0);
    expect(h.endTick).toBe(10);
    expect(h.get('inShortLufs', 3)).toBeCloseTo(-27, 6);
    expect(h.get('gainDb', 9)).toBeCloseTo(4.5, 6);
    expect(h.stateAt(0)).toBe('tracking');
  });

  it('is a ring: old samples drop out, ticks keep counting', () => {
    const h = new HistoryBuffer(10);
    for (let i = 0; i < 25; i++) h.push(sample(i));
    expect(h.length).toBe(10);
    expect(h.startTick).toBe(15);
    expect(h.endTick).toBe(25);
    expect(Number.isNaN(h.get('inShortLufs', 14))).toBe(true);
    expect(h.get('inShortLufs', 15)).toBeCloseTo(-15, 6);
    expect(h.get('inShortLufs', 24)).toBeCloseTo(-6, 6);
    expect(Number.isNaN(h.get('inShortLufs', 25))).toBe(true);
  });

  it('round-trips through a snapshot (oldest → newest) incl. states', () => {
    const h = new HistoryBuffer(10);
    for (let i = 0; i < 17; i++) h.push(sample(i, i % 2 ? 'guard' : 'fast-lock'));
    const snap = h.toSnapshot();
    expect(snap.length).toBe(10);
    expect(snap.endTick).toBe(17);
    expect(snap.inShortLufs[0]).toBeCloseTo(-23, 5);

    const mirror = new HistoryBuffer(10);
    mirror.loadSnapshot(snap);
    expect(mirror.startTick).toBe(7);
    expect(mirror.endTick).toBe(17);
    for (let t = 7; t < 17; t++) {
      expect(mirror.get('inShortLufs', t)).toBeCloseTo(h.get('inShortLufs', t), 6);
      expect(mirror.stateAt(t)).toBe(h.stateAt(t));
    }
  });

  it('snapshot can be limited to the last N samples', () => {
    const h = new HistoryBuffer(100);
    for (let i = 0; i < 50; i++) h.push(sample(i));
    const snap = h.toSnapshot(5);
    expect(snap.length).toBe(5);
    expect(snap.inShortLufs[4]).toBeCloseTo(-30 + 49, 5);
  });

  it('a mirror smaller than the snapshot keeps the newest samples', () => {
    const h = new HistoryBuffer(100);
    for (let i = 0; i < 50; i++) h.push(sample(i));
    const mirror = new HistoryBuffer(20);
    mirror.loadSnapshot(h.toSnapshot());
    expect(mirror.length).toBe(20);
    expect(mirror.endTick).toBe(50);
    expect(mirror.get('gainDb', 49)).toBeCloseTo(24.5, 6);
  });

  it('pushAt fills gaps with NaN, ignores duplicates and late ticks', () => {
    const h = new HistoryBuffer(100);
    h.pushAt(0, sample(0));
    h.pushAt(1, sample(1));
    h.pushAt(1, sample(99)); // дубль
    h.pushAt(5, sample(5)); // пропущены 2, 3, 4
    expect(h.endTick).toBe(6);
    expect(Number.isNaN(h.get('inShortLufs', 3))).toBe(true);
    expect(h.get('inShortLufs', 1)).toBeCloseTo(-29, 6);
    expect(h.get('inShortLufs', 5)).toBeCloseTo(-25, 6);
    h.pushAt(2, sample(2)); // опоздавший
    expect(h.endTick).toBe(6);
  });

  it('pushAt works on a mirror loaded from a snapshot', () => {
    const h = new HistoryBuffer(100);
    for (let i = 0; i < 10; i++) h.push(sample(i));
    const mirror = new HistoryBuffer(100);
    mirror.loadSnapshot(h.toSnapshot());
    mirror.pushAt(10, sample(10));
    mirror.pushAt(11, sample(11));
    expect(mirror.endTick).toBe(12);
    expect(mirror.get('inShortLufs', 11)).toBeCloseTo(-19, 6);
  });

  it('reset empties the buffer', () => {
    const h = new HistoryBuffer(10);
    h.push(sample(1));
    h.reset();
    expect(h.length).toBe(0);
    expect(h.endTick).toBe(0);
  });
});
