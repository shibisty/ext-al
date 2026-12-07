/**
 * AudioWorklet: pass-through analyzer node.
 * Copies input to output unchanged and once per window (100 ms by default)
 * posts RMS, peak, true peak and the window's K-weighted power to the main thread.
 * From the K-power the main thread computes LUFS and LRA (loudness-meter.ts).
 *
 * All work in process() is allocation-free, except for the occasional postMessage.
 */
import { METER_INTERVAL_MS } from '../../dsp/audio-config';
import { ANALYZER_PROCESSOR_NAME } from '../../shared/constants';
import { KWeightingAccumulator } from '../../dsp/analysis/k-weighting';
import { PeakAccumulator } from '../../dsp/analysis/peak-analyzer';
import { RmsAccumulator } from '../../dsp/analysis/rms-analyzer';
import { TruePeakAccumulator } from '../../dsp/analysis/true-peak-analyzer';

class AnalyzerProcessor extends AudioWorkletProcessor {
  private readonly rms = new RmsAccumulator();
  private readonly peak = new PeakAccumulator();
  private readonly truePeak = new TruePeakAccumulator();
  private readonly kWeighting = new KWeightingAccumulator(sampleRate);
  private readonly windowFrames: number;
  private frames = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super();
    const intervalMs: number = options?.processorOptions?.intervalMs ?? METER_INTERVAL_MS;
    // At most one window per render quantum (128 frames).
    this.windowFrames = Math.max(128, Math.round((sampleRate * intervalMs) / 1000));
  }

  override process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true; // source not connected yet

    if (output) {
      const channels = Math.min(input.length, output.length);
      for (let c = 0; c < channels; c++) output[c]!.set(input[c]!);
    }

    this.rms.push(input);
    this.peak.push(input);
    this.truePeak.push(input);
    this.kWeighting.push(input);
    this.frames += input[0]!.length;

    if (this.frames >= this.windowFrames) {
      this.port.postMessage({
        type: 'meter',
        rmsDb: this.rms.rmsDb(),
        peakDb: this.peak.peakDb(),
        truePeakDb: this.truePeak.truePeakDb(),
        kPower: this.kWeighting.takePower(),
      });
      this.rms.reset();
      this.peak.reset();
      this.truePeak.reset();
      // Carry the remainder over: the quantum (128) does not divide the window (4800) evenly, and without this the window
      // would be 101.3 ms instead of 100 ms.
      this.frames -= this.windowFrames;
    }
    return true;
  }
}

registerProcessor(ANALYZER_PROCESSOR_NAME, AnalyzerProcessor);
