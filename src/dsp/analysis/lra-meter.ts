/**
 * Loudness range (LRA) per EBU Tech 3342: 3-second short-term values,
 * absolute gate −70 LUFS, relative gate −20 LU, difference between the 95th and
 * 10th percentiles of the remaining values.
 */
import { gateThresholdPower, LRA_RELATIVE_GATE_LU, powerToLufs } from './loudness-gate';

function percentile(sorted: readonly number[], q: number): number {
  const position = q * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const fraction = position - lower;
  return sorted[lower]! * (1 - fraction) + sorted[upper]! * fraction;
}

export class LraMeter {
  private readonly values: number[] = [];

  /**
   * @param capacity  how many recent short-term values to keep
   * @param minValues how many values must survive gating before a result is given
   */
  constructor(
    private readonly capacity: number,
    private readonly minValues = 50,
  ) {}

  /** Add a short-term power (linear). Called every 100 ms. */
  push(shortTermPower: number): void {
    this.values.push(shortTermPower);
    if (this.values.length > this.capacity) this.values.shift();
  }

  reset(): void {
    this.values.length = 0;
  }

  /** LRA in LU, or null while there is not enough data. */
  lra(): number | null {
    const threshold = gateThresholdPower(this.values, LRA_RELATIVE_GATE_LU);
    if (threshold === null) return null;

    const lufs: number[] = [];
    for (const p of this.values) if (p > threshold) lufs.push(powerToLufs(p));
    if (lufs.length < this.minValues) return null;

    lufs.sort((a, b) => a - b);
    return percentile(lufs, 0.95) - percentile(lufs, 0.1);
  }
}
