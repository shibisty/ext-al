import { describe, expect, it } from 'vitest';
import { amplitudeToDb, powerToDb } from '../../src/dsp/analysis/db';
import { PeakAccumulator } from '../../src/dsp/analysis/peak-analyzer';
import { RmsAccumulator } from '../../src/dsp/analysis/rms-analyzer';

function sine(amplitude: number, frames = 4800, cycles = 100): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amplitude * Math.sin((2 * Math.PI * cycles * i) / frames);
  return out;
}

describe('db helpers', () => {
  it('converts amplitude and power', () => {
    expect(amplitudeToDb(1)).toBeCloseTo(0, 6);
    expect(amplitudeToDb(0.5)).toBeCloseTo(-6.0206, 3);
    expect(powerToDb(0.25)).toBeCloseTo(-6.0206, 3);
  });
  it('clamps silence', () => {
    expect(amplitudeToDb(0)).toBe(-100);
    expect(powerToDb(0)).toBe(-100);
    expect(amplitudeToDb(1e-9)).toBe(-100);
  });
});

describe('RmsAccumulator', () => {
  it('sine of amplitude 0.5 has RMS -9.03 dBFS', () => {
    const rms = new RmsAccumulator();
    rms.push([sine(0.5)]);
    expect(rms.rmsDb()).toBeCloseTo(-9.03, 1);
  });
  it('full-scale square wave is 0 dBFS', () => {
    const rms = new RmsAccumulator();
    rms.push([new Float32Array(1000).fill(1)]);
    expect(rms.rmsDb()).toBeCloseTo(0, 6);
  });
  it('averages power across channels (one silent channel = -3 dB)', () => {
    const rms = new RmsAccumulator();
    rms.push([new Float32Array(1000).fill(1), new Float32Array(1000)]);
    expect(rms.rmsDb()).toBeCloseTo(-3.01, 1);
  });
  it('reset and empty input give silence', () => {
    const rms = new RmsAccumulator();
    expect(rms.rmsDb()).toBe(-100);
    rms.push([sine(0.5)]);
    rms.reset();
    expect(rms.rmsDb()).toBe(-100);
  });
});

describe('PeakAccumulator', () => {
  it('finds the absolute maximum across channels', () => {
    const peak = new PeakAccumulator();
    peak.push([sine(0.25), sine(0.5)]);
    expect(peak.peakDb()).toBeCloseTo(-6.02, 1);
  });
  it('detects negative peaks', () => {
    const peak = new PeakAccumulator();
    peak.push([Float32Array.from([0.1, -0.8, 0.2])]);
    expect(peak.peakDb()).toBeCloseTo(amplitudeToDb(0.8), 4);
  });
  it('resets between windows', () => {
    const peak = new PeakAccumulator();
    peak.push([sine(1)]);
    peak.reset();
    expect(peak.peakDb()).toBe(-100);
  });
});
