/**
 * AudioWorklet wrapper around Limiter. Parameters arrive as a message
 * {type:'params', params}; once per window it posts {type:'dynamics', grDb}.
 */
import { METER_INTERVAL_MS } from '../../dsp/audio-config';
import { LIMITER_PROCESSOR_NAME } from '../../shared/constants';
import { Limiter, type LimiterParams } from '../../dsp/processing/limiter';

class LimiterProcessor extends AudioWorkletProcessor {
  private readonly limiter: Limiter;
  private readonly windowFrames: number;
  private frames = 0;

  constructor(options?: AudioWorkletNodeOptions) {
    super();
    this.limiter = new Limiter(sampleRate, options?.processorOptions?.params);
    const intervalMs: number = options?.processorOptions?.intervalMs ?? METER_INTERVAL_MS;
    this.windowFrames = Math.max(128, Math.round((sampleRate * intervalMs) / 1000));
    this.port.onmessage = (event: MessageEvent<{ type?: string; params?: Partial<LimiterParams> }>) => {
      if (event.data?.type === 'params' && event.data.params) this.limiter.setParams(event.data.params);
    };
  }

  override process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output) return true;

    this.limiter.process(input, output);

    this.frames += input[0]!.length;
    if (this.frames >= this.windowFrames) {
      this.port.postMessage({ type: 'dynamics', grDb: this.limiter.takeReductionDb() });
      this.frames -= this.windowFrames;
    }
    return true;
  }
}

registerProcessor(LIMITER_PROCESSOR_NAME, LimiterProcessor);
