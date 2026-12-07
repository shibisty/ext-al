import type { LevelerTuning } from '../processing/program-leveler';
import type { ModeId } from '../../shared/types';

/**
 * Compressor. The threshold is set relative to the TARGET loudness:
 * threshold = targetLufs + thresholdOffsetLu. A threshold at or above the target
 * only compresses loud excursions above the average; below the target the compressor squashes almost
 * everything and the output level stops converging (see the measurements in README).
 */
export interface CompressorTuning {
  thresholdOffsetLu: number;
  ratio: number;
  kneeDb: number;
  attackS: number;
  releaseS: number;
}

export interface LimiterTuning {
  /** True-peak ceiling, dBTP. */
  ceilingDb: number;
  releaseS: number;
}

export interface ModeConfig {
  id: ModeId;
  label: string;
  /** Program loudness window, s. */
  programWindowS: number;
  leveler: LevelerTuning;
  compressor: CompressorTuning;
  limiter: LimiterTuning;
}

/** Shared parameters; modes override what differs. */
export const BASE_TUNING: LevelerTuning = {
  tauUpS: 15,
  tauDownS: 3,
  fastTauUpS: 0.8,
  fastTauDownS: 0.4,
  maxBoostDb: 12,
  maxCutDb: 24,
  guardMarginLu: 12,
  guardTauS: 0.3,
  guardReleaseS: 2.5,
  deadbandDb: 0.5,
  freezeBelowLufs: -50,
  newMediaFastLockS: 5,
  seekFastLockS: 2,
  trimTauS: 20,
  freshTrimTauS: 4,
  trimMaxDb: 6,
};
