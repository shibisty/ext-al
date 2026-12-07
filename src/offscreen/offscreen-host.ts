/**
 * Offscreen document logic without chrome.* dependencies: capture and engine start / stop,
 * distributing measurement frames to connected clients (popup, side panel), applying
 * settings received over the port.
 *
 * Capturing a tab mutes it for the user, so the processed signal
 * is always routed back to the destination (see engine/audio-graph.ts).
 */
import type { OffscreenMessage, Result } from '../shared/messages';
import { encodeHistory, isPortSettingsMsg, toFrame } from '../shared/messages';

export { toFrame } from '../shared/messages';
import { createSerialQueue } from '../shared/serial-queue';
import { normalizeSettings } from '../shared/settings';
import type { MediaEventKind, MeterSnapshot, Settings } from '../shared/types';
import type { HistoryPayload } from '../dsp/session-core';

/** The subset of AudioEngine that is needed. */
export interface EngineLike {
  start(stream: MediaStream, onSnapshot: (snapshot: MeterSnapshot) => void, settings: Settings): Promise<void>;
  stop(): Promise<void>;
  setSettings(settings: Settings): void;
  notifyMedia(event: MediaEventKind): void;
  getHistory(): HistoryPayload | null;
}

/** The subset of chrome.runtime.Port that is needed. */
export interface PortLike {
  postMessage(msg: unknown): void;
  onMessage: { addListener(cb: (msg: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

export interface OffscreenDeps {
  engine: EngineLike;
  capture(streamId: string): Promise<MediaStream>;
  /** Capture tracks ended (tab closed / reloaded) — tell the background. */
  onCaptureEnded(tabId: number): void;
}

export interface OffscreenHost {
  handle(msg: OffscreenMessage): Promise<Result>;
  attachPort(port: PortLike): void;
  readonly clientCount: number;
}

export function createOffscreenHost({ engine, capture, onCaptureEnded }: OffscreenDeps): OffscreenHost {
  /** start / stop in turn: otherwise the stream from the first start() would leak (tracks not stopped). */
  const serial = createSerialQueue();
  const ports = new Set<PortLike>();
  let stream: MediaStream | null = null;
  /** Increments on every start(): “ended” from an old stream must not stop the new one. */
  let generation = 0;

  function broadcast(snapshot: MeterSnapshot): void {
    if (ports.size === 0) return;
    const frame = toFrame(snapshot);
    for (const port of ports) {
      try {
        port.postMessage(frame);
      } catch {
        ports.delete(port); // port already closed, onDisconnect will come later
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
      // Give a new client the history right away: the graph does not start from scratch.
      const history = engine.getHistory();
      if (history) {
        port.postMessage(encodeHistory(history));
      }
      // The client changes settings on the fly over the same port.
      port.onMessage.addListener((msg) => {
        if (isPortSettingsMsg(msg)) engine.setSettings(normalizeSettings(msg.settings));
      });
      port.onDisconnect.addListener(() => ports.delete(port));
    },
  };
}
