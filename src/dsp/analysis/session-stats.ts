/**
 * Per-video totals for the session: integrated loudness and LRA at the input and
 * output, mean gain, maximum true peak. A video is the segment between
 * new-media events. The project's key number is the spread of output loudness
 * between videos (target ±1–2 LU) compared with the spread at the input.
 */
import type { LoudnessReading, SessionStatsSnapshot, VideoStats } from '../../shared/types';
import { SILENCE_DB } from '../audio-config';
import { lufsToPower } from './loudness-gate';
import { LoudnessHistogram } from './loudness-histogram';
import { TICKS_PER_SECOND } from './history-buffer';

/** Segments shorter than this are not kept (event bursts, ad fragments). */
const MIN_ARCHIVE_TICKS = 5 * TICKS_PER_SECOND;
/** Only videos at least this long count towards the spread, s. */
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

  /** Start a new video. The previous one is archived if it is at least 5 s long. */
  start(tick: number): void {
    if (this.current.ticks >= MIN_ARCHIVE_TICKS) {
      this.archive.push(summarize(this.current, false));
      if (this.archive.length > this.maxVideos) this.archive.shift();
    } else {
      this.nextIndex = this.current.index; // a fragment: reuse its number
    }
    this.current = this.createSegment(tick);
  }

  /** One 100 ms sample. */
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
    // Mean gain is computed over audible stretches only.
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
