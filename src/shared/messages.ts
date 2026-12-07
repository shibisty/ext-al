import type {
  ChartEvent,
  DynamicsStatus,
  HistorySnapshot,
  LevelerStatus,
  MediaEventKind,
  MeterReading,
  MeterSnapshot,
  SessionStatsSnapshot,
  Settings,
} from './types';

/**
 * Message protocol between the popup, service worker, offscreen document
 * and content script. Every runtime message carries `target`,
 * so that receivers ignore messages that are not theirs.
 */

// --- popup -> background ---
export interface StartMsg {
  target: 'background';
  type: 'start';
  tabId: number;
  /** Stream ID obtained from chrome.tabCapture.getMediaStreamId() */
  streamId: string;
  settings: Settings;
}
export interface StopMsg {
  target: 'background';
  type: 'stop';
}
export interface GetStateMsg {
  target: 'background';
  type: 'get-state';
}

// --- offscreen -> background ---
export interface CaptureEndedMsg {
  target: 'background';
  type: 'capture-ended';
  tabId: number;
}

// --- content script -> background ---
export interface MediaEventMsg {
  target: 'background';
  type: 'media-event';
  event: MediaEventKind;
}

export type BackgroundMessage = StartMsg | StopMsg | GetStateMsg | CaptureEndedMsg | MediaEventMsg;

// --- background -> offscreen ---
export interface OffscreenStartMsg {
  target: 'offscreen';
  type: 'offscreen-start';
  tabId: number;
  streamId: string;
  settings: Settings;
}
export interface OffscreenStopMsg {
  target: 'offscreen';
  type: 'offscreen-stop';
}
export interface OffscreenMediaEventMsg {
  target: 'offscreen';
  type: 'media-event';
  event: MediaEventKind;
}
export type OffscreenMessage = OffscreenStartMsg | OffscreenStopMsg | OffscreenMediaEventMsg;

// --- offscreen -> popup (over the long-lived port) ---
export interface MeterFrameMsg {
  type: 'meter';
  input: MeterReading;
  output: MeterReading;
  leveler: LevelerStatus;
  dynamics: DynamicsStatus;
  /** Index of the 100 ms sample since the session start. */
  tick: number;
  targetLufs: number;
  events: ChartEvent[];
  /** Updated once a second, null in the other frames. */
  stats: SessionStatsSnapshot | null;
}

/** First message on a new port: graph history and statistics. */
export interface HistoryMsg {
  type: 'history';
  snapshot: HistorySnapshot;
  events: ChartEvent[];
  stats: SessionStatsSnapshot;
}

// --- popup -> offscreen (over the long-lived port) ---
export interface PortSettingsMsg {
  type: 'settings';
  settings: Settings;
}

// --- responses ---
export interface OkResponse {
  ok: true;
}
export interface ErrorResponse {
  ok: false;
  error: string;
}
export type Result = OkResponse | ErrorResponse;

export interface StateResponse {
  ok: true;
  activeTabId: number | null;
}

// --- type guards ---
function hasTarget(msg: unknown, target: string): boolean {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  return m.target === target && typeof m.type === 'string';
}

export function isBackgroundMessage(msg: unknown): msg is BackgroundMessage {
  return hasTarget(msg, 'background');
}

export function isOffscreenMessage(msg: unknown): msg is OffscreenMessage {
  return hasTarget(msg, 'offscreen');
}

function isLoudness(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.momentaryLufs === 'number' &&
    typeof v.shortTermLufs === 'number' &&
    typeof v.programLufs === 'number' &&
    (v.lraLu === null || typeof v.lraLu === 'number')
  );
}

function isReading(value: unknown): value is MeterReading {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.rmsDb === 'number' &&
    typeof v.peakDb === 'number' &&
    typeof v.truePeakDb === 'number' &&
    isLoudness(v.loudness)
  );
}

const LEVELER_STATES = ['tracking', 'fast-lock', 'frozen', 'guard', 'bypass', 'bypass-matched'];

function isLevelerStatus(value: unknown): value is LevelerStatus {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.gainDb === 'number' && typeof v.state === 'string' && LEVELER_STATES.includes(v.state);
}

function isDynamics(value: unknown): value is DynamicsStatus {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.compressorGrDb === 'number' && typeof v.limiterGrDb === 'number';
}

export function isMeterFrame(msg: unknown): msg is MeterFrameMsg {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  return (
    m.type === 'meter' &&
    isReading(m.input) &&
    isReading(m.output) &&
    isLevelerStatus(m.leveler) &&
    isDynamics(m.dynamics) &&
    typeof m.tick === 'number' &&
    typeof m.targetLufs === 'number' &&
    Array.isArray(m.events) &&
    (m.stats === null || (typeof m.stats === 'object' && m.stats !== null))
  );
}

const SNAPSHOT_COLUMNS = ['inShortLufs', 'outShortLufs', 'gainDb', 'targetLufs', 'compressorGrDb', 'limiterGrDb'] as const;

/**
 * History snapshot in a form that survives chrome.runtime messaging.
 * Extension ports serialise messages as JSON: a Float32Array would turn into
 * an object {"0": …} and NaN into null. So the columns travel as plain arrays
 * rounded to 0.01 dB, gaps as null; on receipt everything is turned back into typed
 * arrays (decodeHistory).
 */
export interface HistoryWireSnapshot {
  endTick: number;
  length: number;
  inShortLufs: (number | null)[];
  outShortLufs: (number | null)[];
  gainDb: (number | null)[];
  targetLufs: (number | null)[];
  compressorGrDb: (number | null)[];
  limiterGrDb: (number | null)[];
  state: number[];
}

export interface HistoryWireMsg {
  type: 'history';
  snapshot: HistoryWireSnapshot;
  events: ChartEvent[];
  stats: SessionStatsSnapshot;
}

const round = (v: number): number | null => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

export function encodeHistory(payload: Omit<HistoryMsg, 'type'>): HistoryWireMsg {
  const s = payload.snapshot;
  const snapshot = { endTick: s.endTick, length: s.length, state: Array.from(s.state) } as HistoryWireSnapshot;
  for (const c of SNAPSHOT_COLUMNS) snapshot[c] = Array.from(s[c], round);
  return { type: 'history', snapshot, events: payload.events, stats: payload.stats };
}

export function decodeHistory(msg: HistoryWireMsg): HistoryMsg {
  const w = msg.snapshot;
  const snapshot = { endTick: w.endTick, length: w.length, state: Uint8Array.from(w.state) } as HistorySnapshot;
  for (const c of SNAPSHOT_COLUMNS) snapshot[c] = Float32Array.from(w[c], (v) => (v === null ? Number.NaN : v));
  return { type: 'history', snapshot, events: msg.events, stats: msg.stats };
}

export function isHistoryMsg(msg: unknown): msg is HistoryWireMsg {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  const snap = m.snapshot as Record<string, unknown> | null | undefined;
  return (
    m.type === 'history' &&
    typeof snap === 'object' &&
    snap !== null &&
    typeof snap.endTick === 'number' &&
    typeof snap.length === 'number' &&
    SNAPSHOT_COLUMNS.every((c) => Array.isArray(snap[c]) && (snap[c] as unknown[]).length === snap.length) &&
    Array.isArray(snap.state) &&
    Array.isArray(m.events) &&
    typeof m.stats === 'object' &&
    m.stats !== null
  );
}

export function isPortSettingsMsg(msg: unknown): msg is PortSettingsMsg {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  return m.type === 'settings' && typeof m.settings === 'object' && m.settings !== null;
}

/** Engine snapshot -> frame for clients (offscreen and the tour's demo mode). */
export function toFrame(snapshot: MeterSnapshot): MeterFrameMsg {
  return {
    type: 'meter',
    input: snapshot.input,
    output: snapshot.output,
    leveler: snapshot.leveler,
    dynamics: snapshot.dynamics,
    tick: snapshot.tick,
    targetLufs: snapshot.targetLufs,
    events: snapshot.events,
    stats: snapshot.stats,
  };
}
