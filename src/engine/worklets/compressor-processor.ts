/**
 * AudioWorklet wrapper around Compressor. Parameters arrive as a message
 * {type:'params', params}; once per window it posts {type:'dynamics', grDb}.
 */
import { METER_INTERVAL_MS } from '../../dsp/audio-config';
import { COMPRESSOR_PROCESSOR_NAME } from '../../shared/constants';
import { Compressor, type CompressorParams } from '../../dsp/processing/compressor';

class CompressorProcessor extends AudioWorkletProcessor {
  private readonly compressor: Compressor;
  private readonly windowFrames: number;
  private frames = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super();
    this.compressor = new Compressor(sampleRate, options?.processorOptions?.params);
    const intervalMs: number = options?.processorOptions?.intervalMs ?? METER_INTERVAL_MS;
    this.windowFrames = Math.max(128, Math.round((sampleRate * intervalMs) / 1000));
    this.port.onmessage = (event: MessageEvent<{ type?: string; params?: Partial<CompressorParams> }>) => {
      if (event.data?.type === 'params' && event.data.params) this.compressor.setParams(event.data.params);
    };
  }

  override process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output) return true;

    this.compressor.process(input, output);

    this.frames += input[0]!.length;
    if (this.frames >= this.windowFrames) {
      this.port.postMessage({ type: 'dynamics', grDb: this.compressor.takeReductionDb() });
      this.frames -= this.windowFrames;
    }
    return true;
  }
}

registerProcessor(COMPRESSOR_PROCESSOR_NAME, CompressorProcessor);
