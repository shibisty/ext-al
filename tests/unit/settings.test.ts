import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, normalizeSettings } from '../../src/shared/settings';

describe('normalizeSettings', () => {
  it('returns defaults for garbage', () => {
    for (const v of [undefined, null, 42, 'x', [], {}]) expect(normalizeSettings(v)).toEqual(DEFAULT_SETTINGS);
  });
  it('keeps valid values', () => {
    expect(normalizeSettings({ mode: 'night', targetLufs: -23, bypass: true, bypassMatch: false })).toEqual({
      mode: 'night',
      targetLufs: -23,
      bypass: true,
      bypassMatch: false,
    });
  });
  it('rejects unknown modes and non-boolean bypass', () => {
    const s = normalizeSettings({ mode: 'turbo', targetLufs: -20, bypass: 'yes' });
    expect(s.mode).toBe('normal');
    expect(s.bypass).toBe(false);
  });
  it('bypassMatch defaults to true and must be a boolean', () => {
    expect(normalizeSettings({}).bypassMatch).toBe(true);
    expect(normalizeSettings({ bypassMatch: 'no' }).bypassMatch).toBe(true);
  });
  it('rounds the target to 0.1 LU (manual input can be long)', () => {
    expect(normalizeSettings({ targetLufs: -23.456 }).targetLufs).toBe(-23.5);
    expect(normalizeSettings({ targetLufs: -18.04 }).targetLufs).toBe(-18);
  });
  it('clamps the target into a sane range', () => {
    expect(normalizeSettings({ targetLufs: 5 }).targetLufs).toBe(-5);
    expect(normalizeSettings({ targetLufs: -100 }).targetLufs).toBe(-40);
    expect(normalizeSettings({ targetLufs: NaN }).targetLufs).toBe(DEFAULT_SETTINGS.targetLufs);
  });
});
