/** Path of the offscreen document in dist (the build root is src/). */
export const OFFSCREEN_URL = 'offscreen/index.html';

/** Name of the long-lived popup -> offscreen port for the measurement stream. */
export const METER_PORT_NAME = 'meter';

/**
 * A single worklet module with all processors (analyzer, compressor, limiter).
 * Path relative to the extension root.
 */
export const WORKLET_MODULE_PATH = 'audio-processors.js';
export const ANALYZER_PROCESSOR_NAME = 'analyzer-processor';
export const COMPRESSOR_PROCESSOR_NAME = 'compressor-processor';
export const LIMITER_PROCESSOR_NAME = 'limiter-processor';

/** postMessage from the embedded popup (tour) to the welcome page. */
export const TOUR_MESSAGE = 'audio-leveler:tour-finished';
/** Welcome and settings page (options page) in dist. */
export const WELCOME_URL = 'welcome/index.html';
