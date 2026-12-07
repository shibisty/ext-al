// Запуск: node bench/run.cjs soak [секунд] [seed] [mode] [target] [calm]
import type { ModeId } from '../src/shared/types';
import { runSoak } from './soak';

const seconds = Number(process.argv[2] ?? 1800);
const seed = Number(process.argv[3] ?? 1);
const mode = (process.argv[4] ?? 'normal') as ModeId;
const target = Number(process.argv[5] ?? -20);
const calm = process.argv[6] === 'calm';
console.log(`soak: ${seconds} с синтетического звука, seed ${seed}, режим ${mode}, цель ${target} LUFS${calm ? ', спокойный сценарий' : ''}`);
const r = runSoak({ seconds, seed, mode, target, calm, log: (l) => console.log(l) });
const f = (v: number, d = 2) => v.toFixed(d);
console.log(`\nкадров: ${r.frames}, видео в сценарии: ${r.videos}, проверено на качество: ${r.checkedVideos}`);
console.log(`время: ${f(r.wallS, 1)} с (в ${f(r.realtimeFactor, 1)}× быстрее реального времени)`);
console.log(`макс. скачок усиления за 100 мс: ${f(r.maxGainStepDb)} дБ, макс. подстройка: ${f(r.maxTrimDb)} дБ, срабатываний лимитера (маркеры): ${r.limiterEvents}`);
console.log(`структуры: история ≤ ${r.maxHistoryLength}, события ≤ ${r.maxEvents}, архив видео ≤ ${r.maxArchivedVideos}`);
console.log(`куча JS по контрольным точкам, МБ: ${r.heapMb.join(' → ')} (рост после прогрева: ${f(r.heapGrowthMb, 1)} МБ)`);
for (const [mode, e] of Object.entries(r.errorsByMode)) {
  console.log(`  ${mode.padEnd(8)} видео ${String(e.n).padStart(3)}  средняя |ошибка| ${f(e.meanAbs)} LU  макс ${f(e.max)} LU`);
}
if (r.worstVideo) console.log(`худшее: ${f(r.worstVideo.error)} LU (режим ${r.worstVideo.mode}, цель ${r.worstVideo.target}, вход ${f(r.worstVideo.inputLufs, 1)} LUFS)`);
if (r.violations.length) {
  console.log(`\nНАРУШЕНИЯ (${r.violations.length}):`);
  for (const v of r.violations) console.log('  - ' + v);
  process.exit(1);
}
console.log('\nИнварианты соблюдены.');
