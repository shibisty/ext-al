import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { extensionPlugin } from './build/extension-plugin.ts';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Одна команда `vite build` собирает всё расширение в dist/:
 *  - страницы (popup, side panel, offscreen) и service worker — основная сборка ниже;
 *  - AudioWorklet-модуль, content script и theme-init — отдельные самодостаточные файлы,
 *    их дособирает extensionPlugin (там же манифест и проверка полноты dist).
 * Корень — src/, поэтому пути в dist короткие: popup/index.html, sidepanel/index.html.
 */
export default defineConfig(({ mode }) => ({
  root: r('src'),
  base: './',
  publicDir: r('public'),
  build: {
    outDir: r('dist'),
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    sourcemap: mode === 'development' ? 'inline' : true,
    rolldownOptions: {
      input: {
        'service-worker': r('src/background/index.ts'),
        offscreen: r('src/offscreen/index.html'),
        popup: r('src/popup/index.html'),
        sidepanel: r('src/sidepanel/index.html'),
        welcome: r('src/welcome/index.html'),
      },
      output: {
        // service worker должен лежать по фиксированному пути (dist/service-worker.js)
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  plugins: [extensionPlugin({ root: r('.') })],
}));
