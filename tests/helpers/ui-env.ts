/**
 * Environment for interface page tests in jsdom: the real page markup,
 * a fake chrome.* and the real CaptureService acting as the background (its state lives
 * in a fake storage.session — as in the extension); the offscreen side is a fake port.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createCaptureService } from '../../src/background/capture-service';
import { route } from '../../src/background/router';
import { setLocale } from '../../src/shared/i18n';
import { isBackgroundMessage } from '../../src/shared/messages';
import { activeTabStore } from '../../src/shared/storage';
import { createFakeChrome, flush, installFakeChrome, type FakeChrome, type FakePort } from './fake-chrome';

const root = path.resolve(__dirname, '../..');

export function loadPage(page: 'popup' | 'sidepanel' | 'welcome', search = ''): void {
  history.replaceState(null, '', `/${page}/index.html${search}`);
  const html = fs.readFileSync(path.join(root, `src/${page}/index.html`), 'utf8');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const s of doc.querySelectorAll('script')) s.remove();
  document.documentElement.innerHTML = doc.documentElement.innerHTML;
  document.body.className = doc.body.className;
  for (const a of [...document.documentElement.attributes]) document.documentElement.removeAttribute(a.name);
  document.documentElement.lang = 'en';
}

export interface UiEnv {
  chrome: FakeChrome;
  /** Server ends of the ports opened by the page (as the offscreen document sees them). */
  servers: FakePort[];
  offscreenStarts: unknown[];
  /** Pretend the offscreen document fails to start (start error). */
  failStart: (error: string | null) => void;
}

export function setupUiEnv(options: { activeTabId?: number | null; uiLanguage?: string } = {}): UiEnv {
  // jsdom does not draw canvas: the graph simply does nothing
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
  localStorage.clear();
  setLocale('en');

  const servers: FakePort[] = [];
  const offscreenStarts: unknown[] = [];
  let startError: string | null = null;
  let offscreenAlive = false;

  // eslint-disable-next-line prefer-const
  let fake: FakeChrome;
  const service = createCaptureService({
    offscreen: {
      exists: async () => offscreenAlive,
      ensure: async () => {
        offscreenAlive = true;
      },
      close: async () => {
        offscreenAlive = false;
      },
      send: async (msg) => {
        if (msg.type === 'offscreen-start') {
          offscreenStarts.push(msg);
          if (startError) return { ok: false, error: startError };
        }
        return { ok: true };
      },
    },
    state: {
      get: () => activeTabStore(fake.storage.session).load(),
      set: (id) => activeTabStore(fake.storage.session).save(id),
    },
  });

  fake = createFakeChrome({
    activeTabId: options.activeTabId === undefined ? 7 : options.activeTabId,
    uiLanguage: options.uiLanguage ?? 'en-US',
    onMessage: (msg) => (isBackgroundMessage(msg) ? route(service, msg, {}) : undefined),
    onConnect: (port) => {
      if (offscreenAlive) servers.push(port);
      else port.disconnect();
    },
  });
  installFakeChrome(fake);
  return {
    chrome: fake,
    servers,
    offscreenStarts,
    failStart: (e) => {
      startError = e;
    },
  };
}

export const settle = async () => {
  for (let i = 0; i < 5; i++) await flush();
};

export const $ = <T extends Element = HTMLElement>(sel: string) => {
  const node = document.querySelector<T>(sel);
  if (!node) throw new Error(`not found: ${sel}`);
  return node;
};

export function select(sel: string, value: string): void {
  const s = $<HTMLSelectElement>(sel);
  s.value = value;
  s.dispatchEvent(new Event('change', { bubbles: true }));
}

export const meterFrame = (tick: number) => ({
  type: 'meter',
  input: {
    rmsDb: -30,
    peakDb: -12,
    truePeakDb: -11.5,
    loudness: { momentaryLufs: -31, shortTermLufs: -30, programLufs: -30.4, lraLu: 5.1 },
  },
  output: {
    rmsDb: -20,
    peakDb: -6,
    truePeakDb: -5.5,
    loudness: { momentaryLufs: -20.2, shortTermLufs: -20, programLufs: -20.1, lraLu: 4.2 },
  },
  leveler: { gainDb: 9.8, state: 'tracking' },
  dynamics: { compressorGrDb: 1.2, limiterGrDb: 0 },
  tick,
  targetLufs: -20,
  events: [],
  stats: {
    videos: [
      {
        index: 1,
        startTick: 0,
        durationS: 65,
        live: false,
        inputLufs: -30,
        outputLufs: -20.2,
        inputLra: 6,
        outputLra: 4,
        meanGainDb: 9.8,
        peakTpDb: -2,
      },
      {
        index: 2,
        startTick: 650,
        durationS: 12,
        live: true,
        inputLufs: -14,
        outputLufs: -19.6,
        inputLra: 5,
        outputLra: 3,
        meanGainDb: -5.6,
        peakTpDb: -1.5,
      },
    ],
    inputSpreadLu: 16,
    outputSpreadLu: 0.6,
  },
});
