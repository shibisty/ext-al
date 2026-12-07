/** Offscreen document: chrome.* subscriptions on top of OffscreenHost. */
import { AudioEngine } from '../engine/audio-engine';
import { captureTabStream } from '../engine/capture';
import { METER_PORT_NAME } from '../shared/constants';
import { isOffscreenMessage, type CaptureEndedMsg, type Result } from '../shared/messages';
import { createOffscreenHost } from './offscreen-host';

const host = createOffscreenHost({
  engine: new AudioEngine(),
  capture: captureTabStream,
  onCaptureEnded(tabId) {
    const msg: CaptureEndedMsg = { target: 'background', type: 'capture-ended', tabId };
    chrome.runtime.sendMessage(msg).catch(() => undefined);
  },
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== METER_PORT_NAME) return;
  port.onDisconnect.addListener(() => void chrome.runtime.lastError); // suppress the warning
  host.attachPort(port);
});

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  if (!isOffscreenMessage(msg)) return false;
  host
    .handle(msg)
    .then(sendResponse)
    .catch((e: unknown) =>
      sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) } satisfies Result),
    );
  return true;
});
