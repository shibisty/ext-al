/**
 * Логика offscreen document без привязки к chrome.*: старт / стоп захвата и движка,
 * раздача кадров измерений подключённым клиентам (popup, side panel), применение
 * настроек, пришедших по порту.
 *
 * Захват вкладки отключает её звук у пользователя, поэтому обработанный сигнал
 * всегда возвращается на destination (см. engine/audio-graph.ts).
 */
import type { OffscreenMessage, Result } from '../shared/messages';
import { encodeHistory, isPortSettingsMsg, toFrame } from '../shared/messages';

export { toFrame } from '../shared/messages';
import { createSerialQueue } from '../shared/serial-queue';
import { normalizeSettings } from '../shared/settings';
import type { MediaEventKind, MeterSnapshot, Settings } from '../shared/types';
import type { HistoryPayload } from '../dsp/session-core';

/** Нужное подмножество AudioEngine. */
export interface EngineLike {
  start(stream: MediaStream, onSnapshot: (snapshot: MeterSnapshot) => void, settings: Settings): Promise<void>;
  stop(): Promise<void>;
  setSettings(settings: Settings): void;
  notifyMedia(event: MediaEventKind): void;
  getHistory(): HistoryPayload | null;
}

/** Нужное подмножество chrome.runtime.Port. */
export interface PortLike {
  postMessage(msg: unknown): void;
  onMessage: { addListener(cb: (msg: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

export interface OffscreenDeps {
  engine: EngineLike;
  capture(streamId: string): Promise<MediaStream>;
  /** Треки захвата завершились (вкладка закрыта / перезагружена) — сообщить фону. */
  onCaptureEnded(tabId: number): void;
}

export interface OffscreenHost {
  handle(msg: OffscreenMessage): Promise<Result>;
  attachPort(port: PortLike): void;
  readonly clientCount: number;
}

export function createOffscreenHost({ engine, capture, onCaptureEnded }: OffscreenDeps): OffscreenHost {
  /** start / stop по очереди: иначе поток от первого start() потерялся бы (треки не остановлены). */
  const serial = createSerialQueue();
  const ports = new Set<PortLike>();
  let stream: MediaStream | null = null;
  /** Растёт с каждым start(): «ended» от старого потока не должен останавливать новый. */
  let generation = 0;

  function broadcast(snapshot: MeterSnapshot): void {
    if (ports.size === 0) return;
    const frame = toFrame(snapshot);
    for (const port of ports) {
      try {
        port.postMessage(frame);
      } catch {
        ports.delete(port); // порт уже закрыт, onDisconnect придёт позже
      }
    }
  }

  async function stop(): Promise<void> {
    generation++;
    const current = stream;
    stream = null;
    current?.getTracks().forEach((track) => track.stop());
    await engine.stop();
  }

  async function start(tabId: number, streamId: string, settings: Settings): Promise<Result> {
    await stop();
    const gen = generation;
    const next = await capture(streamId);
    stream = next;
    try {
      await engine.start(next, broadcast, normalizeSettings(settings));
    } catch (error) {
      await stop();
      throw error;
    }
    for (const track of next.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (gen === generation) onCaptureEnded(tabId);
      });
    }
    return { ok: true };
  }

  return {
    get clientCount() {
      return ports.size;
    },
    handle(msg) {
      switch (msg.type) {
        case 'offscreen-start':
          return serial(() => start(msg.tabId, msg.streamId, msg.settings));
        case 'offscreen-stop':
          return serial(() => stop()).then((): Result => ({ ok: true }));
        case 'media-event':
          engine.notifyMedia(msg.event);
          return Promise.resolve({ ok: true });
      }
    },
    attachPort(port) {
      ports.add(port);
      // Новому клиенту сразу отдаём историю: график не начинается с пустого места.
      const history = engine.getHistory();
      if (history) {
        port.postMessage(encodeHistory(history));
      }
      // Клиент меняет настройки на лету по тому же порту.
      port.onMessage.addListener((msg) => {
        if (isPortSettingsMsg(msg)) engine.setSettings(normalizeSettings(msg.settings));
      });
      port.onDisconnect.addListener(() => ports.delete(port));
    },
  };
}
