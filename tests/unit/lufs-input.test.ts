import { describe, expect, it } from 'vitest';
import { clampTarget, formatTargetForInput, parseLufsInput } from '../../src/ui/lufs-input';

describe('parseLufsInput', () => {
  it('parses plain numbers', () => {
    expect(parseLufsInput('-23')).toBe(-23);
    expect(parseLufsInput('-23.5')).toBe(-23.5);
  });
  it('understands the unicode minus and a decimal comma (pasted text)', () => {
    expect(parseLufsInput('−23,5')).toBe(-23.5);
    expect(parseLufsInput('–16')).toBe(-16);
  });
  it('extracts the number from text with units', () => {
    expect(parseLufsInput('-14 LUFS')).toBe(-14);
    expect(parseLufsInput('target: −23.0 LUFS (EBU R128)')).toBe(-23);
    expect(parseLufsInput(' - 18 ')).toBe(-18);
  });
  it('treats a positive number as negative (loudness target is always below 0)', () => {
    expect(parseLufsInput('14')).toBe(-14);
    expect(parseLufsInput('+16')).toBe(-16);
  });
  it('returns null while typing or for junk', () => {
    expect(parseLufsInput('')).toBeNull();
    expect(parseLufsInput('-')).toBeNull();
    expect(parseLufsInput('abc')).toBeNull();
  });
});

describe('clampTarget / formatTargetForInput', () => {
  it('clamps into the allowed range and rounds to 0.1', () => {
    expect(clampTarget(-3)).toBe(-5);
    expect(clampTarget(-90)).toBe(-40);
    expect(clampTarget(-23.04)).toBe(-23);
    expect(clampTarget(-23.06)).toBe(-23.1);
  });
  it('formats without trailing zeros and with an ASCII minus', () => {
    expect(formatTargetForInput(-20)).toBe('-20');
    expect(formatTargetForInput(-23.5)).toBe('-23.5');
    expect(formatTargetForInput(-23.04)).toBe('-23');
  });
});
