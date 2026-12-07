// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../src/shared/i18n';
import { POPUP_TOUR, startTour, type TourStep } from '../../src/ui/tour';
import fs from 'node:fs';
import path from 'node:path';

const steps: TourStep[] = [
  { target: '#a', title: 'tour.toggle.title', body: 'tour.toggle.body' },
  { target: '#hidden', title: 'tour.mode.title', body: 'tour.mode.body' },
  { target: '#missing', title: 'tour.target.title', body: 'tour.target.body' },
  { target: '#b', title: 'tour.graph.title', body: 'tour.graph.body' },
];

const key = (k: string, shiftKey = false) =>
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true }));
const card = () => document.querySelector<HTMLElement>('.tour-card');

beforeEach(() => {
  setLocale('en');
  document.documentElement.removeAttribute('data-motion');
  document.body.innerHTML = '<button id="start">x</button><div id="a">A</div><div hidden><p id="hidden">H</p></div><div id="b">B</div>';
  document.getElementById('start')!.focus();
});

describe('tour', () => {
  it('shows only steps whose target is visible, as an accessible dialog', () => {
    const tour = startTour(steps);
    expect(tour.visibleSteps.map((s) => s.target)).toEqual(['#a', '#b']);
    const c = card()!;
    expect(c.getAttribute('role')).toBe('dialog');
    expect(c.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(c.getAttribute('aria-labelledby')!)!.textContent).toBe('Turn leveling on');
    expect(document.getElementById(c.getAttribute('aria-describedby')!)!.textContent).toContain('press this button');
    expect(c.querySelector('.tour-progress')!.textContent).toBe('Step 1 of 2');
    expect(document.activeElement).toBe(c.querySelector('.tour-next'));
    expect(c.querySelector<HTMLButtonElement>('.tour-back')!.disabled).toBe(true);
  });

  it('keyboard: arrows move, Tab stays inside the card, Esc ends and returns focus', () => {
    const onFinish = vi.fn();
    const tour = startTour(steps, { onFinish });
    key('ArrowRight');
    expect(tour.index).toBe(1);
    expect(card()!.querySelector('.tour-next')!.textContent).toBe('Finish');
    key('ArrowLeft');
    expect(tour.index).toBe(0);
    // Tab по кругу: next -> skip (back выключена) -> next
    key('Tab');
    expect(document.activeElement).toBe(card()!.querySelector('.tour-skip'));
    key('Tab');
    expect(document.activeElement).toBe(card()!.querySelector('.tour-next'));
    key('Tab', true);
    expect(document.activeElement).toBe(card()!.querySelector('.tour-skip'));
    key('Escape');
    expect(card()).toBeNull();
    expect(onFinish).toHaveBeenCalledWith({ done: false, seen: 1 });
    expect(document.activeElement?.id).toBe('start');
    expect(document.body.classList.contains('touring')).toBe(false);
  });

  it('Finish on the last step reports done', () => {
    const onFinish = vi.fn();
    startTour(steps, { onFinish });
    card()!.querySelector<HTMLButtonElement>('.tour-next')!.click();
    card()!.querySelector<HTMLButtonElement>('.tour-next')!.click();
    expect(onFinish).toHaveBeenCalledWith({ done: true, seen: 2 });
  });

  it('re-renders text when the language changes', () => {
    startTour(steps);
    setLocale('ru');
    expect(card()!.querySelector('.tour-title')!.textContent).toBe('Включите выравнивание');
    expect(card()!.querySelector('.tour-progress')!.textContent).toBe('Шаг 1 из 2');
    setLocale('en');
  });

  it('reduced motion: no animated overlay', () => {
    document.documentElement.dataset.motion = 'reduce';
    startTour(steps);
    expect(document.querySelector('.tour')!.classList.contains('tour-static')).toBe(true);
  });

  it('with no visible targets finishes immediately', () => {
    const onFinish = vi.fn();
    startTour([steps[1]!, steps[2]!], { onFinish });
    expect(onFinish).toHaveBeenCalledWith({ done: false, seen: 1 });
    expect(card()).toBeNull();
  });

  it('every popup tour target exists in the popup markup or is created by the app', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../../src/popup/index.html'), 'utf8');
    const created = ['[data-tour="mode"]', '[data-tour="target"]', '[data-tour="bypass"]', '#prefs-bar'];
    for (const s of POPUP_TOUR) {
      const id = /^#([\w-]+)$/.exec(s.target)?.[1];
      if (id) {
        if (!created.includes(s.target)) expect(html, s.target).toContain(`id="${id}"`);
      } else expect(created, s.target).toContain(s.target);
    }
  });
});
