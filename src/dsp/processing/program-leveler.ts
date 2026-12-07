/**
 * Program Leveler — основной контур выравнивания громкости между видео.
 *
 * Идея: усиление ведёт ОДНА медленная величина — громкость программы на ВХОДЕ
 * (скользящее окно с гейтингом). Контур feed-forward: он не зависит от
 * собственного выхода, поэтому не может «раскачаться».
 *
 *   желаемое усиление = цель − громкость программы   (в пределах maxBoost / maxCut)
 *
 * Отдельные фразы, крики и паузы на программную громкость почти не влияют
 * (окно 10–30 с + гейтинг), а усиление меняется с постоянной времени секунды.
 * Поэтому динамика ВНУТРИ видео сохраняется, а ВИДЕО между собой выравниваются.
 *
 * Дополнительно:
 *  - fast-lock: после смены видео / перемотки быстро подстраивается;
 *  - гейтинг: в тишине (momentary ниже порога) и при программной громкости
 *    ниже порога шума усиление замораживается;
 *  - guard: если мгновенная громкость на выходе выше цели + margin (внезапно громкая
 *    реклама, шумовой удар, крик), включается быстрое отдельное смещение вниз; оно же
 *    быстро возвращается, когда громкое прошло, и не трогает медленное программное усиление;
 *  - мёртвая зона ±deadband исключает микродвижения усиления;
 *  - trim: компрессор и лимитер роняют громкость программы на выходе, поэтому
 *    медленная петля по ВЫХОДНОЙ программной громкости добавляет компенсацию
 *    (с защитой от «заводки» при упоре в пределы усиления);
 *  - bypass: контур продолжает работать «вхолостую» (слежение за громкостью идёт,
 *    подстройка заморожена), поэтому выход из bypass мгновенный, а выученная
 *    компенсация не теряется. Два вида: «как есть» (усиление 0 дБ) и
 *    «с подгонкой громкости» (только программное усиление, без подстройки на сжатие:
 *    тот же уровень программы, что и у обработанного звука, для честного A/B).
 */
import { SILENCE_DB } from '../audio-config';
import type { LevelerState, LevelerStatus, LoudnessReading, MediaEventKind } from '../../shared/types';
import { FastLock } from './fast-lock';

/** Настраиваемые параметры режима (без цели — её задаёт пользователь). */
export interface LevelerTuning {
  /** Постоянные времени подъёма и снижения усиления в обычном режиме, с. */
  tauUpS: number;
  tauDownS: number;
  /** То же, пока активен fast-lock, с. */
  fastTauUpS: number;
  fastTauDownS: number;
  /** Пределы усиления: вверх (+) и вниз (−), дБ. */
  maxBoostDb: number;
  maxCutDb: number;
  /** На сколько LU выход может превысить цель, прежде чем сработает guard. */
  guardMarginLu: number;
  /** Постоянная времени снижения усиления при guard (атака), с. */
  guardTauS: number;
  /**
   * Постоянная времени возврата после guard, с. Guard — отдельное смещение усиления
   * и восстанавливается быстро: после секундного крика звук должен вернуться за
   * секунды, а не за tauUp (десятки секунд), как восстанавливается программное усиление.
   */
  guardReleaseS: number;
  /** Мёртвая зона вокруг желаемого усиления, дБ. */
  deadbandDb: number;
  /** Ниже этой громкости программы усиление замораживается (тишина / шум), LUFS. */
  freezeBelowLufs: number;
  /** Длительность fast-lock после смены видео и после перемотки / смены цели, с. */
  newMediaFastLockS: number;
  seekFastLockS: number;
  /**
   * Подстройка по уровню НА ВЫХОДЕ (компенсация потерь на компрессоре и лимитере).
   * Медленная замкнутая петля: постоянная времени ≈ окну программной громкости,
   * чтобы запаздывание измерения не раскачивало петлю.
   */
  trimTauS: number;
  /** Быстрая постоянная в первые секунды НОВОГО видео (измеритель выхода при этом сброшен). */
  freshTrimTauS: number;
  /** Максимум подстройки, дБ. */
  trimMaxDb: number;
}

export interface LevelerParams extends LevelerTuning {
  /** Целевая громкость программы, LUFS. */
  targetLufs: number;
}

/** Сколько секунд после разгона на новом видео подстройка учится быстро (freshTrimTauS), с. */
const FRESH_TRIM_WINDOW_S = 8;

/** Постоянная времени возврата усиления к 0 дБ при bypass, с. */
const BYPASS_TAU_S = 0.2;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class ProgramLeveler {
  private params: LevelerParams;
  private bypass = false;
  /** true — bypass с подгонкой громкости, false — «как есть». */
  private bypassMatch = false;
  /** Плавные коэффициенты bypass: 0 — обработка, 1 — bypass (без щелчков при переключении). */
  private rawMix = 0;
  private matchMix = 0;
  private gain = 0;
  /** Быстрое смещение защиты от громкого, дБ (≤ 0). Складывается с усилением на выходе. */
  private guardOffset = 0;
  /** Компенсация потерь на сжатии, дБ. Не входит в `gain`, складывается с ним на выходе. */
  private trim = 0;
  /** true с момента нового видео до конца его fast-lock (разгона усиления). */
  private freshMedia = false;
  /** Сколько ещё секунд подстройка учится быстро после разгона на новом видео. */
  private freshTrimRemainingS = 0;
  /** Разгон закончился: измеритель выхода нужно сбросить (см. takeMeterReset). */
  private meterResetPending = false;
  private readonly fastLock = new FastLock();

  constructor(params: LevelerParams) {
    this.params = params;
  }

  /** Полное усиление (базовое + подстройка), дБ. */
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
    // Пользователь поменял цель — хочет услышать результат сразу.
    if (targetChanged) this.fastLock.trigger(params.seekFastLockS);
  }

  setBypass(bypass: boolean, match = false): void {
    if (this.bypass && !bypass) this.fastLock.trigger(this.params.seekFastLockS);
    this.bypass = bypass;
    this.bypassMatch = match;
  }

  /** Событие со страницы: новое видео (или реклама) / перемотка. */
  notify(event: MediaEventKind): void {
    if (event === 'new-media') {
      // Новое видео может быть намного громче предыдущего: не даём накопленному
      // подъёму ударить по ушам, пока громкость нового ещё не измерена.
      this.gain = Math.min(this.gain, 0);
      // Подстройка выучена на динамике предыдущего видео: для нового она может быть
      // и лишней, и недостаточной. Уполовиниваем и быстро доучиваем (freshMedia).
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
   * true один раз, когда разгон усиления на новом видео закончился. Вызывающий
   * сбрасывает измеритель громкости выхода: в нём остался разгон, и подстройка,
   * учась на нём, заметно «перелетала» бы цель. Дальше измеритель копит чистые данные.
   */
  takeMeterReset(): boolean {
    const pending = this.meterResetPending;
    this.meterResetPending = false;
    return pending;
  }

  /**
   * Один шаг контроллера.
   * @param input             измерения громкости на ВХОДЕ (до усиления)
   * @param dt                шаг, с (обычно 0.1)
   * @param outputProgramLufs программная громкость на ВЫХОДЕ (после компрессора и
   *                          лимитера) для подстройки; null — подстройка не меняется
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

    // Тишина ПРЯМО СЕЙЧАС: усиление не трогаем. Иначе, когда громкие блоки
    // выходят из окна программной громкости, остаются неполные блоки на границе
    // «речь → тишина», и оценка (а с ней усиление) уплывает.
    if (input.momentaryLufs < p.freezeBelowLufs) {
      this.gain = clamp(this.gain, -p.maxCutDb, p.maxBoostDb);
      this.releaseGuard(dt, p.guardReleaseS);
      return this.status('frozen');
    }

    const level = input.programLufs;
    const quiet = level < p.freezeBelowLufs; // программа ниже порога шума

    // 1. Желаемое усиление по громкости программы.
    let desired = quiet ? this.gain : clamp(p.targetLufs - level, -p.maxCutDb, p.maxBoostDb);
    let state: LevelerState = fast ? 'fast-lock' : quiet ? 'frozen' : 'tracking';

    // 2. Guard: внезапно громко — быстрое смещение вниз, не дожидаясь программной оценки.
    // Смещение считается по мгновенной громкости и отдельно от медленного усиления:
    // когда громкое прошло, оно быстро возвращается к 0.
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

    // 3. Сглаживание: вверх медленнее, чем вниз.
    const error = desired - this.gain;
    let tau: number;
    if (error > 0) tau = fast ? p.fastTauUpS : p.tauUpS;
    else tau = fast ? p.fastTauDownS : p.tauDownS;

    if (!fast && Math.abs(error) < p.deadbandDb) {
      // Мёртвая зона: усиление не двигаем.
    } else {
      this.gain += error * (1 - Math.exp(-dt / tau));
    }
    this.gain = clamp(this.gain, -p.maxCutDb, p.maxBoostDb);

    // 4. Подстройка по уровню на выходе (компенсация сжатия).
    // Во время bypass выход не обработан: учиться на нём нельзя.
    // Пока идёт fast-lock, усиление ещё движется: измерение выхода содержит разгон, учиться на нём нельзя.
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
      // Анти-windup: не копим подстройку, если суммарное усиление уже упёрлось в предел.
      const blocked = (trimError > 0 && total >= p.maxBoostDb) || (trimError < 0 && total <= -p.maxCutDb);
      if (!blocked) {
        const trimTau = this.freshTrimRemainingS > 0 ? p.freshTrimTauS : p.trimTauS;
        this.trim = clamp(this.trim + trimError * (1 - Math.exp(-dt / trimTau)), -3, p.trimMaxDb);
      }
    }

    return this.status(state);
  }

  /** Итоговое усиление с учётом bypass, дБ. */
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
