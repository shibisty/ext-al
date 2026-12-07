/**
 * Внешний вид страниц: тема, размер текста, контраст, движение, палитра графика.
 *
 * Всё выражается атрибутами на <html>, а styles.css уже выбирает цвета и размеры:
 *   data-theme      system | light | dark      (color-scheme + light-dark())
 *   data-text-size  normal | large | larger    (--scale)
 *   data-contrast   normal | high
 *   data-motion     system | reduce | full
 *   data-palette    standard | cvd
 * До первой отрисовки атрибуты ставит theme-init.ts по зеркалу настроек в
 * localStorage, поэтому вспышки «не той» темы и размера нет.
 */
import { PREFS_MIRROR_KEY, TEXT_SCALE, normalizePrefs, type ThemePref, type UiPrefs } from '../shared/prefs';

/** Атрибуты <html>, от которых зависят цвета и размеры. */
export const APPEARANCE_ATTRS = ['data-theme', 'data-text-size', 'data-contrast', 'data-motion', 'data-palette'] as const;

export function applyAppearance(prefs: UiPrefs, doc: Document = document): void {
  const root = doc.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.textSize = prefs.textSize;
  root.dataset.contrast = prefs.contrast;
  root.dataset.motion = prefs.motion;
  root.dataset.palette = prefs.palette;
}

/** Синхронно: настройки из зеркала (или значения по умолчанию). */
export function readPrefsMirror(storage: Pick<Storage, 'getItem'> | null = safeLocalStorage()): UiPrefs {
  try {
    const raw = storage?.getItem(PREFS_MIRROR_KEY);
    return normalizePrefs(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizePrefs(null);
  }
}

export function writePrefsMirror(prefs: UiPrefs, storage: Pick<Storage, 'setItem'> | null = safeLocalStorage()): void {
  try {
    storage?.setItem(PREFS_MIRROR_KEY, JSON.stringify(prefs));
  } catch {
    // localStorage может быть недоступен — настройки просто применятся чуть позже
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Итоговая схема с учётом системной темы. */
export function effectiveScheme(theme: ThemePref, prefersDark: boolean): 'light' | 'dark' {
  return theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;
}

/** Уменьшать ли движение: явный выбор или системная настройка. */
export function prefersReducedMotion(doc: Document = document): boolean {
  const motion = doc.documentElement.dataset.motion;
  if (motion === 'reduce') return true;
  if (motion === 'full') return false;
  return doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** Множитель размера текста для того, что рисуется не CSS (подписи графика). */
export function textScale(doc: Document = document): number {
  const size = doc.documentElement.dataset.textSize;
  return size === 'large' || size === 'larger' ? TEXT_SCALE[size] : 1;
}

export function isHighContrast(doc: Document = document): boolean {
  return doc.documentElement.dataset.contrast === 'high';
}

/**
 * Вызывает cb, когда меняется внешний вид: любой из APPEARANCE_ATTRS или системные
 * prefers-color-scheme / prefers-reduced-motion. Нужен canvas-графику, который не
 * перекрашивается сам.
 */
export function onThemeChange(cb: () => void, doc: Document = document): () => void {
  const view = doc.defaultView;
  const queries = ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)']
    .map((q) => view?.matchMedia?.(q))
    .filter((m): m is MediaQueryList => Boolean(m));
  for (const m of queries) m.addEventListener('change', cb);
  const observer = view ? new view.MutationObserver(cb) : null;
  observer?.observe(doc.documentElement, { attributes: true, attributeFilter: [...APPEARANCE_ATTRS] });
  return () => {
    for (const m of queries) m.removeEventListener('change', cb);
    observer?.disconnect();
  };
}

/**
 * Значения CSS-переменных цвета, вычисленные браузером. getPropertyValue() вернул бы
 * исходный текст «light-dark(…, …)», который canvas не понимает, поэтому цвет
 * читается через скрытый элемент-пробник.
 */
export function resolveColors<K extends string>(host: Element, vars: Record<K, string>): Record<K, string> {
  const doc = host.ownerDocument;
  const probe = doc.createElement('span');
  probe.style.display = 'none';
  (host.parentElement ?? doc.body).append(probe);
  const out = {} as Record<K, string>;
  for (const key of Object.keys(vars) as K[]) {
    probe.style.color = '';
    probe.style.color = `var(${vars[key]})`;
    out[key] = doc.defaultView?.getComputedStyle(probe).color || '';
  }
  probe.remove();
  return out;
}
