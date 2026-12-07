import type { LevelerTuning } from '../processing/program-leveler';
import type { ModeId } from '../../shared/types';

/**
 * Компрессор. Порог задаётся относительно ЦЕЛЕВОЙ громкости:
 * threshold = targetLufs + thresholdOffsetLu. Порог на уровне цели или выше
 * сжимает только громкие выбросы над средним; ниже цели компрессор давит почти
 * всё, и уровень на выходе перестаёт сходиться (см. замеры в README).
 */
export interface CompressorTuning {
  thresholdOffsetLu: number;
  ratio: number;
  kneeDb: number;
  attackS: number;
  releaseS: number;
}

export interface LimiterTuning {
  /** Потолок true peak, dBTP. */
  ceilingDb: number;
  releaseS: number;
}

export interface ModeConfig {
  id: ModeId;
  label: string;
  /** Окно громкости программы, с. */
  programWindowS: number;
  leveler: LevelerTuning;
  compressor: CompressorTuning;
  limiter: LimiterTuning;
}

/** Общие параметры; режимы переопределяют то, что у них отличается. */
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
