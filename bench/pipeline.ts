/**
 * Offline pipeline: the same DSP and the same session core as in the extension, but without Web Audio.
 *
 *   input -> [analyzer] -> gain (smoothed) -> compressor -> limiter -> [analyzer] -> output
 *                 \__ raw measurements every 100 ms -> SessionCore -> gain / history / statistics
 *
 * There is one difference from the browser: gain smoothing (setTargetAtTime, τ = 0.1 s) is
 * computed by formula here. Everything else is the real classes from src/.
 */
import { PeakAccumulator } from '../src/dsp/analysis/peak-analyzer';
import { RmsAccumulator } from '../src/dsp/analysis/rms-analyzer';
import { KWeightingAccumulator } from '../src/dsp/analysis/k-weighting';
import { TruePeakAccumulator } from '../src/dsp/analysis/true-peak-analyzer';
import { METER_INTERVAL_MS } from '../src/dsp/audio-config';
import { Compressor } from '../src/dsp/processing/compressor';
import { Limiter } from '../src/dsp/processing/limiter';
import { SessionCore } from '../src/dsp/session-core';
import type { MediaEventKind, MeterSnapshot, RawMeterReading, Settings } from '../src/shared/types';

export const QUANTUM = 128;
const GAIN_TAU_S = 0.1;

class Analyzer {
  private readonly rms = new RmsAccumulator();
  private readonly peak = new PeakAccumulator();
  private readonly truePeak = new TruePeakAccumulator();
  private readonly k: KWeightingAccumulator;
  constructor(sampleRate: number) {
    this.k = new KWeightingAccumulator(sampleRate);
  }
  push(ch: readonly Float32Array[]): void {
    this.rms.push(ch);
    this.peak.push(ch);
    this.truePeak.push(ch);
    this.k.push(ch);
  }
  take(): RawMeterReading {
    const r: RawMeterReading = {
      rmsDb: this.rms.rmsDb(),
      peakDb: this.peak.peakDb(),
      truePeakDb: this.truePeak.truePeakDb(),
      kPower: this.k.takePower(),
    };
    this.rms.reset();
    this.peak.reset();
    this.truePeak.reset();
    return r;
  }
}

export class OfflinePipeline {
  readonly core: SessionCore;
  private readonly compressor: Compressor;
  private readonly limiter: Limiter;
  private readonly inAnalyzer: Analyzer;
  private readonly outAnalyzer: Analyzer;
  private readonly windowFrames: number;
  private readonly gainCoef: number;

  private targetGainDb = 0;
  private gainLin = 1;
  private frames = 0;

  private readonly scaled = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
  private readonly compressed = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
  readonly output = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];

  /** Frames produced by the core (every 100 ms). */
  onFrame: (frame: MeterSnapshot) => void = () => undefined;

  constructor(settings: Settings, readonly sampleRate = 48000) {
    this.core = new SessionCore({ setGainDb: (db) => (this.targetGainDb = db) });
    this.core.begin(settings);
    const params = this.core.dynamicsParams();
    this.compressor = new Compressor(sampleRate, params.compressor);
    this.limiter = new Limiter(sampleRate, params.limiter);
    this.inAnalyzer = new Analyzer(sampleRate);
    this.outAnalyzer = new Analyzer(sampleRate);
    this.windowFrames = Math.round((sampleRate * METER_INTERVAL_MS) / 1000);
    this.gainCoef = 1 - Math.exp(-1 / (GAIN_TAU_S * sampleRate));
  }

  setSettings(settings: Settings): void {
    this.core.setSettings(settings);
    const params = this.core.dynamicsParams();
    this.compressor.setParams(params.compressor);
    this.limiter.setParams(params.limiter);
  }

  notifyMedia(event: MediaEventKind): void {
    this.core.notifyMedia(event);
  }

  /** Process one quantum (128 samples, stereo). The result goes to `this.output`. */
  processQuantum(input: readonly Float32Array[]): void {
    this.inAnalyzer.push(input);

    // Smoothed gain (like setTargetAtTime in Web Audio).
    const target = 10 ** (this.targetGainDb / 20);
    for (let i = 0; i < QUANTUM; i++) {
      this.gainLin += this.gainCoef * (target - this.gainLin);
      this.scaled[0]![i] = input[0]![i]! * this.gainLin;
      this.scaled[1]![i] = input[1]![i]! * this.gainLin;
    }
    this.compressor.process(this.scaled, this.compressed);
    this.limiter.process(this.compressed, this.output);
    this.outAnalyzer.push(this.output);

    this.frames += QUANTUM;
    if (this.frames >= this.windowFrames) {
      this.frames -= this.windowFrames;
      this.core.onInput(this.inAnalyzer.take());
      this.core.onDynamics('compressor', this.compressor.takeReductionDb());
      this.core.onDynamics('limiter', this.limiter.takeReductionDb());
      this.onFrame(this.core.onOutput(this.outAnalyzer.take()));
    }
  }
}
