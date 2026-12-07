/**
 * Shared shell of the interface pages (popup, side panel, welcome page):
 *  - interface settings (theme, language, accessibility) are applied synchronously from the
 *    localStorage mirror, then checked against chrome.storage.local and kept in sync
 *    across all open pages;
 *  - translation of static markup (applyI18n) and removal of the i18n-pending class.
 * The controls for these settings are in prefs-form.ts.
 */
import { applyI18n, browserLanguage, onLocaleChange, resolveLocale, setLocale } from '../shared/i18n';
import type { UiPrefs } from '../shared/prefs';
import { prefsStore, type StoredValue } from '../shared/storage';
import { applyAppearance, readPrefsMirror, writePrefsMirror } from './theme';

export interface Shell {
  readonly prefs: UiPrefs;
  /** Change and save the settings (applied at once). */
  setPrefs(next: UiPrefs): Promise<void>;
  /** Subscribe to any settings change (from this or another page). */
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
    applyI18n(doc); // also on the first call, when the language has not changed
    for (const cb of listeners) cb(next);
  };

  // Language change from anywhere: translate the static markup again.
  onLocaleChange(() => applyI18n(doc));

  apply(prefs);
  doc.documentElement.classList.remove('i18n-pending');

  // The source of truth is chrome.storage.local; the mirror may be stale (cleared, another profile).
  try {
    const stored = await store.load();
    if (JSON.stringify(stored) !== JSON.stringify(prefs)) apply(stored);
  } catch {
    // storage unavailable — stay with the mirror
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
