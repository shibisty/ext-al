/**
 * Extension build plugin:
 *  1. manifest.json: taken from src/manifest.json, with the version filled in from package.json;
 *  2. after the main build, builds three self-contained files without imports into dist/:
 *     audio-processors.js (ESM, loaded via audioWorklet.addModule),
 *     media-change-detector.js and theme-init.js (IIFE: classic scripts);
 *  3. checks dist: every path from the manifest exists, the self-contained files have no
 *     import/export, every locale has the same keys as the English one.
 */
import fs from 'node:fs';
import path from 'node:path';
import { build, type Plugin } from 'vite';

export interface ExtensionPluginOptions {
  /** Project root (where package.json is). */
  root: string;
}

interface Standalone {
  entry: string;
  fileName: string;
  format: 'es' | 'iife';
}

export const STANDALONE: readonly Standalone[] = [
  { entry: 'src/engine/worklets/index.ts', fileName: 'audio-processors.js', format: 'es' },
  { entry: 'src/content/media-change-detector.ts', fileName: 'media-change-detector.js', format: 'iife' },
  { entry: 'src/ui/theme-init.ts', fileName: 'theme-init.js', format: 'iife' },
];

export function makeManifest(root: string): Record<string, unknown> {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src/manifest.json'), 'utf8')) as Record<string, unknown>;
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  return { ...manifest, version: pkg.version };
}

/** Paths of the files the manifest refers to. */
export function manifestFiles(manifest: Record<string, unknown>): string[] {
  const m = manifest as {
    background?: { service_worker?: string };
    action?: { default_popup?: string };
    side_panel?: { default_path?: string };
    options_ui?: { page?: string };
    content_scripts?: { js?: string[] }[];
    icons?: Record<string, string>;
    default_locale?: string;
  };
  const files = [m.background?.service_worker, m.action?.default_popup, m.side_panel?.default_path, m.options_ui?.page];
  for (const cs of m.content_scripts ?? []) files.push(...(cs.js ?? []));
  files.push(...Object.values(m.icons ?? {}));
  if (m.default_locale) files.push(`_locales/${m.default_locale}/messages.json`);
  return files.filter((f): f is string => typeof f === 'string');
}

/** Interface pages that need theme-init.js. */
export const THEMED_PAGES = ['/popup/index.html', '/sidepanel/index.html', '/welcome/index.html'];

const IMPORT_RE = /^\s*(import|export)\b/m;

/** Checks the built dist. Returns a list of problems (empty — all good). */
export function verifyDist(outDir: string, requiredExtra: readonly string[] = []): string[] {
  const problems: string[] = [];
  const manifestPath = path.join(outDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return ['manifest.json is missing'];
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  for (const file of [...manifestFiles(manifest), ...requiredExtra]) {
    if (!fs.existsSync(path.join(outDir, file))) problems.push(`missing ${file}`);
  }
  for (const s of STANDALONE) {
    const file = path.join(outDir, s.fileName);
    if (!fs.existsSync(file)) problems.push(`missing ${s.fileName}`);
    else if (IMPORT_RE.test(fs.readFileSync(file, 'utf8'))) problems.push(`${s.fileName} must not contain import/export`);
  }
  const localesDir = path.join(outDir, '_locales');
  if (fs.existsSync(localesDir)) {
    const read = (lang: string) =>
      Object.keys(JSON.parse(fs.readFileSync(path.join(localesDir, lang, 'messages.json'), 'utf8')) as object).sort();
    const reference = read('en').join(',');
    for (const lang of fs.readdirSync(localesDir)) {
      if (read(lang).join(',') !== reference) problems.push(`_locales/${lang} keys differ from en`);
    }
  }
  return problems;
}

export function extensionPlugin(options: ExtensionPluginOptions): Plugin {
  let watchMode = false;
  let outDir = '';
  return {
    name: 'audio-leveler-extension',
    apply: 'build',
    configResolved(config) {
      watchMode = Boolean(config.build.watch);
      outDir = path.resolve(config.root, config.build.outDir);
    },
    // theme-init.js is a classic script in <head>: the theme is applied before
    // the first paint. It is injected after HTML processing so that Vite does not try to bundle it.
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        if (!THEMED_PAGES.some((page) => ctx.path.endsWith(page))) return;
        return [{ tag: 'script', attrs: { src: '/theme-init.js' }, injectTo: 'head' }];
      },
    },
    buildStart() {
      this.addWatchFile(path.join(options.root, 'src/manifest.json'));
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.json',
        source: `${JSON.stringify(makeManifest(options.root), null, 2)}\n`,
      });
    },
    async closeBundle() {
      for (const s of STANDALONE) {
        await build({
          configFile: false,
          logLevel: 'warn',
          publicDir: false,
          build: {
            outDir,
            emptyOutDir: false,
            target: 'es2022',
            minify: false,
            sourcemap: true,
            lib: {
              entry: path.join(options.root, s.entry),
              formats: [s.format],
              name: 'AudioLeveler',
              fileName: () => s.fileName,
            },
          },
        });
      }
      const problems = verifyDist(outDir, ['offscreen/index.html']);
      if (problems.length > 0) {
        const message = `dist check failed:\n  ${problems.join('\n  ')}`;
        if (watchMode) console.error(message);
        else throw new Error(message);
      }
    },
  };
}
