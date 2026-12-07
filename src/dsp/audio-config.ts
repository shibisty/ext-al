/** How often the analyzer sends measurements, ms. Also the loudness block step. */
export const METER_INTERVAL_MS = 100;

/** Level reported for complete silence, dBFS / LUFS. */
export const SILENCE_DB = -100;

/** “Program loudness” window (gated), seconds. Up to 30 for Night. */
export const PROGRAM_WINDOW_S = 20;

/** LRA accumulation window, seconds. */
export const LRA_WINDOW_S = 300;
