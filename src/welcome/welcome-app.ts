/**
 * Страница приветствия и настроек (options page). Открывается сама после установки.
 *
 *   1. «Удобство» — язык, тема и доступность; всё применяется сразу ко всем страницам,
 *      справа живой пример (настоящий график на демо-данных).
 *   2. «Тур» — настоящий popup во встроенном фрейме в демо-режиме с туром по окну.
 *   3. «Готово» — как начать пользоваться.
 *
 * Шаги можно пройти, пропустить (сразу к «Готово») или выбрать в навигации.
 * На шаге «Готово» отмечается welcomeDone; тур отмечает tourDone сам (во фрейме).
 */
import { TOUR_MESSAGE } from '../shared/constants';
import { onLocaleChange, t } from '../shared/i18n';
import { DEFAULT_SETTINGS } from '../shared/settings';
import { onboardingStore } from '../shared/storage';
import { createDemoPort } from '../ui/demo/demo-feed';
import { $ } from '../ui/dom';
import { LoudnessGraph } from '../ui/loudness-graph';
import { MeterClient } from '../ui/meter-client';
import { mountPrefsForm } from '../ui/prefs-form';
import { startShell } from '../ui/shell';

export const STEP_IDS = ['step-a11y', 'step-tour', 'step-done'] as const;
export const TOUR_FRAME_SRC = '../popup/index.html?demo=1&tour=1&embedded=1';

export interface WelcomeApp {
  readonly step: number;
  go(step: number): void;
}

export interface WelcomeDeps {
  doc?: Document;
  /** Закрыть вкладку (по умолчанию — chrome.tabs.remove / window.close). */
  close?(): void;
}

async function closeTab(): Promise<void> {
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id !== undefined) {
      await chrome.tabs.remove(tab.id);
      return;
    }
  } catch {
    // не вкладка (например, встроенная страница настроек) — пробуем window.close
  }
  window.close();
}

export async function startWelcome({ doc = document, close = () => void closeTab() }: WelcomeDeps = {}): Promise<WelcomeApp> {
  const shell = await startShell({ doc });
  const onboarding = onboardingStore();
  const state = await onboarding.load().catch(() => ({ welcomeDone: false, tourDone: false }));
  /** Повторный визит (страница настроек): другой заголовок, без «Пропустить». */
  const returning = state.welcomeDone;

  mountPrefsForm($('#a11y-form', doc), shell, { variant: 'full' });

  // Живой пример: настоящий график на демо-данных, реагирует на тему, контраст,
  // палитру, размер текста и уменьшение движения.
  const preview = new MeterClient({ onFrame: () => graph.requestRender(), onHistory: () => graph.requestRender() }, () =>
    createDemoPort(DEFAULT_SETTINGS),
  );
  const graph = new LoudnessGraph(
    $<HTMLCanvasElement>('#preview-graph', doc),
    { history: preview.history, events: () => preview.events },
    { compact: true },
  );
  graph.setWindow(60);
  preview.connect();

  const sections = STEP_IDS.map((id) => $(`#${id}`, doc));
  const navButtons = [...doc.querySelectorAll<HTMLButtonElement>('.steps button')];
  const back = $<HTMLButtonElement>('#back', doc);
  const next = $<HTMLButtonElement>('#next', doc);
  const skip = $<HTMLButtonElement>('#skip', doc);
  const frame = $<HTMLIFrameElement>('#tour-frame', doc);
  const tourStatus = $('#tour-status', doc);
  let step = -1;
  let tourFinished = false;

  function labels(): void {
    const title = t(returning ? 'welcome.settingsTitle' : 'welcome.title');
    $('#welcome-title', doc).textContent = title;
    doc.title = title;
    next.textContent = t(step === STEP_IDS.length - 1 ? (returning ? 'welcome.close' : 'welcome.finish') : 'welcome.next');
    tourStatus.textContent = tourFinished ? t('welcome.tour.finished') : '';
  }

  function loadTour(): void {
    tourFinished = false;
    frame.src = TOUR_FRAME_SRC;
    labels();
  }

  function go(target: number, focus = true): void {
    const to = Math.max(0, Math.min(STEP_IDS.length - 1, target));
    if (to === step) return;
    step = to;
    sections.forEach((s, i) => (s.hidden = i !== to));
    navButtons.forEach((b, i) => {
      if (i === to) b.setAttribute('aria-current', 'step');
      else b.removeAttribute('aria-current');
    });
    back.hidden = to === 0;
    skip.hidden = returning || to === STEP_IDS.length - 1;
    // Фрейм с туром живёт только на своём шаге: тур стартует, когда его видно.
    if (to === 1) loadTour();
    else frame.removeAttribute('src');
    if (to === STEP_IDS.length - 1 && !returning) {
      void onboarding.save({ ...state, welcomeDone: true, tourDone: state.tourDone || tourFinished });
    }
    labels();
    if (focus) sections[to]?.querySelector<HTMLElement>('h2')?.focus();
  }

  doc.defaultView?.addEventListener('message', (e: MessageEvent) => {
    const data = e.data as { type?: string; done?: boolean } | null;
    if (e.source !== frame.contentWindow || data?.type !== TOUR_MESSAGE) return;
    tourFinished = true;
    state.tourDone = true;
    labels();
    next.focus();
  });

  navButtons.forEach((b, i) => b.addEventListener('click', () => go(i)));
  back.addEventListener('click', () => go(step - 1));
  next.addEventListener('click', () => (step === STEP_IDS.length - 1 ? close() : go(step + 1)));
  skip.addEventListener('click', () => go(STEP_IDS.length - 1));
  $('#tour-restart', doc).addEventListener('click', loadTour);
  onLocaleChange(labels);

  go(0, false);

  return {
    get step() {
      return step;
    },
    go,
  };
}
