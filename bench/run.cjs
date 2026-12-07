/**
 * Builds and runs the scripts in bench/ with esbuild (already in the project):
 *   node bench/run.cjs soak [seconds] [seed]   # soak test (hours of audio in minutes)
 *   node bench/run.cjs dsp                     # load of each DSP stage
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');

const [name, ...rest] = process.argv.slice(2);
const entries = { soak: 'run-soak.ts', dsp: 'run-dsp.ts' };
if (!entries[name]) {
  console.error('usage: node bench/run.cjs <soak|dsp> [args]');
  process.exit(2);
}
const outDir = path.join(__dirname, '.out');
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, `${name}.cjs`);
buildSync({ entryPoints: [path.join(__dirname, entries[name])], bundle: true, platform: 'node', format: 'cjs', target: 'node18', outfile, logLevel: 'warning' });
const r = spawnSync(process.execPath, ['--expose-gc', outfile, ...rest], { stdio: 'inherit' });
process.exit(r.status ?? 1);
