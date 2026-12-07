/**
 * Popup: ON/OFF for the active tab, settings, level meters and a mini graph.
 *
 * getMediaStreamId() is called right here, in response to the user's click:
 * that is how the activeTab permission granted on opening the popup is used.
 * “What is being processed” comes from the background on open and is then tracked
 * via storage.session (written only by the background). Measurements and history arrive over a
 * long-lived port from the offscreen document (MeterClient), and settings changes
 * go back over the same port.
 *
 * Modes via URL parameters:
 *   ?demo=1      — demo data instead of capture (DemoSimulator), audio settings kept in memory;
 *   ?tour=1      — start the window tour right away;
 *   ?embedded=1  — the popup is embedded in the welcome page: notify it when the tour ends.
 */
import { TOUR_MESSAGE } from '../shared/constants';
import { onLocaleChange, t, type I18nKey } from '../shared/i18n';
import type { BackgroundMessage, MeterFrameMsg, Result, StateResponse } from '../shared/messages';
import {
  activeTabStore,
  MemoryStorageArea,
  onboardingStore,
  settingsStore,
  type StoredValue,
} from '../shared/storage';
import type { Settings } from '../shared/types';
import { createAnnouncer } from '../ui/announcer';
import { createDemoPort } from '../ui/demo/demo-feed';
import { $ } from '../ui/dom';
import { mountFooter } from '../ui/footer';
import { LoudnessGraph } from '../ui/loudness-graph';
import { MeterClient } from '../ui/meter-client';
import { bindMeter, renderMeter, renderSpread, renderStatusLines } from '../ui/readouts';
import { bindSettings } from '../ui/settings-binding';
import { startShell } from '../ui/shell';
import { POPUP_TOUR, startTour, type Tour } from '../ui/tour';

type Status = { key: I18nKey } | { error: string } | null;

/** Wait for the first demo frames so the tour highlights meters that are already filled. */
export const TOUR_START_DELAY_MS = 400;

export interface PopupMode {
  demo: boolean;
  tour: boolean;
  embedded: boolean;
}

export function popupModeFrom(search: string): PopupMode {
  const p = new URLSearchParams(search);
  return { demo: p.has('demo'), tour: p.has('tour'), embedded: p.has('embedded') };
}

export interface PopupApp {
  readonly running: boolean;
  readonly tabId: number | null;
  readonly client: MeterClient;
  readonly mode: PopupMode;
  readonly tour: Tour | null;
}

function send<T>(msg: BackgroundMessage): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}

/** @types/chrome only has the callback variant, so we wrap it ourselves. */
function getStreamId(targetTabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId }, (streamId) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(streamId);
    });
  });
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface PopupDeps {
  doc?: Document;
  /** Navigate to another popup URL (location.replace by default). */
  navigate?(search: string): void;
}

export async function startPopup({ doc = document, navigate }: PopupDeps = {}): Promise<PopupApp> {
  const view = doc.defaultView ?? window;
  const mode = popupModeFrom(view.location.search);
  const go = navigate ?? ((search: string) => view.location.replace(`${view.location.pathname}${search}`));

  const toggle = $<HTMLButtonElement>('#toggle', doc);
  const statusEl = $('#status', doc);
  const metersSection = $('#meters', doc);
  const levelerLine = $('#leveler', doc);
  const dynamicsLine = $('#dynamics', doc);
  const spreadLine = $('#spread', doc);
  const openPanel = $<HTMLButtonElement>('#open-panel', doc);
  const canvas = $<HTMLCanvasElement>('#graph', doc);
  const banner = $('#tour-banner', doc);
  const views = {
    input: bindMeter($('[data-meter="input"]', doc)),
    output: bindMeter($('[data-meter="output"]', doc)),
  };

  const shell = await startShell({ doc });
  const onboarding = onboardingStore();
  const startTourPage = () => go('?demo=1&tour=1');

  mountFooter($('#prefs', doc), shell, { onTour: () => (mode.demo ? runTour() : startTourPage()) });
  $('#demo-badge', doc).hidden = !mode.demo;
  doc.body.classList.toggle('demo', mode.demo);
  const announcer = createAnnouncer($('#announcer', doc), () => shell.prefs);

  let tabId: number | null = null;
  let activeTabId: number | null = null;
  let busy = false;
  let status: Status = null;
  let lastFrame: MeterFrameMsg | null = null;
  let tour: Tour | null = null;

  // In demo mode audio settings live in memory (starting from the real ones): the tour does not spoil them.
  let store: StoredValue<Settings> = settingsStore();
  if (mode.demo) {
    const memory = settingsStore(new MemoryStorageArea());
    await memory.save(await store.load().catch(() => memory.load()));
    store = memory;
  }

  let settings: { get(): Settings } = { get: () => ({ mode: 'normal', targetLufs: -20, bypass: false, bypassMatch: true }) };
  const client: MeterClient = new MeterClient(
    {
      onFrame: (frame) => {
        lastFrame = frame;
        renderFrame(frame);
        announcer.update(frame.leveler.state);
        graph.requestRender();
      },
      onHistory: () => graph.requestRender(),
      onStats: (stats) => renderSpread(spreadLine, stats),
    },
    mode.demo ? () => createDemoPort(settings.get()) : undefined,
  );
  const graph = new LoudnessGraph(canvas, { history: client.history, events: () => client.events }, { compact: true });
  graph.setWindow(60);

  const isRunning = () => tabId !== null && activeTabId === tabId;

  function renderFrame(frame: MeterFrameMsg): void {
    renderStatusLines(frame, levelerLine, dynamicsLine);
    renderMeter(views.input, frame.input);
    renderMeter(views.output, frame.output);
  }

  function renderStatus(): void {
    const auto: Status =
      activeTabId === null ? null : isRunning() ? { key: 'popup.status.processing' } : { key: 'popup.status.otherTab' };
    const shown = status ?? auto;
    statusEl.textContent = shown === null ? '' : 'key' in shown ? t(shown.key) : shown.error;
    statusEl.classList.toggle('error', shown !== null && 'error' in shown);
  }

  function render(): void {
    const running = isRunning();
    toggle.disabled = tabId === null || busy;
    toggle.setAttribute('aria-pressed', String(running));
    toggle.textContent = t(running ? 'popup.disable' : 'popup.enable');
    metersSection.hidden = !running;
    renderStatus();
    if (running) graph.requestRender();
  }

  /** Connection to the measurement stream follows the state, not the clicks. */
  function setActiveTab(next: number | null): void {
    activeTabId = next;
    if (isRunning()) {
      if (!client.connected) client.connect();
    } else if (client.connected) {
      client.disconnect();
    }
    render();
  }

  settings = await bindSettings({
    box: $('#controls', doc),
    store,
    onLocalChange: (next) => client.postSettings(next), // applied on the fly if processing is on
  });

  onLocaleChange(() => {
    render();
    if (lastFrame) renderFrame(lastFrame);
    renderSpread(spreadLine, client.stats);
  });

  function runTour(): void {
    banner.hidden = true;
    tour?.finish(false);
    tour = startTour(POPUP_TOUR, {
      doc,
      onFinish: ({ done }) => {
        tour = null;
        void onboarding
          .load()
          .then((s) => onboarding.save({ ...s, tourDone: true }))
          .catch(() => undefined);
        if (mode.embedded) view.parent.postMessage({ type: TOUR_MESSAGE, done }, view.location.origin);
        else if (mode.tour) go(''); // tour from the regular popup: go back to the real window
      },
    });
  }

  // ----- initial state -----
  if (mode.demo) {
    tabId = 1;
    setActiveTab(1);
    if (mode.tour) setTimeout(runTour, TOUR_START_DELAY_MS);
  } else {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id ?? null;
    try {
      const state = await send<StateResponse>({ target: 'background', type: 'get-state' });
      activeTabId = state.activeTabId;
    } catch (e) {
      status = { error: errorText(e) };
    }
    setActiveTab(activeTabId);
    activeTabStore().watch((next) => {
      if (next === activeTabId) return; // our own action, already handled in the click handler
      status = null;
      setActiveTab(next);
    });
    // Offer the tour to newcomers (unless it was taken or declined).
    const seen = await onboarding.load().catch(() => ({ welcomeDone: true, tourDone: true }));
    banner.hidden = seen.tourDone;
    $('#tour-start', doc).addEventListener('click', startTourPage);
    $('#tour-dismiss', doc).addEventListener('click', () => {
      banner.hidden = true;
      void onboarding.save({ ...seen, tourDone: true });
    });
  }

  // ----- handlers -----
  toggle.addEventListener('click', async () => {
    if (tabId === null || busy) return;
    if (mode.demo) {
      setActiveTab(isRunning() ? null : tabId);
      return;
    }
    busy = true;
    render();
    try {
      if (isRunning()) {
        await send<Result>({ target: 'background', type: 'stop' });
        status = { key: 'popup.status.off' };
        setActiveTab(null);
      } else {
        const streamId = await getStreamId(tabId);
        const result = await send<Result>({
          target: 'background',
          type: 'start',
          tabId,
          streamId,
          settings: settings.get(),
        });
        if (!result.ok) throw new Error(result.error);
        status = null;
        setActiveTab(tabId);
      }
    } catch (e) {
      status = { error: errorText(e) };
    } finally {
      busy = false;
      render();
    }
  });

  openPanel.addEventListener('click', () => {
    if (tabId === null || mode.demo) return;
    // sidePanel.open() must be called directly from the click handler (user gesture).
    chrome.sidePanel
      .open({ tabId })
      .then(() => view.close())
      .catch((e: unknown) => {
        status = { error: errorText(e) };
        render();
      });
  });

  return {
    get running() {
      return isRunning();
    },
    get tabId() {
      return tabId;
    },
    client,
    mode,
    get tour() {
      return tour;
    },
  };
}
