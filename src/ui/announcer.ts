/**
 * Озвучивание смены состояния выравнивателя экранному диктору (aria-live="polite").
 * Включается настройкой «Озвучивать…»; не чаще раза в COOLDOWN_MS, последнее
 * изменение за время паузы не теряется — оно прозвучит после неё.
 */
import { t } from '../shared/i18n';
import type { UiPrefs } from '../shared/prefs';
import type { LevelerState } from '../shared/types';
import { STATE_KEYS } from './format';

export const ANNOUNCE_COOLDOWN_MS = 4000;

export interface Announcer {
  update(state: LevelerState): void;
}

export function createAnnouncer(region: HTMLElement, prefs: () => UiPrefs, now: () => number = () => Date.now()): Announcer {
  let spoken: LevelerState | null = null;
  let current: LevelerState | null = null;
  let lastAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function speak(): void {
    timer = undefined;
    if (!prefs().announce || current === null || current === spoken) return;
    const wait = lastAt + ANNOUNCE_COOLDOWN_MS - now();
    if (wait > 0) {
      timer = setTimeout(speak, wait);
      return;
    }
    spoken = current;
    lastAt = now();
    region.textContent = t('a11y.announce', { state: t(STATE_KEYS[current]) });
  }

  return {
    update(state) {
      if (spoken === null && current === null) spoken = state; // первое состояние не объявляем
      current = state;
      if (!timer) speak();
    },
  };
}
