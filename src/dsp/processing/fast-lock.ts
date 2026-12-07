/**
 * Fast-lock: короткий период быстрой подстройки усиления после смены видео,
 * перемотки или изменения цели. Время считается по тикам контроллера
 * (а не по часам), поэтому поведение воспроизводимо в тестах.
 */
export class FastLock {
  private remainingS = 0;

  /** Включить (или продлить) fast-lock минимум на `seconds`. */
  trigger(seconds: number): void {
    this.remainingS = Math.max(this.remainingS, seconds);
  }

  tick(dt: number): void {
    this.remainingS = Math.max(0, this.remainingS - dt);
  }

  get active(): boolean {
    return this.remainingS > 0;
  }

  clear(): void {
    this.remainingS = 0;
  }
}
