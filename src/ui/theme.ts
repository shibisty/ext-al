/**
 * Page appearance: theme, text size, contrast, motion, graph palette.
 *
 * Everything is expressed as attributes on <html>, and styles.css picks colours and sizes:
 *   data-theme      system | light | dark      (color-scheme + light-dark())
 *   data-text-size  normal | large | larger    (--scale)
 *   data-contrast   normal | high
 *   data-motion     system | reduce | full
 *   data-palette    standard | cvd
 * Before the first paint theme-init.ts sets the attributes from the settings mirror in
 * localStorage, so there is no flash of the “wrong” theme or size.
 */
import { PREFS_MIRROR_KEY, TEXT_SCALE, normalizePrefs, type ThemePref, type UiPrefs } from '../shared/prefs';

/** <html> attributes that colours and sizes depend on. */
export const APPEARANCE_ATTRS = ['data-theme', 'data-text-size', 'data-contrast', 'data-motion', 'data-palette'] as const;

export function applyAppearance(prefs: UiPrefs, doc: Document = document): void {
  const root = doc.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.textSize = prefs.textSize;
  root.dataset.contrast = prefs.contrast;
  root.dataset.motion = prefs.motion;
  root.dataset.palette = prefs.palette;
}

/** Synchronous: settings from the mirror (or the defaults). */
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
    // localStorage may be unavailable — the settings will simply apply a bit later
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Resulting colour scheme, taking the system theme into account. */
export function effectiveScheme(theme: ThemePref, prefersDark: boolean): 'light' | 'dark' {
  return theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;
}

/** Whether to reduce motion: an explicit choice or the system setting. */
export function prefersReducedMotion(doc: Document = document): boolean {
  const motion = doc.documentElement.dataset.motion;
  if (motion === 'reduce') return true;
  if (motion === 'full') return false;
  return doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** Text size multiplier for things not drawn by CSS (graph labels). */
export function textScale(doc: Document = document): number {
  const size = doc.documentElement.dataset.textSize;
  return size === 'large' || size === 'larger' ? TEXT_SCALE[size] : 1;
}

export function isHighContrast(doc: Document = document): boolean {
  return doc.documentElement.dataset.contrast === 'high';
}

/**
 * Calls cb when the appearance changes: any of APPEARANCE_ATTRS or the system
 * prefers-color-scheme / prefers-reduced-motion. Needed by the canvas graph, which does not
 * repaint itself.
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
 * Values of CSS colour variables as computed by the browser. getPropertyValue() would return
 * the raw text “light-dark(…, …)”, which canvas does not understand, so the colour
 * is read through a hidden probe element.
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
