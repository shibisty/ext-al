// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startPopup, TOUR_START_DELAY_MS } from '../../src/popup/popup-app';
import { TOUR_MESSAGE } from '../../src/shared/constants';
import { POPUP_TOUR } from '../../src/ui/tour';
import { startWelcome, TOUR_FRAME_SRC } from '../../src/welcome/welcome-app';
import { $, loadPage, settle, setupUiEnv, type UiEnv } from '../helpers/ui-env';

let env: UiEnv;
const banner = () => $('#tour-banner');

describe('popup: first-time tour offer', () => {
  beforeEach(() => loadPage('popup'));

  it('offers the tour until it is taken or dismissed', async () => {
    env = setupUiEnv();
    const navigate = vi.fn();
    await startPopup({ navigate });
    expect(banner().hidden).toBe(false);
    expect(banner().textContent).toContain('one-minute tour');
    $<HTMLButtonElement>('#tour-start').click();
    expect(navigate).toHaveBeenCalledWith('?demo=1&tour=1');
    $<HTMLButtonElement>('#tour-dismiss').click();
    await settle();
    expect(banner().hidden).toBe(true);
    expect((await env.chrome.storage.local.get('onboarding')).onboarding).toMatchObject({ tourDone: true });
  });

  it('no offer once the tour was seen', async () => {
    env = setupUiEnv();
    await env.chrome.storage.local.set({ onboarding: { welcomeDone: true, tourDone: true } });
    await startPopup({ navigate: vi.fn() });
    expect(banner().hidden).toBe(true);
  });

  it('footer: Tour reopens the popup in tour mode, Accessibility opens the settings page', async () => {
    env = setupUiEnv();
    const navigate = vi.fn();
    await startPopup({ navigate });
    expect($('.footer-a11y').textContent).toBe('Accessibility');
    $<HTMLButtonElement>('.footer-tour').click();
    expect(navigate).toHaveBeenCalledWith('?demo=1&tour=1');
    $<HTMLButtonElement>('.footer-a11y').click();
    expect(env.chrome.runtime.optionsOpened).toBe(1);
  });
});

describe('popup: demo + tour mode', () => {
  beforeEach(() => loadPage('popup', '?demo=1&tour=1'));

  it('runs on simulated sound without touching the background or real settings', async () => {
    env = setupUiEnv();
    const sent: unknown[] = [];
    const original = env.chrome.runtime.sendMessage;
    env.chrome.runtime.sendMessage = async (m: unknown) => (sent.push(m), original(m));
    const app = await startPopup({ navigate: vi.fn() });
    await new Promise((r) => setTimeout(r, TOUR_START_DELAY_MS + 50));
    expect(app.mode).toEqual({ demo: true, tour: true, embedded: false });
    expect(sent).toEqual([]);
    expect($('#demo-badge').hidden).toBe(false);
    expect(banner().hidden).toBe(true);
    expect($('#meters').hidden).toBe(false);
    expect($('#leveler').textContent).toMatch(/^Gain [+−]\d/);
    expect(app.client.history.length).toBeGreaterThan(900); // предзаполненная история
    // настройки меняются только в памяти
    const select = $<HTMLSelectElement>('.controls select');
    select.value = 'night';
    select.dispatchEvent(new Event('change'));
    await settle();
    expect(await env.chrome.storage.local.get('settings')).toEqual({});
    app.client.disconnect();
    app.tour?.finish(false);
  });

  it('the tour walks all ten steps, then marks it seen and returns to the real popup', async () => {
    env = setupUiEnv();
    const navigate = vi.fn();
    const app = await startPopup({ navigate });
    await new Promise((r) => setTimeout(r, TOUR_START_DELAY_MS + 50));
    expect(app.tour?.visibleSteps).toHaveLength(POPUP_TOUR.length);
    for (let i = 0; i < POPUP_TOUR.length; i++) $<HTMLButtonElement>('.tour-next').click();
    await settle();
    expect(document.querySelector('.tour')).toBeNull();
    expect((await env.chrome.storage.local.get('onboarding')).onboarding).toMatchObject({ tourDone: true });
    expect(navigate).toHaveBeenCalledWith('');
    app.client.disconnect();
  });

  it('embedded in the welcome page it reports to the parent instead of navigating', async () => {
    loadPage('popup', '?demo=1&tour=1&embedded=1');
    env = setupUiEnv();
    const navigate = vi.fn();
    const messages: unknown[] = [];
    window.addEventListener('message', (e) => messages.push(e.data));
    const app = await startPopup({ navigate });
    await new Promise((r) => setTimeout(r, TOUR_START_DELAY_MS + 50));
    $<HTMLButtonElement>('.tour-skip').click();
    await settle();
    expect(messages).toContainEqual({ type: TOUR_MESSAGE, done: false });
    expect(navigate).not.toHaveBeenCalled();
    app.client.disconnect();
  });
});

describe('welcome page', () => {
  beforeEach(() => loadPage('welcome'));

  const visibleStep = () => [...document.querySelectorAll<HTMLElement>('.step')].find((s) => !s.hidden)!.id;
  const current = () => document.querySelector('.steps [aria-current="step"]')!.textContent;

  it('starts with accessibility settings, then the tour, then the summary', async () => {
    env = setupUiEnv();
    const close = vi.fn();
    const app = await startWelcome({ close });
    expect(visibleStep()).toBe('step-a11y');
    expect(current()).toBe('Comfort');
    expect(document.querySelectorAll('#a11y-form fieldset').length).toBe(6);
    expect($('#back').hidden).toBe(true);

    $<HTMLButtonElement>('#next').click();
    expect(visibleStep()).toBe('step-tour');
    expect($<HTMLIFrameElement>('#tour-frame').getAttribute('src')).toBe(TOUR_FRAME_SRC);
    expect(document.activeElement).toBe($('#tour-heading'));

    $<HTMLButtonElement>('#next').click();
    expect(visibleStep()).toBe('step-done');
    expect($<HTMLIFrameElement>('#tour-frame').hasAttribute('src')).toBe(false);
    expect($('#next').textContent).toBe('Finish');
    await settle();
    expect((await env.chrome.storage.local.get('onboarding')).onboarding).toMatchObject({ welcomeDone: true });
    $<HTMLButtonElement>('#next').click();
    expect(close).toHaveBeenCalled();
    expect(app.step).toBe(2);
  });

  it('settings chosen here apply to the page immediately', async () => {
    env = setupUiEnv();
    await startWelcome({ close: vi.fn() });
    $<HTMLInputElement>('fieldset[data-field="contrast"] input[value="high"]').click();
    $<HTMLInputElement>('fieldset[data-field="lang"] input[value="ru"]').click();
    expect(document.documentElement.dataset.contrast).toBe('high');
    expect($('#a11y-heading').textContent).toBe('Сначала настроим, чтобы было удобно');
    expect($('#next').textContent).toBe('Дальше');
  });

  it('a finished tour in the frame is acknowledged', async () => {
    env = setupUiEnv();
    await startWelcome({ close: vi.fn() });
    $<HTMLButtonElement>('#next').click();
    const frame = $<HTMLIFrameElement>('#tour-frame');
    window.dispatchEvent(new MessageEvent('message', { data: { type: TOUR_MESSAGE, done: true }, source: frame.contentWindow }));
    expect($('#tour-status').textContent).toBe('Tour finished.');
    // чужие сообщения игнорируются
    $<HTMLButtonElement>('#tour-restart').click();
    window.dispatchEvent(new MessageEvent('message', { data: { type: TOUR_MESSAGE, done: true }, source: window }));
    expect($('#tour-status').textContent).toBe('');
  });

  it('Skip goes straight to the summary', async () => {
    env = setupUiEnv();
    await startWelcome({ close: vi.fn() });
    $<HTMLButtonElement>('#skip').click();
    expect(visibleStep()).toBe('step-done');
    expect($('#skip').hidden).toBe(true);
  });

  it('opened later as the options page it is titled “settings” and has no Skip', async () => {
    env = setupUiEnv();
    await env.chrome.storage.local.set({ onboarding: { welcomeDone: true, tourDone: true } });
    await startWelcome({ close: vi.fn() });
    expect($('#welcome-title').textContent).toBe('Audio Leveler — settings');
    expect($('#skip').hidden).toBe(true);
    document.querySelector<HTMLButtonElement>('.steps button[data-step="2"]')!.click();
    expect($('#next').textContent).toBe('Close');
  });
});
