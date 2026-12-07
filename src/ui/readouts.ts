/**
 * Текстовые и полосовые индикаторы: строки состояния выравнивателя, полосы
 * «Вход / Выход» popup, таблица по видео side panel. Только отрисовка: данные
 * приходят из MeterClient, тексты — из i18n.
 */
import { t } from '../shared/i18n';
import type { MeterFrameMsg } from '../shared/messages';
import type { MeterReading, SessionStatsSnapshot, VideoStats } from '../shared/types';
import { el } from './dom';
import {
  formatDb,
  formatDuration,
  formatDynamics,
  formatLeveler,
  formatLoudness,
  formatLu,
  formatLufs,
  formatSigned,
  formatSpread,
} from './format';

const MIN_DB = -60;

/** Положение уровня на шкале −60…0 dBFS, %. */
export function meterPercent(db: number): number {
  return Math.max(0, Math.min(100, ((db - MIN_DB) / -MIN_DB) * 100));
}

export interface MeterView {
  rms: HTMLElement;
  peak: HTMLElement;
  value: HTMLElement;
  loud: HTMLElement;
}

export function bindMeter(row: HTMLElement): MeterView {
  const q = (sel: string) => {
    const node = row.querySelector<HTMLElement>(sel);
    if (!node) throw new Error(`meter part not found: ${sel}`);
    return node;
  };
  return { rms: q('.rms'), peak: q('.peak'), value: q('.value'), loud: q('.loud') };
}

export function renderMeter(view: MeterView, reading: MeterReading): void {
  view.rms.style.width = `${meterPercent(reading.rmsDb)}%`;
  view.peak.style.left = `calc(${meterPercent(reading.peakDb)}% - 2px)`;
  view.value.textContent = t('popup.meterValue', {
    rms: formatDb(reading.rmsDb),
    peak: formatDb(reading.peakDb),
    tp: formatDb(reading.truePeakDb),
  });
  view.loud.textContent = formatLoudness(reading.loudness);
}

export function renderStatusLines(frame: MeterFrameMsg, leveler: HTMLElement, dynamics: HTMLElement): void {
  leveler.textContent = formatLeveler(frame.leveler);
  dynamics.textContent = formatDynamics(frame.dynamics);
}

export function renderSpread(line: HTMLElement, stats: SessionStatsSnapshot | null): void {
  line.textContent = stats ? formatSpread(stats) : '—';
}

function cell(text: string, tag: 'td' | 'th' = 'td'): HTMLTableCellElement {
  return el(tag, undefined, text);
}

function videoRow(v: VideoStats): HTMLTableRowElement {
  const tr = el('tr', v.live ? 'live' : undefined);
  tr.append(
    cell(`${v.live ? '▶ ' : ''}${v.index}`),
    cell(formatDuration(v.durationS)),
    cell(v.inputLufs === null ? '—' : formatLufs(v.inputLufs)),
    cell(v.outputLufs === null ? '—' : formatLufs(v.outputLufs)),
    cell(v.meanGainDb === null ? '—' : formatSigned(v.meanGainDb)),
    cell(`${formatLu(v.inputLra)} → ${formatLu(v.outputLra)}`),
  );
  return tr;
}

/** Таблица по видео, новые сверху. */
export function renderVideos(box: HTMLElement, stats: SessionStatsSnapshot | null): void {
  if (!stats || stats.videos.length === 0) {
    box.replaceChildren(el('p', 'empty', t('panel.noData')));
    return;
  }
  const table = el('table');
  const head = el('tr');
  head.append(
    cell(t('panel.col.index'), 'th'),
    cell(t('panel.col.duration'), 'th'),
    cell(t('panel.col.input'), 'th'),
    cell(t('panel.col.output'), 'th'),
    cell(t('panel.col.gain'), 'th'),
    cell(t('panel.col.lra'), 'th'),
  );
  table.append(head);
  for (const v of [...stats.videos].reverse()) table.append(videoRow(v));
  box.replaceChildren(table);
}
