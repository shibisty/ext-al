/**
 * Interface settings (not audio): theme, language and accessibility. Shared by all
 * extension pages. Stored in chrome.storage.local (key `prefs`) and mirrored to
 * localStorage (key PREFS_MIRROR_KEY) so that theme-init.js can apply them before
 * the first paint.
 */
export const THEME_PREFS = ['system', 'light', 'dark'] as const;
export const LANG_PREFS = ['auto', 'en', 'ru'] as const;
/** Text size: 100 % / 115 % / 130 %. */
export const TEXT_SIZE_PREFS = ['normal', 'large', 'larger'] as const;
export const CONTRAST_PREFS = ['normal', 'high'] as const;
/** Motion: as in the system (prefers-reduced-motion) / reduce / unrestricted. */
export const MOTION_PREFS = ['system', 'reduce', 'full'] as const;
/** Graph colours: standard / distinguishable with colour vision deficiency (Okabe–Ito). */
export const PALETTE_PREFS = ['standard', 'cvd'] as const;

export type ThemePref = (typeof THEME_PREFS)[number];
export type LangPref = (typeof LANG_PREFS)[number];
export type TextSizePref = (typeof TEXT_SIZE_PREFS)[number];
export type ContrastPref = (typeof CONTRAST_PREFS)[number];
export type MotionPref = (typeof MOTION_PREFS)[number];
export type PalettePref = (typeof PALETTE_PREFS)[number];

export interface UiPrefs {
  theme: ThemePref;
  lang: LangPref;
  textSize: TextSizePref;
  contrast: ContrastPref;
  motion: MotionPref;
  palette: PalettePref;
  /** Announce leveler state changes to screen readers (aria-live). */
  announce: boolean;
}

export const DEFAULT_PREFS: UiPrefs = {
  theme: 'system',
  lang: 'auto',
  textSize: 'normal',
  contrast: 'normal',
  motion: 'system',
  palette: 'standard',
  announce: false,
};

/** localStorage mirror key (read by theme-init.ts). */
export const PREFS_MIRROR_KEY = 'audio-leveler:prefs';

/** Text size multiplier for CSS (--scale) and graph labels. */
export const TEXT_SCALE: Record<TextSizePref, number> = { normal: 1, large: 1.15, larger: 1.3 };

function pick<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return allowed.find((x) => x === value) ?? fallback;
}

export function normalizePrefs(value: unknown): UiPrefs {
  const v = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return {
    theme: pick(THEME_PREFS, v.theme, DEFAULT_PREFS.theme),
    lang: pick(LANG_PREFS, v.lang, DEFAULT_PREFS.lang),
    textSize: pick(TEXT_SIZE_PREFS, v.textSize, DEFAULT_PREFS.textSize),
    contrast: pick(CONTRAST_PREFS, v.contrast, DEFAULT_PREFS.contrast),
    motion: pick(MOTION_PREFS, v.motion, DEFAULT_PREFS.motion),
    palette: pick(PALETTE_PREFS, v.palette, DEFAULT_PREFS.palette),
    announce: typeof v.announce === 'boolean' ? v.announce : DEFAULT_PREFS.announce,
  };
}

/** First-run state: whether the accessibility settings and the tour have been completed. */
export interface OnboardingState {
  /** The first-run wizard (accessibility → tour → ready) was completed or skipped. */
  welcomeDone: boolean;
  /** The tour of the extension window was completed or skipped. */
  tourDone: boolean;
}

export const DEFAULT_ONBOARDING: OnboardingState = { welcomeDone: false, tourDone: false };

export function normalizeOnboarding(value: unknown): OnboardingState {
  const v = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return { welcomeDone: v.welcomeDone === true, tourDone: v.tourDone === true };
}
