import { BASE_TUNING, type ModeConfig } from './mode-config';

/**
 * Стандартное выравнивание: плавно, динамика внутри видео сохраняется.
 * Замер на синтетике: ≈ 75–80% исходного LRA.
 */
export const NORMAL_MODE: ModeConfig = {
  id: 'normal',
  label: 'Normal',
  programWindowS: 20,
  leveler: { ...BASE_TUNING },
  compressor: { thresholdOffsetLu: 0, ratio: 1.5, kneeDb: 6, attackS: 0.02, releaseS: 0.4 },
  limiter: { ceilingDb: -1, releaseS: 0.1 },
};
