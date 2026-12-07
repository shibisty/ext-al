/**
 * Pure media-change detector logic (no DOM): event classification
 * and debouncing. Kept separate so it can be tested in Node.
 */
import type { MediaEventKind } from '../shared/types';

/** <video>/<audio> DOM event -> leveler event (or null). */
export function classifyMediaEvent(type: string): MediaEventKind | null {
  switch (type) {
    case 'loadstart': // a new source is loading
    case 'emptied': //  source reset (video change, ad)
    case 'yt-navigate-finish': // YouTube SPA navigation
      return 'new-media';
    case 'seeked':
      return 'seek';
    default:
      return null;
  }
}

/** Emits an event at most once per `debounceMs` for each kind. */
export function createReporter(
  send: (event: MediaEventKind) => void,
  now: () => number,
  debounceMs = 300,
): (event: MediaEventKind) => void {
  const last = new Map<MediaEventKind, number>();
  return (event) => {
    const t = now();
    const prev = last.get(event);
    if (prev !== undefined && t - prev < debounceMs) return;
    last.set(event, t);
    send(event);
  };
}
