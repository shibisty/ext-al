import type { CompressorParams } from '../processing/compressor';
import type { LimiterParams } from '../processing/limiter';
import type { LevelerParams } from '../processing/program-leveler';
import type { ModeId } from '../../shared/types';
import { MAXIMUM_MODE } from './maximum-mode';
import type { ModeConfig } from './mode-config';
import { NIGHT_MODE } from './night-mode';
import { NORMAL_MODE } from './normal-mode';

const MODES: Record<ModeId, ModeConfig> = {
  normal: NORMAL_MODE,
  night: NIGHT_MODE,
  maximum: MAXIMUM_MODE,
};

export function getModeConfig(id: ModeId): ModeConfig {
  return MODES[id];
}

export function levelerParamsFor(mode: ModeConfig, targetLufs: number): LevelerParams {
  return { ...mode.leveler, targetLufs };
}

/** Compressor parameters: the threshold is tied to the target. enabled = false — the compressor is transparent. */
export function compressorParamsFor(mode: ModeConfig, targetLufs: number, enabled: boolean): CompressorParams {
  const c = mode.compressor;
  return {
    thresholdLufs: targetLufs + c.thresholdOffsetLu,
    ratio: c.ratio,
    kneeDb: c.kneeDb,
    attackS: c.attackS,
    releaseS: c.releaseS,
    enabled,
  };
}

export function limiterParamsFor(mode: ModeConfig, enabled: boolean): LimiterParams {
  return { ceilingDb: mode.limiter.ceilingDb, releaseS: mode.limiter.releaseS, enabled };
}
