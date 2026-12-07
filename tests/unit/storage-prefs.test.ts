import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, normalizeOnboarding, normalizePrefs, PREFS_MIRROR_KEY } from '../../src/shared/prefs';
import { activeTabStore, prefsStore, settingsStore } from '../../src/shared/storage';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { effectiveScheme, readPrefsMirror, writePrefsMirror } from '../../src/ui/theme';
import { FakeStorageArea, flush } from '../helpers/fake-chrome';

describe('StoredValue', () => {
  it('loads defaults for a missing or broken value and normalises', async () => {
    const area = new FakeStorageArea();
    expect(await settingsStore(area).load()).toEqual(DEFAULT_SETTINGS);
    area.data.settings = { mode: 'night', targetLufs: -123 };
    expect(await settingsStore(area).load()).toEqual({ ...DEFAULT_SETTINGS, mode: 'night', targetLufs: -40 });
    area.data.prefs = 'nonsense';
    expect(await prefsStore(area).load()).toEqual(DEFAULT_PREFS);
  });

  it('watch() sees changes of its key only, unsubscribes', async () => {
    const area = new FakeStorageArea();
    const seen: unknown[] = [];
    const off = prefsStore(area).watch((v) => seen.push(v));
    await area.set({ other: 1 });
    await prefsStore(area).save({ ...DEFAULT_PREFS, theme: 'dark', lang: 'ru' });
    await flush();
    expect(seen).toEqual([{ ...DEFAULT_PREFS, theme: 'dark', lang: 'ru' }]);
    off();
    await prefsStore(area).save({ ...DEFAULT_PREFS, theme: 'light', lang: 'ru' });
    await flush();
    expect(seen).toHaveLength(1);
  });

  it('active tab: null removes the key, numbers round-trip', async () => {
    const area = new FakeStorageArea();
    const store = activeTabStore(area);
    await store.save(12);
    expect(await store.load()).toBe(12);
    await store.save(null);
    expect('activeTabId' in area.data).toBe(false);
    expect(await store.load()).toBeNull();
  });
});

describe('prefs', () => {
  it('normalises theme, language and accessibility', () => {
    expect(normalizePrefs({ theme: 'dark', lang: 'ru' })).toEqual({ ...DEFAULT_PREFS, theme: 'dark', lang: 'ru' });
    expect(normalizePrefs({ theme: 'sepia', lang: 'de' })).toEqual(DEFAULT_PREFS);
    expect(normalizePrefs(null)).toEqual(DEFAULT_PREFS);
    const a11y = { textSize: 'larger', contrast: 'high', motion: 'reduce', palette: 'cvd', announce: true };
    expect(normalizePrefs(a11y)).toEqual({ ...DEFAULT_PREFS, ...a11y });
    expect(normalizePrefs({ textSize: 'huge', contrast: 1, motion: 'slow', palette: 'neon', announce: 'yes' })).toEqual(DEFAULT_PREFS);
  });

  it('onboarding state: only explicit true counts', () => {
    expect(normalizeOnboarding(undefined)).toEqual({ welcomeDone: false, tourDone: false });
    expect(normalizeOnboarding({ welcomeDone: true, tourDone: 'yes' })).toEqual({ welcomeDone: true, tourDone: false });
  });

  it('mirror in localStorage survives garbage', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    expect(readPrefsMirror(storage)).toEqual(DEFAULT_PREFS);
    writePrefsMirror({ ...DEFAULT_PREFS, theme: 'light', lang: 'en', textSize: 'larger' }, storage);
    expect(readPrefsMirror(storage)).toEqual({ ...DEFAULT_PREFS, theme: 'light', lang: 'en', textSize: 'larger' });
    mem.set(PREFS_MIRROR_KEY, '{broken');
    expect(readPrefsMirror(storage)).toEqual(DEFAULT_PREFS);
    expect(readPrefsMirror(null)).toEqual(DEFAULT_PREFS);
  });

  it('effective scheme follows the system only for "system"', () => {
    expect(effectiveScheme('system', true)).toBe('dark');
    expect(effectiveScheme('system', false)).toBe('light');
    expect(effectiveScheme('light', true)).toBe('light');
    expect(effectiveScheme('dark', false)).toBe('dark');
  });
});
