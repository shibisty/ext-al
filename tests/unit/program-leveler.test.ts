import { describe, expect, it } from 'vitest';
import { LoudnessMeter } from '../../src/dsp/analysis/loudness-meter';
import { lufsToPower } from '../../src/dsp/analysis/loudness-gate';
import { ProgramLeveler } from '../../src/dsp/processing/program-leveler';
import { getModeConfig, levelerParamsFor } from '../../src/dsp/modes';
import type { LevelerState, LevelerStatus, LoudnessReading, ModeId } from '../../src/shared/types';

const TARGET = -20;
const DT = 0.1;

interface Entry {
  t: number;
  gain: number;
  state: LevelerState;
  /** Momentary output loudness ≈ input + gain (null — silence). */
  out: number | null;
}

/** Closed-loop simulation: input meter -> controller (feed-forward), 100 ms blocks. */
class Sim {
  readonly leveler: ProgramLeveler;
  meter: LoudnessMeter;
  t = 0;
  log: Entry[] = [];

  constructor(mode: ModeId = 'normal', target = TARGET) {
    const cfg = getModeConfig(mode);
    this.leveler = new ProgramLeveler(levelerParamsFor(cfg, target));
    this.meter = new LoudnessMeter({ programWindowS: cfg.programWindowS });
  }

  /** `level(t)` — input loudness at time t relative to the start of this stretch; null — silence. */
  run(seconds: number, level: (tLocal: number) => number | null): void {
    const start = this.t;
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      const l = level(this.t - start);
      const reading = this.meter.push(l === null ? 0 : lufsToPower(l));
      const s = this.leveler.update(reading, DT);
      this.log.push({ t: this.t, gain: s.gainDb, state: s.state, out: l === null ? null : l + s.gainDb });
      this.t += DT;
    }
  }

  /** New video: a page event + resetting the measurements (as the engine does). */
  newMedia(): void {
    this.meter.reset();
    this.leveler.notify('new-media');
  }

  last(): Entry {
    return this.log[this.log.length - 1]!;
  }
}

describe('ProgramLeveler: leveling between videos', () => {
  it('lifts a quiet video (−30 LUFS) to the target within 10 seconds', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(10, () => -30);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
    expect(sim.last().gain).toBeGreaterThan(9);
  });

  it('brings a loud video (−10 LUFS) down to the target', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(10, () => -10);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
  });

  it('three videos in a row (−30, −12, −22) end up within ±1.5 LU of the target', () => {
    const sim = new Sim();
    const outs: number[] = [];
    for (const lufs of [-30, -12, -22]) {
      sim.newMedia();
      sim.run(12, () => lufs);
      outs.push(sim.last().out!);
    }
    for (const o of outs) expect(Math.abs(o - TARGET)).toBeLessThan(1.5);
    expect(Math.max(...outs) - Math.min(...outs)).toBeLessThan(2);
  });

  it('on a switch to a loud video the accumulated boost is dropped at once', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(10, () => -32); // boost around +12
    expect(sim.last().gain).toBeGreaterThan(10);
    sim.newMedia();
    sim.run(0.1, () => -10);
    expect(sim.last().gain).toBeLessThanOrEqual(0);
    // The first blocks of the new loud video must not exceed target + guard margin.
    expect(sim.last().out!).toBeLessThan(TARGET + 12 + 1);
  });
});

describe('ProgramLeveler: dynamics within a video are preserved', () => {
  it('gain barely moves with ±3 LU swings every 2 s', () => {
    const sim = new Sim();
    sim.newMedia();
    // Speech with quiet (−26) and loud (−20) phrases.
    sim.run(120, (t) => (Math.floor(t / 2) % 2 === 0 ? -26 : -20));
    const tail = sim.log.filter((e) => e.t >= 60).map((e) => e.gain);
    expect(Math.max(...tail) - Math.min(...tail)).toBeLessThan(1);
  });

  it('a shout (+15 LU over speech) stays clearly louder than speech', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(40, () => -30); // speech
    const speechOut = sim.last().out!;
    sim.run(1, () => -15); // a 1 s shout
    const screamOut = Math.max(...sim.log.slice(-10).map((e) => e.out!));
    expect(screamOut - speechOut).toBeGreaterThan(8);
  });
});

describe('ProgramLeveler: sudden change without a page event', () => {
  it('guard quickly lowers the gain when an ad is 18 LU louder', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -30); // gain ≈ +10
    sim.run(1.5, () => -12); // no newMedia
    const e = sim.last();
    expect(e.out!).toBeLessThan(TARGET + 12 + 1.5); // within target + margin
    expect(sim.log.slice(-15).some((x) => x.state === 'guard')).toBe(true);
  });

  it('30 seconds after the jump the output is near the target again', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -30);
    sim.run(30, () => -12);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
  });
});

describe('ProgramLeveler: pauses, silence, noise', () => {
  it('silence freezes the gain, and there is no jump after it', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -25);
    const before = sim.last().gain;
    sim.run(40, () => null);
    expect(Math.abs(sim.last().gain - before)).toBeLessThan(0.1);
    expect(sim.last().state).toBe('frozen');
    // At no point during the silence may the gain drift from where it was.
    const silent = sim.log.filter((e) => e.out === null).map((e) => e.gain);
    expect(Math.max(...silent) - Math.min(...silent)).toBeLessThan(0.05);
    sim.run(2, () => -25);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
  });

  it('short pauses within speech do not raise the gain', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -25);
    const before = sim.last().gain;
    // 60 s of speech with 1.5 s pauses every 4 s.
    sim.run(60, (t) => (t % 4 < 2.5 ? -25 : null));
    const tail = sim.log.slice(-300).map((e) => e.gain);
    expect(Math.max(...tail) - before).toBeLessThan(0.7);
  });

  it('below the noise floor (−58 LUFS) the gain does not grow', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -58);
    expect(sim.last().gain).toBe(0);
    expect(sim.last().state).toBe('frozen');
  });

  it('boost is limited by maxBoost (−45 LUFS → at most +12 dB in Normal)', () => {
    const sim = new Sim('normal');
    sim.newMedia();
    sim.run(40, () => -45);
    expect(sim.last().gain).toBeLessThanOrEqual(12.0001);
    expect(sim.last().gain).toBeGreaterThan(11.5);
  });

  it('cut is limited by maxCut (0 LUFS → at least −24 dB in Normal)', () => {
    const sim = new Sim('normal');
    sim.newMedia();
    sim.run(30, () => 0);
    expect(sim.last().gain).toBeGreaterThanOrEqual(-24.0001);
  });
});

describe('ProgramLeveler: bypass, target, seek', () => {
  it('bypass returns the gain to 0 dB within a couple of seconds and back with fast-lock', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(15, () => -30);
    expect(sim.last().gain).toBeGreaterThan(9);

    sim.leveler.setBypass(true);
    sim.run(2, () => -30);
    expect(sim.last().gain).toBe(0);
    expect(sim.last().state).toBe('bypass');

    sim.leveler.setBypass(false);
    sim.run(0.1, () => -30);
    expect(sim.last().state).toBe('fast-lock');
    sim.run(4, () => -30);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
  });

  it('a target change turns on fast-lock and converges quickly to the new target', () => {
    const sim = new Sim('normal', -20);
    sim.newMedia();
    sim.run(15, () => -30);
    // Target −24: needs +6 gain instead of +10 (reachable within maxBoost).
    sim.leveler.setParams(levelerParamsFor(getModeConfig('normal'), -24));
    sim.run(0.1, () => -30);
    expect(sim.last().state).toBe('fast-lock');
    sim.run(4, () => -30);
    expect(Math.abs(sim.last().out! - -24)).toBeLessThan(1);
  });

  it('a seek turns on fast-lock without resetting the measurements', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(15, () => -30);
    sim.leveler.notify('seek');
    sim.run(0.1, () => -30);
    expect(sim.last().state).toBe('fast-lock');
    expect(Math.abs(sim.last().gain - 10)).toBeLessThan(1);
  });

  it('fast-lock ends: after 6 seconds the state is tracking', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(6.5, () => -30);
    expect(sim.last().state).toBe('tracking');
  });
});

describe('Modes', () => {
  it('Night reacts to loud sound more strictly and faster than Normal', () => {
    const n = getModeConfig('normal').leveler;
    const night = getModeConfig('night').leveler;
    const max = getModeConfig('maximum').leveler;
    expect(night.guardMarginLu).toBeLessThan(n.guardMarginLu);
    expect(night.tauDownS).toBeLessThan(n.tauDownS);
    expect(night.maxBoostDb).toBeGreaterThan(n.maxBoostDb);
    expect(max.guardMarginLu).toBeLessThan(night.guardMarginLu);
    expect(max.maxBoostDb).toBeGreaterThan(night.maxBoostDb);
    expect(getModeConfig('maximum').programWindowS).toBeLessThan(getModeConfig('normal').programWindowS);
  });

  it('in Night mode a loud video is tamed at least as well as in Normal', () => {
    for (const mode of ['normal', 'night', 'maximum'] as const) {
      const sim = new Sim(mode);
      sim.newMedia();
      sim.run(20, () => -10);
      expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1.5);
    }
  });
});

/**
 * Closed model “gain → compressor → output meter”.
 * The compressor here is a static per-block curve: ratio 3 above a threshold = the target.
 */
describe('ProgramLeveler: trim based on the output level', () => {
  const R = 3;
  const compress = (lufs: number) => (lufs > TARGET ? TARGET + (lufs - TARGET) / R : lufs);

  class Loop {
    leveler: ProgramLeveler;
    inMeter = new LoudnessMeter({ programWindowS: 20 });
    outMeter = new LoudnessMeter({ programWindowS: 20 });
    lastOutProgram: number | null = null;
    t = 0;
    trims: number[] = [];
    outs: number[] = [];

    constructor(mode: ModeId = 'normal') {
      const cfg = getModeConfig(mode);
      this.leveler = new ProgramLeveler(levelerParamsFor(cfg, TARGET));
      this.inMeter = new LoudnessMeter({ programWindowS: cfg.programWindowS });
    }

    run(seconds: number, level: (t: number) => number): void {
      for (let i = 0; i < Math.round(seconds / DT); i++) {
        const l = level(this.t);
        const reading = this.inMeter.push(lufsToPower(l));
        const status = this.leveler.update(reading, DT, this.lastOutProgram);
        // As in the engine: once the ramp-up is over, the output meter starts from a clean slate.
        if (this.leveler.takeMeterReset()) {
          this.outMeter.reset();
          this.lastOutProgram = null;
        }
        const out = this.outMeter.push(lufsToPower(compress(l + status.gainDb)));
        this.lastOutProgram = out.programLufs;
        this.trims.push(this.leveler.trimDb);
        this.outs.push(out.programLufs);
        this.t += DT;
      }
    }

    newMedia(): void {
      this.inMeter.reset();
      this.leveler.notify('new-media');
    }
  }

  // Speech-like swings: −26 / −20 / −14 LUFS, 1 s each.
  const speech = (t: number) => [-26, -20, -14][Math.floor(t) % 3]!;

  it('compensates compression losses: output program loudness converges to the target', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(90, speech);
    expect(Math.abs(loop.outs[loop.outs.length - 1]! - TARGET)).toBeLessThan(1);
    expect(loop.leveler.trimDb).toBeGreaterThan(0.5);
  });

  it('no overshoot after a new video: the trim does not learn from the ramp-up (measured in a real browser)', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(60, () => -30); // a steady tone needs no compression at the target: the trim must stay ≈ 0
    // Before this fix the trim went to +2 dB within 3 s and the output stayed ~1 LU above the target for about a minute.
    const settled = loop.outs.slice(100); // after 10 s
    expect(Math.max(...settled.map((v) => Math.abs(v - TARGET)))).toBeLessThan(0.7);
    expect(Math.max(...loop.trims)).toBeLessThan(1);
  });

  it('the loop is stable: the trim does not oscillate in steady state', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(120, speech);
    const tail = loop.trims.slice(-300);
    expect(Math.max(...tail) - Math.min(...tail)).toBeLessThan(0.4);
  });

  it('after a switch to a steady video the output reaches the target within 15 seconds', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(60, speech);
    loop.newMedia();
    loop.run(15, () => -22);
    expect(Math.abs(loop.outs[loop.outs.length - 1]! - TARGET)).toBeLessThan(1.5);
  });

  it('anti-windup: on a quiet video at the gain limit the trim does not inflate', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(80, () => -45); // needs +25, the limit is +12: the output cannot reach the target
    expect(loop.leveler.trimDb).toBeLessThan(4);
    // The loud video that follows must not inherit leftover trim.
    loop.newMedia();
    loop.run(15, speech);
    expect(Math.abs(loop.outs[loop.outs.length - 1]! - TARGET)).toBeLessThan(2);
  });

  it('bypass: 0 dB gain, but the learned trim is kept (A/B without a ramp-up)', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(60, speech);
    const learned = loop.leveler.trimDb;
    const gainBefore = loop.leveler.gainDb;
    expect(learned).toBeGreaterThan(0.5);

    loop.leveler.setBypass(true);
    loop.run(3, speech);
    expect(loop.leveler.gainDb).toBe(0);
    expect(Math.abs(loop.leveler.trimDb - learned)).toBeLessThan(0.05); // frozen

    loop.leveler.setBypass(false);
    loop.run(2, speech);
    // Processing comes back with the previous gain at once, without re-learning the trim.
    expect(Math.abs(loop.leveler.gainDb - gainBefore)).toBeLessThan(0.4);
    expect(Math.abs(loop.leveler.trimDb - learned)).toBeLessThan(0.3);
    expect(Math.abs(loop.outs[loop.outs.length - 1]! - TARGET)).toBeLessThan(1);
  });

  it('without an output measurement the trim does not change (backward compatibility)', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -30);
    expect(sim.leveler.trimDb).toBe(0);
  });
});

describe('ProgramLeveler: loudness-matched bypass (a fair A/B)', () => {
  it('the gain stays at the program gain, while the compression trim is removed', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -30); // program gain ≈ +10
    sim.leveler.setParams(levelerParamsFor(getModeConfig('normal'), TARGET));
    sim.leveler.setBypass(true, true);
    sim.run(3, () => -30);
    expect(sim.last().state).toBe('bypass-matched');
    // The output level is still near the target: loudness is matched.
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
    expect(sim.last().gain).toBeGreaterThan(9);
  });

  it('raw bypass gives 0 dB, matched bypass holds the target level', () => {
    const raw = new Sim();
    raw.newMedia();
    raw.run(20, () => -30);
    raw.leveler.setBypass(true, false);
    raw.run(2, () => -30);
    expect(raw.last().state).toBe('bypass');
    expect(raw.last().gain).toBe(0);

    const matched = new Sim();
    matched.newMedia();
    matched.run(20, () => -30);
    matched.leveler.setBypass(true, true);
    matched.run(2, () => -30);
    expect(matched.last().gain).toBeGreaterThan(9);
  });

  it('a video change in matched bypass is leveled too', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.leveler.setBypass(true, true);
    sim.run(10, () => -30);
    sim.newMedia();
    sim.run(10, () => -12);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1.5);
  });

  it('leaving bypass without a pause: tracking kept running idle', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(20, () => -30);
    sim.leveler.setBypass(true, false);
    sim.newMedia();
    sim.run(10, () => -12); // a different video arrived during bypass
    sim.leveler.setBypass(false);
    sim.run(1, () => -12);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1.5);
  });
});

describe('ProgramLeveler: guard releases quickly (a shout within a video does not choke the sound for long)', () => {
  // Isolate the guard: program loudness is constant (−25), only momentary changes.
  // Then any remaining gain dip after a shout is the guard's fault, not the program estimate's.
  const reading = (momentary: number, program = -25): LoudnessReading => ({
    momentaryLufs: momentary,
    shortTermLufs: momentary,
    programLufs: program,
    lraLu: null,
  });

  function settled(mode: ModeId): ProgramLeveler {
    const lev = new ProgramLeveler(levelerParamsFor(getModeConfig(mode), TARGET));
    lev.notify('new-media');
    for (let i = 0; i < 400; i++) lev.update(reading(-25), DT); // 40 s: the gain has settled (+5 dB)
    return lev;
  }
  const drive = (lev: ProgramLeveler, seconds: number, momentary: number): LevelerStatus[] =>
    Array.from({ length: Math.round(seconds / DT) }, () => lev.update(reading(momentary), DT));

  for (const mode of ['normal', 'night', 'maximum'] as const) {
    it(`${mode}: after a shout the gain recovers within seconds (≤1.2 dB at 6 s, ≤0.3 dB at 12 s), not tens of seconds`, () => {
      const lev = settled(mode);
      const before = lev.gainDb;
      expect(before).toBeGreaterThan(4);
      for (let k = 0; k < 3; k++) {
        drive(lev, 1, -11); // a shout 14 LU over speech
        drive(lev, 6, -25);
        expect(Math.abs(lev.gainDb - before)).toBeLessThan(1.2);
        drive(lev, 6, -25);
        expect(Math.abs(lev.gainDb - before)).toBeLessThan(0.3);
        drive(lev, 7, -25);
      }
    });
  }

  it('during a shout the guard triggers and holds the output near target + margin', () => {
    const lev = settled('night');
    const before = lev.gainDb;
    const during = drive(lev, 1.5, -11);
    expect(during.some((s) => s.state === 'guard')).toBe(true);
    expect(Math.min(...during.map((s) => s.gainDb))).toBeLessThan(before - 3);
    const margin = getModeConfig('night').leveler.guardMarginLu;
    // The attack follows the 400 ms meter, so the first ~0.5 s do not count.
    const late = during.slice(6);
    for (const s of late) expect(-11 + s.gainDb).toBeLessThan(TARGET + margin + 2);
  });

  it('a long louder ad: the guard holds, the program gain takes over, and the guard releases', () => {
    const lev = settled('normal');
    // An ad 18 LU louder: both momentary and program loudness went up.
    for (let i = 0; i < 300; i++) lev.update(reading(-7, -7), DT); // 30 s
    const s = lev.update(reading(-7, -7), DT);
    expect(-7 + s.gainDb).toBeGreaterThan(TARGET - 1.5);
    expect(-7 + s.gainDb).toBeLessThan(TARGET + 1.5);
    expect(s.state).not.toBe('guard');
  });

  it('the guard releases in silence too (no stuck offset after the player stops)', () => {
    const lev = settled('night');
    const before = lev.gainDb;
    drive(lev, 1, -8); // a loud hit
    drive(lev, 30, -100); // silence
    drive(lev, 3, -25);
    expect(Math.abs(lev.gainDb - before)).toBeLessThan(0.3);
  });
});
