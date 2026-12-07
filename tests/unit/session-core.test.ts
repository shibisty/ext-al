import { describe, expect, it } from 'vitest';
import { lufsToPower } from '../../src/dsp/analysis/loudness-gate';
import { SessionCore } from '../../src/dsp/session-core';
import type { MeterSnapshot, RawMeterReading, Settings } from '../../src/shared/types';

const SETTINGS: Settings = { mode: 'normal', targetLufs: -20, bypass: false, bypassMatch: true };

/** Raw measurement with the given window loudness (stereo sine: LUFS ≈ dBFS). */
const raw = (lufs: number | null): RawMeterReading =>
  lufs === null
    ? { rmsDb: -100, peakDb: -100, truePeakDb: -100, kPower: 0 }
    : { rmsDb: lufs - 3, peakDb: lufs + 3, truePeakDb: lufs + 3.2, kPower: lufsToPower(lufs) };

function makeCore(settings = SETTINGS) {
  const gains: number[] = [];
  const core = new SessionCore({ setGainDb: (db) => gains.push(db) }, settings);
  core.begin(settings);
  const frames: MeterSnapshot[] = [];
  /** One 100 ms sample: input, then output (output = input + current gain). */
  const step = (inLufs: number | null, grDb = 0, limDb = 0): MeterSnapshot => {
    core.onInput(raw(inLufs));
    core.onDynamics('compressor', grDb);
    core.onDynamics('limiter', limDb);
    const gain = gains[gains.length - 1] ?? 0;
    const frame = core.onOutput(raw(inLufs === null ? null : inLufs + gain));
    frames.push(frame);
    return frame;
  };
  return { core, gains, frames, step };
}

describe('SessionCore', () => {
  it('produces consecutive ticks and a complete frame', () => {
    const { step } = makeCore();
    const a = step(-30);
    const b = step(-30);
    expect(a.tick).toBe(0);
    expect(b.tick).toBe(1);
    expect(a.targetLufs).toBe(-20);
    expect(a.input.loudness.momentaryLufs).toBeLessThan(-29);
    expect(a.leveler.state).toBeDefined();
    expect(a.events).toEqual([]);
  });

  it('drives the gain through the hook: a quiet input is boosted toward the target', () => {
    const { gains, step } = makeCore();
    for (let i = 0; i < 150; i++) step(-30);
    expect(gains.length).toBe(150);
    expect(gains[gains.length - 1]!).toBeGreaterThan(8);
  });

  it('starting a session is a new video: fast-lock engages at once', () => {
    const { frames, step } = makeCore();
    for (let i = 0; i < 20; i++) step(-30);
    expect(frames.slice(-1)[0]!.leveler.state).toBe('fast-lock');
  });

  it('delivers media events in the next frame and starts a new video in the stats', () => {
    const { core, step } = makeCore();
    for (let i = 0; i < 80; i++) step(-25);
    core.notifyMedia('new-media');
    const next = step(-25);
    expect(next.events.map((e) => e.kind)).toEqual(['new-media']);
    expect(next.events[0]!.tick).toBe(next.tick);
    expect(step(-25).events).toEqual([]);
    for (let i = 0; i < 100; i++) step(-25);
    const stats = core.statsSnapshot();
    expect(stats.videos.map((v) => v.index)).toEqual([1, 2]);
    expect(stats.videos[0]!.live).toBe(false);
    expect(stats.videos[1]!.live).toBe(true);
  });

  it('seek keeps the stats segment but is reported as an event', () => {
    const { core, step } = makeCore();
    for (let i = 0; i < 60; i++) step(-25);
    core.notifyMedia('seek');
    expect(step(-25).events.map((e) => e.kind)).toEqual(['seek']);
    expect(core.statsSnapshot().videos).toHaveLength(1);
  });

  it('rate-limits limiter markers (once per 2 s) and ignores small reductions', () => {
    const { frames, step } = makeCore();
    for (let i = 0; i < 100; i++) step(-25, 0, 0.5); // slight reduction: no markers
    expect(frames.flatMap((f) => f.events).filter((e) => e.kind === 'limiter')).toHaveLength(0);
    for (let i = 0; i < 100; i++) step(-25, 0, 3); // 10 s of noticeable reduction
    const markers = frames.flatMap((f) => f.events).filter((e) => e.kind === 'limiter');
    expect(markers.length).toBeGreaterThanOrEqual(4);
    expect(markers.length).toBeLessThanOrEqual(6);
  });

  it('stats are attached once per second only', () => {
    const { frames, step } = makeCore();
    for (let i = 0; i < 30; i++) step(-25);
    const withStats = frames.filter((f) => f.stats !== null).map((f) => f.tick);
    expect(withStats).toEqual([0, 10, 20]);
  });

  it('history covers every frame and survives a snapshot', () => {
    const { core, step } = makeCore();
    for (let i = 0; i < 120; i++) step(-28);
    core.notifyMedia('new-media');
    step(-28);
    const h = core.getHistory();
    expect(h.snapshot.length).toBe(121);
    expect(h.snapshot.endTick).toBe(121);
    expect(h.events.some((e) => e.kind === 'new-media')).toBe(true);
    expect(h.stats.videos.length).toBe(2);
    expect(h.snapshot.inShortLufs[100]!).toBeCloseTo(-28, 0);
  });

  it('setSettings changes target and mode on the fly; compressor threshold follows the target', () => {
    const { core, frames, step } = makeCore();
    for (let i = 0; i < 100; i++) step(-30);
    expect(core.dynamicsParams().compressor.thresholdLufs).toBe(-20);
    core.setSettings({ ...SETTINGS, mode: 'night', targetLufs: -26 });
    const p = core.dynamicsParams();
    expect(p.compressor.thresholdLufs).toBe(-26 + 1);
    expect(p.compressor.ratio).toBe(3);
    expect(p.limiter.ceilingDb).toBe(-6);
    step(-30);
    expect(frames.slice(-1)[0]!.targetLufs).toBe(-26);
  });

  it('bypass disables the compressor; matched bypass keeps the limiter, raw bypass drops it', () => {
    const { core } = makeCore();
    core.setSettings({ ...SETTINGS, bypass: true, bypassMatch: true });
    expect(core.dynamicsParams().compressor.enabled).toBe(false);
    expect(core.dynamicsParams().limiter.enabled).toBe(true);
    core.setSettings({ ...SETTINGS, bypass: true, bypassMatch: false });
    expect(core.dynamicsParams().limiter.enabled).toBe(false);
    core.setSettings(SETTINGS);
    expect(core.dynamicsParams().compressor.enabled).toBe(true);
  });

  it('begin() resets everything for a new session', () => {
    const { core, step } = makeCore();
    for (let i = 0; i < 200; i++) step(-30);
    core.begin(SETTINGS);
    expect(core.currentTick).toBe(0);
    expect(core.getHistory().snapshot.length).toBe(0);
    expect(core.getHistory().events).toEqual([]);
    expect(step(-30).tick).toBe(0);
  });

  it('silence does not move the gain and does not break anything', () => {
    const { gains, step } = makeCore();
    for (let i = 0; i < 150; i++) step(-30);
    const before = gains[gains.length - 1]!;
    for (let i = 0; i < 300; i++) step(null);
    expect(Math.abs(gains[gains.length - 1]! - before)).toBeLessThan(0.05);
  });

  it('output loudness meter restarts after the gain ramp (no ramp-induced trim overshoot)', () => {
    const { core, step } = makeCore();
    for (let i = 0; i < 600; i++) step(-30);
    expect(core.diagnostics().trimDb).toBeLessThan(1);
  });
});
