/**
 * Бегущий график громкости на Canvas 2D.
 *
 *   сверху — громкость в LUFS: серая линия «вход» (без выравнивателя), цветная
 *            «выход» (с выравнивателем), пунктир — целевая громкость;
 *   снизу  — полоса применённого усиления в дБ;
 *   маркеры — смена видео, перемотка, срабатывание лимитера и guard.
 *
 * Все расчёты (окно, децимация, масштабы) — в chart-model.ts; здесь только рисование.
 * Рисует по requestAnimationFrame, объединяя частые запросы; пока вкладка скрыта,
 * браузер сам не вызывает rAF. Цвета берутся из темы (CSS-переменные) и кэшируются
 * до смены темы; при смене темы или языка график перерисовывается сам.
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
  /** Компактный вид для popup: меньше подписей. */
  compact: boolean;
}

interface Colors {
  /** Маркеры событий и линия цели. */
  fg: string;
  /** Подписи осей. */
  muted: string;
  /** Линия входа. */
  input: string;
  /** Линия выхода и полоса усиления. */
  accent: string;
  grid: string;
  error: string;
  warn: string;
}

/** При «уменьшить движение» график обновляется не чаще раза в секунду, а не плавно. */
export const REDUCED_MOTION_INTERVAL_MS = 1000;

const MINUS = '−';

/** Цвета графика — отдельные переменные: их меняют палитра и контраст (styles.css). */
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

  /** Перерисовать на ближайшем кадре (повторные вызовы объединяются). */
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
    /** Толщина линий: при высоком контрасте заметно толще. */
    const lw = isHighContrast(doc) ? 1.7 : 1;
    const font = Math.round((compact ? 9 : 10) * scale * 10) / 10;
    ctx.font = `${isHighContrast(doc) ? '600 ' : ''}${font}px system-ui, sans-serif`;

    // ----- раскладка -----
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

    // ----- данные -----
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

    // ----- сетка LUFS -----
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
      // Подпись у самого нижнего края налезала бы на полосу усиления: линию оставляем, текст нет.
      if (y > lufsTop + lufsH - 7) continue;
      ctx.fillStyle = c.muted;
      ctx.fillText(t.toString().replace('-', MINUS), left - 4, y);
    }

    // ----- маркеры событий (под линиями) -----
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

    // ----- цель (пунктир) -----
    ctx.strokeStyle = c.fg;
    ctx.globalAlpha = lw > 1 ? 0.85 : 0.55;
    ctx.lineWidth = lw;
    ctx.setLineDash([4, 3]);
    this.strokeSeries(ctx, targetLine, xOf, yLufs);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // ----- вход (серый) и выход (цветной) -----
    ctx.lineJoin = 'round';
    ctx.strokeStyle = c.input;
    ctx.lineWidth = 1.25 * lw;
    this.strokeSeries(ctx, inLine, xOf, yLufs);
    ctx.strokeStyle = c.accent;
    ctx.lineWidth = 1.75 * lw;
    this.strokeSeries(ctx, outLine, xOf, yLufs);
    ctx.lineWidth = 1;

    // ----- маркеры лимитера / guard поверх линий -----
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

    // ----- полоса усиления -----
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
    // В низкой полосе (popup) три подписи слипаются: оставляем одну, «0».
    ctx.fillText('0', left - 4, zeroY);
    if (gainH >= 40) {
      ctx.fillText(`+${gr.max}`, left - 4, gainTop + 5);
      ctx.fillText(`${MINUS}${gr.max}`, left - 4, gainTop + gainH - 5);
    }

    // ----- подписи времени -----
    ctx.textBaseline = 'alphabetic';
    for (const label of timeLabels(this.windowSeconds, compact ? 3 : 5)) {
      const x = left + label.fraction * plotW;
      ctx.textAlign = label.fraction >= 0.98 ? 'right' : label.fraction <= 0.02 ? 'left' : 'center';
      ctx.fillText(label.text, x, cssH - 3);
    }
  }

  /** Ломаная по серии; NaN разрывает линию. */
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
