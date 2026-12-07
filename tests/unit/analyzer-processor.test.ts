import { beforeAll, describe, expect, it } from 'vitest';

interface Reported {
  type: string;
  rmsDb: number;
  peakDb: number;
  truePeakDb: number;
  kPower: number;
}
interface ProcessorLike {
  port: { postMessage(m: Reported): void };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}
type Ctor = new (options?: unknown) => ProcessorLike;

let Processor: Ctor;
let registeredName = '';

beforeAll(async () => {
  // Emulation of AudioWorkletGlobalScope.
  const g = globalThis as Record<string, unknown>;
  g.sampleRate = 48000;
  g.AudioWorkletProcessor = class {
    port = { messages: [] as Reported[], postMessage(m: Reported) { this.messages.push(m); } };
  };
  g.registerProcessor = (name: string, ctor: Ctor) => {
    registeredName = name;
    Processor = ctor;
  };
  await import('../../src/engine/worklets/analyzer-processor');
});

function quantum(value: number, channels = 2): Float32Array[] {
  return Array.from({ length: channels }, () => new Float32Array(128).fill(value));
}

describe('analyzer-processor', () => {
  it('registers under the expected name', () => {
    expect(registeredName).toBe('analyzer-processor');
  });

  it('copies input to output unchanged', () => {
    const p = new Processor();
    const input = [Float32Array.from({ length: 128 }, (_, i) => i / 128), new Float32Array(128).fill(-0.5)];
    const output = [new Float32Array(128), new Float32Array(128)];
    expect(p.process([input], [output])).toBe(true);
    expect(output[0]).toEqual(input[0]);
    expect(output[1]).toEqual(input[1]);
  });

  it('reports once per 100 ms window (4800 frames at 48 kHz)', () => {
    const p = new Processor();
    const messages = (p.port as unknown as { messages: Reported[] }).messages;
    // 37 quanta = 4736 frames: the window is not full yet.
    for (let i = 0; i < 37; i++) p.process([quantum(0.5)], [quantum(0)]);
    expect(messages).toHaveLength(0);
    // The 38th quantum = 4864 >= 4800: send a measurement.
    p.process([quantum(0.5)], [quantum(0)]);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.rmsDb).toBeCloseTo(-6.02, 1);
    expect(messages[0]!.peakDb).toBeCloseTo(-6.02, 1);
    // A constant 0.5 signal (DC) is almost entirely removed by the high-pass filter,
    // but the value must be finite and non-negative.
    expect(Number.isFinite(messages[0]!.kPower)).toBe(true);
    // True peak cannot be below the sample peak.
    expect(messages[0]!.truePeakDb).toBeGreaterThanOrEqual(messages[0]!.peakDb - 1e-6);
    expect(messages[0]!.kPower).toBeGreaterThanOrEqual(0);
  });

  it('does nothing while no input channels are connected', () => {
    const p = new Processor();
    const messages = (p.port as unknown as { messages: Reported[] }).messages;
    for (let i = 0; i < 100; i++) p.process([[]], [quantum(0)]);
    expect(messages).toHaveLength(0);
  });
});
