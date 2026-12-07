/**
 * Типизированные значения в chrome.storage: загрузка с нормализацией, запись и
 * подписка на изменения (в том числе из другой страницы расширения).
 */
import { normalizeOnboarding, normalizePrefs, type OnboardingState, type UiPrefs } from './prefs';
import { normalizeSettings } from './settings';
import type { Settings } from './types';

/** Нужное подмножество chrome.storage.StorageArea (в тестах — подделка). */
export interface StorageAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
  onChanged: {
    addListener(cb: (changes: Record<string, { newValue?: unknown }>) => void): void;
    removeListener(cb: (changes: Record<string, { newValue?: unknown }>) => void): void;
  };
}

export class StoredValue<T> {
  constructor(
    private readonly area: StorageAreaLike,
    readonly key: string,
    private readonly normalize: (raw: unknown) => T,
  ) {}

  async load(): Promise<T> {
    const data = await this.area.get(this.key);
    return this.normalize(data[this.key]);
  }

  save(value: T): Promise<void> {
    return value === null || value === undefined ? this.area.remove(this.key) : this.area.set({ [this.key]: value });
  }

  /** Вызывает cb при каждом изменении значения. Возвращает функцию отписки. */
  watch(cb: (value: T) => void): () => void {
    const listener = (changes: Record<string, { newValue?: unknown }>) => {
      const change = changes[this.key];
      if (change) cb(this.normalize(change.newValue));
    };
    this.area.onChanged.addListener(listener);
    return () => this.area.onChanged.removeListener(listener);
  }
}

const asTabId = (raw: unknown): number | null => (typeof raw === 'number' ? raw : null);

export const SETTINGS_KEY = 'settings';
export const ONBOARDING_KEY = 'onboarding';
export const PREFS_KEY = 'prefs';
export const ACTIVE_TAB_KEY = 'activeTabId';

const local = () => chrome.storage.local as unknown as StorageAreaLike;
const session = () => chrome.storage.session as unknown as StorageAreaLike;

/** Настройки звука: popup и боковая панель (у offscreen нет доступа к storage). */
export const settingsStore = (area: StorageAreaLike = local()) => new StoredValue<Settings>(area, SETTINGS_KEY, normalizeSettings);
/** Тема и язык интерфейса. */
export const prefsStore = (area: StorageAreaLike = local()) => new StoredValue<UiPrefs>(area, PREFS_KEY, normalizePrefs);
/**
 * Вкладка, звук которой сейчас обрабатывается (null — обработка выключена).
 * Пишет только service worker; storage.session переживает его перезапуск, а UI
 * подписывается на изменения вместо опроса.
 */
export const activeTabStore = (area: StorageAreaLike = session()) => new StoredValue<number | null>(area, ACTIVE_TAB_KEY, asTabId);
/** Пройдены ли мастер первого запуска и тур. */
export const onboardingStore = (area: StorageAreaLike = local()) =>
  new StoredValue<OnboardingState>(area, ONBOARDING_KEY, normalizeOnboarding);

/**
 * Хранилище в памяти: демо-режим тура меняет настройки звука, не трогая настоящие.
 * Подписчики уведомляются асинхронно, как в chrome.storage.
 */
export class MemoryStorageArea implements StorageAreaLike {
  private readonly data = new Map<string, unknown>();
  private readonly listeners = new Set<(changes: Record<string, { newValue?: unknown }>) => void>();

  async get(key: string): Promise<Record<string, unknown>> {
    return this.data.has(key) ? { [key]: structuredClone(this.data.get(key)) } : {};
  }

  async set(items: Record<string, unknown>): Promise<void> {
    const changes: Record<string, { newValue?: unknown }> = {};
    for (const [k, v] of Object.entries(items)) {
      this.data.set(k, structuredClone(v));
      changes[k] = { newValue: structuredClone(v) };
    }
    this.emit(changes);
  }

  async remove(key: string): Promise<void> {
    if (!this.data.delete(key)) return;
    this.emit({ [key]: {} });
  }

  readonly onChanged = {
    addListener: (cb: (changes: Record<string, { newValue?: unknown }>) => void) => void this.listeners.add(cb),
    removeListener: (cb: (changes: Record<string, { newValue?: unknown }>) => void) => void this.listeners.delete(cb),
  };

  private emit(changes: Record<string, { newValue?: unknown }>): void {
    setTimeout(() => {
      for (const cb of [...this.listeners]) cb(changes);
    }, 0);
  }
}
