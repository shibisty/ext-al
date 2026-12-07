// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PREFS_MIRROR_KEY } from '../../src/shared/prefs';
import { onThemeChange, resolveColors } from '../../src/ui/theme';

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.className = '';
});

describe('theme-init', () => {
  it('applies the mirrored theme before the app and hides untranslated text', async () => {
    localStorage.setItem(PREFS_MIRROR_KEY, JSON.stringify({ theme: 'dark', lang: 'ru' }));
    await import('../../src/ui/theme-init');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.classList.contains('i18n-pending')).toBe(true);
  });

  it('falls back to the system theme and never leaves the page hidden', async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem(PREFS_MIRROR_KEY, '{oops');
      await import('../../src/ui/theme-init');
      expect(document.documentElement.dataset.theme).toBe('system');
      vi.advanceTimersByTime(1000);
      expect(document.documentElement.classList.contains('i18n-pending')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('theme helpers', () => {
  it('onThemeChange fires when data-theme changes', async () => {
    const cb = vi.fn();
    const off = onThemeChange(cb);
    document.documentElement.dataset.theme = 'light';
    await new Promise((r) => setTimeout(r, 0));
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    document.documentElement.dataset.theme = 'dark';
    await new Promise((r) => setTimeout(r, 0));
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('resolveColors reads computed colors through a probe and cleans up', () => {
    document.body.innerHTML = '<div style="--accent: rgb(1, 2, 3)"><canvas></canvas></div>';
    const canvas = document.querySelector('canvas')!;
    expect(resolveColors(canvas, { accent: '--accent' }).accent).toBe('rgb(1, 2, 3)');
    expect(document.querySelectorAll('span')).toHaveLength(0);
  });
});
