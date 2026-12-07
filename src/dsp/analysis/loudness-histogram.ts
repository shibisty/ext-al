/**
 * Гистограмма громкости для итогов по видео целиком (интегральная громкость и LRA)
 * без хранения всех блоков: бины по 0.1 LU от −70 до +10 LUFS, в каждом — число
 * значений и сумма мощностей. Гейтинг как в BS.1770-4 / EBU Tech 3342.
 * Память не зависит от длины видео.
 */
import { LRA_RELATIVE_GATE_LU, LUFS_OFFSET, PROGRAM_RELATIVE_GATE_LU, powerToLufs } from './loudness-gate';

const MIN_LUFS = -70;
const MAX_LUFS = 10;
const BIN_LU = 0.1;
const BINS = Math.round((MAX_LUFS - MIN_LUFS) / BIN_LU);

export class LoudnessHistogram {
  private readonly counts = new Uint32Array(BINS);
  private readonly sums = new Float64Array(BINS);
  private total = 0;

  /** Число значений выше абсолютного порога (−70 LUFS). */
  get count(): number {
    return this.total;
  }

  /** Добавить линейную мощность (K-взвешенную, как у блоков громкости). */
  add(power: number): void {
    if (!(power > 0)) return;
    const lufs = LUFS_OFFSET + 10 * Math.log10(power);
    if (lufs <= MIN_LUFS) return; // абсолютный гейт
    const bin = Math.min(BINS - 1, Math.floor((lufs - MIN_LUFS) / BIN_LU));
    this.counts[bin] = this.counts[bin]! + 1;
    this.sums[bin] = this.sums[bin]! + power;
    this.total++;
  }

  reset(): void {
    this.counts.fill(0);
    this.sums.fill(0);
    this.total = 0;
  }

  /** Громкость после относительного гейта (по умолчанию −10 LU), LUFS. null — нет данных. */
  gatedLufs(relativeGateLu = PROGRAM_RELATIVE_GATE_LU): number | null {
    const gated = this.gatedBins(relativeGateLu);
    if (gated === null) return null;
    let sum = 0;
    let count = 0;
    for (let b = gated.from; b < BINS; b++) {
      sum += this.sums[b]!;
      count += this.counts[b]!;
    }
    return count === 0 ? null : powerToLufs(sum / count);
  }

  /** LRA: разница 95-го и 10-го перцентилей после гейта −20 LU. null — данных мало. */
  lraLu(minCount = 50): number | null {
    const gated = this.gatedBins(LRA_RELATIVE_GATE_LU);
    if (gated === null) return null;
    let n = 0;
    for (let b = gated.from; b < BINS; b++) n += this.counts[b]!;
    if (n < minCount) return null;
    return this.percentileLufs(gated.from, n, 0.95) - this.percentileLufs(gated.from, n, 0.1);
  }

  /** Первый бин, прошедший относительный гейт (по средней мощности бина). */
  private gatedBins(relativeGateLu: number): { from: number } | null {
    if (this.total === 0) return null;
    let sum = 0;
    for (let b = 0; b < BINS; b++) sum += this.sums[b]!;
    const threshold = (sum / this.total) * 10 ** (relativeGateLu / 10);
    for (let b = 0; b < BINS; b++) {
      const c = this.counts[b]!;
      if (c > 0 && this.sums[b]! / c > threshold) return { from: b };
    }
    return null;
  }

  private percentileLufs(from: number, n: number, q: number): number {
    const rank = q * (n - 1);
    let seen = 0;
    for (let b = from; b < BINS; b++) {
      const c = this.counts[b]!;
      if (c === 0) continue;
      seen += c;
      if (seen > rank) return powerToLufs(this.sums[b]! / c);
    }
    return powerToLufs(this.sums[BINS - 1]! / Math.max(1, this.counts[BINS - 1]!));
  }
}
