/**
 * Loudness histogram for whole-video totals (integrated loudness and LRA)
 * without storing every block: 0.1 LU bins from −70 to +10 LUFS, each holding a
 * value count and a power sum. Gating as in BS.1770-4 / EBU Tech 3342.
 * Memory does not depend on the video length.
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

  /** Number of values above the absolute threshold (−70 LUFS). */
  get count(): number {
    return this.total;
  }

  /** Add a linear power (K-weighted, like loudness blocks). */
  add(power: number): void {
    if (!(power > 0)) return;
    const lufs = LUFS_OFFSET + 10 * Math.log10(power);
    if (lufs <= MIN_LUFS) return; // absolute gate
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

  /** Loudness after the relative gate (−10 LU by default), LUFS. null — no data. */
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

  /** LRA: 95th minus 10th percentile after the −20 LU gate. null — not enough data. */
  lraLu(minCount = 50): number | null {
    const gated = this.gatedBins(LRA_RELATIVE_GATE_LU);
    if (gated === null) return null;
    let n = 0;
    for (let b = gated.from; b < BINS; b++) n += this.counts[b]!;
    if (n < minCount) return null;
    return this.percentileLufs(gated.from, n, 0.95) - this.percentileLufs(gated.from, n, 0.1);
  }

  /** First bin that passes the relative gate (by the bin's mean power). */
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
