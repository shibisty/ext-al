// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startPanel, RECONNECT_MS } from '../../src/sidepanel/panel-app';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { $, loadPage, meterFrame, select, settle, setupUiEnv, type UiEnv } from '../helpers/ui-env';

let env: UiEnv;

beforeEach(() => {
  loadPage('sidepanel');
});

const startOn = (tabId: number) =>
  env.chrome.runtime.sendMessage({ target: 'background', type: 'start', tabId, streamId: 's', settings: DEFAULT_SETTINGS });

describe('side panel', () => {
  it('shows "processing is off" and an empty table when nothing runs', async () => {
    env = setupUiEnv();
    await startPanel();
    expect($('#conn').textContent).toBe('processing is off — turn it on in the popup');
    expect($('#videos').textContent).toBe('No data yet.');
    expect(env.chrome.ports).toHaveLength(0);
  });

  it('connects by itself when processing starts and disconnects when it stops (no polling)', async () => {
    env = setupUiEnv();
    const app = await startPanel();
    await startOn(7);
    await settle();
    expect(app.client.connected).toBe(true);
    expect($('#conn').textContent).toBe('connected');
    env.servers[0]!.postMessage(meterFrame(0));
    await settle();
    expect($('#in-line').textContent).toBe('In:  M −31.0 · S −30.0 · P −30.4 LUFS · LRA 5.1 LU · TP −11.5');
    const rows = [...document.querySelectorAll('#videos tr')].map((r) => r.textContent);
    expect(rows[0]).toBe('#LengthInOutGain, dBLRA in → out');
    expect(rows[1]).toBe('▶ 20:12−14.0−19.6−5.65.0 → 3.0'); // newest first
    expect(document.querySelector('#videos tr.live')).not.toBeNull();
    await env.chrome.runtime.sendMessage({ target: 'background', type: 'stop' });
    await settle();
    expect(app.client.connected).toBe(false);
    expect($('#conn').textContent).toBe('processing is off — turn it on in the popup');
  });

  it('table and labels follow the language switch', async () => {
    env = setupUiEnv();
    await startOn(7);
    await startPanel();
    await settle();
    env.servers[0]!.postMessage(meterFrame(0));
    await settle();
    select('.pref-lang', 'ru');
    await settle();
    expect($('#conn').textContent).toBe('подключено');
    expect(document.querySelector('#videos tr')!.textContent).toBe('№Длит.ВходВыходУсил., дБLRA вх → вых');
    expect($('.windows button[data-s="300"]').textContent).toBe('5 мин');
    expect($('h2').textContent).toBe('По видео');
    expect($('#out-line').textContent?.startsWith('Выход:')).toBe(true);
  });

  it('reconnects after an unexpected port drop while processing continues', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      env = setupUiEnv();
      await startOn(7);
      const appP = startPanel();
      await vi.runAllTimersAsync();
      const app = await appP;
      expect(app.client.connected).toBe(true);
      env.servers[0]!.disconnect();
      await vi.advanceTimersByTimeAsync(10);
      expect(app.client.connected).toBe(false);
      await vi.advanceTimersByTimeAsync(RECONNECT_MS);
      expect(app.client.connected).toBe(true);
      expect(env.servers).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('graph window buttons are exclusive', async () => {
    env = setupUiEnv();
    const app = await startPanel();
    $<HTMLButtonElement>('.windows button[data-s="1800"]').click();
    expect(app.graph.window).toBe(1800);
    const pressed = [...document.querySelectorAll('.windows button')].map((b) => b.getAttribute('aria-pressed'));
    expect(pressed).toEqual(['false', 'false', 'true']);
  });

  it('settings changed in the popup show up here', async () => {
    env = setupUiEnv();
    await startPanel();
    await env.chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS, targetLufs: -23 } });
    await settle();
    expect($<HTMLInputElement>('.target-text').value).toBe('-23');
  });
});
