// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shouldOpenWelcome } from '../../src/background/onboarding';
import { setLocale } from '../../src/shared/i18n';
import { DEFAULT_PREFS, type UiPrefs } from '../../src/shared/prefs';
import { MemoryStorageArea, prefsStore } from '../../src/shared/storage';
import { ANNOUNCE_COOLDOWN_MS, createAnnouncer } from '../../src/ui/announcer';
import { LoudnessGraph, REDUCED_MOTION_INTERVAL_MS } from '../../src/ui/loudness-graph';
import { mountPrefsForm } from '../../src/ui/prefs-form';
import { startShell } from '../../src/ui/shell';
import { applyAppearance, prefersReducedMotion, textScale } from '../../src/ui/theme';
import { flush } from '../helpers/fake-chrome';

beforeEach(() => {
  setLocale('en');
  localStorage.clear();
  for (const a of [...document.documentElement.attributes]) document.documentElement.removeAttribute(a.name);
  document.body.innerHTML = '<div id="box"></div>';
});
afterEach(() => vi.useRealTimers());

describe('appearance attributes', () => {
  it('every accessibility setting becomes an attribute on <html>', () => {
    applyAppearance({ ...DEFAULT_PREFS, theme: 'dark', textSize: 'larger', contrast: 'high', motion: 'reduce', palette: 'cvd' });
    const d = document.documentElement.dataset;
    expect([d.theme, d.textSize, d.contrast, d.motion, d.palette]).toEqual(['dark', 'larger', 'high', 'reduce', 'cvd']);
    expect(textScale()).toBe(1.3);
    expect(prefersReducedMotion()).toBe(true);
    applyAppearance({ ...DEFAULT_PREFS, motion: 'full' });
    expect(prefersReducedMotion()).toBe(false);
    expect(textScale()).toBe(1);
  });

  it('"system" motion follows prefers-reduced-motion', () => {
    applyAppearance(DEFAULT_PREFS);
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} })) as never;
    expect(prefersReducedMotion()).toBe(true);
    delete (window as { matchMedia?: unknown }).matchMedia;
  });
});

describe('accessibility form', () => {
  async function setup() {
    const store = prefsStore(new MemoryStorageArea());
    const shell = await startShell({ store });
    mountPrefsForm(document.getElementById('box')!, shell, { variant: 'full' });
    return { shell, store };
  }

  it('renders labelled groups with hints; choosing applies at once and is stored', async () => {
    const { shell, store } = await setup();
    const groups = [...document.querySelectorAll('fieldset')];
    expect(groups.map((g) => g.querySelector('legend')!.textContent)).toEqual([
      'Language',
      'Theme',
      'Text size',
      'Contrast',
      'Motion',
      'Graph colours',
    ]);
    const size = groups[2]!;
    expect(document.getElementById(size.getAttribute('aria-describedby')!)!.textContent).toContain('bigger');
    const large = size.querySelector<HTMLInputElement>('input[value="large"]')!;
    large.click();
    expect(document.documentElement.dataset.textSize).toBe('large');
    expect(shell.prefs.textSize).toBe('large');
    await flush();
    expect((await store.load()).textSize).toBe('large');
    const announce = document.querySelector<HTMLInputElement>('.pref-announce')!;
    announce.click();
    expect(shell.prefs.announce).toBe(true);
  });

  it('switching language rebuilds the form in place and keeps keyboard focus', async () => {
    await setup();
    const ru = document.querySelector<HTMLInputElement>('fieldset[data-field="lang"] input[value="ru"]')!;
    ru.focus();
    ru.click();
    expect(document.querySelector('fieldset legend')!.textContent).toBe('Язык');
    const focused = document.activeElement as HTMLInputElement;
    expect(focused.value).toBe('ru');
    expect(focused.checked).toBe(true);
    setLocale('en');
  });

  it('changes from another page are reflected without rebuilding', async () => {
    const { store } = await setup();
    const before = document.querySelector('fieldset[data-field="contrast"]');
    await store.save({ ...DEFAULT_PREFS, contrast: 'high' });
    await flush();
    expect(document.querySelector('fieldset[data-field="contrast"]')).toBe(before);
    expect(document.querySelector<HTMLInputElement>('fieldset[data-field="contrast"] input[value="high"]')!.checked).toBe(true);
    expect(document.documentElement.dataset.contrast).toBe('high');
  });
});

describe('screen reader announcer', () => {
  it('announces state changes only when enabled, not the first state, at most once per cooldown', () => {
    vi.useFakeTimers();
    let now = 0;
    let prefs: UiPrefs = { ...DEFAULT_PREFS, announce: true };
    const region = document.createElement('div');
    const a = createAnnouncer(region, () => prefs, () => now);
    a.update('tracking');
    expect(region.textContent).toBe('');
    a.update('guard');
    expect(region.textContent).toBe('Leveler: loud-sound guard');
    now += 1000;
    a.update('frozen'); // during the pause — deferred
    expect(region.textContent).toBe('Leveler: loud-sound guard');
    now = ANNOUNCE_COOLDOWN_MS + 10;
    vi.advanceTimersByTime(ANNOUNCE_COOLDOWN_MS);
    expect(region.textContent).toBe('Leveler: silence — gain frozen');
    prefs = { ...prefs, announce: false };
    now += 10_000;
    a.update('tracking');
    expect(region.textContent).toBe('Leveler: silence — gain frozen');
  });
});

describe('graph with reduced motion', () => {
  it('renders at most once per interval however often frames arrive', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    document.documentElement.dataset.motion = 'reduce';
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const graph = new LoudnessGraph(canvas, { history: { length: 0 } as never, events: () => [] }, { compact: true });
    const render = vi.spyOn(graph, 'render').mockImplementation(() => undefined);
    for (let i = 0; i < 20; i++) {
      graph.requestRender();
      vi.advanceTimersByTime(100);
    }
    // 2 seconds of frequent requests -> at most 3 renders
    expect(render.mock.calls.length).toBeLessThanOrEqual(3);
    expect(render.mock.calls.length).toBeGreaterThanOrEqual(2);
    document.documentElement.dataset.motion = 'full';
    render.mockClear();
    for (let i = 0; i < 10; i++) {
      graph.requestRender();
      vi.advanceTimersByTime(20);
    }
    expect(render.mock.calls.length).toBeGreaterThanOrEqual(5);
    graph.dispose();
    expect(REDUCED_MOTION_INTERVAL_MS).toBe(1000);
  });
});

describe('first install', () => {
  it('opens the welcome page on install only', () => {
    expect(shouldOpenWelcome({ reason: 'install' })).toBe(true);
    expect(shouldOpenWelcome({ reason: 'update' })).toBe(false);
    expect(shouldOpenWelcome({ reason: 'chrome_update' })).toBe(false);
  });
});
