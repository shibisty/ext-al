/** Реализация зависимостей CaptureService на настоящем chrome.* API. */
import { OFFSCREEN_URL } from '../shared/constants';
import type { OffscreenMessage, Result } from '../shared/messages';
import { activeTabStore } from '../shared/storage';
import type { ActiveTabState, CaptureDeps, OffscreenPort } from './capture-service';

export function chromeOffscreen(): OffscreenPort {
  let creating: Promise<void> | null = null;

  const exists = async (): Promise<boolean> => {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    });
    return contexts.length > 0;
  };

  return {
    exists,
    async ensure() {
      if (await exists()) return;
      // Два вызова подряд не должны создать два документа.
      creating ??= chrome.offscreen
        .createDocument({
          url: OFFSCREEN_URL,
          reasons: [chrome.offscreen.Reason.USER_MEDIA],
          justification: 'Process captured tab audio with the Web Audio API.',
        })
        .finally(() => {
          creating = null;
        });
      await creating;
    },
    close: () => chrome.offscreen.closeDocument(),
    send: async (msg: OffscreenMessage) => (await chrome.runtime.sendMessage(msg)) as Result,
  };
}

export function chromeActiveTab(): ActiveTabState {
  const store = activeTabStore();
  return { get: () => store.load(), set: (tabId) => store.save(tabId) };
}

export function chromeCaptureDeps(): CaptureDeps {
  return { offscreen: chromeOffscreen(), state: chromeActiveTab() };
}
