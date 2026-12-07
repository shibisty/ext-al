/** Сообщение для service worker -> метод CaptureService. */
import type { BackgroundMessage, Result, StateResponse } from '../shared/messages';
import type { CaptureService } from './capture-service';

export function route(
  svc: CaptureService,
  msg: BackgroundMessage,
  sender: { tab?: { id?: number } },
): Promise<Result | StateResponse> {
  switch (msg.type) {
    case 'start':
      return svc.start({ tabId: msg.tabId, streamId: msg.streamId, settings: msg.settings });
    case 'stop':
      return svc.stop();
    case 'get-state':
      return svc.getState();
    case 'media-event':
      return svc.mediaEvent(sender.tab?.id, msg.event);
    case 'capture-ended':
      return svc.captureEnded(msg.tabId);
  }
}
