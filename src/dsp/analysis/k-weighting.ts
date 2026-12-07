/**
 * K-weighting per ITU-R BS.1770: a high shelf (~+4 dB above 1.5 kHz) and
 * the RLB high-pass (~38 Hz). Coefficients are computed for any sample
 * rate (the formulas reproduce the standard 48 kHz values).
 */

export interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface KWeightingCoefficients {
  shelf: BiquadCoefficients;
  highpass: BiquadCoefficients;
}

export function kWeightingCoefficients(sampleRate: number): KWeightingCoefficients {
  // Stage 1: high shelf.
  const shelfF0 = 1681.974450955533;
  const shelfGainDb = 3.999843853973347;
  const shelfQ = 0.7071752369554196;
  const k1 = Math.tan((Math.PI * shelfF0) / sampleRate);
  const vh = 10 ** (shelfGainDb / 20);
  const vb = vh ** 0.4996667741545416;
  const a0s = 1 + k1 / shelfQ + k1 * k1;
  const shelf: BiquadCoefficients = {
    b0: (vh + (vb * k1) / shelfQ + k1 * k1) / a0s,
    b1: (2 * (k1 * k1 - vh)) / a0s,
    b2: (vh - (vb * k1) / shelfQ + k1 * k1) / a0s,
    a1: (2 * (k1 * k1 - 1)) / a0s,
    a2: (1 - k1 / shelfQ + k1 * k1) / a0s,
  };

  // Stage 2: high-pass (RLB). Numerator [1, −2, 1] WITHOUT normalising by a0 —
  // that is how BS.1770 defines it (HF gain ≈ +0.04 dB) and how reference
  // meters compute it, so our values match theirs.
  const hpF0 = 38.13547087602444;
  const hpQ = 0.5003270373238773;
  const k2 = Math.tan((Math.PI * hpF0) / sampleRate);
  const a0h = 1 + k2 / hpQ + k2 * k2;
  const highpass: BiquadCoefficients = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k2 * k2 - 1)) / a0h,
    a2: (1 - k2 / hpQ + k2 * k2) / a0h,
  };

  return { shelf, highpass };
}

/** Biquad, transposed direct form II. State in double precision. */
export class Biquad {
  private z1 = 0;
  private z2 = 0;
  constructor(private readonly c: BiquadCoefficients) {}

  process(x: number): number {
    const c = this.c;
    const y = c.b0 * x + this.z1;
    this.z1 = c.b1 * x - c.a1 * y + this.z2;
    this.z2 = c.b2 * x - c.a2 * y;
    return y;
  }
}

/** Channel weight for power summation (BS.1770). */
export function channelWeight(index: number, channelCount: number): number {
  if (channelCount >= 6) {
    // 5.1 order: L R C LFE Ls Rs. LFE is ignored, surrounds get +1.5 dB.
    if (index === 3) return 0;
    if (index >= 4) return 1.41;
  }
  return 1;
}

interface ChannelFilter {
  shelf: Biquad;
  highpass: Biquad;
  weight: number;
}

/**
 * Accumulator of K-weighted power over a window. No allocations in push().
 * takePower() = Σ_c weight_c × (Σ x²_c / frames) — the BS.1770 “z” for the window.
 */
export class KWeightingAccumulator {
  private readonly coefficients: KWeightingCoefficients;
  private filters: ChannelFilter[] = [];
  private sumSquares = new Float64Array(0);
  private frames = 0;

  constructor(sampleRate: number) {
    this.coefficients = kWeightingCoefficients(sampleRate);
  }

  push(channels: readonly Float32Array[]): void {
    const count = channels.length;
    if (count === 0) return;
    if (count !== this.filters.length) this.configure(count);

    let frames = 0;
    for (let c = 0; c < count; c++) {
      const filter = this.filters[c]!;
      if (filter.weight === 0) continue;
      const data = channels[c]!;
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const y = filter.highpass.process(filter.shelf.process(data[i]!));
        sum += y * y;
      }
      this.sumSquares[c] = this.sumSquares[c]! + sum;
      frames = data.length;
    }
    this.frames += frames;
  }

  takePower(): number {
    let power = 0;
    if (this.frames > 0) {
      for (let c = 0; c < this.filters.length; c++) {
        power += this.filters[c]!.weight * (this.sumSquares[c]! / this.frames);
      }
    }
    this.sumSquares.fill(0);
    this.frames = 0;
    return power;
  }

  private configure(count: number): void {
    this.filters = Array.from({ length: count }, (_, index) => ({
      shelf: new Biquad(this.coefficients.shelf),
      highpass: new Biquad(this.coefficients.highpass),
      weight: channelWeight(index, count),
    }));
    this.sumSquares = new Float64Array(count);
    this.frames = 0;
  }
}
