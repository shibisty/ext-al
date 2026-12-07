import { BASE_TUNING, type ModeConfig } from './mode-config';

/**
 * Maximum leveling: short window, fast reactions, strong compression.
 * Measured on synthetic audio: ≈ 40–45% of the original LRA (the 30% goal is out of reach
 * without squashing the whole signal, see README).
 */
export const MAXIMUM_MODE: ModeConfig = {
  id: 'maximum',
  label: 'Maximum',
  programWindowS: 10,
  leveler: {
    ...BASE_TUNING,
    tauUpS: 10,
    tauDownS: 0.5,
    maxBoostDb: 18,
    maxCutDb: 30,
    guardMarginLu: 4,
    guardTauS: 0.15,
    guardReleaseS: 2,
    trimTauS: 10,
    freshTrimTauS: 3,
    trimMaxDb: 12,
  },
  compressor: { thresholdOffsetLu: 2, ratio: 5, kneeDb: 10, attackS: 0.005, releaseS: 0.25 },
  limiter: { ceilingDb: -3, releaseS: 0.1 },
};
