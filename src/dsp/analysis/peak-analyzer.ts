import { amplitudeToDb } from './db';

/**
 * Накопитель сэмплового пика за окно (максимум |x| по всем каналам).
 * Межсемпловые пики (true peak) будут добавлены отдельным анализатором.
 */
export class PeakAccumulator {
  private peak = 0;

  push(channels: readonly Float32Array[]): void {
    let max = this.peak;
    for (const channel of channels) {
      for (let i = 0; i < channel.length; i++) {
        const s = Math.abs(channel[i]!);
        if (s > max) max = s;
      }
    }
    this.peak = max;
  }

  peakDb(): number {
    return amplitudeToDb(this.peak);
  }

  reset(): void {
    this.peak = 0;
  }
}
