/**
 * Service worker logic without chrome.* dependencies: what is being processed now,
 * capture start / stop, forwarding page events to the offscreen document.
 *
 * All capture actions run in turn (serial): start, stop, tab closing
 * and capture end must not interleave across awaits. The platform (offscreen document,
 * storage.session) is injected — tests substitute fakes.
 */
import type { OffscreenMessage, Result, StateResponse } from '../shared/messages';
import { createSerialQueue } from '../shared/serial-queue';
import type { MediaEventKind, Settings } from '../shared/types';

export interface OffscreenPort {
  exists(): Promise<boolean>;
  /** Create the document if it does not exist (safe against two racing calls). */
  ensure(): Promise<void>;
  close(): Promise<void>;
  send(msg: OffscreenMessage): Promise<Result>;
}

export interface ActiveTabState {
  get(): Promise<number | null>;
  set(tabId: number | null): Promise<void>;
}

export interface CaptureDeps {
  offscreen: OffscreenPort;
  state: ActiveTabState;
}

export interface StartRequest {
  tabId: number;
  streamId: string;
  settings: Settings;
}

export interface CaptureService {
  start(req: StartRequest): Promise<Result>;
  stop(): Promise<Result>;
  getState(): Promise<StateResponse>;
  /** Event from the content script; only counts for the tab being processed. */
  mediaEvent(senderTabId: number | undefined, event: MediaEventKind): Promise<Result>;
  /** Capture tracks ended (the tab was closed or reloaded). */
  captureEnded(tabId: number): Promise<Result>;
  tabRemoved(tabId: number): Promise<void>;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createCaptureService({ offscreen, state }: CaptureDeps): CaptureService {
  const serial = createSerialQueue();

  async function stopNow(): Promise<void> {
    try {
      if (await offscreen.exists()) {
        try {
          await offscreen.send({ target: 'offscreen', type: 'offscreen-stop' });
        } catch {
          // the document may not have subscribed to messages yet — close it anyway
        } finally {
          await offscreen.close();
        }
      }
    } finally {
      await state.set(null);
    }
  }

  async function startNow({ tabId, streamId, settings }: StartRequest): Promise<Result> {
    if ((await state.get()) !== null) await stopNow();
    try {
      await offscreen.ensure();
      const result = await offscreen.send({ target: 'offscreen', type: 'offscreen-start', tabId, streamId, settings });
      if (result.ok) {
        await state.set(tabId);
        return result;
      }
      await stopNow();
      return result;
    } catch (e) {
      await stopNow().catch(() => undefined);
      return { ok: false, error: errorText(e) };
    }
  }

  /** The tab from the state, if the offscreen document is really alive. */
  async function liveTabId(): Promise<number | null> {
    const tabId = await state.get();
    if (tabId === null) return null;
    // The document may have closed without us (process crash, manual close): clear the state,
    // otherwise the popup would show “processing” while there is no sound.
    if (!(await offscreen.exists())) {
      await state.set(null);
      return null;
    }
    return tabId;
  }

  return {
    start: (req) => serial(() => startNow(req)),
    stop: () =>
      serial(async (): Promise<Result> => {
        await stopNow();
        return { ok: true };
      }),
    getState: () => serial(async (): Promise<StateResponse> => ({ ok: true, activeTabId: await liveTabId() })),
    async mediaEvent(senderTabId, event) {
      if (senderTabId === undefined || senderTabId !== (await state.get())) return { ok: true };
      try {
        await offscreen.send({ target: 'offscreen', type: 'media-event', event });
      } catch {
        // offscreen is closing — the event is no longer needed
      }
      return { ok: true };
    },
    captureEnded: (tabId) =>
      serial(async (): Promise<Result> => {
        if ((await state.get()) === tabId) await stopNow();
        return { ok: true };
      }),
    tabRemoved: (tabId) =>
      serial(async () => {
        if ((await state.get()) === tabId) await stopNow();
      }),
  };
}
