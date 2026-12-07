/**
 * Общая оболочка страниц интерфейса (popup, side panel, страница приветствия):
 *  - настройки интерфейса (тема, язык, доступность) применяются синхронно по зеркалу
 *    в localStorage, затем сверяются с chrome.storage.local и дальше синхронизируются
 *    между всеми открытыми страницами;
 *  - перевод статичной разметки (applyI18n) и снятие класса i18n-pending.
 * Элементы управления настройками — в prefs-form.ts.
 */
import { applyI18n, browserLanguage, onLocaleChange, resolveLocale, setLocale } from '../shared/i18n';
import type { UiPrefs } from '../shared/prefs';
import { prefsStore, type StoredValue } from '../shared/storage';
import { applyAppearance, readPrefsMirror, writePrefsMirror } from './theme';

export interface Shell {
  readonly prefs: UiPrefs;
  /** Изменить и сохранить настройки (применяются сразу). */
  setPrefs(next: UiPrefs): Promise<void>;
  /** Подписка на любое изменение настроек (с этой или другой страницы). */
  onChange(cb: (prefs: UiPrefs) => void): () => void;
}

export interface ShellOptions {
  store?: StoredValue<UiPrefs>;
  doc?: Document;
}

export async function startShell({ store = prefsStore(), doc = document }: ShellOptions = {}): Promise<Shell> {
  let prefs = readPrefsMirror();
  const listeners = new Set<(prefs: UiPrefs) => void>();

  const apply = (next: UiPrefs): void => {
    prefs = next;
    applyAppearance(next, doc);
    writePrefsMirror(next);
    setLocale(resolveLocale(next.lang, browserLanguage()));
    applyI18n(doc); // и при первом вызове, когда язык не сменился
    for (const cb of listeners) cb(next);
  };

  // Смена языка из любого места: переводим статичную разметку заново.
  onLocaleChange(() => applyI18n(doc));

  apply(prefs);
  doc.documentElement.classList.remove('i18n-pending');

  // Источник истины — chrome.storage.local; зеркало могло отстать (очистка, другой профиль).
  try {
    const stored = await store.load();
    if (JSON.stringify(stored) !== JSON.stringify(prefs)) apply(stored);
  } catch {
    // storage недоступен — остаёмся на зеркале
  }
  store.watch((next) => {
    if (JSON.stringify(next) !== JSON.stringify(prefs)) apply(next);
  });

  return {
    get prefs() {
      return prefs;
    },
    async setPrefs(next) {
      apply(next);
      await store.save(next);
    },
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
