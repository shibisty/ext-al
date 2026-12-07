import { describe, expect, it } from 'vitest';
import {
  decodeHistory,
  encodeHistory,
  isBackgroundMessage,
  isHistoryMsg,
  isMeterFrame,
  isOffscreenMessage,
  isPortSettingsMsg,
  type HistoryWireMsg,
} from '../../src/shared/messages';

describe('message guards', () => {
  it('accepts messages addressed to background', () => {
    expect(isBackgroundMessage({ target: 'background', type: 'stop' })).toBe(true);
  });

  it('rejects messages addressed to someone else', () => {
    expect(isBackgroundMessage({ target: 'offscreen', type: 'offscreen-stop' })).toBe(false);
    expect(isOffscreenMessage({ target: 'background', type: 'stop' })).toBe(false);
  });

  it('rejects garbage', () => {
    for (const v of [null, undefined, 42, 'x', {}, { target: 'background' }]) {
      expect(isBackgroundMessage(v)).toBe(false);
      expect(isOffscreenMessage(v)).toBe(false);
    }
  });
});

describe('isMeterFrame', () => {
  const loudness = { momentaryLufs: -23, shortTermLufs: -23, programLufs: -23, lraLu: null };
  const reading = { rmsDb: -20, peakDb: -6, truePeakDb: -5.5, loudness };
  const leveler = { gainDb: 3.2, state: 'tracking' };
  const dynamics = { compressorGrDb: 1.5, limiterGrDb: 0 };
  const frame = {
    type: 'meter',
    input: reading,
    output: reading,
    leveler,
    dynamics,
    tick: 42,
    targetLufs: -20,
    events: [{ tick: 40, kind: 'new-media' }],
    stats: null,
  };

  it('accepts a valid frame', () => {
    expect(isMeterFrame(frame)).toBe(true);
  });
  it('accepts a numeric LRA', () => {
    const withLra = { ...reading, loudness: { ...loudness, lraLu: 7.5 } };
    expect(isMeterFrame({ ...frame, input: withLra, output: withLra })).toBe(true);
  });
  it('requires a valid leveler status', () => {
    expect(isMeterFrame({ ...frame, leveler: undefined })).toBe(false);
    expect(isMeterFrame({ ...frame, leveler: { gainDb: 1, state: 'weird' } })).toBe(false);
  });
  it('requires dynamics status and true peak', () => {
    expect(isMeterFrame({ ...frame, dynamics: undefined })).toBe(false);
    expect(isMeterFrame({ ...frame, dynamics: { compressorGrDb: 1 } })).toBe(false);
    expect(isMeterFrame({ ...frame, input: { rmsDb: -20, peakDb: -6, loudness } })).toBe(false);
  });
  it('accepts the bypass-matched state and a stats payload', () => {
    expect(isMeterFrame({ ...frame, leveler: { gainDb: 0, state: 'bypass-matched' } })).toBe(true);
    expect(isMeterFrame({ ...frame, stats: { videos: [], inputSpreadLu: null, outputSpreadLu: null } })).toBe(true);
  });
  it('requires tick, target, events and stats fields', () => {
    expect(isMeterFrame({ ...frame, tick: undefined })).toBe(false);
    expect(isMeterFrame({ ...frame, targetLufs: 'x' })).toBe(false);
    expect(isMeterFrame({ ...frame, events: undefined })).toBe(false);
    expect(isMeterFrame({ ...frame, stats: undefined })).toBe(false);
  });
  it('rejects malformed frames', () => {
    expect(isMeterFrame({ ...frame, input: undefined })).toBe(false);
    expect(isMeterFrame({ ...frame, output: { ...reading, rmsDb: 'x' } })).toBe(false);
    expect(isMeterFrame(null)).toBe(false);
  });
});

describe('isPortSettingsMsg', () => {
  it('accepts settings messages and rejects others', () => {
    expect(isPortSettingsMsg({ type: 'settings', settings: { mode: 'night' } })).toBe(true);
    expect(isPortSettingsMsg({ type: 'settings' })).toBe(false);
    expect(isPortSettingsMsg({ type: 'meter' })).toBe(false);
    expect(isPortSettingsMsg(null)).toBe(false);
  });
});

describe('media events routing', () => {
  it('media-event is addressed to background from the page and to offscreen from background', () => {
    expect(isBackgroundMessage({ target: 'background', type: 'media-event', event: 'new-media' })).toBe(true);
    expect(isOffscreenMessage({ target: 'offscreen', type: 'media-event', event: 'seek' })).toBe(true);
    expect(isOffscreenMessage({ target: 'background', type: 'media-event', event: 'seek' })).toBe(false);
  });
});

describe('history over chrome.runtime ports (JSON)', () => {
  const snapshot = {
    endTick: 105,
    length: 5,
    inShortLufs: Float32Array.from([-30.123, Number.NaN, -29.5, -28, -27]),
    outShortLufs: Float32Array.from([-20, -20.25, Number.NaN, -19.75, -20]),
    gainDb: Float32Array.from([10, 10.5, 11, 11.5, 12]),
    targetLufs: new Float32Array(5).fill(-20),
    compressorGrDb: new Float32Array(5),
    limiterGrDb: Float32Array.from([0, 0, 1.5, 0, 0]),
    state: Uint8Array.from([0, 1, 2, 0, 0]),
  };
  const stats = { videos: [], inputSpreadLu: null, outputSpreadLu: null };
  /** This is how the receiver sees a message: extension ports serialise to JSON. */
  const overPort = <T>(msg: T): unknown => JSON.parse(JSON.stringify(msg));

  it('typed arrays do not survive JSON — the reason for the wire format', () => {
    const raw = overPort({ type: 'history', snapshot, events: [], stats }) as { snapshot: { inShortLufs: unknown } };
    expect(Array.isArray(raw.snapshot.inShortLufs)).toBe(false);
    expect(isHistoryMsg(raw)).toBe(false);
  });

  it('encoded history survives the port and decodes back, gaps included', () => {
    const received = overPort(encodeHistory({ snapshot, events: [{ tick: 101, kind: 'new-media' }], stats }));
    expect(isHistoryMsg(received)).toBe(true);
    const back = decodeHistory(received as HistoryWireMsg);
    expect(back.snapshot.endTick).toBe(105);
    expect(back.snapshot.inShortLufs).toBeInstanceOf(Float32Array);
    expect(back.snapshot.state).toBeInstanceOf(Uint8Array);
    expect(Array.from(back.snapshot.state)).toEqual([0, 1, 2, 0, 0]);
    expect(back.snapshot.inShortLufs[0]).toBeCloseTo(-30.12, 5);
    expect(Number.isNaN(back.snapshot.inShortLufs[1]!)).toBe(true);
    expect(Number.isNaN(back.snapshot.outShortLufs[2]!)).toBe(true);
    expect(back.snapshot.limiterGrDb[2]).toBe(1.5);
    expect(back.events).toEqual([{ tick: 101, kind: 'new-media' }]);
  });

  it('rejects malformed history', () => {
    const wire = overPort(encodeHistory({ snapshot, events: [], stats })) as HistoryWireMsg;
    expect(isHistoryMsg({ ...wire, snapshot: { ...wire.snapshot, gainDb: [1, 2] } })).toBe(false);
    expect(isHistoryMsg({ ...wire, stats: undefined })).toBe(false);
    expect(isHistoryMsg({ type: 'history', events: [], stats })).toBe(false);
    expect(isHistoryMsg({ type: 'meter' })).toBe(false);
    expect(isHistoryMsg(null)).toBe(false);
  });

  it('a 30-minute history stays a reasonable message (< 2 MB)', () => {
    const n = 18000;
    const big = {
      ...snapshot,
      endTick: n,
      length: n,
      inShortLufs: Float32Array.from({ length: n }, (_, i) => -20 - (i % 97) / 7),
      outShortLufs: Float32Array.from({ length: n }, (_, i) => -20 - (i % 13) / 9),
      gainDb: Float32Array.from({ length: n }, (_, i) => (i % 31) / 3),
      targetLufs: new Float32Array(n).fill(-20),
      compressorGrDb: new Float32Array(n),
      limiterGrDb: new Float32Array(n),
      state: new Uint8Array(n),
    };
    expect(JSON.stringify(encodeHistory({ snapshot: big, events: [], stats })).length).toBeLessThan(2_000_000);
  });
});
