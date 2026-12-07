/**
 * Interface localisation: en (reference) and ru. The language is chosen in the interface
 * settings (auto — from the browser language) and switches on the fly without reloading.
 *
 * Static markup is tagged with attributes and translated by applyI18n():
 *   data-i18n="key"            — textContent
 *   data-i18n-title="key"      — title
 *   data-i18n-aria-label="key" — aria-label
 */
import type { LangPref } from '../prefs';
import { en, type I18nKey } from './en';
import { ru } from './ru';

export type { I18nKey } from './en';
export type Locale = 'en' | 'ru';
export const LOCALES: readonly Locale[] = ['en', 'ru'];

export const DICTIONARIES: Record<Locale, Record<I18nKey, string>> = { en, ru };

/** Language names are written in the languages themselves: that is how people look for them. */
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', ru: 'Русский' }; // i18n-ok

let current: Locale = 'en';
const listeners = new Set<(locale: Locale) => void>();

/** auto → browser language (ru/uk/be → Russian, anything else → English). */
export function resolveLocale(pref: LangPref, uiLanguage: string): Locale {
  if (pref !== 'auto') return pref;
  const base = uiLanguage.toLowerCase().split(/[-_]/)[0] ?? '';
  return ['ru', 'uk', 'be'].includes(base) ? 'ru' : 'en';
}

export function browserLanguage(): string {
  try {
    return chrome.i18n.getUILanguage();
  } catch {
    return typeof navigator === 'undefined' ? 'en' : navigator.language;
  }
}

export function getLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale): void {
  if (locale === current) return;
  current = locale;
  for (const cb of listeners) cb(locale);
}

/** Subscribe to language changes. Returns an unsubscribe function. */
export function onLocaleChange(cb: (locale: Locale) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function t(key: I18nKey, params?: Record<string, string | number>): string {
  const template = DICTIONARIES[current][key] ?? en[key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
}

const ATTRS: readonly [string, (el: Element, text: string) => void][] = [
  ['data-i18n', (el, text) => (el.textContent = text)],
  ['data-i18n-title', (el, text) => el.setAttribute('title', text)],
  ['data-i18n-aria-label', (el, text) => el.setAttribute('aria-label', text)],
];

export function isI18nKey(value: string | null | undefined): value is I18nKey {
  return typeof value === 'string' && Object.hasOwn(en, value);
}

/** Translates tagged elements inside root (including root itself) and sets lang on <html>. */
export function applyI18n(root: Document | Element = document): void {
  for (const [attr, apply] of ATTRS) {
    const nodes = [...root.querySelectorAll(`[${attr}]`)];
    if (root instanceof Element && root.hasAttribute(attr)) nodes.unshift(root);
    for (const el of nodes) {
      const key = el.getAttribute(attr);
      if (isI18nKey(key)) apply(el, t(key));
    }
  }
  const doc = root instanceof Document ? root : root.ownerDocument;
  doc.documentElement.lang = current;
}
