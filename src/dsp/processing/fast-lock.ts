/**
 * Fast-lock: a short period of fast gain adjustment after a video change,
 * a seek or a target change. Time is counted in controller ticks
 * (not wall-clock time), so the behaviour is reproducible in tests.
 */
export class FastLock {
  private remainingS = 0;

  /** Turn on (or extend) fast-lock for at least `seconds`. */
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
