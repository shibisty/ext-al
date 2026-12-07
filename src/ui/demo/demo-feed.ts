/**
 * Demo measurement stream for the tour: the real SessionCore (leveler, loudness,
 * history, per-video statistics) on synthetic “audio” — three clips of different
 * loudness in a loop: a quiet podcast, a loud music video, a conversation with a shout.
 *
 * No audio is synthesised: 100 ms samples (loudness, peaks) are generated directly,
 * as the AudioWorklet would send them. Gain, compressor and limiter are simplified,
 * but the loudness decisions are made by the real Program Leveler.
 *
 * Exposed as a ClientPort, so MeterClient and the whole UI work unchanged.
 */
import { SessionCore } from '../../dsp/session-core';
import { getModeConfig } from '../../dsp/modes';
import { encodeHistory, isPortSettingsMsg, toFrame, type HistoryWireMsg } from '../../shared/messages';
import { normalizeSettings } from '../../shared/settings';
import type { RawMeterReading, Settings } from '../../shared/types';
import type { ClientPort } from '../meter-client';

const TICK_MS = 100;
/** How many seconds of history have already “passed” on open: the graph is full right away. */
export const DEMO_PREFILL_S = 95;

interface Segment {
  seconds: number;
  lufs: number;
  kind: 'speech' | 'music';
  /** Second within the clip with a loud shout (+15 dB for 1.5 s). */
  shoutAt?: number;
}

export const DEMO_SEGMENTS: readonly Segment[] = [
  { seconds: 40, lufs: -31, kind: 'speech' },
  { seconds: 35, lufs: -13, kind: 'music' },
  { seconds: 45, lufs: -24, kind: 'speech', shoutAt: 18 },
];

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const raw = (lufs: number, crestDb: number): RawMeterReading => {
  if (!Number.isFinite(lufs) || lufs < -90) return { rmsDb: -120, peakDb: -120, truePeakDb: -120, kPower: 0 };
  const rms = lufs + 0.7;
  return { rmsDb: rms, peakDb: rms + crestDb, truePeakDb: rms + crestDb + 0.3, kPower: 10 ** ((lufs + 0.691) / 10) };
};

export class DemoSimulator {
  private gainDb = 0;
  private readonly core: SessionCore;
  private readonly random = rng(7);
  private segment = 0;
  private segmentTick = 0;
  private syllable = 0;
  private pause = 0;
  private settings: Settings;

  constructor(settings: Settings) {
    this.settings = normalizeSettings(settings);
    this.core = new SessionCore({ setGainDb: (db) => (this.gainDb = db) }, this.settings);
    this.core.begin(this.settings);
  }

  setSettings(settings: Settings): void {
    this.settings = normalizeSettings(settings);
    this.core.setSettings(this.settings);
  }

  /** History in the same form the offscreen document sends it. */
  history(): HistoryWireMsg {
    return encodeHistory(this.core.getHistory());
  }

  /** One 100 ms sample. */
  step() {
    const seg = DEMO_SEGMENTS[this.segment]!;
    const t = this.segmentTick / 10;
    let level: number;
    let crest: number;
    if (seg.kind === 'music') {
      level = seg.lufs + 1.5 * Math.sin(t * 0.9) + (this.random() - 0.5) * 1.5;
      crest = 7;
    } else {
      // speech: syllables of 2–4 samples, pauses between phrases
      if (this.pause > 0) {
        this.pause--;
        level = -100;
      } else {
        if (this.syllable <= 0) {
          this.syllable = 2 + Math.floor(this.random() * 3);
          if (this.random() < 0.06) this.pause = 4 + Math.floor(this.random() * 6);
        }
        this.syllable--;
        level = seg.lufs + (this.random() - 0.5) * 7;
      }
      crest = 13;
      if (seg.shoutAt !== undefined && t >= seg.shoutAt && t < seg.shoutAt + 1.5) level = seg.lufs + 15;
    }

    this.core.onInput(raw(level, crest));
    const mode = getModeConfig(this.settings.mode);
    const ceiling = mode.limiter.ceilingDb;
    const bypassed = this.settings.bypass;
    const gain = bypassed && !this.settings.bypassMatch ? 0 : this.gainDb;
    let outLevel = level + gain;
    // compressor using the mode's parameters (threshold relative to the target) and a peak limiter
    const over = outLevel - (this.settings.targetLufs + mode.compressor.thresholdOffsetLu);
    const compGr = !bypassed && over > 0 ? over * (1 - 1 / mode.compressor.ratio) : 0;
    outLevel -= compGr;
    const peak = outLevel + 0.7 + crest;
    const limGr = !bypassed && peak > ceiling ? peak - ceiling : 0;
    outLevel -= limGr;
    this.core.onDynamics('compressor', compGr);
    this.core.onDynamics('limiter', limGr);
    const snapshot = this.core.onOutput(raw(outLevel, crest));

    this.segmentTick++;
    if (this.segmentTick >= seg.seconds * 10) {
      this.segmentTick = 0;
      this.segment = (this.segment + 1) % DEMO_SEGMENTS.length;
      this.core.notifyMedia('new-media');
    }
    return toFrame(snapshot);
  }
}

/** A port that behaves like a connection to the offscreen document but is fed by the simulator. */
export function createDemoPort(settings: Settings, prefillSeconds = DEMO_PREFILL_S): ClientPort {
  const sim = new DemoSimulator(settings);
  for (let i = 0; i < prefillSeconds * 10; i++) sim.step();
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let open = true;

  const emit = (msg: unknown) => {
    for (const cb of messageListeners) cb(msg);
  };

  // like the real offscreen document: history first, then frames every 100 ms
  setTimeout(() => {
    if (!open) return;
    emit(sim.history());
    timer = setInterval(() => emit(sim.step()), TICK_MS);
  }, 0);

  return {
    postMessage(msg) {
      if (isPortSettingsMsg(msg)) sim.setSettings(msg.settings);
    },
    disconnect() {
      open = false;
      clearInterval(timer);
    },
    onMessage: { addListener: (cb) => void messageListeners.add(cb) },
    onDisconnect: { addListener: (cb) => void disconnectListeners.add(cb) },
  };
}
