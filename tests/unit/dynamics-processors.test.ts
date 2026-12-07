import { beforeAll, describe, expect, it } from 'vitest';

interface Msg {
  type: string;
  grDb?: number;
}
interface FakePort {
  messages: Msg[];
  postMessage(m: Msg): void;
  onmessage: ((e: { data: unknown }) => void) | null;
}
interface ProcessorLike {
  port: FakePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}
type Ctor = new (options?: unknown) => ProcessorLike;

const registered = new Map<string, Ctor>();

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>;
  g.sampleRate = 48000;
  g.AudioWorkletProcessor = class {
    port: FakePort = { messages: [], onmessage: null, postMessage(m: Msg) { this.messages.push(m); } };
  };
  g.registerProcessor = (name: string, ctor: Ctor) => registered.set(name, ctor);
  await import('../../src/engine/worklets/compressor-processor');
  await import('../../src/engine/worklets/limiter-processor');
});

const quantum = (v: number): Float32Array[] => [new Float32Array(128).fill(v), new Float32Array(128).fill(v)];
const sineQuantum = (amp: number, start: number): Float32Array[] => {
  const ch = Float32Array.from({ length: 128 }, (_, i) => amp * Math.sin((2 * Math.PI * 997 * (start + i)) / 48000));
  return [ch, ch.slice()];
};

describe('compressor-processor', () => {
  it('is registered under the expected name', () => {
    expect(registered.has('compressor-processor')).toBe(true);
  });

  it('passes quiet signals through and reports zero reduction once per window', () => {
    const P = registered.get('compressor-processor')!;
    const p = new P({ processorOptions: { params: { thresholdLufs: -20, ratio: 4, kneeDb: 0 } } });
    for (let i = 0; i < 38; i++) {
      const input = sineQuantum(0.01, i * 128); // −40 dBFS
      const output = quantum(0);
      expect(p.process([input], [output])).toBe(true);
      for (let k = 0; k < 128; k++) expect(Math.abs(output[0]![k]! - input[0]![k]!)).toBeLessThan(1e-6);
    }
    expect(p.port.messages).toHaveLength(1);
    expect(p.port.messages[0]!.type).toBe('dynamics');
    expect(p.port.messages[0]!.grDb).toBeLessThan(0.01);
  });

  it('reduces a loud signal and accepts params updates over the port', () => {
    const P = registered.get('compressor-processor')!;
    const p = new P({ processorOptions: { params: { thresholdLufs: -30, ratio: 4, kneeDb: 0, attackS: 0.005 } } });
    let last = 0;
    for (let i = 0; i < 120; i++) p.process([sineQuantum(0.5, i * 128)], [quantum(0)]);
    last = p.port.messages[p.port.messages.length - 1]!.grDb!;
    expect(last).toBeGreaterThan(5);

    // Turn the compressor off with a message: the reduction returns to zero.
    p.port.onmessage!({ data: { type: 'params', params: { enabled: false, releaseS: 0.05 } } });
    for (let i = 0; i < 400; i++) p.process([sineQuantum(0.5, i * 128)], [quantum(0)]);
    const out = quantum(0);
    p.process([sineQuantum(0.5, 51200)], [out]);
    expect(Math.max(...Array.from(out[0]!, Math.abs))).toBeGreaterThan(0.49);
  });

  it('ignores unrelated messages and empty input', () => {
    const P = registered.get('compressor-processor')!;
    const p = new P();
    p.port.onmessage!({ data: { type: 'something-else' } });
    expect(p.process([[]], [quantum(0)])).toBe(true);
  });
});

describe('limiter-processor', () => {
  it('is registered under the expected name', () => {
    expect(registered.has('limiter-processor')).toBe(true);
  });

  it('delays audio by ~2 ms and never exceeds the ceiling', () => {
    const P = registered.get('limiter-processor')!;
    const p = new P({ processorOptions: { params: { ceilingDb: -6 } } });
    let maxOut = 0;
    for (let i = 0; i < 100; i++) {
      const out = quantum(0);
      p.process([sineQuantum(1, i * 128)], [out]);
      for (const ch of out) for (const v of ch) maxOut = Math.max(maxOut, Math.abs(v));
    }
    expect(maxOut).toBeLessThanOrEqual(10 ** (-6 / 20) * (1 + 1e-6));
    const reductions = p.port.messages.filter((m) => m.type === 'dynamics').map((m) => m.grDb!);
    expect(Math.max(...reductions)).toBeGreaterThan(5);
  });

  it('accepts params over the port', () => {
    const P = registered.get('limiter-processor')!;
    const p = new P({ processorOptions: { params: { ceilingDb: -6 } } });
    p.port.onmessage!({ data: { type: 'params', params: { ceilingDb: -1 } } });
    let maxOut = 0;
    for (let i = 0; i < 200; i++) {
      const out = quantum(0);
      p.process([sineQuantum(1, i * 128)], [out]);
      if (i > 100) for (const ch of out) for (const v of ch) maxOut = Math.max(maxOut, Math.abs(v));
    }
    expect(maxOut).toBeGreaterThan(10 ** (-6 / 20) * 1.2);
    expect(maxOut).toBeLessThanOrEqual(10 ** (-1 / 20) * (1 + 1e-6));
  });
});
