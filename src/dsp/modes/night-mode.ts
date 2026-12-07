import { BASE_TUNING, type ModeConfig } from './mode-config';

/**
 * Ночной режим: громкие выбросы сжимаются заметнее, тихое подтягивается общим
 * подъёмом, потолок пиков низкий (−6 dBTP), гашение громкого быстрое.
 * Замер на синтетике: ≈ 50–65% исходного LRA.
 */
export const NIGHT_MODE: ModeConfig = {
  id: 'night',
  label: 'Night',
  programWindowS: 30,
  leveler: {
    ...BASE_TUNING,
    tauUpS: 20,
    tauDownS: 1,
    maxBoostDb: 15,
    maxCutDb: 30,
    guardMarginLu: 6,
    guardTauS: 0.2,
    guardReleaseS: 3,
    trimTauS: 30,
    trimMaxDb: 10,
  },
  compressor: { thresholdOffsetLu: 1, ratio: 3, kneeDb: 8, attackS: 0.01, releaseS: 0.3 },
  limiter: { ceilingDb: -6, releaseS: 0.15 },
};
