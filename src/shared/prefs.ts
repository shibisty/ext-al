/**
 * Настройки интерфейса (не звука): тема, язык и доступность. Общие для всех страниц
 * расширения. Хранятся в chrome.storage.local (ключ `prefs`) и дублируются в
 * localStorage (ключ PREFS_MIRROR_KEY), чтобы theme-init.js успел применить их до
 * первой отрисовки.
 */
export const THEME_PREFS = ['system', 'light', 'dark'] as const;
export const LANG_PREFS = ['auto', 'en', 'ru'] as const;
/** Размер текста: 100 % / 115 % / 130 %. */
export const TEXT_SIZE_PREFS = ['normal', 'large', 'larger'] as const;
export const CONTRAST_PREFS = ['normal', 'high'] as const;
/** Движение: как в системе (prefers-reduced-motion) / уменьшить / не ограничивать. */
export const MOTION_PREFS = ['system', 'reduce', 'full'] as const;
/** Цвета графика: обычные / различимые при нарушениях цветового зрения (Okabe–Ito). */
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
  /** Озвучивать смену состояния выравнивателя экранному диктору (aria-live). */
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

/** Ключ зеркала в localStorage (его читает theme-init.ts). */
export const PREFS_MIRROR_KEY = 'audio-leveler:prefs';

/** Множитель размера текста для CSS (--scale) и подписей графика. */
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

/** Состояние первого знакомства: пройдены ли настройки доступности и тур. */
export interface OnboardingState {
  /** Мастер первого запуска (доступность → тур → готово) пройден или пропущен. */
  welcomeDone: boolean;
  /** Тур по окну расширения пройден или пропущен. */
  tourDone: boolean;
}

export const DEFAULT_ONBOARDING: OnboardingState = { welcomeDone: false, tourDone: false };

export function normalizeOnboarding(value: unknown): OnboardingState {
  const v = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return { welcomeDone: v.welcomeDone === true, tourDone: v.tourDone === true };
}
