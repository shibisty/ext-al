import { describe, expect, it } from 'vitest';
import type { HistoryPayload } from '../../src/dsp/session-core';
import { createOffscreenHost, type EngineLike } from '../../src/offscreen/offscreen-host';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import type { MeterSnapshot, Settings } from '../../src/shared/types';
import { FakePort, flush } from '../helpers/fake-chrome';

class FakeTrack extends EventTarget {
  stopped = false;
  stop() {
    this.stopped = true; // as in the browser: stop() does not fire 'ended'
  }
  end() {
    this.dispatchEvent(new Event('ended'));
  }
}

function fakeStream() {
  const track = new FakeTrack();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  return { stream, track };
}

const reading = {
  rmsDb: -20,
  peakDb: -6,
  truePeakDb: -5.5,
  loudness: { momentaryLufs: -20, shortTermLufs: -20, programLufs: -20, lraLu: null },
};
const snapshot: MeterSnapshot = {
  input: reading,
  output: reading,
  leveler: { gainDb: 1, state: 'tracking' },
  dynamics: { compressorGrDb: 0, limiterGrDb: 0 },
  tick: 3,
  targetLufs: -20,
  events: [],
  stats: null,
};

function setup(opts: { engineFails?: boolean; history?: HistoryPayload | null } = {}) {
  const log: string[] = [];
  const settingsSeen: Settings[] = [];
  let emit: ((s: MeterSnapshot) => void) | null = null;
  const streams: ReturnType<typeof fakeStream>[] = [];
  const ended: number[] = [];
  const engine: EngineLike = {
    async start(_stream, onSnapshot, settings) {
      log.push('engine.start');
      if (opts.engineFails) throw new Error('worklet failed');
      emit = onSnapshot;
      settingsSeen.push(settings);
    },
    async stop() {
      log.push('engine.stop');
      emit = null;
    },
    setSettings: (s) => settingsSeen.push(s),
    notifyMedia: (e) => log.push(`media:${e}`),
    getHistory: () => opts.history ?? null,
  };
  const host = createOffscreenHost({
    engine,
    capture: async (id) => {
      log.push(`capture:${id}`);
      const s = fakeStream();
      streams.push(s);
      return s.stream;
    },
    onCaptureEnded: (tabId) => ended.push(tabId),
  });
  return { host, log, settingsSeen, streams, ended, emit: (s: MeterSnapshot) => emit?.(s) };
}

const startMsg = (tabId = 1) =>
  ({ target: 'offscreen', type: 'offscreen-start', tabId, streamId: `s${tabId}`, settings: DEFAULT_SETTINGS }) as const;

describe('OffscreenHost', () => {
  it('starts capture and engine, stop stops tracks and engine', async () => {
    const t = setup();
    expect(await t.host.handle(startMsg())).toEqual({ ok: true });
    expect(t.log).toEqual(['engine.stop', 'capture:s1', 'engine.start']);
    await t.host.handle({ target: 'offscreen', type: 'offscreen-stop' });
    expect(t.streams[0]!.track.stopped).toBe(true);
  });

  it('a failing engine releases the captured stream', async () => {
    const t = setup({ engineFails: true });
    await expect(t.host.handle(startMsg())).rejects.toThrow('worklet failed');
    expect(t.streams[0]!.track.stopped).toBe(true);
  });

  it('broadcasts frames to every connected client and forgets disconnected ones', async () => {
    const t = setup();
    await t.host.handle(startMsg());
    const [a, aServer] = FakePort.pair('meter');
    const [b, bServer] = FakePort.pair('meter');
    const got: unknown[] = [];
    a.onMessage.addListener((m) => got.push(['a', m]));
    b.onMessage.addListener((m) => got.push(['b', m]));
    t.host.attachPort(aServer);
    t.host.attachPort(bServer);
    expect(t.host.clientCount).toBe(2);
    t.emit(snapshot);
    await flush();
    expect(got.map((g) => (g as [string, { type: string }])[0])).toEqual(['a', 'b']);
    expect((got[0] as [string, { type: string; tick: number }])[1]).toMatchObject({ type: 'meter', tick: 3 });
    b.disconnect();
    await flush();
    expect(t.host.clientCount).toBe(1);
  });

  it('sends history first to a client joining a running session', async () => {
    const empty = () => new Float32Array(0);
    const history: HistoryPayload = {
      snapshot: {
        endTick: 0,
        length: 0,
        inShortLufs: empty(),
        outShortLufs: empty(),
        gainDb: empty(),
        targetLufs: empty(),
        compressorGrDb: empty(),
        limiterGrDb: empty(),
        state: new Uint8Array(0),
      },
      events: [],
      stats: { videos: [], inputSpreadLu: null, outputSpreadLu: null },
    };
    const t = setup({ history });
    const [client, server] = FakePort.pair('meter');
    const got: { type: string }[] = [];
    client.onMessage.addListener((m) => got.push(m as { type: string }));
    t.host.attachPort(server);
    await flush();
    expect(got[0]?.type).toBe('history');
  });

  it('applies normalised settings received over the port', async () => {
    const t = setup();
    const [client, server] = FakePort.pair('meter');
    t.host.attachPort(server);
    client.postMessage({ type: 'settings', settings: { mode: 'night', targetLufs: -99, bypass: false } });
    client.postMessage({ type: 'garbage' });
    await flush();
    expect(t.settingsSeen).toEqual([{ mode: 'night', targetLufs: -40, bypass: false, bypassMatch: true }]);
  });

  it('reports the end of capture only for the current stream', async () => {
    const t = setup();
    await t.host.handle(startMsg(1));
    await t.host.handle(startMsg(2));
    t.streams[0]!.track.end(); // the old stream is no longer ours
    expect(t.ended).toEqual([]);
    t.streams[1]!.track.end();
    expect(t.ended).toEqual([2]);
  });

  it('passes media events to the engine', async () => {
    const t = setup();
    await t.host.handle({ target: 'offscreen', type: 'media-event', event: 'new-media' });
    expect(t.log).toContain('media:new-media');
  });
});

describe('OffscreenHost history over a real-like port', () => {
  it('a client joining mid-session gets the full history after JSON serialisation', async () => {
    const { MeterClient } = await import('../../src/ui/meter-client');
    const { SessionCore } = await import('../../src/dsp/session-core');
    const core = new SessionCore({ setGainDb: () => undefined });
    core.begin(DEFAULT_SETTINGS);
    const raw = { rmsDb: -20, peakDb: -8, truePeakDb: -7.7, kPower: 10 ** ((-20 + 0.691) / 10) };
    for (let i = 0; i < 600; i++) {
      core.onInput(raw);
      core.onOutput(raw);
    }
    const t = setup({ history: core.getHistory() });
    const [client, server] = FakePort.pair('meter');
    const mc = new MeterClient({}, () => client);
    mc.connect();
    t.host.attachPort(server);
    await flush();
    expect(mc.history.length).toBe(600);
    expect(mc.history.endTick).toBe(600);
  });
});
