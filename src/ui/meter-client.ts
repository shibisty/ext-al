/**
 * Client of the measurement stream from the offscreen document (for the popup and side panel).
 * Connects over a long-lived port, receives the history and then frames at 10 Hz,
 * and keeps its own mirror of the history for the graph.
 */
import { HistoryBuffer, type ChartSample } from '../dsp/analysis/history-buffer';
import { METER_PORT_NAME } from '../shared/constants';
import {
  decodeHistory,
  isHistoryMsg,
  isMeterFrame,
  type MeterFrameMsg,
  type PortSettingsMsg,
} from '../shared/messages';
import type { ChartEvent, SessionStatsSnapshot, Settings } from '../shared/types';

const MAX_EVENTS = 500;

export interface MeterClientHandlers {
  /** A new measurement frame arrived. */
  onFrame?(frame: MeterFrameMsg): void;
  /** The history was replaced by a snapshot (on connect). */
  onHistory?(): void;
  onStats?(stats: SessionStatsSnapshot): void;
  onConnection?(connected: boolean): void;
}

/** The subset of chrome.runtime.Port that is needed. */
export interface ClientPort {
  postMessage(msg: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (msg: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

const connectToOffscreen = (): ClientPort => chrome.runtime.connect({ name: METER_PORT_NAME });

export class MeterClient {
  readonly history = new HistoryBuffer();
  events: ChartEvent[] = [];
  stats: SessionStatsSnapshot | null = null;
  private port: ClientPort | null = null;

  constructor(
    private readonly handlers: MeterClientHandlers = {},
    private readonly openPort: () => ClientPort = connectToOffscreen,
  ) {}

  get connected(): boolean {
    return this.port !== null;
  }

  connect(): void {
    this.disconnect();
    const port = this.openPort();
    port.onMessage.addListener((msg: unknown) => this.handleMessage(msg));
    port.onDisconnect.addListener(() => {
      if (typeof chrome !== 'undefined') void chrome.runtime?.lastError; // suppress the warning
      if (this.port === port) {
        this.port = null;
        this.handlers.onConnection?.(false);
      }
    });
    this.port = port;
    this.handlers.onConnection?.(true);
  }

  disconnect(): void {
    const port = this.port;
    this.port = null;
    port?.disconnect();
  }

  /** Send settings to the offscreen document (applied on the fly). */
  postSettings(settings: Settings): void {
    const msg: PortSettingsMsg = { type: 'settings', settings };
    this.port?.postMessage(msg);
  }

  private handleMessage(msg: unknown): void {
    if (isHistoryMsg(msg)) {
      const history = decodeHistory(msg);
      this.history.loadSnapshot(history.snapshot);
      this.events = [...history.events];
      this.stats = history.stats;
      this.handlers.onHistory?.();
      this.handlers.onStats?.(history.stats);
      return;
    }
    if (!isMeterFrame(msg)) return;

    // Sample indices restarted from zero — a new session began: clear the mirror.
    if (msg.tick < this.history.endTick - 1) {
      this.history.reset();
      this.events = [];
    }
    const sample: ChartSample = {
      inShortLufs: msg.input.loudness.shortTermLufs,
      outShortLufs: msg.output.loudness.shortTermLufs,
      gainDb: msg.leveler.gainDb,
      targetLufs: msg.targetLufs,
      compressorGrDb: msg.dynamics.compressorGrDb,
      limiterGrDb: msg.dynamics.limiterGrDb,
      state: msg.leveler.state,
    };
    this.history.pushAt(msg.tick, sample);

    if (msg.events.length > 0) {
      this.events.push(...msg.events);
      if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    }
    if (msg.stats) {
      this.stats = msg.stats;
      this.handlers.onStats?.(msg.stats);
    }
    this.handlers.onFrame?.(msg);
  }
}
