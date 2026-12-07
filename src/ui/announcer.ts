/**
 * Announces leveler state changes to screen readers (aria-live="polite").
 * Enabled by the “Announce…” setting; at most once per COOLDOWN_MS, and the last
 * change during the pause is not lost — it is spoken after the pause.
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
      if (spoken === null && current === null) spoken = state; // the first state is not announced
      current = state;
      if (!timer) speak();
    },
  };
}
