/**
 * Content script (youtube.com): ловит смену видео / рекламы и перемотку
 * и сообщает об этом в расширение. Выравниватель по этим событиям
 * включает fast-lock и сбрасывает измерения предыдущего видео.
 *
 * Content script — классический скрипт: сборка (build/extension-plugin.ts) кладёт его
 * в один IIFE-файл без import, общие модули встраиваются.
 */
import type { MediaEventMsg } from '../shared/messages';
import { classifyMediaEvent, createReporter } from './media-events';

const report = createReporter(
  (event) => {
    const msg: MediaEventMsg = { target: 'background', type: 'media-event', event };
    try {
      // Промис отклоняется, если service worker недоступен; это не ошибка.
      chrome.runtime.sendMessage(msg).catch(() => undefined);
    } catch {
      // «Extension context invalidated» после перезагрузки расширения.
    }
  },
  () => performance.now(),
);

// События <video> не всплывают, поэтому слушаем в фазе перехвата на document.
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

// YouTube — SPA: страница не перезагружается при переходе к другому видео.
document.addEventListener('yt-navigate-finish', () => {
  const kind = classifyMediaEvent('yt-navigate-finish');
  if (kind) report(kind);
});
