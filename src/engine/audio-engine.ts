/**
 * Движок: владеет AudioContext и графом узлов Web Audio и связывает их с ядром
 * сессии (session-core.ts), где живёт вся логика выравнивания. Живёт в
 * Offscreen Document.
 */
import { WORKLET_MODULE_PATH } from '../shared/constants';
import { createSerialQueue } from '../shared/serial-queue';
import type { MediaEventKind, MeterSnapshot, Settings } from '../shared/types';
import { buildAudioGraph, type AudioGraph } from './audio-graph';
import { SessionCore, type HistoryPayload } from '../dsp/session-core';

export type { HistoryPayload } from '../dsp/session-core';

export class AudioEngine {
  /** start() и stop() идут строго по очереди: пересечение оставило бы «лишний» конвейер. */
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
          // Оба анализатора работают с одним периодом: кадр шлём на выходном.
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

  /** Применить новые настройки (можно вызывать в любой момент). */
  setSettings(settings: Settings): void {
    this.core.setSettings(settings);
    const params = this.core.dynamicsParams();
    this.graph?.setCompressorParams(params.compressor);
    this.graph?.setLimiterParams(params.limiter);
  }

  /** Событие со страницы: смена видео / перемотка. */
  notifyMedia(event: MediaEventKind): void {
    this.core.notifyMedia(event);
  }

  /** История и статистика для клиента, подключившегося к уже идущей сессии. */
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
