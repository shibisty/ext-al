/**
 * Чистая логика детектора смены медиа (без DOM): классификация событий
 * и антидребезг. Вынесена отдельно, чтобы тестироваться в Node.
 */
import type { MediaEventKind } from '../shared/types';

/** DOM-событие <video>/<audio> -> событие для выравнивателя (или null). */
export function classifyMediaEvent(type: string): MediaEventKind | null {
  switch (type) {
    case 'loadstart': // загружен новый источник
    case 'emptied': //  источник сброшен (смена видео, реклама)
    case 'yt-navigate-finish': // SPA-навигация YouTube
      return 'new-media';
    case 'seeked':
      return 'seek';
    default:
      return null;
  }
}

/** Отправляет событие не чаще одного раза в `debounceMs` на каждый вид. */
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
