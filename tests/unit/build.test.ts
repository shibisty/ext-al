import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeManifest, manifestFiles, STANDALONE, verifyDist } from '../../build/extension-plugin';

const root = path.resolve(__dirname, '../..');
let outDir = '';

beforeAll(async () => {
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'al-dist-'));
  await build({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'silent', build: { outDir } });
}, 120_000);

describe('extension build', () => {
  it('produces a complete dist (the plugin check passes)', () => {
    expect(verifyDist(outDir, ['offscreen/index.html'])).toEqual([]);
  });

  it('manifest: version from package.json, localized name, every referenced file exists', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.name).toBe('__MSG_extName__');
    expect(manifest.default_locale).toBe('en');
    for (const f of manifestFiles(manifest)) expect(fs.existsSync(path.join(outDir, f)), f).toBe(true);
    expect(makeManifest(root).version).toBe(pkg.version);
    // страница приветствия — она же страница настроек расширения
    expect(manifest.options_ui).toEqual({ page: 'welcome/index.html', open_in_tab: true });
  });

  it('standalone scripts are single files without import/export', () => {
    for (const s of STANDALONE) {
      const code = fs.readFileSync(path.join(outDir, s.fileName), 'utf8');
      expect(code, s.fileName).not.toMatch(/^\s*(import|export)\b/m);
    }
    const worklet = fs.readFileSync(path.join(outDir, 'audio-processors.js'), 'utf8');
    for (const name of ['analyzer-processor', 'compressor-processor', 'limiter-processor']) expect(worklet).toContain(name);
  });

  it('UI pages load theme-init.js before the app; offscreen does not', () => {
    for (const page of ['popup/index.html', 'sidepanel/index.html', 'welcome/index.html']) {
      const html = fs.readFileSync(path.join(outDir, page), 'utf8');
      const init = html.indexOf('<script src="/theme-init.js"></script>');
      expect(init, page).toBeGreaterThan(-1);
      expect(init, page).toBeLessThan(html.indexOf('</head>'));
    }
    expect(fs.readFileSync(path.join(outDir, 'offscreen/index.html'), 'utf8')).not.toContain('theme-init');
  });

  it('verifyDist reports what is missing', () => {
    const broken = fs.mkdtempSync(path.join(os.tmpdir(), 'al-broken-'));
    fs.writeFileSync(path.join(broken, 'manifest.json'), JSON.stringify({ background: { service_worker: 'sw.js' } }));
    fs.writeFileSync(path.join(broken, 'audio-processors.js'), 'import x from "./y.js";');
    const problems = verifyDist(broken);
    expect(problems).toContain('missing sw.js');
    expect(problems).toContain('audio-processors.js must not contain import/export');
    expect(problems).toContain('missing theme-init.js');
  });
});
