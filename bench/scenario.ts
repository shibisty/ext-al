/**
 * Генератор «жизни плеера» для soak-теста: видео разной громкости, речеподобный сигнал
 * с фразами, паузами и криками, реклама без события, перемотки, остановка плеера
 * (цифровая тишина), смены режима, цели и bypass. Детерминирован по seed.
 */
import { KWeightingAccumulator } from '../src/dsp/analysis/k-weighting';
import { LoudnessHistogram } from '../src/dsp/analysis/loudness-histogram';
import type { MediaEventKind, ModeId, Settings } from '../src/shared/types';
import { QUANTUM } from './pipeline';

export function makeRng(seed: number) {
  let s = seed >>> 0;
  const next = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (a: number, b: number) => a + (b - a) * next(),
    chance: (p: number) => next() < p,
    pick: <T,>(items: readonly T[]) => items[Math.floor(next() * items.length) % items.length]!,
  };
}
export type Rng = ReturnType<typeof makeRng>;

export interface VideoMeta {
  kind: 'video' | 'ad';
  startTick: number;
  /** false, если во время видео менялись настройки, были перемотки/паузы/«невидимая» реклама. */
  clean: boolean;
  seconds: number;
  targetAtStart: number;
  modeAtStart: ModeId;
}

export interface ScenarioStep {
  /** Событие со страницы перед этим квантом. */
  mediaEvent?: MediaEventKind;
  /** Новые настройки перед этим квантом. */
  settings?: Settings;
}

const FS = 48000;

/** Речеподобный сигнал: шум через ФНЧ × слоговая огибающая 4 Гц. */
export class SpeechSynth {
  private lp = [0, 0];
  private phase = 0;
  constructor(private readonly rng: Rng) {}

  fill(out: Float32Array[], amp: number): void {
    for (let i = 0; i < QUANTUM; i++) {
      this.phase += (2 * Math.PI * 4) / FS;
      if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
      const env = Math.max(0, Math.sin(this.phase)) ** 1.2 * 0.8 + 0.2;
      for (let c = 0; c < 2; c++) {
        this.lp[c] = this.lp[c]! + 0.35 * (this.rng.next() * 2 - 1 - this.lp[c]!);
        out[c]![i] = amp * env * this.lp[c]! * 3;
      }
    }
  }
}

/** Интегральная громкость (BS.1770, с гейтингом) синтезатора при амплитуде 1, LUFS. */
export function calibrateUnitLufs(seed: number, seconds = 40): number {
  const synth = new SpeechSynth(makeRng(seed ^ 0x9e3779b9));
  const k = new KWeightingAccumulator(FS);
  const hist = new LoudnessHistogram();
  const block = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
  const perBlock = Math.round((FS * 0.1) / QUANTUM) || 1;
  const history: number[] = [];
  for (let q = 0; q < Math.round((seconds * FS) / QUANTUM); q++) {
    synth.fill(block, 1);
    k.push(block);
    if ((q + 1) % 37 === 0) {
      history.push(k.takePower());
      if (history.length >= 4) hist.add(history.slice(-4).reduce((a, b) => a + b, 0) / 4);
    }
  }
  void perBlock;
  return hist.gatedLufs() ?? -20;
}
export class Scenario {
  private readonly rng: Rng;
  /** Амплитуда сигнала единичной громкости: пересчёт «LUFS → линейная амплитуда». */
  private readonly unitLufs: number;

  private settings: Settings;
  readonly videos: VideoMeta[] = [];
  private current: VideoMeta | null = null;

  private videoLeft = 0; // кванты до конца текущего «видео»
  private baseLufs = -25;
  private phraseLeft = 0;
  private phraseGainLu = 0;
  private breathing = false; // пауза между фразами
  private screamLeft = 0;
  private screamLu = 0;
  private pausedLeft = 0; // плеер остановлен: цифровая тишина
  private silentQuanta = 0;
  private totalQuanta = 0;
  private nextSettingsAt: number;
  private bypassOffAt = -1;
  private pendingStep: ScenarioStep = {};

  private readonly synth: SpeechSynth;

  constructor(
    seed: number,
    initial: Settings,
    private readonly opts: { tickOf: () => number; settingsEveryS?: [number, number]; unitLufs: number; calm?: boolean },
  ) {
    this.rng = makeRng(seed);
    this.synth = new SpeechSynth(makeRng(seed ^ 0x9e3779b9));
    this.settings = initial;
    this.unitLufs = opts.unitLufs;
    const every = opts.calm ? ([1e9, 1e9] as [number, number]) : (opts.settingsEveryS ?? [360, 840]);
    this.nextSettingsAt = Math.round((this.rng.range(every[0], every[1]) * FS) / QUANTUM);
  }

  get currentSettings(): Settings {
    return this.settings;
  }

  /** Заполняет квант и возвращает действия, которые нужно применить ДО его обработки. */
  next(out: Float32Array[]): ScenarioStep {
    this.pendingStep = {};
    this.totalQuanta++;

    // ----- смена настроек и bypass (редко) -----
    if (this.totalQuanta === this.bypassOffAt) {
      this.settings = { ...this.settings, bypass: false };
      this.pendingStep.settings = this.settings;
      this.bypassOffAt = -1;
    } else if (this.totalQuanta >= this.nextSettingsAt) {
      this.randomSettingsChange();
      const every = this.opts.calm ? ([1e9, 1e9] as [number, number]) : (this.opts.settingsEveryS ?? [360, 840]);
      this.nextSettingsAt = this.totalQuanta + Math.round((this.rng.range(every[0], every[1]) * FS) / QUANTUM);
    }

    // ----- границы видео -----
    if (this.videoLeft <= 0) this.startVideo();
    this.videoLeft--;

    // ----- внутри видео: остановка плеера, перемотка, «невидимая» реклама -----
    const calm = this.opts.calm === true;
    if (!calm && this.pausedLeft <= 0 && this.rng.chance(1 / (FS / QUANTUM) / 300)) {
      this.pausedLeft = Math.round((this.rng.range(3, 60) * FS) / QUANTUM); // плеер на паузе
      this.markDirty();
    }
    if (!calm && this.pausedLeft <= 0 && this.rng.chance(1 / (FS / QUANTUM) / 90)) {
      this.pendingStep.mediaEvent ??= 'seek';
      this.baseLufs += this.rng.range(-4, 4);
      this.markDirty();
    }

    this.fillBlock(out);
    return this.pendingStep;
  }

  private markDirty(): void {
    if (this.current) this.current.clean = false;
  }

  private randomSettingsChange(): void {
    const roll = this.rng.next();
    if (roll < 0.35) {
      this.settings = { ...this.settings, mode: this.rng.pick(['normal', 'night', 'maximum'] as ModeId[]) };
    } else if (roll < 0.7) {
      this.settings = { ...this.settings, targetLufs: Math.round(this.rng.range(-26, -14) * 2) / 2 };
    } else {
      this.settings = { ...this.settings, bypass: true, bypassMatch: this.rng.chance(0.6) };
      this.bypassOffAt = this.totalQuanta + Math.round((this.rng.range(10, 30) * FS) / QUANTUM);
    }
    this.pendingStep.settings = this.settings;
    this.markDirty();
  }

  private startVideo(): void {
    this.finalizeCurrent();
    const isAd = this.rng.chance(0.15);
    const hidden = isAd && !this.opts.calm && this.rng.chance(0.5); // реклама без события new-media
    const seconds = isAd ? this.rng.range(15, 30) : this.rng.range(25, 240);
    this.videoLeft = Math.round((seconds * FS) / QUANTUM);
    const previous = this.baseLufs;
    this.baseLufs = isAd ? previous + this.rng.range(6, 14) : this.rng.range(-42, -8);

    if (hidden) {
      // Громкая вставка посреди видео: расширения о ней не уведомляют.
      this.markDirty();
    } else {
      this.pendingStep.mediaEvent = 'new-media';
      this.current = {
        kind: isAd ? 'ad' : 'video',
        startTick: this.opts.tickOf(),
        clean: true,
        seconds,
        targetAtStart: this.settings.targetLufs,
        modeAtStart: this.settings.mode,
      };
      this.videos.push(this.current);
    }
    this.phraseLeft = 0;
    this.screamLeft = 0;
    this.pausedLeft = 0;
    this.silentQuanta = 0;
    this.videoStartQuanta = this.totalQuanta;
  }
  private videoStartQuanta = 0;
  private currentSeconds(): number {
    return ((this.totalQuanta - this.videoStartQuanta) * QUANTUM) / FS;
  }
  /** Доля тишины в текущем видео (для отсева «нечистых» видео). */
  finalizeCurrent(): void {
    if (this.current) {
      this.current.seconds = this.currentSeconds();
      const total = this.totalQuanta - this.videoStartQuanta;
      if (total > 0 && this.silentQuanta / total > 0.1) this.current.clean = false;
    }
  }

  private fillBlock(out: Float32Array[]): void {
    // Плеер остановлен: цифровая тишина.
    if (this.pausedLeft > 0) {
      this.pausedLeft--;
      this.silentQuanta++;
      out[0]!.fill(0);
      out[1]!.fill(0);
      return;
    }

    // Фразы: уровень ±LU, между ними короткие паузы с тихим шумом.
    if (this.phraseLeft <= 0) {
      this.breathing = !this.breathing && this.rng.chance(0.5);
      this.phraseLeft = Math.round((this.rng.range(this.breathing ? 0.3 : 2, this.breathing ? 1.5 : 5) * FS) / QUANTUM);
      this.phraseGainLu = this.rng.range(-5, 3);
      if (!this.breathing && this.rng.chance(1 / 12)) {
        this.screamLeft = Math.round((this.rng.range(0.5, 1.5) * FS) / QUANTUM);
        this.screamLu = this.rng.range(10, 15);
      }
    }
    this.phraseLeft--;
    let lu = this.phraseGainLu;
    if (this.screamLeft > 0) {
      this.screamLeft--;
      lu += this.screamLu;
    }
    if (this.breathing) {
      lu = -45; // пауза между фразами: шум помещения
      this.silentQuanta += 0.5;
    }

    const amp = 10 ** ((this.baseLufs + lu - this.unitLufs) / 20);
    this.synth.fill(out, amp);
  }
}
