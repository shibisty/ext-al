/**
 * AudioWorklet: проходной узел-анализатор.
 * Копирует вход на выход без изменений и раз в окно (по умолчанию 100 мс)
 * отправляет в основной поток RMS, пик, true peak и K-взвешенную мощность окна.
 * Из K-мощности основной поток считает LUFS и LRA (loudness-meter.ts).
 *
 * Вся работа в process() — без аллокаций, кроме редкого postMessage.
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
    // Не чаще одного окна на render quantum (128 кадров).
    this.windowFrames = Math.max(128, Math.round((sampleRate * intervalMs) / 1000));
  }

  override process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0) return true; // источник ещё не подключён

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
      // Остаток переносим: квант (128) не делит окно (4800) нацело, и без этого окно
      // выходило бы 101.3 мс вместо 100 мс.
      this.frames -= this.windowFrames;
    }
    return true;
  }
}

registerProcessor(ANALYZER_PROCESSOR_NAME, AnalyzerProcessor);
