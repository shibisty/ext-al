// Точка входа для браузерных тестов UI: выставляет модули в window.
import { HistoryBuffer } from '../../src/dsp/analysis/history-buffer';
import { mountControls } from '../../src/ui/controls';
import { LoudnessGraph } from '../../src/ui/loudness-graph';

(window as unknown as Record<string, unknown>).__ui = { mountControls, LoudnessGraph, HistoryBuffer };
