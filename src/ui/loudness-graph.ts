/**
 * Scrolling loudness graph on Canvas 2D.
 *
 *   top     — loudness in LUFS: grey “input” line (without the leveler), coloured
 *            “output” line (with the leveler), dashed — target loudness;
 *   bottom  — strip of the applied gain in dB;
 *   markers — video change, seek, limiter and guard activity.
 *
 * All calculations (window, decimation, scales) are in chart-model.ts; this file only draws.
 * Draws on requestAnimationFrame, coalescing frequent requests; while the tab is hidden
 * the browser does not call rAF anyway. Colours come from the theme (CSS variables) and are cached
 * until the theme changes; on a theme or language change the graph redraws itself.
 */
import type { HistoryBuffer } from '../dsp/analysis/history-buffer';
import { onLocaleChange, t } from '../shared/i18n';
import type { ChartEvent } from '../shared/types';
import { isHighContrast, onThemeChange, prefersReducedMotion, resolveColors, textScale } from './theme';
import {
  decimateColumn,
  eventsInRange,
  gainRange,
  loudnessRange,
  niceTicks,
  timeLabels,
  visibleRange,
} from './chart-model';

export interface GraphSource {
  history: HistoryBuffer;
  events(): readonly ChartEvent[];
}

export interface GraphOptions {
  /** Compact view for the popup: fewer labels. */
  compact: boolean;
}

interface Colors {
  /** Event markers and the target line. */
  fg: string;
  /** Axis labels. */
  muted: string;
  /** Input line. */
  input: string;
  /** Output line and gain strip. */
  accent: string;
  grid: string;
  error: string;
  warn: string;
}

/** With “reduce motion” the graph updates at most once a second instead of smoothly. */
export const REDUCED_MOTION_INTERVAL_MS = 1000;

const MINUS = '−';

/** Graph colours are separate variables: the palette and contrast settings change them (styles.css). */
const COLOR_VARS: Record<keyof Colors, string> = {
  fg: '--graph-mark',
  muted: '--graph-text',
  input: '--graph-in',
  accent: '--graph-out',
  grid: '--grid',
  error: '--graph-limit',
  warn: '--graph-guard',
};

const FALLBACK: Colors = {
  fg: '#1a1a1a',
  muted: '#777',
  input: '#777',
  accent: '#2563eb',
  grid: 'rgba(128,128,128,0.25)',
  error: '#dc2626',
  warn: '#d97706',
};

export class LoudnessGraph {
  private windowSeconds = 60;
  private frame = 0;
  private readonly resizeObserver: ResizeObserver | null;
  private readonly unsubscribe: (() => void)[] = [];
  private colors: Colors | null = null;
  private throttle: ReturnType<typeof setTimeout> | undefined;
  private lastRender = -Infinity;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly source: GraphSource,
    private readonly options: GraphOptions,
  ) {
    this.resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.requestRender());
    this.resizeObserver?.observe(canvas);
    this.unsubscribe.push(
      onThemeChange(() => {
        this.colors = null;
        this.requestRender();
      }, canvas.ownerDocument),
      onLocaleChange(() => this.requestRender()),
    );
  }

  setWindow(seconds: number): void {
    this.windowSeconds = seconds;
    this.requestRender();
  }

  get window(): number {
    return this.windowSeconds;
  }

  /** Redraw on the next frame (repeated calls are coalesced). */
  requestRender(): void {
    if (this.frame || this.throttle) return;
    const doc = this.canvas.ownerDocument;
    const wait = prefersReducedMotion(doc) ? REDUCED_MOTION_INTERVAL_MS - (performance.now() - this.lastRender) : 0;
    if (wait > 0) {
      this.throttle = setTimeout(() => {
        this.throttle = undefined;
        this.requestRender();
      }, wait);
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.lastRender = performance.now();
      this.render();
    });
  }

  dispose(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    clearTimeout(this.throttle);
    this.throttle = undefined;
    this.resizeObserver?.disconnect();
    for (const off of this.unsubscribe.splice(0)) off();
  }

  private readColors(): Colors {
    if (this.colors) return this.colors;
    const resolved = resolveColors(this.canvas, COLOR_VARS);
    const colors = { ...FALLBACK };
    for (const key of Object.keys(resolved) as (keyof Colors)[]) if (resolved[key]) colors[key] = resolved[key];
    this.colors = colors;
    return colors;
  }

  render(): void {
    const canvas = this.canvas;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (cssW < 40 || cssH < 40) return;

    const dpr = window.devicePixelRatio || 1;
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const c = this.readColors();
    const compact = this.options.compact;
    const doc = canvas.ownerDocument;
    const scale = textScale(doc);
    /** Line width: noticeably thicker with high contrast. */
    const lw = isHighContrast(doc) ? 1.7 : 1;
    const font = Math.round((compact ? 9 : 10) * scale * 10) / 10;
    ctx.font = `${isHighContrast(doc) ? '600 ' : ''}${font}px system-ui, sans-serif`;

    // ----- layout -----
    const left = Math.round((compact ? 28 : 34) * scale);
    const right = 6;
    const top = 6;
    const bottom = Math.round(16 * scale);
    const plotW = cssW - left - right;
    const plotH = cssH - top - bottom;
    const gainH = Math.round(plotH * 0.22);
    const gap = 6;
    const lufsH = plotH - gainH - gap;
    const lufsTop = top;
    const gainTop = top + lufsH + gap;

    const history = this.source.history;
    if (history.length === 0) {
      ctx.fillStyle = c.muted;
      ctx.textAlign = 'center';
      ctx.fillText(t('graph.noData'), left + plotW / 2, top + lufsH / 2);
      return;
    }

    // ----- data -----
    const range = visibleRange(history, this.windowSeconds);
    const span = range.endTick - range.startTick;
    const buckets = Math.max(2, Math.floor(plotW));
    const inLine = decimateColumn(history, 'inShortLufs', range, buckets, true);
    const outLine = decimateColumn(history, 'outShortLufs', range, buckets, true);
    const targetLine = decimateColumn(history, 'targetLufs', range, buckets, false);
    const gainLine = decimateColumn(history, 'gainDb', range, buckets, false);

    const targets = Array.from(new Set(Array.from(targetLine).filter((v) => Number.isFinite(v)).map((v) => Math.round(v))));
    const yr = loudnessRange([inLine, outLine], targets);
    const gr = gainRange(gainLine);

    const xOf = (i: number) => left + ((i + 0.5) / buckets) * plotW;
    const yLufs = (v: number) => lufsTop + (1 - (v - yr.min) / (yr.max - yr.min)) * lufsH;
    const yGain = (v: number) => gainTop + (1 - (v - gr.min) / (gr.max - gr.min)) * gainH;
    const xOfTick = (t: number) => left + ((t - range.startTick) / span) * plotW;

    // ----- LUFS grid -----
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const t of niceTicks(yr.min, yr.max, compact ? 4 : 6)) {
      const y = Math.round(yLufs(t)) + 0.5;
      ctx.strokeStyle = c.grid;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(left + plotW, y);
      ctx.stroke();
      // A label at the very bottom would overlap the gain strip: keep the line, drop the text.
      if (y > lufsTop + lufsH - 7) continue;
      ctx.fillStyle = c.muted;
      ctx.fillText(t.toString().replace('-', MINUS), left - 4, y);
    }

    // ----- event markers (below the lines) -----
    for (const e of eventsInRange(this.source.events(), range)) {
      const x = Math.round(xOfTick(e.tick)) + 0.5;
      if (e.kind === 'new-media' || e.kind === 'seek') {
        ctx.strokeStyle = c.fg;
        ctx.globalAlpha = e.kind === 'new-media' ? 0.45 : 0.3;
        ctx.setLineDash(e.kind === 'new-media' ? [] : [2, 3]);
        ctx.beginPath();
        ctx.moveTo(x, lufsTop);
        ctx.lineTo(x, gainTop + gainH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        if (e.kind === 'new-media') {
          ctx.fillStyle = c.fg;
          ctx.globalAlpha = 0.6;
          ctx.beginPath();
          ctx.moveTo(x - 3, lufsTop);
          ctx.lineTo(x + 3.5, lufsTop);
          ctx.lineTo(x, lufsTop + 5);
          ctx.closePath();
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }
    }

    // ----- target (dashed) -----
    ctx.strokeStyle = c.fg;
    ctx.globalAlpha = lw > 1 ? 0.85 : 0.55;
    ctx.lineWidth = lw;
    ctx.setLineDash([4, 3]);
    this.strokeSeries(ctx, targetLine, xOf, yLufs);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // ----- input (grey) and output (coloured) -----
    ctx.lineJoin = 'round';
    ctx.strokeStyle = c.input;
    ctx.lineWidth = 1.25 * lw;
    this.strokeSeries(ctx, inLine, xOf, yLufs);
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 1.75 * lw;
    this.strokeSeries(ctx, outLine, xOf, yLufs);
    ctx.lineWidth = 1;

    // ----- limiter / guard markers on top of the lines -----
    for (const e of eventsInRange(this.source.events(), range)) {
      if (e.kind !== 'limiter' && e.kind !== 'guard') continue;
      const x = Math.round(xOfTick(e.tick)) + 0.5;
      ctx.strokeStyle = e.kind === 'limiter' ? c.error : c.warn;
      ctx.lineWidth = 2 * lw;
      ctx.beginPath();
      ctx.moveTo(x, lufsTop);
      ctx.lineTo(x, lufsTop + 6);
      ctx.stroke();
      ctx.lineWidth = 1;
    }

    // ----- gain strip -----
    ctx.strokeStyle = c.grid;
    ctx.strokeRect(left + 0.5, gainTop + 0.5, plotW - 1, gainH - 1);
    const zeroY = Math.round(yGain(0)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(left, zeroY);
    ctx.lineTo(left + plotW, zeroY);
    ctx.stroke();

    ctx.fillStyle = c.accent;
    ctx.globalAlpha = 0.3;
    ctx.beginPath();
    let open = false;
    let lastX = 0;
    for (let i = 0; i < buckets; i++) {
      const v = gainLine[i]!;
      if (Number.isNaN(v)) {
        if (open) {
          ctx.lineTo(lastX, zeroY);
          ctx.closePath();
          open = false;
        }
        continue;
      }
      const x = xOf(i);
      if (!open) {
        ctx.moveTo(x, zeroY);
        open = true;
      }
      ctx.lineTo(x, yGain(v));
      lastX = x;
    }
    if (open) {
      ctx.lineTo(lastX, zeroY);
      ctx.closePath();
    }
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = c.accent;
    this.strokeSeries(ctx, gainLine, xOf, yGain);

    ctx.fillStyle = c.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    // In the low strip (popup) three labels would collide: keep just one, “0”.
    ctx.fillText('0', left - 4, zeroY);
    if (gainH >= 40) {
      ctx.fillText(`+${gr.max}`, left - 4, gainTop + 5);
      ctx.fillText(`${MINUS}${gr.max}`, left - 4, gainTop + gainH - 5);
    }

    // ----- time labels -----
    ctx.textBaseline = 'alphabetic';
    for (const label of timeLabels(this.windowSeconds, compact ? 3 : 5)) {
      const x = left + label.fraction * plotW;
      ctx.textAlign = label.fraction >= 0.98 ? 'right' : label.fraction <= 0.02 ? 'left' : 'center';
      ctx.fillText(label.text, x, cssH - 3);
    }
  }

  /** Polyline over a series; NaN breaks the line. */
  private strokeSeries(
    ctx: CanvasRenderingContext2D,
    values: Float32Array,
    xOf: (i: number) => number,
    yOf: (v: number) => number,
  ): void {
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i < values.length; i++) {
      const v = values[i]!;
      if (Number.isNaN(v)) {
        pen = false;
        continue;
      }
      if (pen) ctx.lineTo(xOf(i), yOf(v));
      else ctx.moveTo(xOf(i), yOf(v));
      pen = true;
    }
    ctx.stroke();
  }
}
