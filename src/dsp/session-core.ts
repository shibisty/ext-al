/**
 * Ядро сессии: вся логика обработки, не зависящая от Web Audio.
 *
 *   сырые измерения из worklet (вход / выход, раз в 100 мс)
 *     -> громкость (LUFS, LRA) -> Program Leveler -> усиление
 *     -> история для графика, события, статистика по видео
 *
 * AudioEngine отвечает только за AudioContext и граф узлов; всё остальное здесь,
 * поэтому ядро можно гонять в Node на часах синтетического звука (тесты и soak).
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
/** Статистика по видео уходит раз в секунду (10 отсчётов). */
const STATS_EVERY_TICKS = 10;
/** Не чаще одного маркера лимитера за 2 секунды и только при заметном снижении. */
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

/** Всё, что нужно клиенту, подключившемуся посреди сессии. */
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
  /** Применить усиление (дБ) к графу. Вызывается на каждом входном отсчёте. */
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

  /** Начало сессии: всё с нуля. Включение посреди видео = новое видео (fast-lock). */
  begin(settings: Settings): void {
    this.settings = settings;
    this.leveler = this.createLeveler();
    // Без fast-lock громкость подтягивалась бы с постоянной времени 15–20 с.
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

  /** Параметры компрессора и лимитера для текущих настроек. */
  dynamicsParams(): DynamicsParams {
    const s = this.settings;
    const mode = getModeConfig(s.mode);
    return {
      compressor: compressorParamsFor(mode, s.targetLufs, !s.bypass),
      // Лимитер остаётся защитой слуха при bypass с подгонкой громкости;
      // в «чистом» bypass звук отдаётся как есть.
      limiter: limiterParamsFor(mode, !s.bypass || s.bypassMatch),
    };
  }

  /** Применить новые настройки (можно вызывать в любой момент). */
  setSettings(settings: Settings): void {
    const previous = this.settings;
    this.settings = settings;

    const mode = getModeConfig(settings.mode);
    this.leveler.setParams(levelerParamsFor(mode, settings.targetLufs));
    this.leveler.setBypass(settings.bypass, settings.bypassMatch);

    // Окно программной громкости зависит от режима: измеритель пересоздаём.
    if (mode.programWindowS !== this.programWindowS || previous.mode !== settings.mode) {
      this.programWindowS = mode.programWindowS;
      this.inputLoudness = this.createInputMeter();
    }
  }

  /** Событие со страницы: смена видео / перемотка. */
  notifyMedia(event: MediaEventKind): void {
    if (event === 'new-media') {
      // Измерения предыдущего видео к новому не относятся. Измеритель выхода
      // сбросится позже, когда закончится разгон усиления (см. takeMeterReset).
      this.inputLoudness.reset();
      this.stats.start(this.tick);
    }
    this.addEvent(this.tick, event);
    this.leveler.notify(event);
  }

  /** Сырое измерение ДО обработки (раз в 100 мс). Ведёт выравниватель. */
  onInput(raw: RawMeterReading): void {
    const reading: MeterReading = {
      rmsDb: raw.rmsDb,
      peakDb: raw.peakDb,
      truePeakDb: raw.truePeakDb,
      loudness: this.inputLoudness.push(raw.kPower),
    };
    // Основной контур feed-forward по входу; подстройка — по выходу.
    this.lastLeveler = this.leveler.update(reading.loudness, BLOCK_S, this.lastOutputProgram);
    this.hooks.setGainDb(this.lastLeveler.gainDb);
    if (this.leveler.takeMeterReset()) {
      // Разгон усиления закончился: копим громкость выхода заново, без разгона.
      this.outputLoudness.reset();
      this.lastOutputProgram = null;
    }
    this.lastInput = reading;
  }

  /** Сырое измерение ПОСЛЕ обработки. Пишет историю и статистику, возвращает кадр. */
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

  /** История и статистика для клиента, подключившегося к идущей сессии. */
  getHistory(): HistoryPayload {
    return { snapshot: this.history.toSnapshot(), events: [...this.events], stats: this.stats.snapshot() };
  }

  /** Номер следующего 100-мс отсчёта. */
  get currentTick(): number {
    return this.tick;
  }

  /** Только статистика по видео (без копирования истории). */
  statsSnapshot(): SessionStatsSnapshot {
    return this.stats.snapshot();
  }

  /** Диагностика для тестов: размеры внутренних структур. */
  diagnostics(): { historyLength: number; events: number; videos: number; trimDb: number; tick: number } {
    return {
      historyLength: this.history.length,
      events: this.events.length,
      videos: this.stats.snapshot().videos.length,
      trimDb: this.leveler.trimDb,
      tick: this.tick,
    };
  }

  // ---------- внутреннее ----------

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
