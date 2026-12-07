import { powerToDb } from './db';

/**
 * Accumulator of RMS over a window. Power is averaged over all channels and samples.
 * Does not allocate in push(): it is called from the audio thread.
 */
export class RmsAccumulator {
  private sumSquares = 0;
  private samples = 0;

  push(channels: readonly Float32Array[]): void {
    for (const channel of channels) {
      let sum = 0;
      for (let i = 0; i < channel.length; i++) {
        const s = channel[i]!;
        sum += s * s;
      }
      this.sumSquares += sum;
      this.samples += channel.length;
    }
  }

  rmsDb(): number {
    return this.samples === 0 ? powerToDb(0) : powerToDb(this.sumSquares / this.samples);
  }

  reset(): void {
    this.sumSquares = 0;
    this.samples = 0;
  }
}
