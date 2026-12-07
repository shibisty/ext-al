/**
 * Логика service worker без привязки к chrome.*: кто сейчас обрабатывается,
 * старт / стоп захвата, пересылка событий страницы в offscreen.
 *
 * Все действия над захватом идут по очереди (serial): start, stop, закрытие вкладки
 * и конец захвата не должны пересекаться на await. Платформа (offscreen document,
 * storage.session) внедряется — в тестах подставляются подделки.
 */
import type { OffscreenMessage, Result, StateResponse } from '../shared/messages';
import { createSerialQueue } from '../shared/serial-queue';
import type { MediaEventKind, Settings } from '../shared/types';

export interface OffscreenPort {
  exists(): Promise<boolean>;
  /** Создать документ, если его нет (защищено от гонки двух вызовов). */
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
  /** Событие от content script; учитывается только для обрабатываемой вкладки. */
  mediaEvent(senderTabId: number | undefined, event: MediaEventKind): Promise<Result>;
  /** Треки захвата завершились (вкладка закрыта или перезагружена). */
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
          // документ мог не успеть подписаться на сообщения — всё равно закрываем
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

  /** Вкладка из состояния, если offscreen document действительно жив. */
  async function liveTabId(): Promise<number | null> {
    const tabId = await state.get();
    if (tabId === null) return null;
    // Документ мог закрыться без нас (сбой процесса, ручное закрытие): состояние чистим,
    // иначе popup показывал бы «обрабатывается», а звука не было бы.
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
        // offscreen закрывается — событие уже не нужно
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
