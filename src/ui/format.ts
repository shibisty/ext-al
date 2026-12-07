/** Форматирование чисел для popup и side panel. Юникодный минус «−» только для показа. */
import { t, type I18nKey } from '../shared/i18n';
import type { DynamicsStatus, LevelerState, LevelerStatus, LoudnessReading, SessionStatsSnapshot } from '../shared/types';

export function formatDb(db: number): string {
  return db <= -99 ? t('fmt.silence') : db.toFixed(1).replace('-', '−');
}

export function formatLufs(lufs: number): string {
  return lufs <= -99 ? '—' : lufs.toFixed(1).replace('-', '−');
}

/** Значение в LU: «—» для null. */
export function formatLu(value: number | null): string {
  return value === null ? '—' : value.toFixed(1);
}

/** Со знаком: «+9.2», «−3.1», «0.0». */
export function formatSigned(db: number): string {
  const abs = Math.abs(db).toFixed(1);
  if (Number.parseFloat(abs) === 0) return '0.0';
  return `${db > 0 ? '+' : '−'}${abs}`;
}

export function formatLoudness(l: LoudnessReading): string {
  return t('fmt.loudness', {
    m: formatLufs(l.momentaryLufs),
    s: formatLufs(l.shortTermLufs),
    p: formatLufs(l.programLufs),
    lra: formatLu(l.lraLu),
  });
}

/** Ключ строки для каждого состояния: компилятор проверит, что ни одно не забыто. */
export const STATE_KEYS: Record<LevelerState, I18nKey> = {
  tracking: 'state.tracking',
  'fast-lock': 'state.fast-lock',
  frozen: 'state.frozen',
  guard: 'state.guard',
  bypass: 'state.bypass',
  'bypass-matched': 'state.bypass-matched',
};

export function formatLeveler(l: LevelerStatus): string {
  return t('fmt.leveler', { gain: formatSigned(l.gainDb), state: t(STATE_KEYS[l.state]) });
}

export function formatReduction(db: number): string {
  return db < 0.05 ? '0.0' : `−${db.toFixed(1)}`;
}

export function formatDynamics(d: DynamicsStatus): string {
  return t('fmt.dynamics', { comp: formatReduction(d.compressorGrDb), lim: formatReduction(d.limiterGrDb) });
}

/** «м:сс» или «ч:мм:сс». */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Строка о разбросе громкости между видео (главная метрика качества выравнивания). */
export function formatSpread(stats: SessionStatsSnapshot): string {
  if (stats.outputSpreadLu === null || stats.inputSpreadLu === null) return t('fmt.spreadPending');
  return t('fmt.spread', { out: formatLu(stats.outputSpreadLu), in: formatLu(stats.inputSpreadLu) });
}
