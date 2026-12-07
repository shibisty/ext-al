/** Путь offscreen document в dist (корень сборки — src/). */
export const OFFSCREEN_URL = 'offscreen/index.html';

/** Имя long-lived порта popup -> offscreen для потока измерений. */
export const METER_PORT_NAME = 'meter';

/**
 * Единый worklet-модуль со всеми процессорами (анализатор, компрессор, лимитер).
 * Путь относительно корня расширения.
 */
export const WORKLET_MODULE_PATH = 'audio-processors.js';
export const ANALYZER_PROCESSOR_NAME = 'analyzer-processor';
export const COMPRESSOR_PROCESSOR_NAME = 'compressor-processor';
export const LIMITER_PROCESSOR_NAME = 'limiter-processor';

/** postMessage встроенного popup (тур) странице приветствия. */
export const TOUR_MESSAGE = 'audio-leveler:tour-finished';
/** Страница приветствия и настроек (options page) в dist. */
export const WELCOME_URL = 'welcome/index.html';
