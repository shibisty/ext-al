import { describe, expect, it } from 'vitest';
import { MeterClient } from '../../src/ui/meter-client';
import { FakePort, flush } from '../helpers/fake-chrome';

const reading = {
  rmsDb: -20,
  peakDb: -6,
  truePeakDb: -5.5,
  loudness: { momentaryLufs: -20, shortTermLufs: -21, programLufs: -20, lraLu: null },
};
const frame = (tick: number, extra: Record<string, unknown> = {}) => ({
  type: 'meter',
  input: reading,
  output: reading,
  leveler: { gainDb: 2, state: 'tracking' },
  dynamics: { compressorGrDb: 0, limiterGrDb: 0 },
  tick,
  targetLufs: -20,
  events: [],
  stats: null,
  ...extra,
});

function setup() {
  const servers: FakePort[] = [];
  const log: string[] = [];
  const client = new MeterClient(
    {
      onFrame: (f) => log.push(`frame:${f.tick}`),
      onStats: () => log.push('stats'),
      onConnection: (c) => log.push(`conn:${c}`),
    },
    () => {
      const [c, s] = FakePort.pair('meter');
      servers.push(s);
      return c;
    },
  );
  return { client, servers, log };
}

describe('MeterClient', () => {
  it('mirrors frames into history and ignores malformed messages', async () => {
    const t = setup();
    t.client.connect();
    const s = t.servers[0]!;
    s.postMessage(frame(0));
    s.postMessage(frame(1, { events: [{ tick: 1, kind: 'seek' }] }));
    s.postMessage({ type: 'meter', tick: 'x' });
    await flush();
    expect(t.log).toEqual(['conn:true', 'frame:0', 'frame:1']);
    expect(t.client.history.length).toBe(2);
    expect(t.client.events).toEqual([{ tick: 1, kind: 'seek' }]);
  });

  it('resets its mirror when a new session starts from tick 0', async () => {
    const t = setup();
    t.client.connect();
    for (let i = 0; i < 5; i++) t.servers[0]!.postMessage(frame(i));
    t.servers[0]!.postMessage(frame(0));
    await flush();
    expect(t.client.history.length).toBe(1);
  });

  it('reports a disconnect from the other side; own disconnect is silent', async () => {
    const t = setup();
    t.client.connect();
    t.servers[0]!.disconnect();
    await flush();
    expect(t.client.connected).toBe(false);
    expect(t.log).toEqual(['conn:true', 'conn:false']);
    t.client.connect();
    t.client.disconnect();
    await flush();
    expect(t.log).toEqual(['conn:true', 'conn:false', 'conn:true']);
  });

  it('posts settings only while connected', async () => {
    const t = setup();
    t.client.postSettings({ mode: 'night', targetLufs: -20, bypass: false, bypassMatch: true });
    t.client.connect();
    const got: unknown[] = [];
    t.servers[0]!.onMessage.addListener((m) => got.push(m));
    t.client.postSettings({ mode: 'night', targetLufs: -20, bypass: false, bypassMatch: true });
    await flush();
    expect(got).toEqual([{ type: 'settings', settings: { mode: 'night', targetLufs: -20, bypass: false, bypassMatch: true } }]);
  });
});
