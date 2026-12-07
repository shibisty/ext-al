/**
 * Content script (youtube.com): catches video / ad changes and seeks
 * and reports them to the extension. On these events the leveler
 * turns on fast-lock and resets the previous video's measurements.
 *
 * The content script is a classic script: the build (build/extension-plugin.ts) puts it
 * into a single IIFE file without imports; shared modules are inlined.
 */
import type { MediaEventMsg } from '../shared/messages';
import { classifyMediaEvent, createReporter } from './media-events';

const report = createReporter(
  (event) => {
    const msg: MediaEventMsg = { target: 'background', type: 'media-event', event };
    try {
      // The promise rejects if the service worker is unavailable; that is not an error.
      chrome.runtime.sendMessage(msg).catch(() => undefined);
    } catch {
      // “Extension context invalidated” after the extension was reloaded.
    }
  },
  () => performance.now(),
);

// <video> events do not bubble, so listen in the capture phase on document.
for (const type of ['loadstart', 'emptied', 'seeked']) {
  document.addEventListener(
    type,
    (e) => {
      if (!(e.target instanceof HTMLMediaElement)) return;
      const kind = classifyMediaEvent(e.type);
      if (kind) report(kind);
    },
    true,
  );
}

// YouTube is an SPA: the page does not reload when moving to another video.
document.addEventListener('yt-navigate-finish', () => {
  const kind = classifyMediaEvent('yt-navigate-finish');
  if (kind) report(kind);
});
