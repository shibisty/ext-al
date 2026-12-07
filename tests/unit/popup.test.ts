// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { PREFS_MIRROR_KEY } from '../../src/shared/prefs';
import { startPopup } from '../../src/popup/popup-app';
import { $, loadPage, meterFrame, select, settle, setupUiEnv, type UiEnv } from '../helpers/ui-env';

let env: UiEnv;

beforeEach(() => {
  loadPage('popup');
});

const toggle = () => $<HTMLButtonElement>('#toggle');
const status = () => $('#status').textContent;

describe('popup', () => {
  it('starts in English by default, off, with the toggle enabled', async () => {
    env = setupUiEnv();
    await startPopup();
    await settle();
    expect(document.documentElement.lang).toBe('en');
    expect(toggle().textContent).toBe('Enable for this tab');
    expect(toggle().disabled).toBe(false);
    expect($('#meters').hidden).toBe(true);
    expect($('[data-meter="input"] .meter-head span').textContent).toBe('Input');
    expect(document.documentElement.classList.contains('i18n-pending')).toBe(false);
  });

  it('auto language follows the browser (ru)', async () => {
    env = setupUiEnv({ uiLanguage: 'ru-RU' });
    await startPopup();
    expect(document.documentElement.lang).toBe('ru');
    expect(toggle().textContent).toBe('Включить для этой вкладки');
    expect($('#open-panel').textContent).toBe('График ▸');
    expect($('#open-panel').title).toBe('Большой график и статистика по видео');
  });

  it('enable → background starts the capture with current settings, meters connect and render', async () => {
    env = setupUiEnv();
    await startPopup();
    toggle().click();
    await settle();
    expect(env.offscreenStarts).toHaveLength(1);
    expect(env.offscreenStarts[0]).toMatchObject({ tabId: 7, streamId: 'stream-1', settings: { targetLufs: -20 } });
    expect(await env.chrome.storage.session.get('activeTabId')).toEqual({ activeTabId: 7 });
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(toggle().textContent).toBe('Turn off');
    expect(status()).toBe('Tab audio is being processed.');
    expect($('#meters').hidden).toBe(false);
    expect(env.servers).toHaveLength(1);

    env.servers[0]!.postMessage(meterFrame(0));
    await settle();
    expect($('#leveler').textContent).toBe('Gain +9.8 dB · leveling');
    expect($('[data-meter="output"] .value').textContent).toBe('RMS −20.0 · peak −6.0 · TP −5.5');
    expect(Number.parseFloat($<HTMLElement>('[data-meter="output"] .rms').style.width)).toBeCloseTo((40 / 60) * 100, 3);
    expect($('#spread').textContent).toBe('Loudness spread between videos: output 0.6 LU (input 16.0 LU)');
  });

  it('switching the language re-renders static and live text without reopening', async () => {
    env = setupUiEnv();
    await startPopup();
    toggle().click();
    await settle();
    env.servers[0]!.postMessage(meterFrame(0));
    await settle();
    select('.pref-lang', 'ru');
    await settle();
    expect(document.documentElement.lang).toBe('ru');
    expect(toggle().textContent).toBe('Выключить');
    expect(status()).toBe('Звук вкладки обрабатывается.');
    expect($('#leveler').textContent).toBe('Усиление +9.8 дБ · выравнивание');
    expect($('.legend').textContent).toContain('вход (без выравнивателя)');
    expect($('.controls').textContent).toContain('Целевая громкость');
    expect($('.pref-theme option[value="dark"]').textContent).toBe('Тёмная');
    expect(await env.chrome.storage.local.get('prefs')).toMatchObject({ prefs: { theme: 'system', lang: 'ru' } });
  });

  it('theme choice goes to <html data-theme>, storage and the localStorage mirror', async () => {
    env = setupUiEnv();
    await startPopup();
    expect(document.documentElement.dataset.theme).toBe('system');
    select('.pref-theme', 'dark');
    await settle();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(JSON.parse(localStorage.getItem(PREFS_MIRROR_KEY)!)).toMatchObject({ theme: 'dark', lang: 'auto' });
    expect(await env.chrome.storage.local.get('prefs')).toMatchObject({ prefs: { theme: 'dark', lang: 'auto' } });
  });

  it('prefs changed on another page (side panel) are applied live', async () => {
    env = setupUiEnv();
    await startPopup();
    await env.chrome.storage.local.set({ prefs: { theme: 'light', lang: 'ru' } });
    await settle();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(toggle().textContent).toBe('Включить для этой вкладки');
    expect($<HTMLSelectElement>('.pref-lang').value).toBe('ru');
  });

  it('disable stops processing and keeps the "turned off" status', async () => {
    env = setupUiEnv();
    await startPopup();
    toggle().click();
    await settle();
    toggle().click();
    await settle();
    expect(await env.chrome.storage.session.get('activeTabId')).toEqual({});
    expect(toggle().textContent).toBe('Enable for this tab');
    expect(status()).toBe('Turned off.');
    expect($('#meters').hidden).toBe(true);
  });

  it('shows a start error and stays off', async () => {
    env = setupUiEnv();
    env.failStart('Cannot capture a tab with an active stream.');
    await startPopup();
    toggle().click();
    await settle();
    expect(status()).toBe('Cannot capture a tab with an active stream.');
    expect($('#status').classList.contains('error')).toBe(true);
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
  });

  it('knows about processing in another tab and reacts when it stops there', async () => {
    env = setupUiEnv();
    // another tab is already being processed
    await env.chrome.runtime.sendMessage({
      target: 'background',
      type: 'start',
      tabId: 3,
      streamId: 'x',
      settings: { mode: 'normal', targetLufs: -20, bypass: false, bypassMatch: true },
    });
    await startPopup();
    await settle();
    expect(status()).toBe('Processing is running in another tab. Turning it on here will move it to this tab.');
    await env.chrome.runtime.sendMessage({ target: 'background', type: 'stop' });
    await settle();
    expect(status()).toBe('');
  });

  it('settings changed here are saved and sent to the running engine', async () => {
    env = setupUiEnv();
    await startPopup();
    toggle().click();
    await settle();
    const got: unknown[] = [];
    env.servers[0]!.onMessage.addListener((m) => got.push(m));
    select('.controls select', 'night');
    await settle();
    expect(got).toEqual([{ type: 'settings', settings: { mode: 'night', targetLufs: -20, bypass: false, bypassMatch: true } }]);
    expect(await env.chrome.storage.local.get('settings')).toEqual({
      settings: { mode: 'night', targetLufs: -20, bypass: false, bypassMatch: true },
    });
  });

  it('without a usable tab the toggle is disabled', async () => {
    env = setupUiEnv({ activeTabId: null });
    await startPopup();
    expect(toggle().disabled).toBe(true);
  });
});
