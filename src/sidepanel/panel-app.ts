/**
 * Side panel: a large scrolling graph (1 / 5 / 30 minutes), current values,
 * per-video statistics and the same settings as in the popup.
 *
 * Connects to the offscreen document while processing is on: the state is tracked via
 * storage.session (instead of polling the background every 1.5 s as before). If the port drops
 * while processing continues, the panel reconnects after a pause.
 */
import { onLocaleChange, t } from '../shared/i18n';
import type { BackgroundMessage, MeterFrameMsg, StateResponse } from '../shared/messages';
import { activeTabStore } from '../shared/storage';
import { $ } from '../ui/dom';
import { formatDb, formatLoudness } from '../ui/format';
import { LoudnessGraph } from '../ui/loudness-graph';
import { MeterClient } from '../ui/meter-client';
import { renderSpread, renderStatusLines, renderVideos } from '../ui/readouts';
import { bindSettings } from '../ui/settings-binding';
import { startShell } from '../ui/shell';
import { mountFooter } from '../ui/footer';
import { createAnnouncer } from '../ui/announcer';

export const RECONNECT_MS = 1500;

export interface PanelApp {
  readonly client: MeterClient;
  readonly graph: LoudnessGraph;
  readonly active: boolean;
}

export async function startPanel(doc: Document = document): Promise<PanelApp> {
  const conn = $('#conn', doc);
  const canvas = $<HTMLCanvasElement>('#graph', doc);
  const windows = $('.windows', doc);
  const levelerLine = $('#leveler', doc);
  const dynamicsLine = $('#dynamics', doc);
  const inLine = $('#in-line', doc);
  const outLine = $('#out-line', doc);
  const spreadLine = $('#spread', doc);
  const videosBox = $('#videos', doc);

  const shell = await startShell({ doc });
  mountFooter($('#prefs', doc), shell);
  const announcer = createAnnouncer($('#announcer', doc), () => shell.prefs);

  let active = false;
  let lastFrame: MeterFrameMsg | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const client: MeterClient = new MeterClient({
    onFrame: (frame) => {
      lastFrame = frame;
      renderFrame(frame);
      announcer.update(frame.leveler.state);
      graph.requestRender();
    },
    onHistory: () => graph.requestRender(),
    onStats: renderStats,
    onConnection: (connected) => {
      renderConn();
      graph.requestRender();
      if (!connected && active) scheduleReconnect();
    },
  });
  const graph = new LoudnessGraph(canvas, { history: client.history, events: () => client.events }, { compact: false });
  graph.setWindow(60);

  function renderFrame(f: MeterFrameMsg): void {
    renderStatusLines(f, levelerLine, dynamicsLine);
    inLine.textContent = t('panel.inLine', { loudness: formatLoudness(f.input.loudness), tp: formatDb(f.input.truePeakDb) });
    outLine.textContent = t('panel.outLine', { loudness: formatLoudness(f.output.loudness), tp: formatDb(f.output.truePeakDb) });
  }

  function renderStats(): void {
    renderSpread(spreadLine, client.stats);
    renderVideos(videosBox, client.stats);
  }

  function renderConn(): void {
    const on = active && client.connected;
    conn.textContent = t(on ? 'panel.connected' : 'panel.off');
    conn.classList.toggle('on', on);
  }

  function scheduleReconnect(): void {
    clearTimeout(retry);
    retry = setTimeout(() => {
      if (active && !client.connected) client.connect();
    }, RECONNECT_MS);
  }

  function setActive(tabId: number | null): void {
    active = tabId !== null;
    clearTimeout(retry);
    if (active && !client.connected) client.connect();
    else if (!active && client.connected) client.disconnect();
    renderConn();
  }

  // ----- graph window -----
  windows.addEventListener('click', (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-s]');
    if (!button) return;
    for (const b of windows.querySelectorAll<HTMLButtonElement>('button')) {
      b.setAttribute('aria-pressed', String(b === button));
    }
    graph.setWindow(Number(button.dataset.s));
  });

  await bindSettings({ box: $('#controls', doc), onLocalChange: (next) => client.postSettings(next) });

  onLocaleChange(() => {
    renderConn();
    renderStats();
    if (lastFrame) renderFrame(lastFrame);
  });

  renderStats();
  // The background checks that the offscreen document is really alive (and clears stale state).
  let initial: number | null = null;
  try {
    const state = (await chrome.runtime.sendMessage({
      target: 'background',
      type: 'get-state',
    } satisfies BackgroundMessage)) as StateResponse;
    initial = state.activeTabId;
  } catch {
    initial = await activeTabStore().load().catch(() => null);
  }
  setActive(initial);
  activeTabStore().watch(setActive);

  return {
    client,
    graph,
    get active() {
      return active;
    },
  };
}
