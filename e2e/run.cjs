/**
 * Браузерные (Chromium) тесты: настройки (ползунок + поле LUFS), график на Canvas
 * и сквозная проверка настоящего AudioEngine с настоящими AudioWorklet-процессорами.
 *
 *   npm run e2e           # ≈ 1–2 минуты (сквозной тест идёт в реальном времени)
 *
 * Браузер: установленный Google Chrome (channel 'chrome') или путь из CHROME_PATH.
 *
 * Скриншоты и логи — в e2e/.out/. API расширения (chrome.*) здесь не нужны:
 * движку достаточно chrome.runtime.getURL, он подставляется в pages/engine.html.
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const www = path.join(__dirname, '.www');
const outDir = path.join(__dirname, '.out');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

async function bundle() {
  fs.rmSync(www, { recursive: true, force: true });
  fs.mkdirSync(www, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const common = { bundle: true, target: 'es2022', logLevel: 'warning' };
  await build({ ...common, entryPoints: [path.join(__dirname, 'entries/ui-entry.ts')], format: 'iife', outfile: path.join(www, 'ui.js') });
  await build({ ...common, entryPoints: [path.join(__dirname, 'entries/engine-entry.ts')], format: 'iife', outfile: path.join(www, 'engine.js') });
  // Тот же состав, что и в vite.worklet.config.ts: один файл без import.
  await build({ ...common, entryPoints: [path.join(root, 'src/engine/worklets/index.ts')], format: 'esm', outfile: path.join(www, 'audio-processors.js') });

  const worklet = fs.readFileSync(path.join(www, 'audio-processors.js'), 'utf8');
  if (/^\s*(import|export)\b/m.test(worklet)) throw new Error('audio-processors.js must not contain import/export');

  fs.copyFileSync(path.join(root, 'src/ui/styles.css'), path.join(www, 'common.css'));
  for (const file of fs.readdirSync(path.join(__dirname, 'pages'))) {
    fs.copyFileSync(path.join(__dirname, 'pages', file), path.join(www, file));
  }
}

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.join(www, path.normalize(req.url.split('?')[0]).replace(/^(\.\.[/\\])+/, ''));
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(req.url === '/favicon.ico' ? 204 : 404); res.end(); return; }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

(async () => {
  await bundle();
  const server = await serve();
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), args: ['--autoplay-policy=no-user-gesture-required'] });

  const only = process.argv[2]; // например: node e2e/run.cjs controls
  // soak идёт ≈ 3 минуты, поэтому запускается только явно: node e2e/run.cjs soak
  const suites = (only ? [only] : ['controls', 'graph', 'engine']);
  let failed = 0;
  for (const name of suites) {
    const started = Date.now();
    const result = await require(`./tests/${name}.cjs`)({ browser, baseUrl, outDir });
    failed += result.failed;
    console.log(`${result.name}: ${result.passed} passed, ${result.failed} failed (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  }
  await browser.close();
  server.close();
  console.log(failed ? `\nFAILED: ${failed}` : '\nAll browser tests passed.');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
