// Точка входа для сквозного теста: настоящий AudioEngine в браузере.
import { AudioEngine } from '../../src/engine/audio-engine';

(window as unknown as Record<string, unknown>).__AudioEngine = AudioEngine;
