import { describe, expect, it } from 'vitest';
import { DEMO_SEGMENTS, DemoSimulator, createDemoPort } from '../../src/ui/demo/demo-feed';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { MeterFrameMsg } from '../../src/shared/messages';
import { flush } from '../helpers/fake-chrome';

const total = DEMO_SEGMENTS.reduce((s, x) => s + x.seconds, 0);

function run(sim: DemoSimulator, seconds: number): MeterFrameMsg[] {
  const out: MeterFrameMsg[] = [];
  for (let i = 0; i < seconds * 10; i++) out.push(sim.step());
  return out;
}

describe('demo simulator (real leveler on synthetic input)', () => {
  it('brings every demo video close to the target while the input jumps by ~18 LU', () => {
    const sim = new DemoSimulator(DEFAULT_SETTINGS);
    run(sim, total); // первый круг — разгон
    const frames = run(sim, total);
    const stats = frames.filter((f) => f.stats).at(-1)!.stats!;
    const finished = stats.videos.filter((v) => !v.live && v.durationS >= 30);
    expect(finished.length).toBeGreaterThanOrEqual(2);
    for (const v of finished) expect(Math.abs(v.outputLufs! - -20)).toBeLessThan(2.5);
    expect(stats.inputSpreadLu!).toBeGreaterThan(10);
    expect(stats.outputSpreadLu!).toBeLessThan(2);
    expect(frames.filter((f) => f.events.some((e) => e.kind === 'new-media'))).toHaveLength(DEMO_SEGMENTS.length);
  });

  it('follows a new target from the settings', () => {
    const sim = new DemoSimulator(DEFAULT_SETTINGS);
    // середина громкого клипа (−13 LUFS): усиление отрицательное, до упоров далеко
    const before = run(sim, 60).at(-1)!.leveler.gainDb;
    sim.setSettings({ ...DEFAULT_SETTINGS, targetLufs: -26 });
    const frames = run(sim, 8);
    expect(frames.at(-1)!.targetLufs).toBe(-26);
    // вниз выравниватель идёт быстро (τ ≈ 3 с): почти все 6 дБ за 8 с
    const after = frames.at(-1)!.leveler.gainDb;
    expect(before - after).toBeGreaterThan(4);
    expect(before - after).toBeLessThan(7.5);
  });

  it('port: history first, then live frames; settings go in; disconnect stops', async () => {
    const port = createDemoPort(DEFAULT_SETTINGS, 10);
    const got: { type: string }[] = [];
    port.onMessage.addListener((m) => got.push(m as { type: string }));
    await flush(250);
    expect(got[0]!.type).toBe('history');
    expect(got.slice(1).every((m) => m.type === 'meter')).toBe(true);
    expect(got.length).toBeGreaterThanOrEqual(2);
    port.postMessage({ type: 'settings', settings: { ...DEFAULT_SETTINGS, mode: 'night' } });
    port.disconnect();
    const n = got.length;
    await flush(250);
    expect(got.length).toBe(n);
  });
});
