/**
 * Итоги по каждому видео сессии: интегральная громкость и LRA на входе и
 * на выходе, среднее усиление, максимальный true peak. Видео — это сегмент
 * между событиями new-media. Главная цифра проекта — разброс громкости выхода
 * между видео (цель ±1–2 LU) в сравнении с разбросом входа.
 */
import type { LoudnessReading, SessionStatsSnapshot, VideoStats } from '../../shared/types';
import { SILENCE_DB } from '../audio-config';
import { lufsToPower } from './loudness-gate';
import { LoudnessHistogram } from './loudness-histogram';
import { TICKS_PER_SECOND } from './history-buffer';

/** Короче этого сегмент не сохраняется (всплески событий, обрывки рекламы). */
const MIN_ARCHIVE_TICKS = 5 * TICKS_PER_SECOND;
/** Для разброса учитываются видео не короче этого, с. */
const MIN_SPREAD_S = 10;
const MOMENTARY_TICKS = 4;
const SHORT_TERM_TICKS = 30;

interface Segment {
  index: number;
  startTick: number;
  ticks: number;
  inBlocks: LoudnessHistogram;
  outBlocks: LoudnessHistogram;
  inShort: LoudnessHistogram;
  outShort: LoudnessHistogram;
  gainSum: number;
  gainCount: number;
  peakTpDb: number;
}

function summarize(seg: Segment, live: boolean): VideoStats {
  return {
    index: seg.index,
    startTick: seg.startTick,
    durationS: seg.ticks / TICKS_PER_SECOND,
    live,
    inputLufs: seg.inBlocks.gatedLufs(),
    outputLufs: seg.outBlocks.gatedLufs(),
    inputLra: seg.inShort.lraLu(),
    outputLra: seg.outShort.lraLu(),
    meanGainDb: seg.gainCount > 0 ? seg.gainSum / seg.gainCount : null,
    peakTpDb: seg.peakTpDb,
  };
}

function spread(values: number[]): number | null {
  return values.length < 2 ? null : Math.max(...values) - Math.min(...values);
}

export class SessionStats {
  private readonly archive: VideoStats[] = [];
  private current: Segment;
  private nextIndex = 1;

  constructor(private readonly maxVideos = 30) {
    this.current = this.createSegment(0);
  }

  /** Начать новое видео. Предыдущее архивируется, если оно не короче 5 с. */
  start(tick: number): void {
    if (this.current.ticks >= MIN_ARCHIVE_TICKS) {
      this.archive.push(summarize(this.current, false));
      if (this.archive.length > this.maxVideos) this.archive.shift();
    } else {
      this.nextIndex = this.current.index; // обрывок: номер переиспользуем
    }
    this.current = this.createSegment(tick);
  }

  /** Один 100-мс отсчёт. */
  push(input: LoudnessReading, output: LoudnessReading, gainDb: number, outputTruePeakDb: number): void {
    const seg = this.current;
    seg.ticks++;
    if (seg.ticks >= MOMENTARY_TICKS) {
      seg.inBlocks.add(lufsToPower(input.momentaryLufs));
      seg.outBlocks.add(lufsToPower(output.momentaryLufs));
    }
    if (seg.ticks >= SHORT_TERM_TICKS) {
      seg.inShort.add(lufsToPower(input.shortTermLufs));
      seg.outShort.add(lufsToPower(output.shortTermLufs));
    }
    // Среднее усиление считаем только на звучащих участках.
    if (input.momentaryLufs > SILENCE_DB + 30) {
      seg.gainSum += gainDb;
      seg.gainCount++;
    }
    if (outputTruePeakDb > seg.peakTpDb) seg.peakTpDb = outputTruePeakDb;
  }

  snapshot(): SessionStatsSnapshot {
    const videos = [...this.archive];
    if (this.current.ticks > 0) videos.push(summarize(this.current, true));

    const eligible = videos.filter((v) => v.durationS >= MIN_SPREAD_S);
    return {
      videos,
      inputSpreadLu: spread(eligible.flatMap((v) => (v.inputLufs === null ? [] : [v.inputLufs]))),
      outputSpreadLu: spread(eligible.flatMap((v) => (v.outputLufs === null ? [] : [v.outputLufs]))),
    };
  }

  private createSegment(startTick: number): Segment {
    return {
      index: this.nextIndex++,
      startTick,
      ticks: 0,
      inBlocks: new LoudnessHistogram(),
      outBlocks: new LoudnessHistogram(),
      inShort: new LoudnessHistogram(),
      outShort: new LoudnessHistogram(),
      gainSum: 0,
      gainCount: 0,
      peakTpDb: SILENCE_DB,
    };
  }
}
