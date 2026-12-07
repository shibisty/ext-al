/**
 * Engine: owns the AudioContext and the Web Audio node graph and connects them to the session
 * core (session-core.ts), where all leveling logic lives. It lives in the
 * offscreen document.
 */
import { WORKLET_MODULE_PATH } from '../shared/constants';
import { createSerialQueue } from '../shared/serial-queue';
import type { MediaEventKind, MeterSnapshot, Settings } from '../shared/types';
import { buildAudioGraph, type AudioGraph } from './audio-graph';
import { SessionCore, type HistoryPayload } from '../dsp/session-core';

export type { HistoryPayload } from '../dsp/session-core';

export class AudioEngine {
  /** start() and stop() run strictly in turn: an overlap would leave an extra pipeline behind. */
  private readonly serial = createSerialQueue();
  private context: AudioContext | null = null;
  private graph: AudioGraph | null = null;
  private readonly core = new SessionCore({
    setGainDb: (db) => this.graph?.setGainDb(db),
  });

  start(
    stream: MediaStream,
    onSnapshot: (snapshot: MeterSnapshot) => void,
    settings: Settings,
  ): Promise<void> {
    return this.serial(() => this.startNow(stream, onSnapshot, settings));
  }

  stop(): Promise<void> {
    return this.serial(() => this.stopNow());
  }

  private async startNow(
    stream: MediaStream,
    onSnapshot: (snapshot: MeterSnapshot) => void,
    settings: Settings,
  ): Promise<void> {
    await this.stopNow();
    this.core.begin(settings);

    const context = new AudioContext({ latencyHint: 'playback' });
    this.context = context;

    try {
      await context.audioWorklet.addModule(chrome.runtime.getURL(WORKLET_MODULE_PATH));

      this.graph = buildAudioGraph(context, stream, this.core.dynamicsParams(), {
        onMeter: (point, raw) => {
          if (point === 'input') this.core.onInput(raw);
          // Both analyzers share the same period: the frame is sent on the output one.
          else onSnapshot(this.core.onOutput(raw));
        },
        onDynamics: (stage, grDb) => this.core.onDynamics(stage, grDb),
      });

      await context.resume();
    } catch (error) {
      await this.stopNow();
      throw error;
    }
  }

  /** Apply new settings (can be called at any time). */
  setSettings(settings: Settings): void {
    this.core.setSettings(settings);
    const params = this.core.dynamicsParams();
    this.graph?.setCompressorParams(params.compressor);
    this.graph?.setLimiterParams(params.limiter);
  }

  /** Event from the page: video change / seek. */
  notifyMedia(event: MediaEventKind): void {
    this.core.notifyMedia(event);
  }

  /** History and statistics for a client joining a session that is already running. */
  getHistory(): HistoryPayload | null {
    return this.graph ? this.core.getHistory() : null;
  }

  private async stopNow(): Promise<void> {
    this.graph?.dispose();
    this.graph = null;
    if (this.context) {
      const context = this.context;
      this.context = null;
      await context.close();
    }
  }
}
