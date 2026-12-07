// Run: node bench/run.cjs soak [seconds] [seed] [mode] [target] [calm]
import type { ModeId } from '../src/shared/types';
import { runSoak } from './soak';

const seconds = Number(process.argv[2] ?? 1800);
const seed = Number(process.argv[3] ?? 1);
const mode = (process.argv[4] ?? 'normal') as ModeId;
const target = Number(process.argv[5] ?? -20);
const calm = process.argv[6] === 'calm';
console.log(`soak: ${seconds} s of synthetic audio, seed ${seed}, mode ${mode}, target ${target} LUFS${calm ? ', calm scenario' : ''}`);
const r = runSoak({ seconds, seed, mode, target, calm, log: (l) => console.log(l) });
const f = (v: number, d = 2) => v.toFixed(d);
console.log(`\nframes: ${r.frames}, videos in the scenario: ${r.videos}, checked for quality: ${r.checkedVideos}`);
console.log(`time: ${f(r.wallS, 1)} s (${f(r.realtimeFactor, 1)}× faster than real time)`);
console.log(`max gain step per 100 ms: ${f(r.maxGainStepDb)} dB, max trim: ${f(r.maxTrimDb)} dB, limiter events (markers): ${r.limiterEvents}`);
console.log(`structures: history ≤ ${r.maxHistoryLength}, events ≤ ${r.maxEvents}, video archive ≤ ${r.maxArchivedVideos}`);
console.log(`JS heap at checkpoints, MB: ${r.heapMb.join(' → ')} (growth after warm-up: ${f(r.heapGrowthMb, 1)} MB)`);
for (const [mode, e] of Object.entries(r.errorsByMode)) {
  console.log(`  ${mode.padEnd(8)} videos ${String(e.n).padStart(3)}  mean |error| ${f(e.meanAbs)} LU  max ${f(e.max)} LU`);
}
if (r.worstVideo) console.log(`worst: ${f(r.worstVideo.error)} LU (mode ${r.worstVideo.mode}, target ${r.worstVideo.target}, input ${f(r.worstVideo.inputLufs, 1)} LUFS)`);
if (r.violations.length) {
  console.log(`\nVIOLATIONS (${r.violations.length}):`);
  for (const v of r.violations) console.log('  - ' + v);
  process.exit(1);
}
console.log('\nAll invariants hold.');
