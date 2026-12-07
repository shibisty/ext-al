/**
 * Диапазон громкости (LRA) по EBU Tech 3342: 3-секундные short-term значения,
 * абсолютный гейт −70 LUFS, относительный −20 LU, разница между 95-м и
 * 10-м перцентилями оставшихся значений.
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
   * @param capacity  сколько последних short-term значений хранить
   * @param minValues сколько значений нужно после гейтинга, чтобы выдать результат
   */
  constructor(
    private readonly capacity: number,
    private readonly minValues = 50,
  ) {}

  /** Добавить short-term мощность (линейную). Вызывается с шагом 100 мс. */
  push(shortTermPower: number): void {
    this.values.push(shortTermPower);
    if (this.values.length > this.capacity) this.values.shift();
  }

  reset(): void {
    this.values.length = 0;
  }

  /** LRA в LU или null, пока данных недостаточно. */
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
