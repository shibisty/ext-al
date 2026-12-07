// Запуск: node bench/run.cjs dsp — нагрузка каждой ступени DSP на 30 с стерео-звука.
import { PeakAccumulator } from '../src/dsp/analysis/peak-analyzer';
import { RmsAccumulator } from '../src/dsp/analysis/rms-analyzer';
import { KWeightingAccumulator } from '../src/dsp/analysis/k-weighting';
import { TruePeakAccumulator } from '../src/dsp/analysis/true-peak-analyzer';
import { Compressor } from '../src/dsp/processing/compressor';
import { Limiter } from '../src/dsp/processing/limiter';

const FS = 48000;
const B = 128;
const SECONDS = 30;
const N = FS * SECONDS;
let seed = 7;
const rnd = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;

const L = new Float32Array(N);
const R = new Float32Array(N);
for (let i = 0; i < N; i++) {
  const env = 0.3 + 0.7 * Math.abs(Math.sin((2 * Math.PI * 3 * i) / FS));
  L[i] = 0.5 * env * rnd();
  R[i] = 0.5 * env * rnd();
}
const outL = new Float32Array(N);
const outR = new Float32Array(N);

function time(label: string, fn: () => void): number {
  fn(); // прогрев JIT
  const t0 = process.hrtime.bigint();
  fn();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const load = (ms / (SECONDS * 1000)) * 100;
  console.log(`${label.padEnd(40)} ${ms.toFixed(0).padStart(6)} мс на ${SECONDS} с звука   ≈ ${load.toFixed(2)}% одного ядра`);
  return load;
}
const blocks = (fn: (s: number) => void): void => {
  for (let s = 0; s + B <= N; s += B) fn(s);
};
const pair = (s: number): Float32Array[] => [L.subarray(s, s + B), R.subarray(s, s + B)];
const outPair = (s: number): Float32Array[] => [outL.subarray(s, s + B), outR.subarray(s, s + B)];

const rms = time('RMS', () => { const a = new RmsAccumulator(); blocks((s) => a.push(pair(s))); });
const peak = time('Peak', () => { const a = new PeakAccumulator(); blocks((s) => a.push(pair(s))); });
const tp = time('True peak (4× оценка)', () => { const a = new TruePeakAccumulator(); blocks((s) => a.push(pair(s))); });
const k = time('K-weighting', () => { const a = new KWeightingAccumulator(FS); blocks((s) => { a.push(pair(s)); a.takePower(); }); });
const comp = time('Компрессор', () => { const c = new Compressor(FS, { thresholdLufs: -20, ratio: 3, kneeDb: 8 }); blocks((s) => c.process(pair(s), outPair(s))); });
const lim = time('Лимитер (lookahead 2 мс, true peak)', () => { const l = new Limiter(FS, { ceilingDb: -6 }); blocks((s) => l.process(pair(s), outPair(s))); });

const analyzer = rms + peak + tp + k;
console.log(`\nАнализатор целиком: ≈ ${analyzer.toFixed(2)}%`);
console.log(`ИТОГО (2 анализатора + компрессор + лимитер): ≈ ${(2 * analyzer + comp + lim).toFixed(2)}% одного ядра`);
