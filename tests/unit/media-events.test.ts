import { describe, expect, it } from 'vitest';
import { classifyMediaEvent, createReporter } from '../../src/content/media-events';
import type { MediaEventKind } from '../../src/shared/types';

describe('classifyMediaEvent', () => {
  it('maps source changes to new-media and seeked to seek', () => {
    expect(classifyMediaEvent('loadstart')).toBe('new-media');
    expect(classifyMediaEvent('emptied')).toBe('new-media');
    expect(classifyMediaEvent('yt-navigate-finish')).toBe('new-media');
    expect(classifyMediaEvent('seeked')).toBe('seek');
  });
  it('ignores everything else', () => {
    for (const t of ['play', 'pause', 'timeupdate', 'seeking', '']) expect(classifyMediaEvent(t)).toBeNull();
  });
});

describe('createReporter', () => {
  it('debounces the same event kind but not different kinds', () => {
    const sent: MediaEventKind[] = [];
    let now = 1000;
    const report = createReporter((e) => sent.push(e), () => now, 300);

    report('new-media');
    now += 100;
    report('new-media'); // suppressed
    report('seek'); // a different kind — passes
    expect(sent).toEqual(['new-media', 'seek']);

    now += 250; // 350 ms since the first new-media
    report('new-media');
    expect(sent).toEqual(['new-media', 'seek', 'new-media']);
  });
});
