/**
 * Service worker: only chrome.* event subscriptions and message routing.
 * Logic lives in capture-service.ts, audio processing in the offscreen document.
 * One active capture at a time (one tab).
 */
import { isBackgroundMessage, type Result } from '../shared/messages';
import { createCaptureService } from './capture-service';
import { chromeCaptureDeps } from './platform';
import { route } from './router';
import { shouldOpenWelcome } from './onboarding';
import { WELCOME_URL } from '../shared/constants';

const service = createCaptureService(chromeCaptureDeps());

chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
  if (!isBackgroundMessage(msg)) return false;
  route(service, msg, sender)
    .then(sendResponse)
    .catch((e: unknown) => sendResponse({ ok: false, error: String(e) } satisfies Result));
  return true; // asynchronous response
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void service.tabRemoved(tabId);
});

chrome.runtime.onInstalled.addListener((details) => {
  if (shouldOpenWelcome(details)) void chrome.tabs.create({ url: chrome.runtime.getURL(WELCOME_URL) });
});
