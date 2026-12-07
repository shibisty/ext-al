/**
 * Скриншоты для README (английский интерфейс), на настоящем захвате звука:
 *   npm run screenshots        (Google Chrome из системы или CHROME_PATH; ≈ 2 мин)
 *
 * Тестовая «программа» из трёх роликов разной громкости (тихий подкаст, громкая
 * музыка, разговор с выкриком) играет во вкладке с popup; обработка включается
 * настоящей кнопкой, смены роликов отправляются в offscreen как события страницы.
 * Результат — docs/screenshots/*.png.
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
const out = path.join(root, 'docs', 'screenshots');
fs.mkdirSync(out, { recursive: true });

const RATE = 48000;
/** Ролики: начало (с), длительность, вид, амплитуда. */
const SEGMENTS = [
  { start: 0, seconds: 26, kind: 'speech', amp: 0.045 },
  { start: 26, seconds: 26, kind: 'music', amp: 0.7 },
  { start: 52, seconds: 30, kind: 'speech', amp: 0.09, shoutAt: 12 },
];
const TOTAL_S = SEGMENTS.at(-1).start + SEGMENTS.at(-1).seconds;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Речеподобный шум (слоги ~4 Гц, паузы) и «музыка» (аккорд + шум) в моно WAV. */
function programWav() {
  const n = RATE * TOTAL_S;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  const r = rng(3);
  let lp = 0;
  let env = 0;
  let syllable = 0;
  let pause = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const seg = SEGMENTS.findLast((s) => t >= s.start);
    const local = t - seg.start;
    let v;
    if (seg.kind === 'music') {
      const chord = [220, 277.2, 329.6, 440].reduce((a, f) => a + Math.sin(2 * Math.PI * f * t), 0) / 4;
      const beat = 0.75 + 0.25 * Math.sin(2 * Math.PI * 2 * t);
      lp += 0.2 * (r() * 2 - 1 - lp);
      v = seg.amp * (0.8 * chord + 0.5 * lp) * beat;
    } else {
      if (i % (RATE / 10) === 0) {
        // каждые 100 мс: новый слог или пауза
        if (pause > 0) pause--;
        else if (--syllable <= 0) {
          syllable = 2 + Math.floor(r() * 3);
          if (r() < 0.08) pause = 4 + Math.floor(r() * 6);
        }
      }
      const target = pause > 0 ? 0 : 0.6 + 0.4 * Math.abs(Math.sin(2 * Math.PI * 4 * t));
      env += 0.002 * (target - env);
      lp += 0.25 * (r() * 2 - 1 - lp);
      const shout = seg.shoutAt !== undefined && local >= seg.shoutAt && local < seg.shoutAt + 1.5 ? 5 : 1;
      v = seg.amp * shout * env * (lp * 2.2 + 0.3 * Math.sin(2 * Math.PI * 180 * t));
    }
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2);
  }
  return buf;
}

function extensionId(dir) {
  const hex = crypto.createHash('sha256').update(dir).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });

(async () => {
  console.log('building dist/ …');
  await build({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn' });
  const wav = programWav();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'access-control-allow-origin': '*' });
    res.end(wav);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const audioUrl = `http://127.0.0.1:${server.address().port}/program.wav`;

  const id = extensionId(dist);
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'al-shots-')), {
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: !process.env.HEADED,
    ignoreDefaultArgs: ['--mute-audio'],
    locale: 'en-US',
    colorScheme: 'light',
    deviceScaleFactor: 2,
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      `--allowlisted-extension-id=${id}`,
      '--autoplay-policy=no-user-gesture-required',
      '--lang=en-US',
    ],
  });
  const url = (p) => `chrome-extension://${id}/${p}`;

  try {
    const welcome =
      ctx.pages().find((p) => p.url().includes('/welcome/')) ??
      (await ctx.waitForEvent('page', { predicate: (p) => p.url().includes('/welcome/'), timeout: 10_000 }));

    // ---------- popup при первом открытии: предложение тура ----------
    const popup = await ctx.newPage();
    await popup.setViewportSize({ width: 340, height: 620 });
    await popup.goto(url('popup/index.html'));
    await popup.waitForSelector('.controls select');
    await shot(popup, 'popup-first-run');

    // ---------- страница приветствия: доступность, затем тур ----------
    await welcome.bringToFront();
    await welcome.setViewportSize({ width: 1100, height: 940 });
    await welcome.waitForSelector('#a11y-form fieldset');
    await welcome.waitForTimeout(800);
    await shot(welcome, 'welcome-accessibility');
    await welcome.click('#next');
    const frame = welcome.frameLocator('#tour-frame');
    await frame.locator('.tour-card').waitFor();
    for (let i = 0; i < 6; i++) await frame.locator('.tour-next').click();
    await welcome.waitForTimeout(600);
    await shot(welcome, 'welcome-tour');
    await frame.locator('.tour-card').press('Escape');
    await welcome.click('#next');
    await welcome.waitForTimeout(300);
    await welcome.close();

    // ---------- настоящий захват: программа играет во вкладке popup ----------
    await popup.bringToFront();
    await popup.reload();
    await popup.waitForSelector('.controls select');
    await popup.evaluate((src) => {
      const a = new Audio(src);
      a.id = 'program';
      document.body.append(a);
      return a.play();
    }, audioUrl);
    await popup.click('#toggle');
    await popup.waitForFunction(() => document.querySelector('#toggle').getAttribute('aria-pressed') === 'true');
    console.log(`playing ${TOTAL_S} s of test program …`);
    for (const seg of SEGMENTS.slice(1)) {
      await popup.waitForFunction((s) => document.querySelector('#program').currentTime >= s, seg.start, { timeout: 120_000, polling: 100 });
      // смена ролика: так же, как её сообщил бы content script на YouTube
      await popup.evaluate(() => chrome.runtime.sendMessage({ target: 'offscreen', type: 'media-event', event: 'new-media' }));
    }
    await popup.waitForFunction((s) => document.querySelector('#program').currentTime >= s, TOTAL_S - 6, { timeout: 120_000, polling: 250 });

    await popup.setViewportSize({ width: 340, height: 900 });
    await shot(popup, 'popup-processing');

    const panel = await ctx.newPage();
    await panel.setViewportSize({ width: 440, height: 1000 });
    await panel.goto(url('sidepanel/index.html'));
    await panel.waitForFunction(() => document.querySelectorAll('#videos tr').length >= 4, null, { timeout: 15_000 });
    await panel.waitForTimeout(1200);
    await shot(panel, 'sidepanel-light');

    // тёмная тема — из нижней панели, применяется во всех окнах
    await panel.selectOption('.pref-theme', 'dark');
    await panel.waitForTimeout(1200);
    await shot(panel, 'sidepanel-dark');
    await popup.bringToFront();
    await popup.waitForTimeout(800);
    await shot(popup, 'popup-dark');

    // доступность: крупный текст, высокий контраст, палитра для дальтоников
    await panel.bringToFront();
    await panel.evaluate(async () => {
      const { prefs } = await chrome.storage.local.get('prefs');
      await chrome.storage.local.set({ prefs: { ...prefs, theme: 'light', textSize: 'large', contrast: 'high', palette: 'cvd' } });
    });
    await panel.waitForTimeout(1500);
    await shot(panel, 'sidepanel-accessibility');

    await popup.evaluate(() => chrome.runtime.sendMessage({ target: 'background', type: 'stop' }));
  } finally {
    await ctx.close();
    server.close();
  }
  console.log(`screenshots: ${fs.readdirSync(out).join(', ')}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
