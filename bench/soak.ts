/**
 * Soak test: hours of synthetic “player life” through the real DSP and session core.
 * Checks invariants that short tests cannot reveal:
 *  - no NaN / infinities / absurd outliers at the output;
 *  - the output never exceeds the limiter ceiling (when the limiter is on);
 *  - gain and trim stay within the mode limits, no gain jumps;
 *  - frames come without gaps;
 *  - internal structures (history, events, statistics) do not grow;
 *  - the JS heap does not leak;
 *  - every “clean” video reaches the target loudness.
 */
import { HISTORY_CAPACITY } from '../src/dsp/analysis/history-buffer';
import { getModeConfig } from '../src/dsp/modes';
import type { MeterSnapshot, ModeId, Settings } from '../src/shared/types';
import { OfflinePipeline, QUANTUM } from './pipeline';
import { Scenario, calibrateUnitLufs, type VideoMeta } from './scenario';

const FS = 48000;

export interface SoakOptions {
  seconds: number;
  seed: number;
  /** Mode and target at the start (normal, −20 LUFS by default). */
  mode?: ModeId;
  target?: number;
  /** Calm scenario: no pauses, seeks, invisible ads or settings changes (for quality measurements). */
  calm?: boolean;
  /** Progress output. */
  log?: (line: string) => void;
}

export interface VideoResult {
  meta: VideoMeta;
  durationS: number;
  inputLufs: number | null;
  outputLufs: number | null;
  /** Output − target, LU. null — the video is not suitable for checking. */
  error: number | null;
}

export interface SoakReport {
  seconds: number;
  frames: number;
  wallS: number;
  realtimeFactor: number;
  violations: string[];
  videos: number;
  checkedVideos: number;
  errorsByMode: Record<ModeId, { n: number; meanAbs: number; max: number }>;
  worstVideo: { error: number; target: number; mode: ModeId; inputLufs: number } | null;
  maxGainStepDb: number;
  maxHistoryLength: number;
  maxEvents: number;
  maxArchivedVideos: number;
  maxTrimDb: number;
  limiterEvents: number;
  heapMb: number[];
  heapGrowthMb: number;
}

function ceilingLin(s: Settings): number | null {
  const limiterOn = !s.bypass || s.bypassMatch;
  return limiterOn ? 10 ** (getModeConfig(s.mode).limiter.ceilingDb / 20) : null;
}

export function runSoak(opts: SoakOptions): SoakReport {
  const log = opts.log ?? (() => undefined);
  const initial: Settings = { mode: opts.mode ?? 'normal', targetLufs: opts.target ?? -20, bypass: false, bypassMatch: true };
  const violations: string[] = [];
  const violate = (msg: string): void => {
    if (violations.length < 20) violations.push(msg);
  };

  const unit = calibrateUnitLufs(opts.seed);
  const pipeline = new OfflinePipeline(initial, FS);
  const scenario = new Scenario(opts.seed, initial, { tickOf: () => pipeline.core.currentTick, unitLufs: unit, calm: opts.calm });

  // ----- monitor state -----
  const results: VideoResult[] = [];
  const liveAtEvent = new Map<number, { durationS: number; inputLufs: number | null; outputLufs: number | null }>();
  let frames = 0;
  let prevTick = -1;
  let prevGain: number | null = null;
  let quietFrames = 20; // after events / settings changes gain jumps are allowed
  let graceQuanta = 4;
  let maxGainStep = 0;
  let maxTrim = 0;
  let maxHistory = 0;
  let maxEvents = 0;
  let maxArchived = 0;
  let limiterEvents = 0;
  const heap: number[] = [];

  pipeline.onFrame = (f: MeterSnapshot) => {
    frames++;
    if (f.tick !== prevTick + 1) violate(`tick gap: ${prevTick} -> ${f.tick}`);
    prevTick = f.tick;

    const g = f.leveler.gainDb;
    const mode = getModeConfig(scenario.currentSettings.mode).leveler;
    const nums = [g, f.input.loudness.momentaryLufs, f.output.loudness.momentaryLufs, f.output.loudness.programLufs, f.output.truePeakDb, f.dynamics.compressorGrDb, f.dynamics.limiterGrDb];
    if (nums.some((v) => !Number.isFinite(v))) violate(`non-finite reading at tick ${f.tick}: ${JSON.stringify(nums)}`);
    if (g > mode.maxBoostDb + 0.01 || g < -mode.maxCutDb - 0.01) violate(`gain ${g.toFixed(2)} dB out of mode limits at tick ${f.tick}`);
    if (f.events.some((e) => e.kind === 'limiter')) limiterEvents++;
    if (f.events.length > 0) quietFrames = 15;

    if (quietFrames > 0) quietFrames--;
    else if (prevGain !== null) {
      const step = Math.abs(g - prevGain);
      maxGainStep = Math.max(maxGainStep, step);
      if (step > 6) violate(`gain jumped ${step.toFixed(1)} dB in 100 ms at tick ${f.tick} (state ${f.leveler.state})`);
    }
    prevGain = g;

    if (f.tick % 600 === 0) {
      const d = pipeline.core.diagnostics();
      maxTrim = Math.max(maxTrim, Math.abs(d.trimDb));
      maxHistory = Math.max(maxHistory, d.historyLength);
      maxEvents = Math.max(maxEvents, d.events);
      maxArchived = Math.max(maxArchived, d.videos);
      if (d.historyLength > HISTORY_CAPACITY) violate(`history overflow ${d.historyLength}`);
      if (d.events > 500) violate(`events overflow ${d.events}`);
      if (d.videos > 31) violate(`stats archive overflow ${d.videos}`);
      if (Math.abs(d.trimDb) > getModeConfig(scenario.currentSettings.mode).leveler.trimMaxDb + 0.01) violate(`trim ${d.trimDb.toFixed(2)} dB out of limits`);
    }
  };

  // ----- main loop -----
  const input = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
  const quanta = Math.floor((opts.seconds * FS) / QUANTUM);
  const t0 = Date.now();
  const gc = (globalThis as { gc?: () => void }).gc;
  const checkpoints = 10;

  for (let q = 0; q < quanta; q++) {
    const step = scenario.next(input);

    if (step.mediaEvent === 'new-media') {
      // Totals of the outgoing video, while it is still “live” in the core's statistics.
      const live = pipeline.core.statsSnapshot().videos.find((v) => v.live);
      if (live) liveAtEvent.set(live.startTick, { durationS: live.durationS, inputLufs: live.inputLufs, outputLufs: live.outputLufs });
    }
    if (step.settings) {
      pipeline.setSettings(step.settings);
      quietFrames = 20;
      graceQuanta = 4;
    }
    if (step.mediaEvent) {
      pipeline.notifyMedia(step.mediaEvent);
      quietFrames = 15;
    }

    pipeline.processQuantum(input);

    // The output is finite and not absurd; the limiter ceiling is not exceeded.
    const out = pipeline.output;
    let peak = 0;
    for (let c = 0; c < 2; c++) {
      const ch = out[c]!;
      for (let i = 0; i < QUANTUM; i++) {
        const v = Math.abs(ch[i]!);
        if (!(v <= 8)) {
          violate(`bad output sample ${ch[i]} at quantum ${q}`);
          break;
        }
        if (v > peak) peak = v;
      }
    }
    if (graceQuanta > 0) graceQuanta--;
    else {
      const ceil = ceilingLin(scenario.currentSettings);
      if (ceil !== null && peak > ceil * (1 + 1e-4)) {
        violate(`output peak ${peak.toFixed(4)} exceeds ceiling ${ceil.toFixed(4)} at quantum ${q} (${scenario.currentSettings.mode})`);
      }
    }

    if (gc && q > 0 && q % Math.floor(quanta / checkpoints) === 0) {
      gc();
      heap.push(Math.round((process.memoryUsage().heapUsed / 1048576) * 10) / 10);
      log(`  ${Math.round((100 * q) / quanta)}%  frames ${frames}  videos ${scenario.videos.length}  heap ${heap[heap.length - 1]} MB`);
    }
  }
  scenario.finalizeCurrent();
  const liveEnd = pipeline.core.statsSnapshot().videos.find((v) => v.live);
  if (liveEnd) liveAtEvent.set(liveEnd.startTick, { durationS: liveEnd.durationS, inputLufs: liveEnd.inputLufs, outputLufs: liveEnd.outputLufs });
  const wallS = (Date.now() - t0) / 1000;

  // ----- per-video quality -----
  for (const meta of scenario.videos) {
    const s = liveAtEvent.get(meta.startTick);
    if (!s) continue;
    const lev = getModeConfig(meta.modeAtStart).leveler;
    let error: number | null = null;
    if (meta.clean && meta.kind === 'video' && s.durationS >= 45 && s.inputLufs !== null && s.outputLufs !== null) {
      const needed = meta.targetAtStart - s.inputLufs;
      const reachable = needed >= -(lev.maxCutDb - 2) && needed <= lev.maxBoostDb - 2;
      if (reachable) error = s.outputLufs - meta.targetAtStart;
    }
    results.push({ meta, durationS: s.durationS, inputLufs: s.inputLufs, outputLufs: s.outputLufs, error });
  }

  const errorsByMode = { normal: { n: 0, meanAbs: 0, max: 0 }, night: { n: 0, meanAbs: 0, max: 0 }, maximum: { n: 0, meanAbs: 0, max: 0 } };
  let worst: SoakReport['worstVideo'] = null;
  for (const r of results) {
    if (r.error === null) continue;
    const e = errorsByMode[r.meta.modeAtStart];
    e.n++;
    e.meanAbs += Math.abs(r.error);
    e.max = Math.max(e.max, Math.abs(r.error));
    if (!worst || Math.abs(r.error) > Math.abs(worst.error)) {
      worst = { error: r.error, target: r.meta.targetAtStart, mode: r.meta.modeAtStart, inputLufs: r.inputLufs ?? NaN };
    }
  }
  for (const e of Object.values(errorsByMode)) if (e.n > 0) e.meanAbs /= e.n;

  const expectedFrames = Math.floor((quanta * QUANTUM) / Math.round(FS * 0.1));
  if (frames !== expectedFrames) violate(`frame count ${frames} != expected ${expectedFrames}`);

  const heapGrowth = heap.length >= 2 ? heap[heap.length - 1]! - heap[1]! : 0;
  return {
    seconds: opts.seconds,
    frames,
    wallS,
    realtimeFactor: opts.seconds / wallS,
    violations,
    videos: scenario.videos.length,
    checkedVideos: results.filter((r) => r.error !== null).length,
    errorsByMode,
    worstVideo: worst,
    maxGainStepDb: maxGainStep,
    maxHistoryLength: maxHistory,
    maxEvents,
    maxArchivedVideos: maxArchived,
    maxTrimDb: maxTrim,
    limiterEvents,
    heapMb: heap,
    heapGrowthMb: heapGrowth,
  };
}
