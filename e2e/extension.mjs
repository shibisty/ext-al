/**
 * End-to-end test of the built extension in real Chrome:
 *   npm run e2e:ext            (system Google Chrome or CHROME_PATH)
 *
 * 1. Builds dist/ and loads it as an unpacked extension.
 * 2. Popup (opened as a tab): default language, switching language and theme,
 *    the theme survives a reload (theme-init), colours really are dark/light.
 * 3. Real capture: a test page plays a −30 dBFS tone; the background gets a streamId
 *    (the --allowlisted-extension-id flag replaces the icon click), the offscreen document starts
 *    the AudioWorklet pipeline, the side panel (also as a tab) connects by itself and
 *    shows live frames, the per-video table and the graph.
 * 4. Settings sync panel → popup, stopping, no console errors.
 * Screenshots go to e2e/.out/ext-*.png.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const dist = path.join(root, 'dist');
const outDir = path.join(here, '.out');
fs.mkdirSync(outDir, { recursive: true });

let passed = 0;
let failed = 0;
const check = (name, ok, extra = '') => {
  if (ok) passed++;
  else {
    failed++;
    console.log('FAIL', name, extra);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 10_000, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(stepMs);
  }
}

/** Unpacked extension ID: sha256 of the absolute path, first 32 hex digits → a…p. */
function extensionId(dir) {
  const hex = crypto.createHash('sha256').update(dir).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/** WAV: 1 kHz, −30 dBFS, mono 48 kHz. */
function toneWav(seconds = 30, amplitude = 10 ** (-30 / 20) * Math.SQRT2) {
  const rate = 48000;
  const n = rate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 1000 * i) / rate) * amplitude * 32767), 44 + i * 2);
  return buf;
}

function serve() {
  const wav = toneWav();
  const page = `<!doctype html><title>tone</title><audio id="a" src="/tone.wav" autoplay loop></audio>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/tone.wav') {
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length });
      res.end(wav);
    } else if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(page);
    } else {
      res.writeHead(req.url === '/favicon.ico' ? 204 : 404);
      res.end();
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const consoleProblems = [];
function watchConsole(page, label) {
  page.on('pageerror', (e) => consoleProblems.push(`${label} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') consoleProblems.push(`${label} console: ${m.text()}`);
  });
}

const bg = (page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);

(async () => {
  console.log('building dist/ …');
  await build({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn' });

  const id = extensionId(dist);
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'al-e2e-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: process.env.HEADED ? false : true,
    // Playwright adds --mute-audio by default: with it, tab capture gets silence.
    ignoreDefaultArgs: ['--mute-audio'],
    locale: 'en-US',
    viewport: { width: 360, height: 760 },
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      `--allowlisted-extension-id=${id}`,
      '--autoplay-policy=no-user-gesture-required',
      '--lang=en-US',
    ],
  });

  try {
    let [sw] = ctx.serviceWorkers();
    sw ??= await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    const realId = sw.url().split('/')[2];
    check('extension id', realId === id, `${realId} vs ${id}`);
    const url = (p) => `chrome-extension://${realId}/${p}`;

    // ---------- first install: accessibility -> tour -> ready ----------
    const welcome =
      ctx.pages().find((p) => p.url().includes('/welcome/')) ??
      (await ctx.waitForEvent('page', { predicate: (p) => p.url().includes('/welcome/'), timeout: 10_000 }).catch(() => null));
    check('welcome page opens by itself on install', Boolean(welcome));
    if (welcome) {
      watchConsole(welcome, 'welcome');
      await welcome.setViewportSize({ width: 1100, height: 950 });
      await welcome.waitForSelector('#a11y-form fieldset');
      check('welcome: accessibility is the first step', await welcome.isVisible('#step-a11y'));
      await welcome.click('fieldset[data-field="textSize"] input[value="large"]');
      await welcome.click('fieldset[data-field="contrast"] input[value="high"]');
      await welcome.click('fieldset[data-field="palette"] input[value="cvd"]');
      const fontPx = await welcome.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
      check('welcome: large text applies immediately', Math.abs(fontPx - 14 * 1.15) < 0.1, String(fontPx));
      const graphOut = await welcome.evaluate(() => {
        const p = document.createElement('span');
        p.style.color = 'var(--graph-out)';
        document.body.append(p);
        const c = getComputedStyle(p).color;
        p.remove();
        return c;
      });
      check('welcome: colour-blind palette (Okabe–Ito blue)', graphOut === 'rgb(0, 114, 178)', graphOut);
      await welcome.screenshot({ path: path.join(outDir, 'ext-welcome-a11y.png'), fullPage: true });

      await welcome.click('#next');
      const frame = welcome.frameLocator('#tour-frame');
      await frame.locator('.tour-card').waitFor({ timeout: 8000 });
      const tourSteps = await frame.locator('.tour-progress').textContent();
      check('tour: starts in the embedded popup with 10 steps', tourSteps === 'Step 1 of 10', tourSteps);
      const inFrame = await welcome.frames().find((f) => f.url().includes('popup/index.html'))?.evaluate(() => ({
        contrast: document.documentElement.dataset.contrast,
        demo: !document.querySelector('#demo-badge').hidden,
        leveler: document.querySelector('#leveler').textContent,
      }));
      check('tour: popup picked up the accessibility settings', inFrame?.contrast === 'high', JSON.stringify(inFrame));
      check('tour: demo data is labelled and live', inFrame?.demo === true && /^Gain/.test(inFrame?.leveler ?? ''), JSON.stringify(inFrame));
      for (let i = 0; i < 4; i++) await frame.locator('.tour-next').click();
      await welcome.screenshot({ path: path.join(outDir, 'ext-welcome-tour.png'), fullPage: true });
      // the rest — by keyboard
      for (let i = 0; i < 6; i++) await frame.locator('.tour-card').press('ArrowRight');
      await waitFor(async () => (await welcome.textContent('#tour-status')) === 'Tour finished.', 3000);
      check('tour: finished by keyboard and reported to the page', (await welcome.textContent('#tour-status')) === 'Tour finished.');
      await welcome.click('#next');
      check('welcome: summary step', await welcome.isVisible('#step-done'));
      const ob = await welcome.evaluate(() => chrome.storage.local.get('onboarding'));
      check('onboarding stored', ob.onboarding?.welcomeDone === true && ob.onboarding?.tourDone === true, JSON.stringify(ob));
      // the remaining checks run with default settings
      await welcome.evaluate(() => chrome.storage.local.remove('prefs'));
      await welcome.evaluate(() => localStorage.clear());
      await welcome.close();
    }

    // ---------- popup: language and theme ----------
    const popup = await ctx.newPage();
    watchConsole(popup, 'popup');
    await popup.goto(url('popup/index.html'));
    await popup.waitForSelector('.controls select');
    check('popup: English by default', (await popup.textContent('#toggle')) === 'Enable for this tab', await popup.textContent('#toggle'));
    check('popup: <html lang=en>', (await popup.getAttribute('html', 'lang')) === 'en');
    check('popup: theme=system', (await popup.getAttribute('html', 'data-theme')) === 'system');
    check('popup: not hidden', !(await popup.evaluate(() => document.documentElement.classList.contains('i18n-pending'))));
    check('popup: light background in light system theme', (await bg(popup)) === 'rgb(255, 255, 255)', await bg(popup));
    await popup.screenshot({ path: path.join(outDir, 'ext-popup-light-en.png'), fullPage: true });

    await popup.selectOption('.pref-theme', 'dark');
    check('popup: dark background', (await bg(popup)) === 'rgb(27, 27, 31)', await bg(popup));
    await popup.selectOption('.pref-lang', 'ru');
    check('popup: Russian toggle', (await popup.textContent('#toggle')) === 'Включить для этой вкладки');
    check('popup: Russian prefs labels', (await popup.textContent('.prefs')).includes('Тема'));
    await popup.screenshot({ path: path.join(outDir, 'ext-popup-dark-ru.png'), fullPage: true });

    // reload: the theme from the mirror is applied before the app, the language from storage
    await popup.reload();
    await popup.waitForSelector('.controls select');
    check('popup: dark after reload', (await popup.getAttribute('html', 'data-theme')) === 'dark');
    check('popup: ru after reload', (await popup.getAttribute('html', 'lang')) === 'ru');
    const stored = await popup.evaluate(() => chrome.storage.local.get('prefs'));
    check('popup: prefs stored', stored.prefs?.theme === 'dark' && stored.prefs?.lang === 'ru', JSON.stringify(stored));

    // ---------- real capture ----------
    const tone = await ctx.newPage();
    watchConsole(tone, 'tone');
    await tone.goto(`${base}/`);
    await tone.waitForFunction(() => {
      const a = document.querySelector('audio');
      return a && !a.paused && a.currentTime > 0.2;
    }, null, { timeout: 10_000 });

    const start = await popup.evaluate(async () => {
      const me = await chrome.tabs.getCurrent();
      const tabs = await chrome.tabs.query({});
      // the tone tab is the last one opened, not the popup itself
      const target = tabs.filter((t) => t.id !== me.id).at(-1);
      const streamId = await new Promise((res, rej) =>
        chrome.tabCapture.getMediaStreamId({ targetTabId: target.id }, (sid) =>
          chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res(sid),
        ),
      );
      const { settings } = await chrome.storage.local.get('settings');
      const result = await chrome.runtime.sendMessage({
        target: 'background',
        type: 'start',
        tabId: target.id,
        streamId,
        settings: settings ?? { mode: 'normal', targetLufs: -20, bypass: false, bypassMatch: true },
      });
      return { result, tabId: target.id };
    });
    check('capture: background started', start.result?.ok === true, JSON.stringify(start));
    const session = await popup.evaluate(() => chrome.storage.session.get('activeTabId'));
    check('capture: state in storage.session', session.activeTabId === start.tabId, JSON.stringify(session));
    await waitFor(async () => (await popup.textContent('#status')).includes('другой вкладке'), 3000);
    check('popup: sees processing in the other tab', (await popup.textContent('#status')).includes('другой вкладке'), await popup.textContent('#status'));

    // ---------- side panel ----------
    const panel = await ctx.newPage();
    watchConsole(panel, 'panel');
    await panel.setViewportSize({ width: 420, height: 900 });
    await panel.goto(url('sidepanel/index.html'));
    const connected = await waitFor(async () => (await panel.textContent('#conn')) === 'подключено', 8000);
    check('panel: connected by itself', Boolean(connected), await panel.textContent('#conn'));
    const live = await waitFor(async () => {
      const t = await panel.textContent('#in-line');
      return t && t.startsWith('Вход:') && !t.includes('S —');
    }, 12_000);
    check('panel: live input loudness', Boolean(live), await panel.textContent('#in-line'));
    // Short-term is a 3 s window: wait until it is filled with the tone.
    await sleep(3500);
    const inS = await panel.evaluate(() => {
      const m = /S (−?\d+\.\d)/.exec(document.querySelector('#in-line').textContent);
      return m ? Number(m[1].replace('−', '-')) : NaN;
    });
    // A −30 dBFS RMS sine at 1 kHz ≈ −30 LUFS per channel (K-weighting +0.7 dB, −0.691 per BS.1770);
    // tab capture is stereo, the mono source is in both channels → sum +3 dB ≈ −27 LUFS.
    check('panel: input ≈ −27 LUFS (stereo −30 dBFS tone)', Math.abs(inS - -27) < 0.7, String(inS));
    check('panel: leveler line', (await panel.textContent('#leveler')).startsWith('Усиление'), await panel.textContent('#leveler'));
    await waitFor(async () => (await panel.locator('#videos tr').count()) >= 2, 5000);
    check('panel: per-video table', (await panel.locator('#videos tr').count()) >= 2);
    const painted = await panel.evaluate(() => {
      const c = document.querySelector('#graph');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      return n;
    });
    check('panel: graph painted', painted > 1000, String(painted));
    await panel.screenshot({ path: path.join(outDir, 'ext-panel-dark-ru.png'), fullPage: true });

    // language and theme on the fly — in both pages
    await panel.selectOption('.pref-lang', 'en');
    await panel.selectOption('.pref-theme', 'light');
    check('panel: English live', (await panel.textContent('#conn')) === 'connected');
    check('panel: light', (await bg(panel)) === 'rgb(255, 255, 255)', await bg(panel));
    await waitFor(async () => (await popup.getAttribute('html', 'lang')) === 'en', 3000);
    check('popup follows panel language', (await popup.getAttribute('html', 'lang')) === 'en');
    check('popup follows panel theme', (await popup.getAttribute('html', 'data-theme')) === 'light');
    await sleep(1200);
    await panel.screenshot({ path: path.join(outDir, 'ext-panel-light-en.png'), fullPage: true });

    // settings: preset in the panel → popup
    await panel.click('button.preset:has-text("−14")');
    await waitFor(async () => (await popup.inputValue('.target-text')) === '-14', 3000);
    check('settings sync panel → popup', (await popup.inputValue('.target-text')) === '-14', await popup.inputValue('.target-text'));
    const targetShown = await waitFor(async () => {
      const text = await panel.textContent('#out-line');
      return text?.includes('Out:') ? text : null;
    }, 3000);
    check('panel: output line in English', Boolean(targetShown));

    // ---------- stop ----------
    await popup.evaluate(() => chrome.runtime.sendMessage({ target: 'background', type: 'stop' }));
    const off = await waitFor(async () => (await panel.textContent('#conn')).startsWith('processing is off'), 5000);
    check('panel: off after stop', Boolean(off), await panel.textContent('#conn'));
    const after = await popup.evaluate(() => chrome.storage.session.get('activeTabId'));
    check('state cleared', after.activeTabId === undefined, JSON.stringify(after));

    check('no console errors', consoleProblems.length === 0, `\n  ${consoleProblems.join('\n  ')}`);
  } finally {
    await ctx.close();
    server.close();
  }

  console.log(`extension: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
