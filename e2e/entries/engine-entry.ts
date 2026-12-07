// Entry point for the end-to-end test: the real AudioEngine in the browser.
import { AudioEngine } from '../../src/engine/audio-engine';

(window as unknown as Record<string, unknown>).__AudioEngine = AudioEngine;
