import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { extensionPlugin } from './build/extension-plugin.ts';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * A single `vite build` command builds the whole extension into dist/:
 *  - pages (popup, side panel, offscreen, welcome) and the service worker — the main build below;
 *  - the AudioWorklet module, the content script and theme-init — separate self-contained files,
 *    built by extensionPlugin (which also emits the manifest and checks that dist is complete).
 * The root is src/, so paths in dist are short: popup/index.html, sidepanel/index.html.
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
        // the service worker must live at a fixed path (dist/service-worker.js)
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  plugins: [extensionPlugin({ root: r('.') })],
}));
