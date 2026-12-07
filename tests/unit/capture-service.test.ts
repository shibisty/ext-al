import { describe, expect, it } from 'vitest';
import { createCaptureService, type CaptureDeps } from '../../src/background/capture-service';
import { route } from '../../src/background/router';
import type { OffscreenMessage, Result } from '../../src/shared/messages';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';

/** Подделка offscreen document + состояния; журнал вызовов в log. */
function setup(opts: { startResult?: Result; sendThrows?: boolean; stopThrows?: boolean; createDelayMs?: number } = {}) {
  const log: string[] = [];
  let exists = false;
  let activeTab: number | null = null;
  const sent: OffscreenMessage[] = [];
  const deps: CaptureDeps = {
    offscreen: {
      exists: async () => exists,
      ensure: async () => {
        if (exists) return;
        log.push('create');
        await new Promise((r) => setTimeout(r, opts.createDelayMs ?? 0));
        exists = true;
      },
      close: async () => {
        log.push('close');
        exists = false;
      },
      send: async (msg) => {
        sent.push(msg);
        log.push(`send:${msg.type}`);
        if (opts.sendThrows || (opts.stopThrows && msg.type === 'offscreen-stop')) throw new Error('no receiver');
        if (msg.type === 'offscreen-start') return opts.startResult ?? { ok: true };
        return { ok: true };
      },
    },
    state: {
      get: async () => activeTab,
      set: async (tabId) => {
        activeTab = tabId;
        log.push(`state:${tabId}`);
      },
    },
  };
  return {
    svc: createCaptureService(deps),
    log,
    sent,
    get activeTab() {
      return activeTab;
    },
    get exists() {
      return exists;
    },
    killOffscreen() {
      exists = false;
    },
  };
}

const start = (tabId: number) => ({ tabId, streamId: `s${tabId}`, settings: DEFAULT_SETTINGS });

describe('CaptureService', () => {
  it('starts: creates offscreen, sends start, remembers the tab', async () => {
    const t = setup();
    expect(await t.svc.start(start(5))).toEqual({ ok: true });
    expect(t.log).toEqual(['create', 'send:offscreen-start', 'state:5']);
    expect(await t.svc.getState()).toEqual({ ok: true, activeTabId: 5 });
  });

  it('switching tabs stops the previous capture first', async () => {
    const t = setup();
    await t.svc.start(start(5));
    t.log.length = 0;
    await t.svc.start(start(6));
    expect(t.log).toEqual(['send:offscreen-stop', 'close', 'state:null', 'create', 'send:offscreen-start', 'state:6']);
    expect(t.activeTab).toBe(6);
  });

  it('a failed start closes the document and keeps the state empty', async () => {
    const t = setup({ startResult: { ok: false, error: 'Permission denied' } });
    expect(await t.svc.start(start(5))).toEqual({ ok: false, error: 'Permission denied' });
    expect(t.exists).toBe(false);
    expect(t.activeTab).toBeNull();
  });

  it('a throwing offscreen turns into an error result, not an exception', async () => {
    const t = setup({ sendThrows: true });
    const r = await t.svc.start(start(5));
    expect(r.ok).toBe(false);
    expect(t.exists).toBe(false);
    expect(t.activeTab).toBeNull();
  });

  it('stop closes the document even if it does not answer', async () => {
    const t = setup({ stopThrows: true });
    await t.svc.start(start(5));
    expect(await t.svc.stop()).toEqual({ ok: true });
    expect(t.log.slice(-3)).toEqual(['send:offscreen-stop', 'close', 'state:null']);
    expect(t.exists).toBe(false);
    expect(t.activeTab).toBeNull();
  });

  it('concurrent starts are serialised: one document, the last tab wins', async () => {
    const t = setup({ createDelayMs: 5 });
    await Promise.all([t.svc.start(start(1)), t.svc.start(start(2))]);
    expect(t.log.filter((l) => l === 'create')).toHaveLength(2); // второй старт пересоздаёт после стопа
    expect(t.log.filter((l) => l === 'close')).toHaveLength(1);
    expect(t.activeTab).toBe(2);
    expect(t.exists).toBe(true);
  });

  it('getState clears a stale tab when the offscreen document is gone', async () => {
    const t = setup();
    await t.svc.start(start(5));
    t.killOffscreen();
    expect(await t.svc.getState()).toEqual({ ok: true, activeTabId: null });
    expect(t.activeTab).toBeNull();
  });

  it('forwards media events only from the processed tab', async () => {
    const t = setup();
    await t.svc.start(start(5));
    t.sent.length = 0;
    await t.svc.mediaEvent(6, 'new-media');
    await t.svc.mediaEvent(undefined, 'new-media');
    await t.svc.mediaEvent(5, 'seek');
    expect(t.sent).toEqual([{ target: 'offscreen', type: 'media-event', event: 'seek' }]);
  });

  it('capture-ended and tab removal stop only the matching tab', async () => {
    const t = setup();
    await t.svc.start(start(5));
    await t.svc.captureEnded(9);
    await t.svc.tabRemoved(9);
    expect(t.activeTab).toBe(5);
    await t.svc.tabRemoved(5);
    expect(t.activeTab).toBeNull();
    expect(t.exists).toBe(false);
    await t.svc.start(start(3));
    await t.svc.captureEnded(3);
    expect(t.activeTab).toBeNull();
  });
});

describe('router', () => {
  it('maps every background message to the service', async () => {
    const t = setup();
    expect(await route(t.svc, { target: 'background', type: 'start', ...start(4) }, {})).toEqual({ ok: true });
    expect(await route(t.svc, { target: 'background', type: 'get-state' }, {})).toEqual({ ok: true, activeTabId: 4 });
    t.sent.length = 0;
    await route(t.svc, { target: 'background', type: 'media-event', event: 'seek' }, { tab: { id: 4 } });
    expect(t.sent).toHaveLength(1);
    await route(t.svc, { target: 'background', type: 'capture-ended', tabId: 4 }, {});
    expect(t.activeTab).toBeNull();
    await route(t.svc, { target: 'background', type: 'start', ...start(4) }, {});
    expect(await route(t.svc, { target: 'background', type: 'stop' }, {})).toEqual({ ok: true });
    expect(t.activeTab).toBeNull();
  });
});
