/**
 * Program Leveler — the main loop that evens out loudness between videos.
 *
 * Idea: the gain follows ONE slow quantity — the program loudness at the INPUT
 * (a gated sliding window). The loop is feed-forward: it does not depend on
 * its own output, so it cannot oscillate.
 *
 *   desired gain = target − program loudness   (within maxBoost / maxCut)
 *
 * Individual phrases, shouts and pauses barely affect program loudness
 * (a 10–30 s window + gating), and the gain moves with a time constant of seconds.
 * So the dynamics WITHIN a video are preserved, while VIDEOS are evened out against each other.
 *
 * In addition:
 *  - fast-lock: adapts quickly after a video change / seek;
 *  - gating: in silence (momentary below the threshold) and when program loudness
 *    is below the noise floor, the gain is frozen;
 *  - guard: if momentary output loudness exceeds target + margin (a suddenly loud
 *    ad, a noise hit, a shout), a fast separate downward offset kicks in; it also
 *    comes back quickly once the loud part is over and does not touch the slow program gain;
 *  - a ±deadband dead zone prevents micro-movements of the gain;
 *  - trim: the compressor and limiter lower the program loudness at the output, so
 *    a slow loop on OUTPUT program loudness adds compensation
 *    (with anti-windup when the gain hits its limits);
 *  - bypass: the loop keeps running “idle” (loudness tracking continues,
 *    the trim is frozen), so leaving bypass is instant and the learned
 *    compensation is kept. Two kinds: “as is” (0 dB gain) and
 *    “loudness matched” (program gain only, without the compression trim:
 *    the same program level as the processed audio, for a fair A/B).
 */
import { SILENCE_DB } from '../audio-config';
import type { LevelerState, LevelerStatus, LoudnessReading, MediaEventKind } from '../../shared/types';
import { FastLock } from './fast-lock';

/** Tunable mode parameters (without the target — the user sets it). */
export interface LevelerTuning {
  /** Gain rise and fall time constants in normal operation, s. */
  tauUpS: number;
  tauDownS: number;
  /** The same while fast-lock is active, s. */
  fastTauUpS: number;
  fastTauDownS: number;
  /** Gain limits: up (+) and down (−), dB. */
  maxBoostDb: number;
  maxCutDb: number;
  /** By how many LU the output may exceed the target before the guard triggers. */
  guardMarginLu: number;
  /** Gain fall time constant under guard (attack), s. */
  guardTauS: number;
  /**
   * Recovery time constant after the guard, s. The guard is a separate gain offset
   * and recovers quickly: after a one-second shout the sound must come back within
   * seconds, not within tauUp (tens of seconds) like the program gain.
   */
  guardReleaseS: number;
  /** Dead zone around the desired gain, dB. */
  deadbandDb: number;
  /** Below this program loudness the gain is frozen (silence / noise), LUFS. */
  freezeBelowLufs: number;
  /** Fast-lock duration after a video change and after a seek / target change, s. */
  newMediaFastLockS: number;
  seekFastLockS: number;
  /**
   * Trim based on the level AT THE OUTPUT (compensates compressor and limiter losses).
   * A slow closed loop: its time constant ≈ the program loudness window,
   * so that the measurement lag does not make the loop oscillate.
   */
  trimTauS: number;
  /** Fast time constant in the first seconds of a NEW video (the output meter is reset then). */
  freshTrimTauS: number;
  /** Maximum trim, dB. */
  trimMaxDb: number;
}

export interface LevelerParams extends LevelerTuning {
  /** Target program loudness, LUFS. */
  targetLufs: number;
}

/** How many seconds after the ramp-up on a new video the trim learns fast (freshTrimTauS), s. */
const FRESH_TRIM_WINDOW_S = 8;

/** Time constant for the gain returning to 0 dB in bypass, s. */
const BYPASS_TAU_S = 0.2;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class ProgramLeveler {
  private params: LevelerParams;
  private bypass = false;
  /** true — bypass with loudness matching, false — “as is”. */
  private bypassMatch = false;
  /** Smooth bypass factors: 0 — processing, 1 — bypass (no clicks when switching). */
  private rawMix = 0;
  private matchMix = 0;
  private gain = 0;
  /** Fast loud-sound guard offset, dB (≤ 0). Added to the gain at the output. */
  private guardOffset = 0;
  /** Compression-loss compensation, dB. Not part of `gain`; added to it at the output. */
  private trim = 0;
  /** true from a new video until the end of its fast-lock (gain ramp-up). */
  private freshMedia = false;
  /** How many more seconds the trim learns fast after the ramp-up on a new video. */
  private freshTrimRemainingS = 0;
  /** Ramp-up has ended: the output meter must be reset (see takeMeterReset). */
  private meterResetPending = false;
  private readonly fastLock = new FastLock();

  constructor(params: LevelerParams) {
    this.params = params;
  }

  /** Total gain (base + trim), dB. */
  get gainDb(): number {
    return this.total();
  }

  get trimDb(): number {
    return this.trim;
  }

  setParams(params: LevelerParams): void {
    const targetChanged = params.targetLufs !== this.params.targetLufs;
    this.params = params;
    this.gain = clamp(this.gain, -params.maxCutDb, params.maxBoostDb);
    // The user changed the target and wants to hear the result right away.
    if (targetChanged) this.fastLock.trigger(params.seekFastLockS);
  }

  setBypass(bypass: boolean, match = false): void {
    if (this.bypass && !bypass) this.fastLock.trigger(this.params.seekFastLockS);
    this.bypass = bypass;
    this.bypassMatch = match;
  }

  /** Event from the page: a new video (or an ad) / a seek. */
  notify(event: MediaEventKind): void {
    if (event === 'new-media') {
      // The new video may be much louder than the previous one: don't let the accumulated
      // boost hit the ears while the new one's loudness is not measured yet.
      this.gain = Math.min(this.gain, 0);
      // The trim was learned on the previous video's dynamics: for the new one it may be
      // too much or too little. Halve it and re-learn quickly (freshMedia).
      this.trim *= 0.5;
      this.freshMedia = true;
      this.fastLock.trigger(this.params.newMediaFastLockS);
    } else {
      this.fastLock.trigger(this.params.seekFastLockS);
    }
  }

  reset(): void {
    this.gain = 0;
    this.trim = 0;
    this.guardOffset = 0;
    this.rawMix = 0;
    this.matchMix = 0;
    this.freshMedia = false;
    this.freshTrimRemainingS = 0;
    this.meterResetPending = false;
    this.fastLock.clear();
  }

  /**
   * true once, when the gain ramp-up on a new video has ended. The caller
   * resets the output loudness meter: it still holds the ramp, and the trim
   * learning from it would noticeably overshoot the target. After that the meter accumulates clean data.
   */
  takeMeterReset(): boolean {
    const pending = this.meterResetPending;
    this.meterResetPending = false;
    return pending;
  }

  /**
   * One controller step.
   * @param input             loudness measurements at the INPUT (before gain)
   * @param dt                step, s (usually 0.1)
   * @param outputProgramLufs program loudness at the OUTPUT (after the compressor and
   *                          limiter) for the trim; null — the trim does not change
   */
  update(input: LoudnessReading, dt: number, outputProgramLufs: number | null = null): LevelerStatus {
    const p = this.params;
    const wasFast = this.fastLock.active;
    this.fastLock.tick(dt);
    if (wasFast && !this.fastLock.active && this.freshMedia) {
      this.freshMedia = false;
      this.freshTrimRemainingS = FRESH_TRIM_WINDOW_S;
      this.meterResetPending = true;
    }
    if (this.freshTrimRemainingS > 0) this.freshTrimRemainingS = Math.max(0, this.freshTrimRemainingS - dt);

    this.glideBypass(dt);

    const fast = this.fastLock.active;

    // Silence RIGHT NOW: leave the gain alone. Otherwise, as loud blocks
    // leave the program loudness window, partial blocks remain at the
    // “speech → silence” boundary and the estimate (and with it the gain) drifts.
    if (input.momentaryLufs < p.freezeBelowLufs) {
      this.gain = clamp(this.gain, -p.maxCutDb, p.maxBoostDb);
      this.releaseGuard(dt, p.guardReleaseS);
      return this.status('frozen');
    }

    const level = input.programLufs;
    const quiet = level < p.freezeBelowLufs; // program below the noise floor

    // 1. Desired gain from the program loudness.
    let desired = quiet ? this.gain : clamp(p.targetLufs - level, -p.maxCutDb, p.maxBoostDb);
    let state: LevelerState = fast ? 'fast-lock' : quiet ? 'frozen' : 'tracking';

    // 2. Guard: suddenly loud — fast downward offset without waiting for the program estimate.
    // The offset is computed from momentary loudness, separately from the slow gain:
    // once the loud part is over it quickly returns to 0.
    let guardTarget = 0;
    if (input.momentaryLufs > SILENCE_DB + 1) {
      const out = input.momentaryLufs + clamp(this.gain + this.trim, -p.maxCutDb, p.maxBoostDb);
      guardTarget = -Math.max(0, out - (p.targetLufs + p.guardMarginLu));
    }
    const guardTau = guardTarget < this.guardOffset ? p.guardTauS : p.guardReleaseS;
    this.guardOffset += (guardTarget - this.guardOffset) * (1 - Math.exp(-dt / guardTau));
    if (this.guardOffset > -0.01) this.guardOffset = 0;
    const guard = this.guardOffset < -0.3;
    if (guard) state = 'guard';

    // 3. Smoothing: up slower than down.
    const error = desired - this.gain;
    let tau: number;
    if (error > 0) tau = fast ? p.fastTauUpS : p.tauUpS;
    else tau = fast ? p.fastTauDownS : p.tauDownS;

    if (!fast && Math.abs(error) < p.deadbandDb) {
      // Dead zone: leave the gain where it is.
    } else {
      this.gain += error * (1 - Math.exp(-dt / tau));
    }
    this.gain = clamp(this.gain, -p.maxCutDb, p.maxBoostDb);

    // 4. Trim based on the output level (compression compensation).
    // During bypass the output is unprocessed: we must not learn from it.
    // While fast-lock is active the gain is still moving: the output measurement contains the ramp, we must not learn from it.
    if (
      !this.bypass &&
      !fast &&
      outputProgramLufs !== null &&
      !quiet &&
      !guard &&
      outputProgramLufs >= p.freezeBelowLufs
    ) {
      const trimError = clamp(p.targetLufs - outputProgramLufs, -3, 3);
      const total = clamp(this.gain + this.trim, -p.maxCutDb, p.maxBoostDb);
      // Anti-windup: don't accumulate trim if the total gain has already hit a limit.
      const blocked = (trimError > 0 && total >= p.maxBoostDb) || (trimError < 0 && total <= -p.maxCutDb);
      if (!blocked) {
        const trimTau = this.freshTrimRemainingS > 0 ? p.freshTrimTauS : p.trimTauS;
        this.trim = clamp(this.trim + trimError * (1 - Math.exp(-dt / trimTau)), -3, p.trimMaxDb);
      }
    }

    return this.status(state);
  }

  /** Final gain taking bypass into account, dB. */
  private total(): number {
    const p = this.params;
    const processed = this.gain + this.trim * (1 - this.matchMix) + this.guardOffset;
    return clamp(processed * (1 - this.rawMix), -p.maxCutDb, p.maxBoostDb);
  }

  private status(state: LevelerState): LevelerStatus {
    const shown: LevelerState = this.bypass ? (this.bypassMatch ? 'bypass-matched' : 'bypass') : state;
    return { gainDb: this.total(), state: shown };
  }

  private releaseGuard(dt: number, tau: number): void {
    this.guardOffset += (0 - this.guardOffset) * (1 - Math.exp(-dt / tau));
    if (this.guardOffset > -0.01) this.guardOffset = 0;
  }

  private glideBypass(dt: number): void {
    const k = 1 - Math.exp(-dt / BYPASS_TAU_S);
    const approach = (value: number, target: number): number => {
      const next = value + (target - value) * k;
      return Math.abs(target - next) < 1e-3 ? target : next;
    };
    this.rawMix = approach(this.rawMix, this.bypass && !this.bypassMatch ? 1 : 0);
    this.matchMix = approach(this.matchMix, this.bypass && this.bypassMatch ? 1 : 0);
  }
}
