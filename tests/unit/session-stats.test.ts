import { describe, expect, it } from 'vitest';
import { lufsToPower } from '../../src/dsp/analysis/loudness-gate';
import { SessionStats } from '../../src/dsp/analysis/session-stats';
import type { LoudnessReading } from '../../src/shared/types';

const reading = (momentary: number, shortTerm = momentary): LoudnessReading => ({
  momentaryLufs: momentary,
  shortTermLufs: shortTerm,
  programLufs: momentary,
  lraLu: null,
});

/** A video of constant loudness `inLufs`, leveled to `outLufs`, lasting `seconds`. */
function playVideo(stats: SessionStats, inLufs: number, outLufs: number, seconds: number, tp = -6): void {
  for (let i = 0; i < seconds * 10; i++) stats.push(reading(inLufs), reading(outLufs), outLufs - inLufs, tp);
}

describe('SessionStats', () => {
  it('summarizes the live video', () => {
    const s = new SessionStats();
    playVideo(s, -30, -20, 20);
    const snap = s.snapshot();
    expect(snap.videos).toHaveLength(1);
    const v = snap.videos[0]!;
    expect(v.live).toBe(true);
    expect(v.durationS).toBeCloseTo(20, 6);
    expect(v.inputLufs!).toBeCloseTo(-30, 1);
    expect(v.outputLufs!).toBeCloseTo(-20, 1);
    expect(v.meanGainDb!).toBeCloseTo(10, 6);
    expect(v.peakTpDb).toBe(-6);
    expect(snap.outputSpreadLu).toBeNull(); // only one video
  });

  it('archives finished videos and reports the spread of input vs output', () => {
    const s = new SessionStats();
    playVideo(s, -30, -20.2, 20);
    s.start(200);
    playVideo(s, -12, -19.8, 20);
    s.start(400);
    playVideo(s, -22, -20.1, 20);
    const snap = s.snapshot();
    expect(snap.videos.map((v) => v.live)).toEqual([false, false, true]);
    expect(snap.videos.map((v) => v.index)).toEqual([1, 2, 3]);
    // Input spread 18 LU, output about 0.4 LU: the project's key number.
    expect(snap.inputSpreadLu!).toBeCloseTo(18, 0);
    expect(snap.outputSpreadLu!).toBeLessThan(0.6);
  });

  it('drops fragments shorter than 5 s and reuses their number', () => {
    const s = new SessionStats();
    playVideo(s, -25, -20, 20);
    s.start(200);
    playVideo(s, -10, -20, 2); // a fragment
    s.start(220);
    playVideo(s, -25, -20, 20);
    const snap = s.snapshot();
    expect(snap.videos).toHaveLength(2);
    expect(snap.videos.map((v) => v.index)).toEqual([1, 2]);
  });

  it('short videos are listed but do not count toward the spread', () => {
    const s = new SessionStats();
    playVideo(s, -30, -20, 20);
    s.start(200);
    playVideo(s, -10, -10, 7); // 7 s: listed, but not in the spread
    const snap = s.snapshot();
    expect(snap.videos).toHaveLength(2);
    expect(snap.outputSpreadLu).toBeNull();
  });

  it('silence does not affect loudness or mean gain', () => {
    const s = new SessionStats();
    playVideo(s, -25, -20, 20);
    for (let i = 0; i < 200; i++) s.push(reading(-100), reading(-100), 5, -100);
    const v = s.snapshot().videos[0]!;
    expect(v.inputLufs!).toBeCloseTo(-25, 1);
    expect(v.meanGainDb!).toBeCloseTo(5, 6);
    expect(v.durationS).toBeCloseTo(40, 6);
  });

  it('LRA appears after short-term data accumulates', () => {
    const s = new SessionStats();
    for (let rep = 0; rep < 5; rep++) {
      for (let i = 0; i < 150; i++) s.push(reading(-33), reading(-27), 6, -6);
      for (let i = 0; i < 150; i++) s.push(reading(-23), reading(-22), 1, -6);
    }
    const v = s.snapshot().videos[0]!;
    expect(v.inputLra!).toBeCloseTo(10, 0);
    expect(v.outputLra!).toBeCloseTo(5, 0);
  });

  it('keeps at most maxVideos archived entries', () => {
    const s = new SessionStats(3);
    for (let k = 0; k < 6; k++) {
      playVideo(s, -25, -20, 10);
      s.start((k + 1) * 100);
    }
    expect(s.snapshot().videos.filter((v) => !v.live)).toHaveLength(3);
  });
});
