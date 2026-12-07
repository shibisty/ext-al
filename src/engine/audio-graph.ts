/**
 * Building the audio graph:
 *
 *   MediaStreamSource -> [in meter] -> Gain -> Compressor -> Limiter -> [out meter] -> destination
 *
 * Gain is driven by the Program Leveler; the compressor and limiter are AudioWorklets
 * (compressor.ts, limiter.ts); the meters are pass-through AudioWorklet nodes.
 * The limiter adds ≈ 2 ms of latency (lookahead).
 */
import {
  ANALYZER_PROCESSOR_NAME,
  COMPRESSOR_PROCESSOR_NAME,
  LIMITER_PROCESSOR_NAME,
} from '../shared/constants';
import type { RawMeterReading } from '../shared/types';
import { METER_INTERVAL_MS } from '../dsp/audio-config';
import type { CompressorParams } from '../dsp/processing/compressor';
import type { LimiterParams } from '../dsp/processing/limiter';

export type MeterPoint = 'input' | 'output';
export type MeterListener = (point: MeterPoint, reading: RawMeterReading) => void;
export type DynamicsStage = 'compressor' | 'limiter';
/** grDb ≥ 0: maximum gain reduction over the window. */
export type DynamicsListener = (stage: DynamicsStage, grDb: number) => void;

/** Smoothing of gain steps (the controller updates at 10 Hz), s. */
const GAIN_SMOOTHING_TAU_S = 0.1;

export interface AudioGraph {
  /** Set the gain in dB (smoothly). */
  setGainDb(db: number): void;
  setCompressorParams(params: CompressorParams): void;
  setLimiterParams(params: LimiterParams): void;
  dispose(): void;
}

function createMeter(context: AudioContext, point: MeterPoint, listener: MeterListener): AudioWorkletNode {
  const node = new AudioWorkletNode(context, ANALYZER_PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    processorOptions: { intervalMs: METER_INTERVAL_MS },
  });
  node.port.onmessage = (
    event: MessageEvent<{
      type?: string;
      rmsDb?: number;
      peakDb?: number;
      truePeakDb?: number;
      kPower?: number;
    }>,
  ) => {
    const d = event.data;
    if (
      d.type === 'meter' &&
      typeof d.rmsDb === 'number' &&
      typeof d.peakDb === 'number' &&
      typeof d.truePeakDb === 'number' &&
      typeof d.kPower === 'number'
    ) {
      listener(point, { rmsDb: d.rmsDb, peakDb: d.peakDb, truePeakDb: d.truePeakDb, kPower: d.kPower });
    }
  };
  return node;
}

function createDynamicsNode(
  context: AudioContext,
  name: string,
  stage: DynamicsStage,
  params: CompressorParams | LimiterParams,
  listener: DynamicsListener,
): AudioWorkletNode {
  const node = new AudioWorkletNode(context, name, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    processorOptions: { params, intervalMs: METER_INTERVAL_MS },
  });
  node.port.onmessage = (event: MessageEvent<{ type?: string; grDb?: number }>) => {
    if (event.data.type === 'dynamics' && typeof event.data.grDb === 'number') {
      listener(stage, event.data.grDb);
    }
  };
  return node;
}

/** The worklet module must already be loaded via audioWorklet.addModule(). */
export function buildAudioGraph(
  context: AudioContext,
  stream: MediaStream,
  initial: { compressor: CompressorParams; limiter: LimiterParams },
  listeners: { onMeter: MeterListener; onDynamics: DynamicsListener },
): AudioGraph {
  const source = context.createMediaStreamSource(stream);
  const inputMeter = createMeter(context, 'input', listeners.onMeter);
  const gain = context.createGain();
  gain.gain.value = 1;
  const compressor = createDynamicsNode(
    context,
    COMPRESSOR_PROCESSOR_NAME,
    'compressor',
    initial.compressor,
    listeners.onDynamics,
  );
  const limiter = createDynamicsNode(context, LIMITER_PROCESSOR_NAME, 'limiter', initial.limiter, listeners.onDynamics);
  const outputMeter = createMeter(context, 'output', listeners.onMeter);

  source.connect(inputMeter);
  inputMeter.connect(gain);
  gain.connect(compressor);
  compressor.connect(limiter);
  limiter.connect(outputMeter);
  outputMeter.connect(context.destination);

  return {
    setGainDb(db) {
      gain.gain.setTargetAtTime(10 ** (db / 20), context.currentTime, GAIN_SMOOTHING_TAU_S);
    },
    setCompressorParams(params) {
      compressor.port.postMessage({ type: 'params', params });
    },
    setLimiterParams(params) {
      limiter.port.postMessage({ type: 'params', params });
    },
    dispose() {
      for (const node of [source, inputMeter, gain, compressor, limiter, outputMeter]) node.disconnect();
      for (const node of [inputMeter, compressor, limiter, outputMeter]) node.port.onmessage = null;
    },
  };
}
