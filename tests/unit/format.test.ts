import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLocale, t } from '../../src/shared/i18n';
import {
  STATE_KEYS,
  formatSpread,
  formatDb,
  formatDuration,
  formatDynamics,
  formatLeveler,
  formatLoudness,
  formatLu,
  formatLufs,
  formatReduction,
  formatSigned,
} from '../../src/ui/format';
import { LEVELER_STATE_CODES } from '../../src/dsp/analysis/history-buffer';

describe('format (ru)', () => {
  beforeEach(() => setLocale('ru'));
  afterEach(() => setLocale('en'));

  it('formats levels with a unicode minus and handles silence', () => {
    expect(formatDb(-23.04)).toBe('−23.0');
    expect(formatDb(-100)).toBe('тишина');
    expect(formatLufs(-18.25)).toBe('−18.3');
    expect(formatLufs(-100)).toBe('—');
  });

  it('formats LU and signed gain', () => {
    expect(formatLu(null)).toBe('—');
    expect(formatLu(7.46)).toBe('7.5');
    expect(formatSigned(9.24)).toBe('+9.2');
    expect(formatSigned(-3.06)).toBe('−3.1');
    expect(formatSigned(0.02)).toBe('0.0');
    expect(formatSigned(-0.02)).toBe('0.0');
  });

  it('formats loudness, leveler and dynamics lines', () => {
    expect(
      formatLoudness({ momentaryLufs: -23.1, shortTermLufs: -24, programLufs: -24.5, lraLu: 6.2 }),
    ).toBe('M −23.1 · S −24.0 · P −24.5 LUFS · LRA 6.2 LU');
    expect(formatLeveler({ gainDb: 9.2, state: 'fast-lock' })).toBe('Усиление +9.2 дБ · быстрый старт');
    expect(formatReduction(0.01)).toBe('0.0');
    expect(formatReduction(2.34)).toBe('−2.3');
    expect(formatDynamics({ compressorGrDb: 2.34, limiterGrDb: 0 })).toBe('Компрессор −2.3 дБ · лимитер 0.0 дБ');
  });

  it('formats durations as m:ss and h:mm:ss', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(65.4)).toBe('1:05');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(-5)).toBe('0:00');
  });

  it('has a label for every leveler state used in history encoding', () => {
    for (const state of LEVELER_STATE_CODES) expect(t(STATE_KEYS[state]).length).toBeGreaterThan(3);
  });

  it('formats the spread line', () => {
    expect(formatSpread({ videos: [], inputSpreadLu: null, outputSpreadLu: null })).toContain('нужно хотя бы два видео');
    expect(formatSpread({ videos: [], inputSpreadLu: 12.34, outputSpreadLu: 1.06 })).toBe(
      'Разброс громкости между видео: выход 1.1 LU (вход 12.3 LU)',
    );
  });
});

describe('format (en)', () => {
  it('uses English words and the same numbers', () => {
    expect(formatDb(-100)).toBe('silence');
    expect(formatLeveler({ gainDb: -3.06, state: 'guard' })).toBe('Gain −3.1 dB · loud-sound guard');
    expect(formatDynamics({ compressorGrDb: 0, limiterGrDb: 1.2 })).toBe('Compressor 0.0 dB · limiter −1.2 dB');
    expect(formatSpread({ videos: [], inputSpreadLu: 9, outputSpreadLu: 0.5 })).toBe(
      'Loudness spread between videos: output 0.5 LU (input 9.0 LU)',
    );
  });
});
