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
  /** Мгновенная громкость на выходе ≈ вход + усиление (null — тишина). */
  out: number | null;
}

/** Замкнутая симуляция: измеритель входа -> контроллер (feed-forward), блоки по 100 мс. */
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

  /** `level(t)` — громкость входа в момент t относительно начала этого участка; null — тишина. */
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

  /** Новое видео: событие со страницы + сброс измерений (как делает движок). */
  newMedia(): void {
    this.meter.reset();
    this.leveler.notify('new-media');
  }

  last(): Entry {
    return this.log[this.log.length - 1]!;
  }
}

describe('ProgramLeveler: выравнивание между видео', () => {
  it('поднимает тихое видео (−30 LUFS) к цели за 10 секунд', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(10, () => -30);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
    expect(sim.last().gain).toBeGreaterThan(9);
  });

  it('гасит громкое видео (−10 LUFS) к цели', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(10, () => -10);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
  });

  it('три видео подряд (−30, −12, −22) приходят в пределах ±1.5 LU от цели', () => {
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

  it('при смене на громкое видео накопленный подъём сбрасывается сразу', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(10, () => -32); // подъём около +12
    expect(sim.last().gain).toBeGreaterThan(10);
    sim.newMedia();
    sim.run(0.1, () => -10);
    expect(sim.last().gain).toBeLessThanOrEqual(0);
    // Первые блоки нового громкого видео не должны выходить выше цели + запас guard.
    expect(sim.last().out!).toBeLessThan(TARGET + 12 + 1);
  });
});

describe('ProgramLeveler: динамика внутри видео сохраняется', () => {
  it('усиление почти не колеблется при перепадах ±3 LU каждые 2 с', () => {
    const sim = new Sim();
    sim.newMedia();
    // Речь с тихими (−26) и громкими (−20) фразами.
    sim.run(120, (t) => (Math.floor(t / 2) % 2 === 0 ? -26 : -20));
    const tail = sim.log.filter((e) => e.t >= 60).map((e) => e.gain);
    expect(Math.max(...tail) - Math.min(...tail)).toBeLessThan(1);
  });

  it('крик (+15 LU над речью) остаётся заметно громче речи', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(40, () => -30); // речь
    const speechOut = sim.last().out!;
    sim.run(1, () => -15); // крик на 1 с
    const screamOut = Math.max(...sim.log.slice(-10).map((e) => e.out!));
    expect(screamOut - speechOut).toBeGreaterThan(8);
  });
});

describe('ProgramLeveler: внезапное изменение без события со страницы', () => {
  it('guard быстро снижает усиление, когда реклама громче на 18 LU', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -30); // gain ≈ +10
    sim.run(1.5, () => -12); // без newMedia
    const e = sim.last();
    expect(e.out!).toBeLessThan(TARGET + 12 + 1.5); // в пределах цель + margin
    expect(sim.log.slice(-15).some((x) => x.state === 'guard')).toBe(true);
  });

  it('через 30 секунд после скачка выход снова около цели', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -30);
    sim.run(30, () => -12);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
  });
});

describe('ProgramLeveler: паузы, тишина, шум', () => {
  it('тишина замораживает усиление, после неё нет скачка', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -25);
    const before = sim.last().gain;
    sim.run(40, () => null);
    expect(Math.abs(sim.last().gain - before)).toBeLessThan(0.1);
    expect(sim.last().state).toBe('frozen');
    // Ни в один момент тишины усиление не должно уходить от исходного.
    const silent = sim.log.filter((e) => e.out === null).map((e) => e.gain);
    expect(Math.max(...silent) - Math.min(...silent)).toBeLessThan(0.05);
    sim.run(2, () => -25);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
  });

  it('кратковременные паузы внутри речи не поднимают усиление', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -25);
    const before = sim.last().gain;
    // 60 с речи с паузами по 1.5 с каждые 4 с.
    sim.run(60, (t) => (t % 4 < 2.5 ? -25 : null));
    const tail = sim.log.slice(-300).map((e) => e.gain);
    expect(Math.max(...tail) - before).toBeLessThan(0.7);
  });

  it('ниже порога шума (−58 LUFS) усиление не растёт', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -58);
    expect(sim.last().gain).toBe(0);
    expect(sim.last().state).toBe('frozen');
  });

  it('подъём ограничен maxBoost (−45 LUFS → не больше +12 дБ в Normal)', () => {
    const sim = new Sim('normal');
    sim.newMedia();
    sim.run(40, () => -45);
    expect(sim.last().gain).toBeLessThanOrEqual(12.0001);
    expect(sim.last().gain).toBeGreaterThan(11.5);
  });

  it('ослабление ограничено maxCut (0 LUFS → не меньше −24 дБ в Normal)', () => {
    const sim = new Sim('normal');
    sim.newMedia();
    sim.run(30, () => 0);
    expect(sim.last().gain).toBeGreaterThanOrEqual(-24.0001);
  });
});

describe('ProgramLeveler: bypass, цель, перемотка', () => {
  it('bypass возвращает усиление к 0 дБ за пару секунд и обратно с fast-lock', () => {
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

  it('смена цели включает fast-lock и быстро сходится к новой цели', () => {
    const sim = new Sim('normal', -20);
    sim.newMedia();
    sim.run(15, () => -30);
    // Цель −24: нужно усиление +6 вместо +10 (достижимо в пределах maxBoost).
    sim.leveler.setParams(levelerParamsFor(getModeConfig('normal'), -24));
    sim.run(0.1, () => -30);
    expect(sim.last().state).toBe('fast-lock');
    sim.run(4, () => -30);
    expect(Math.abs(sim.last().out! - -24)).toBeLessThan(1);
  });

  it('перемотка включает fast-lock без сброса измерений', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(15, () => -30);
    sim.leveler.notify('seek');
    sim.run(0.1, () => -30);
    expect(sim.last().state).toBe('fast-lock');
    expect(Math.abs(sim.last().gain - 10)).toBeLessThan(1);
  });

  it('fast-lock заканчивается: через 6 секунд состояние tracking', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(6.5, () => -30);
    expect(sim.last().state).toBe('tracking');
  });
});

describe('Режимы', () => {
  it('Night реагирует на громкое строже и быстрее, чем Normal', () => {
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

  it('в режиме Night громкое видео гасится не хуже, чем в Normal', () => {
    for (const mode of ['normal', 'night', 'maximum'] as const) {
      const sim = new Sim(mode);
      sim.newMedia();
      sim.run(20, () => -10);
      expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1.5);
    }
  });
});

/**
 * Замкнутая модель «усиление → компрессор → измеритель выхода».
 * Компрессор здесь — статическая кривая по блокам: ratio 3 над порогом = цель.
 */
describe('ProgramLeveler: подстройка по уровню на выходе', () => {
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
        // Как в движке: когда разгон закончен, измеритель выхода начинает с чистого листа.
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

  // Речеподобные перепады: −26 / −20 / −14 LUFS по 1 с.
  const speech = (t: number) => [-26, -20, -14][Math.floor(t) % 3]!;

  it('компенсирует потери на сжатии: программная громкость выхода сходится к цели', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(90, speech);
    expect(Math.abs(loop.outs[loop.outs.length - 1]! - TARGET)).toBeLessThan(1);
    expect(loop.leveler.trimDb).toBeGreaterThan(0.5);
  });

  it('нет «перелёта» после нового видео: подстройка не учится на разгоне (замер на реальном браузере)', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(60, () => -30); // ровный тон, сжатие на цели не нужно: подстройка должна остаться ≈ 0
    // До этого фикса подстройка за 3 с уходила в +2 дБ и выход держался на ~1 LU громче цели около минуты.
    const settled = loop.outs.slice(100); // после 10 с
    expect(Math.max(...settled.map((v) => Math.abs(v - TARGET)))).toBeLessThan(0.7);
    expect(Math.max(...loop.trims)).toBeLessThan(1);
  });

  it('петля устойчива: подстройка не колеблется в установившемся режиме', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(120, speech);
    const tail = loop.trims.slice(-300);
    expect(Math.max(...tail) - Math.min(...tail)).toBeLessThan(0.4);
  });

  it('после смены на ровное видео выход приходит к цели за 15 секунд', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(60, speech);
    loop.newMedia();
    loop.run(15, () => -22);
    expect(Math.abs(loop.outs[loop.outs.length - 1]! - TARGET)).toBeLessThan(1.5);
  });

  it('анти-windup: на тихом видео в пределе усиления подстройка не раздувается', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(80, () => -45); // нужно +25, предел +12: выход не дотянуть до цели
    expect(loop.leveler.trimDb).toBeLessThan(4);
    // Следом громкое видео не должно получить остаток подстройки.
    loop.newMedia();
    loop.run(15, speech);
    expect(Math.abs(loop.outs[loop.outs.length - 1]! - TARGET)).toBeLessThan(2);
  });

  it('bypass: усиление 0 дБ, но выученная подстройка не теряется (A/B без «разгона»)', () => {
    const loop = new Loop();
    loop.newMedia();
    loop.run(60, speech);
    const learned = loop.leveler.trimDb;
    const gainBefore = loop.leveler.gainDb;
    expect(learned).toBeGreaterThan(0.5);

    loop.leveler.setBypass(true);
    loop.run(3, speech);
    expect(loop.leveler.gainDb).toBe(0);
    expect(Math.abs(loop.leveler.trimDb - learned)).toBeLessThan(0.05); // заморожена

    loop.leveler.setBypass(false);
    loop.run(2, speech);
    // Обработка вернулась с прежним усилением сразу, без доучивания подстройки.
    expect(Math.abs(loop.leveler.gainDb - gainBefore)).toBeLessThan(0.4);
    expect(Math.abs(loop.leveler.trimDb - learned)).toBeLessThan(0.3);
    expect(Math.abs(loop.outs[loop.outs.length - 1]! - TARGET)).toBeLessThan(1);
  });

  it('без измерения выхода подстройка не меняется (обратная совместимость)', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -30);
    expect(sim.leveler.trimDb).toBe(0);
  });
});

describe('ProgramLeveler: bypass с подгонкой громкости (честный A/B)', () => {
  it('усиление остаётся программным, а подстройка на сжатие снимается', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(30, () => -30); // программное усиление ≈ +10
    sim.leveler.setParams(levelerParamsFor(getModeConfig('normal'), TARGET));
    sim.leveler.setBypass(true, true);
    sim.run(3, () => -30);
    expect(sim.last().state).toBe('bypass-matched');
    // Уровень выхода по-прежнему около цели: громкость подогнана.
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1);
    expect(sim.last().gain).toBeGreaterThan(9);
  });

  it('raw bypass даёт 0 дБ, matched bypass держит уровень цели', () => {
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

  it('при смене видео в bypass с подгонкой громкость тоже выравнивается', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.leveler.setBypass(true, true);
    sim.run(10, () => -30);
    sim.newMedia();
    sim.run(10, () => -12);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1.5);
  });

  it('выход из bypass без паузы: слежение шло вхолостую', () => {
    const sim = new Sim();
    sim.newMedia();
    sim.run(20, () => -30);
    sim.leveler.setBypass(true, false);
    sim.newMedia();
    sim.run(10, () => -12); // пока bypass, пришло другое видео
    sim.leveler.setBypass(false);
    sim.run(1, () => -12);
    expect(Math.abs(sim.last().out! - TARGET)).toBeLessThan(1.5);
  });
});

describe('ProgramLeveler: guard быстро отпускает (крик внутри видео не «душит» звук надолго)', () => {
  // Изолируем guard: программная громкость постоянна (−25), меняется только momentary.
  // Тогда любая остаточная просадка усиления после крика — вина guard, а не программной оценки.
  const reading = (momentary: number, program = -25): LoudnessReading => ({
    momentaryLufs: momentary,
    shortTermLufs: momentary,
    programLufs: program,
    lraLu: null,
  });

  function settled(mode: ModeId): ProgramLeveler {
    const lev = new ProgramLeveler(levelerParamsFor(getModeConfig(mode), TARGET));
    lev.notify('new-media');
    for (let i = 0; i < 400; i++) lev.update(reading(-25), DT); // 40 с: усиление установилось (+5 дБ)
    return lev;
  }
  const drive = (lev: ProgramLeveler, seconds: number, momentary: number): LevelerStatus[] =>
    Array.from({ length: Math.round(seconds / DT) }, () => lev.update(reading(momentary), DT));

  for (const mode of ['normal', 'night', 'maximum'] as const) {
    it(`${mode}: после крика усиление возвращается за секунды (≤1.2 дБ за 6 с, ≤0.3 дБ за 12 с), а не за десятки`, () => {
      const lev = settled(mode);
      const before = lev.gainDb;
      expect(before).toBeGreaterThan(4);
      for (let k = 0; k < 3; k++) {
        drive(lev, 1, -11); // крик +14 LU над речью
        drive(lev, 6, -25);
        expect(Math.abs(lev.gainDb - before)).toBeLessThan(1.2);
        drive(lev, 6, -25);
        expect(Math.abs(lev.gainDb - before)).toBeLessThan(0.3);
        drive(lev, 7, -25);
      }
    });
  }

  it('во время крика guard срабатывает и держит выход около цели + margin', () => {
    const lev = settled('night');
    const before = lev.gainDb;
    const during = drive(lev, 1.5, -11);
    expect(during.some((s) => s.state === 'guard')).toBe(true);
    expect(Math.min(...during.map((s) => s.gainDb))).toBeLessThan(before - 3);
    const margin = getModeConfig('night').leveler.guardMarginLu;
    // Атака идёт по 400-мс измерителю, поэтому первые ~0.5 с не в счёт.
    const late = during.slice(6);
    for (const s of late) expect(-11 + s.gainDb).toBeLessThan(TARGET + margin + 2);
  });

  it('реклама громче надолго: guard держит, а программное усиление подхватывает, и guard отпускается', () => {
    const lev = settled('normal');
    // Реклама на 18 LU громче: и momentary, и программная громкость выросли.
    for (let i = 0; i < 300; i++) lev.update(reading(-7, -7), DT); // 30 с
    const s = lev.update(reading(-7, -7), DT);
    expect(-7 + s.gainDb).toBeGreaterThan(TARGET - 1.5);
    expect(-7 + s.gainDb).toBeLessThan(TARGET + 1.5);
    expect(s.state).not.toBe('guard');
  });

  it('guard отпускается и в тишине (после остановки плеера нет «залипшего» смещения)', () => {
    const lev = settled('night');
    const before = lev.gainDb;
    drive(lev, 1, -8); // громкий удар
    drive(lev, 30, -100); // тишина
    drive(lev, 3, -25);
    expect(Math.abs(lev.gainDb - before)).toBeLessThan(0.3);
  });
});
