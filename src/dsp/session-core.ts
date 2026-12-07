/**
 * Session core: all processing logic that does not depend on Web Audio.
 *
 *   raw measurements from the worklet (input / output, every 100 ms)
 *     -> loudness (LUFS, LRA) -> Program Leveler -> gain
 *     -> graph history, events, per-video statistics
 *
 * AudioEngine only owns the AudioContext and the node graph; everything else is here,
 * so the core can run in Node on hours of synthetic audio (tests and soak).
 */
import { compressorParamsFor, getModeConfig, levelerParamsFor, limiterParamsFor } from './modes';
import type { CompressorParams } from './processing/compressor';
import type { LimiterParams } from './processing/limiter';
import type {
  ChartEvent,
  ChartEventKind,
  DynamicsStatus,
  HistorySnapshot,
  LevelerState,
  LevelerStatus,
  MediaEventKind,
  MeterReading,
  MeterSnapshot,
  RawMeterReading,
  SessionStatsSnapshot,
  Settings,
} from '../shared/types';
import { DEFAULT_SETTINGS } from '../shared/settings';
import { HistoryBuffer } from './analysis/history-buffer';
import { LoudnessMeter } from './analysis/loudness-meter';
import { SessionStats } from './analysis/session-stats';
import { METER_INTERVAL_MS, SILENCE_DB } from './audio-config';
import { ProgramLeveler } from './processing/program-leveler';

const BLOCK_S = METER_INTERVAL_MS / 1000;
/** Per-video statistics are sent once a second (every 10 samples). */
const STATS_EVERY_TICKS = 10;
/** At most one limiter marker per 2 seconds, and only for a noticeable reduction. */
const LIMITER_EVENT_MIN_TICKS = 20;
const LIMITER_EVENT_MIN_DB = 1;
const MAX_EVENTS = 500;

const SILENT: MeterReading = {
  rmsDb: SILENCE_DB,
  peakDb: SILENCE_DB,
  truePeakDb: SILENCE_DB,
  loudness: {
    momentaryLufs: SILENCE_DB,
    shortTermLufs: SILENCE_DB,
    programLufs: SILENCE_DB,
    lraLu: null,
  },
};

/** Everything a client joining mid-session needs. */
export interface HistoryPayload {
  snapshot: HistorySnapshot;
  events: ChartEvent[];
  stats: SessionStatsSnapshot;
}

export interface DynamicsParams {
  compressor: CompressorParams;
  limiter: LimiterParams;
}

export interface SessionCoreHooks {
  /** Apply the gain (dB) to the graph. Called on every input sample. */
  setGainDb(db: number): void;
}

export class SessionCore {
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private leveler: ProgramLeveler;
  private inputLoudness: LoudnessMeter;
  private outputLoudness = new LoudnessMeter();
  private programWindowS: number;

  private tick = 0;
  private readonly history = new HistoryBuffer();
  private stats = new SessionStats();
  private events: ChartEvent[] = [];
  private pendingEvents: ChartEvent[] = [];
  private lastLimiterEventTick = -LIMITER_EVENT_MIN_TICKS;
  private lastState: LevelerState = 'tracking';

  private lastInput: MeterReading = SILENT;
  private lastLeveler: LevelerStatus = { gainDb: 0, state: 'tracking' };
  private lastOutputProgram: number | null = null;
  private readonly dynamics: DynamicsStatus = { compressorGrDb: 0, limiterGrDb: 0 };

  constructor(private readonly hooks: SessionCoreHooks, settings: Settings = DEFAULT_SETTINGS) {
    this.settings = settings;
    this.programWindowS = getModeConfig(settings.mode).programWindowS;
    this.leveler = this.createLeveler();
    this.inputLoudness = this.createInputMeter();
  }

  /** Session start: everything from scratch. Turning on mid-video = a new video (fast-lock). */
  begin(settings: Settings): void {
    this.settings = settings;
    this.leveler = this.createLeveler();
    // Without fast-lock the loudness would converge with a 15–20 s time constant.
    this.leveler.notify('new-media');
    this.programWindowS = getModeConfig(settings.mode).programWindowS;
    this.inputLoudness = this.createInputMeter();
    this.outputLoudness = new LoudnessMeter();

    this.tick = 0;
    this.history.reset();
    this.stats = new SessionStats();
    this.events = [];
    this.pendingEvents = [];
    this.lastLimiterEventTick = -LIMITER_EVENT_MIN_TICKS;
    this.lastState = 'tracking';
    this.lastInput = SILENT;
    this.lastLeveler = { gainDb: 0, state: 'tracking' };
    this.lastOutputProgram = null;
    this.dynamics.compressorGrDb = 0;
    this.dynamics.limiterGrDb = 0;
  }

  /** Compressor and limiter parameters for the current settings. */
  dynamicsParams(): DynamicsParams {
    const s = this.settings;
    const mode = getModeConfig(s.mode);
    return {
      compressor: compressorParamsFor(mode, s.targetLufs, !s.bypass),
      // The limiter stays as hearing protection in bypass with loudness matching;
      // in “pure” bypass the audio is passed through as is.
      limiter: limiterParamsFor(mode, !s.bypass || s.bypassMatch),
    };
  }

  /** Apply new settings (can be called at any time). */
  setSettings(settings: Settings): void {
    const previous = this.settings;
    this.settings = settings;

    const mode = getModeConfig(settings.mode);
    this.leveler.setParams(levelerParamsFor(mode, settings.targetLufs));
    this.leveler.setBypass(settings.bypass, settings.bypassMatch);

    // The program loudness window depends on the mode: recreate the meter.
    if (mode.programWindowS !== this.programWindowS || previous.mode !== settings.mode) {
      this.programWindowS = mode.programWindowS;
      this.inputLoudness = this.createInputMeter();
    }
  }

  /** Event from the page: video change / seek. */
  notifyMedia(event: MediaEventKind): void {
    if (event === 'new-media') {
      // Measurements of the previous video do not apply to the new one. The output meter
      // is reset later, when the gain ramp-up ends (see takeMeterReset).
      this.inputLoudness.reset();
      this.stats.start(this.tick);
    }
    this.addEvent(this.tick, event);
    this.leveler.notify(event);
  }

  /** Raw measurement BEFORE processing (every 100 ms). Drives the leveler. */
  onInput(raw: RawMeterReading): void {
    const reading: MeterReading = {
      rmsDb: raw.rmsDb,
      peakDb: raw.peakDb,
      truePeakDb: raw.truePeakDb,
      loudness: this.inputLoudness.push(raw.kPower),
    };
    // The main loop is feed-forward on the input; the trim works on the output.
    this.lastLeveler = this.leveler.update(reading.loudness, BLOCK_S, this.lastOutputProgram);
    this.hooks.setGainDb(this.lastLeveler.gainDb);
    if (this.leveler.takeMeterReset()) {
      // Gain ramp-up is over: start accumulating output loudness afresh, without the ramp.
      this.outputLoudness.reset();
      this.lastOutputProgram = null;
    }
    this.lastInput = reading;
  }

  /** Raw measurement AFTER processing. Writes history and statistics, returns a frame. */
  onOutput(raw: RawMeterReading): MeterSnapshot {
    const output: MeterReading = {
      rmsDb: raw.rmsDb,
      peakDb: raw.peakDb,
      truePeakDb: raw.truePeakDb,
      loudness: this.outputLoudness.push(raw.kPower),
    };
    this.lastOutputProgram = output.loudness.programLufs;
    return this.recordFrame(this.lastInput, output);
  }

  onDynamics(stage: 'compressor' | 'limiter', grDb: number): void {
    if (stage === 'compressor') this.dynamics.compressorGrDb = grDb;
    else this.dynamics.limiterGrDb = grDb;
  }

  /** History and statistics for a client joining a running session. */
  getHistory(): HistoryPayload {
    return { snapshot: this.history.toSnapshot(), events: [...this.events], stats: this.stats.snapshot() };
  }

  /** Index of the next 100 ms sample. */
  get currentTick(): number {
    return this.tick;
  }

  /** Per-video statistics only (without copying the history). */
  statsSnapshot(): SessionStatsSnapshot {
    return this.stats.snapshot();
  }

  /** Diagnostics for tests: sizes of internal structures. */
  diagnostics(): { historyLength: number; events: number; videos: number; trimDb: number; tick: number } {
    return {
      historyLength: this.history.length,
      events: this.events.length,
      videos: this.stats.snapshot().videos.length,
      trimDb: this.leveler.trimDb,
      tick: this.tick,
    };
  }

  // ---------- internals ----------

  private recordFrame(input: MeterReading, output: MeterReading): MeterSnapshot {
    const tick = this.tick++;
    const leveler = this.lastLeveler;
    const dynamics = this.dynamics;

    if (dynamics.limiterGrDb >= LIMITER_EVENT_MIN_DB && tick - this.lastLimiterEventTick >= LIMITER_EVENT_MIN_TICKS) {
      this.lastLimiterEventTick = tick;
      this.addEvent(tick, 'limiter');
    }
    if (leveler.state === 'guard' && this.lastState !== 'guard') this.addEvent(tick, 'guard');
    this.lastState = leveler.state;

    this.history.push({
      inShortLufs: input.loudness.shortTermLufs,
      outShortLufs: output.loudness.shortTermLufs,
      gainDb: leveler.gainDb,
      targetLufs: this.settings.targetLufs,
      compressorGrDb: dynamics.compressorGrDb,
      limiterGrDb: dynamics.limiterGrDb,
      state: leveler.state,
    });
    this.stats.push(input.loudness, output.loudness, leveler.gainDb, output.truePeakDb);

    const events = this.pendingEvents;
    this.pendingEvents = [];
    return {
      input,
      output,
      leveler,
      dynamics: { ...dynamics },
      tick,
      targetLufs: this.settings.targetLufs,
      events,
      stats: tick % STATS_EVERY_TICKS === 0 ? this.stats.snapshot() : null,
    };
  }

  private addEvent(tick: number, kind: ChartEventKind): void {
    const event: ChartEvent = { tick, kind };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    this.pendingEvents.push(event);
  }

  private createLeveler(): ProgramLeveler {
    const mode = getModeConfig(this.settings.mode);
    const leveler = new ProgramLeveler(levelerParamsFor(mode, this.settings.targetLufs));
    leveler.setBypass(this.settings.bypass, this.settings.bypassMatch);
    return leveler;
  }

  private createInputMeter(): LoudnessMeter {
    return new LoudnessMeter({ programWindowS: getModeConfig(this.settings.mode).programWindowS });
  }
}
