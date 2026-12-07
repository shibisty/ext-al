/** Raw measurement from the worklet for one window (100 ms). */
export interface RawMeterReading {
  /** RMS level, dBFS (power averaged across channels). */
  rmsDb: number;
  /** Sample peak over the window, dBFS. */
  peakDb: number;
  /** True-peak estimate (4× oversampling) over the window, dBTP. */
  truePeakDb: number;
  /** Power after K-weighting: Σ over channels (weight × mean square). Linear. */
  kPower: number;
}

/** Loudness per ITU-R BS.1770 / EBU R128. Values in LUFS (LU for LRA). */
export interface LoudnessReading {
  /** 400 ms window. */
  momentaryLufs: number;
  /** 3 s window. */
  shortTermLufs: number;
  /** Program loudness: gated sliding window (10–30 s depending on the mode). */
  programLufs: number;
  /** Loudness range (EBU Tech 3342); null while there is not enough data. */
  lraLu: number | null;
}

/** Full measurement at one point of the graph. */
export interface MeterReading {
  rmsDb: number;
  peakDb: number;
  truePeakDb: number;
  loudness: LoudnessReading;
}

// ---------- modes and settings ----------

export type ModeId = 'normal' | 'night' | 'maximum';

/** User settings. Output volume is not adjusted: only the target. */
export interface Settings {
  mode: ModeId;
  /** Target program loudness, LUFS (calibrated to your usual system volume). */
  targetLufs: number;
  /** Temporarily disable processing (for listening comparisons). */
  bypass: boolean;
  /**
   * Match loudness in bypass: audio without the compressor but at the same program level
   * as the processed version (a fair A/B). false — audio “as is”, 0 dB gain.
   */
  bypassMatch: boolean;
}

// ---------- Program Leveler ----------

export type LevelerState = 'tracking' | 'fast-lock' | 'frozen' | 'guard' | 'bypass' | 'bypass-matched';

export interface LevelerStatus {
  /** Applied gain, dB. */
  gainDb: number;
  state: LevelerState;
}

/** Media change event caught on the page. */
export type MediaEventKind = 'new-media' | 'seek';

/** Compressor and limiter activity over the last window. Values ≥ 0, dB of reduction. */
export interface DynamicsStatus {
  compressorGrDb: number;
  limiterGrDb: number;
}

// ---------- graph and statistics ----------

export type ChartEventKind = 'new-media' | 'seek' | 'limiter' | 'guard';

/** Event for graph markers. `tick` is the session's 100 ms sample index. */
export interface ChartEvent {
  tick: number;
  kind: ChartEventKind;
}

/** Totals for one video (segment between new-media events). Loudness in LUFS. */
export interface VideoStats {
  index: number;
  startTick: number;
  durationS: number;
  /** true — the video is playing now. */
  live: boolean;
  /** Integrated gated loudness per BS.1770. null — no data. */
  inputLufs: number | null;
  outputLufs: number | null;
  inputLra: number | null;
  outputLra: number | null;
  /** Mean gain over audible stretches, dB. */
  meanGainDb: number | null;
  /** Maximum true peak at the output, dBTP. */
  peakTpDb: number;
}

export interface SessionStatsSnapshot {
  videos: VideoStats[];
  /** Spread (max − min) of integrated loudness between videos ≥ 10 s, LU. null — fewer than two videos. */
  inputSpreadLu: number | null;
  outputSpreadLu: number | null;
}

/** Graph history in columnar form (oldest → newest). */
export interface HistorySnapshot {
  /** Index of the sample following the last one in the arrays. */
  endTick: number;
  length: number;
  inShortLufs: Float32Array;
  outShortLufs: Float32Array;
  gainDb: Float32Array;
  targetLufs: Float32Array;
  compressorGrDb: Float32Array;
  limiterGrDb: Float32Array;
  state: Uint8Array;
}

/** A before / after measurement pair, leveler state and dynamics processing. */
export interface MeterSnapshot {
  input: MeterReading;
  output: MeterReading;
  leveler: LevelerStatus;
  dynamics: DynamicsStatus;
  /** Index of the 100 ms sample since the session start. */
  tick: number;
  targetLufs: number;
  /** Events since the previous frame (usually empty). */
  events: ChartEvent[];
  /** Per-video statistics: updated once a second, null in the other frames. */
  stats: SessionStatsSnapshot | null;
}
