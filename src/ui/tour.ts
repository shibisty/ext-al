/**
 * Step-by-step tour of the window: a dimmed overlay with a “window” around an element and a card with an explanation.
 *
 * Accessibility:
 *  - the card is role="dialog" aria-modal; title and text are linked via aria-labelledby /
 *    aria-describedby, and the step number is announced (“Step 2 of 9”);
 *  - focus moves into the card and stays there (Tab cycles), and after the tour
 *    returns to where it was;
 *  - keys: → / Enter — next, ← — back, Esc — finish;
 *  - with reduced motion — no animations or smooth scrolling;
 *  - steps whose element is missing or hidden are skipped.
 */
import { onLocaleChange, t, type I18nKey } from '../shared/i18n';
import { el } from './dom';
import { prefersReducedMotion } from './theme';

export interface TourStep {
  /** CSS selector of the highlighted element. */
  target: string;
  title: I18nKey;
  body: I18nKey;
}

export interface TourOptions {
  doc?: Document;
  /** The tour has ended: done — reached the end, otherwise skipped. */
  onFinish?(result: { done: boolean; seen: number }): void;
}

export interface Tour {
  readonly index: number;
  readonly visibleSteps: readonly TourStep[];
  next(): void;
  back(): void;
  finish(done?: boolean): void;
}

const PAD = 6;
const GAP = 10;

function isVisible(node: Element | null): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false;
  if (node.closest('[hidden]')) return false;
  const style = node.ownerDocument.defaultView?.getComputedStyle(node);
  return style?.display !== 'none' && style?.visibility !== 'hidden';
}

export function startTour(steps: readonly TourStep[], { doc = document, onFinish }: TourOptions = {}): Tour {
  const visible = steps.filter((s) => isVisible(doc.querySelector(s.target)));
  const returnFocus = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
  const reduced = prefersReducedMotion(doc);
  let index = 0;
  let finished = false;

  const overlay = el('div', 'tour');
  overlay.classList.toggle('tour-static', reduced);
  const spot = el('div', 'tour-spot');
  const card = el('div', 'tour-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.id = 'tour-card';
  const progress = el('p', 'tour-progress');
  const title = el('h2', 'tour-title');
  title.id = 'tour-title';
  const body = el('p', 'tour-body');
  body.id = 'tour-body';
  card.setAttribute('aria-labelledby', 'tour-title');
  card.setAttribute('aria-describedby', 'tour-body');
  const dots = el('div', 'tour-dots');
  dots.setAttribute('aria-hidden', 'true');
  const actions = el('div', 'tour-actions');
  const skip = el('button', 'tour-skip link');
  skip.type = 'button';
  const back = el('button', 'tour-back');
  back.type = 'button';
  const next = el('button', 'tour-next primary-sm');
  next.type = 'button';
  actions.append(skip, back, next);
  card.append(progress, title, body, dots, actions);
  overlay.append(spot, card);
  doc.body.append(overlay);
  doc.body.classList.add('touring');

  function place(): void {
    const step = visible[index];
    const target = step ? doc.querySelector<HTMLElement>(step.target) : null;
    const view = doc.defaultView;
    if (!step || !target || !view) return;
    const r = target.getBoundingClientRect();
    const vw = view.innerWidth;
    const vh = view.innerHeight;
    spot.style.left = `${Math.max(2, r.left - PAD)}px`;
    spot.style.top = `${Math.max(2, r.top - PAD)}px`;
    spot.style.width = `${Math.min(vw - 4, r.width + PAD * 2)}px`;
    spot.style.height = `${r.height + PAD * 2}px`;
    // The card goes below the element if there is room, otherwise above it, otherwise at the bottom of the screen.
    const cardH = card.offsetHeight || 160;
    const below = r.bottom + PAD + GAP;
    const above = r.top - PAD - GAP - cardH;
    let top = below + cardH <= vh ? below : above >= 0 ? above : Math.max(8, vh - cardH - 8);
    top = Math.max(8, Math.min(top, vh - cardH - 8));
    card.style.top = `${top}px`;
    card.dataset.side = top >= r.bottom ? 'below' : 'above';
  }

  function render(focus: boolean): void {
    const step = visible[index];
    if (!step) return;
    const total = visible.length;
    progress.textContent = t('tour.progress', { n: index + 1, total });
    title.textContent = t(step.title);
    body.textContent = t(step.body);
    skip.textContent = t('tour.skip');
    back.textContent = t('tour.back');
    back.disabled = index === 0;
    next.textContent = t(index === total - 1 ? 'tour.done' : 'tour.next');
    dots.replaceChildren(...visible.map((_, i) => el('span', i === index ? 'on' : undefined)));
    const target = doc.querySelector<HTMLElement>(step.target);
    target?.scrollIntoView?.({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
    place();
    // After smooth scrolling the element moves: recompute once more.
    if (!reduced) setTimeout(place, 350);
    if (focus) next.focus();
  }

  function finish(done = false): void {
    if (finished) return;
    finished = true;
    overlay.remove();
    doc.body.classList.remove('touring');
    doc.removeEventListener('keydown', onKey, true);
    doc.defaultView?.removeEventListener('resize', place);
    offLocale();
    returnFocus?.focus?.();
    onFinish?.({ done, seen: index + 1 });
  }

  const goNext = () => (index >= visible.length - 1 ? finish(true) : ((index += 1), render(true)));
  const goBack = () => {
    if (index > 0) {
      index -= 1;
      render(true);
    }
  };

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      goNext();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goBack();
    } else if (e.key === 'Tab') {
      // focus does not leave the card
      const focusable = [skip, back, next].filter((b) => !b.disabled);
      const i = focusable.indexOf(doc.activeElement as HTMLButtonElement);
      e.preventDefault();
      const step = e.shiftKey ? -1 : 1;
      focusable[(i + step + focusable.length) % focusable.length]?.focus();
    }
  }

  skip.addEventListener('click', () => finish(false));
  back.addEventListener('click', goBack);
  next.addEventListener('click', goNext);
  // A click on the dimmed area does not close the tour: it is easy to misclick, and starting over takes longer.
  doc.addEventListener('keydown', onKey, true);
  doc.defaultView?.addEventListener('resize', place);
  const offLocale = onLocaleChange(() => render(false));

  if (visible.length === 0) finish(false);
  else render(true);

  return {
    get index() {
      return index;
    },
    visibleSteps: visible,
    next: goNext,
    back: goBack,
    finish,
  };
}

/** Popup tour. Order: top to bottom, the way the eye reads the window. */
export const POPUP_TOUR: readonly TourStep[] = [
  { target: '#toggle', title: 'tour.toggle.title', body: 'tour.toggle.body' },
  { target: '[data-tour="mode"]', title: 'tour.mode.title', body: 'tour.mode.body' },
  { target: '[data-tour="target"]', title: 'tour.target.title', body: 'tour.target.body' },
  { target: '[data-tour="bypass"]', title: 'tour.bypass.title', body: 'tour.bypass.body' },
  { target: '#readout', title: 'tour.readout.title', body: 'tour.readout.body' },
  { target: '#meter-bars', title: 'tour.meters.title', body: 'tour.meters.body' },
  { target: '#graph-block', title: 'tour.graph.title', body: 'tour.graph.body' },
  { target: '#spread', title: 'tour.spread.title', body: 'tour.spread.body' },
  { target: '#open-panel', title: 'tour.panel.title', body: 'tour.panel.body' },
  { target: '#prefs-bar', title: 'tour.prefs.title', body: 'tour.prefs.body' },
];
