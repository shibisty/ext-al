/**
 * Низ окна popup и боковой панели: тема и язык + кнопки «Доступность» (страница
 * настроек) и «Тур» (только в popup).
 */
import { t } from '../shared/i18n';
import { el } from './dom';
import { mountPrefsForm } from './prefs-form';
import type { Shell } from './shell';
import { onLocaleChange } from '../shared/i18n';

export interface FooterOptions {
  /** Запуск тура; без него кнопки «Тур» нет. */
  onTour?: () => void;
  /** Открыть настройки доступности (по умолчанию — страница настроек расширения). */
  onA11y?: () => void;
}

export function mountFooter(box: HTMLElement, shell: Shell, { onTour, onA11y }: FooterOptions = {}): void {
  const bar = el('div', 'prefs-bar');
  bar.id = 'prefs-bar';
  const prefs = el('div', 'prefs-fields');
  const links = el('div', 'prefs-links');
  const a11y = el('button', 'link footer-a11y');
  a11y.type = 'button';
  a11y.addEventListener('click', () => (onA11y ? onA11y() : void chrome.runtime.openOptionsPage()));
  links.append(a11y);
  let tour: HTMLButtonElement | null = null;
  if (onTour) {
    tour = el('button', 'link footer-tour');
    tour.type = 'button';
    tour.addEventListener('click', onTour);
    links.append(tour);
  }
  bar.append(prefs, links);
  box.replaceChildren(bar);
  mountPrefsForm(prefs, shell, { variant: 'compact' });

  const label = () => {
    a11y.textContent = t('footer.a11y');
    a11y.title = t('footer.a11yTitle');
    if (tour) {
      tour.textContent = t('footer.tour');
      tour.title = t('footer.tourTitle');
    }
  };
  label();
  onLocaleChange(label);
}
