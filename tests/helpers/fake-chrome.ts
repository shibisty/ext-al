/**
 * Fake of the needed part of chrome.* for interface and background tests.
 *
 * storage.local / storage.session behave like the real ones: onChanged arrives
 * asynchronously (after the write), each area has its own onChanged. Messages and ports
 * serialise data through JSON, like real Chrome. Ports come in pairs
 * where disconnect() on one side fires onDisconnect on the other.
 */
import type { StorageAreaLike } from '../../src/shared/storage';

type Changes = Record<string, { oldValue?: unknown; newValue?: unknown }>;

export class FakeEvent<A extends unknown[]> {
  private readonly listeners = new Set<(...args: A) => unknown>();
  addListener(cb: (...args: A) => unknown): void {
    this.listeners.add(cb);
  }
  removeListener(cb: (...args: A) => unknown): void {
    this.listeners.delete(cb);
  }
  hasListeners(): boolean {
    return this.listeners.size > 0;
  }
  emit(...args: A): void {
    for (const cb of [...this.listeners]) cb(...args);
  }
}

export class FakeStorageArea implements StorageAreaLike {
  readonly data: Record<string, unknown> = {};
  readonly onChanged = new FakeEvent<[Changes]>();
  /** All writes in order — handy for checking who wrote what. */
  readonly writes: Record<string, unknown>[] = [];

  async get(key: string): Promise<Record<string, unknown>> {
    return key in this.data ? { [key]: structuredClone(this.data[key]) } : {};
  }

  async set(items: Record<string, unknown>): Promise<void> {
    const changes: Changes = {};
    for (const [k, v] of Object.entries(items)) {
      changes[k] = { oldValue: this.data[k], newValue: structuredClone(v) };
      this.data[k] = structuredClone(v);
    }
    this.writes.push(structuredClone(items));
    this.notify(changes);
  }

  async remove(key: string): Promise<void> {
    if (!(key in this.data)) return;
    const changes: Changes = { [key]: { oldValue: this.data[key] } };
    delete this.data[key];
    this.writes.push({ [key]: undefined });
    this.notify(changes);
  }

  private notify(changes: Changes): void {
    setTimeout(() => this.onChanged.emit(changes), 0);
  }
}

export class FakePort {
  name: string;
  other!: FakePort;
  connected = true;
  readonly onMessage = new FakeEvent<[unknown]>();
  readonly onDisconnect = new FakeEvent<[]>();
  readonly sent: unknown[] = [];

  constructor(name: string) {
    this.name = name;
  }

  postMessage(msg: unknown): void {
    if (!this.connected) throw new Error('Attempting to use a disconnected port object');
    this.sent.push(msg);
    // As in Chrome: extension messages go through JSON (Float32Array -> object, NaN -> null).
    const copy: unknown = JSON.parse(JSON.stringify(msg));
    queueMicrotask(() => this.other.connected && this.other.onMessage.emit(copy));
  }

  disconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    this.other.connected = false;
    queueMicrotask(() => this.other.onDisconnect.emit());
  }

  static pair(name: string): [FakePort, FakePort] {
    const a = new FakePort(name);
    const b = new FakePort(name);
    a.other = b;
    b.other = a;
    return [a, b];
  }
}

export interface FakeChromeOptions {
  /** Active tab id for tabs.query; null — no tab. */
  activeTabId?: number | null;
  uiLanguage?: string;
  /** runtime.sendMessage handler (the background). */
  onMessage?: (msg: unknown) => unknown;
  /** Offscreen-side port for runtime.connect; without it the port disconnects at once. */
  onConnect?: (port: FakePort) => void;
}

export function createFakeChrome(options: FakeChromeOptions = {}) {
  const local = new FakeStorageArea();
  const session = new FakeStorageArea();
  const opts = { activeTabId: 7, uiLanguage: 'en-US', ...options };
  const ports: FakePort[] = [];

  const fake = {
    storage: { local, session },
    runtime: {
      lastError: undefined as { message: string } | undefined,
      id: 'fake-extension',
      getURL: (p: string) => `chrome-extension://fake/${p}`,
      optionsOpened: 0,
      openOptionsPage: async () => {
        fake.runtime.optionsOpened++;
      },
      sendMessage: async (msg: unknown) => {
        if (!opts.onMessage) throw new Error('Could not establish connection. Receiving end does not exist.');
        const reply = await opts.onMessage(JSON.parse(JSON.stringify(msg)));
        return reply === undefined ? undefined : JSON.parse(JSON.stringify(reply));
      },
      connect: ({ name }: { name: string }) => {
        const [client, server] = FakePort.pair(name);
        ports.push(client);
        if (opts.onConnect) opts.onConnect(server);
        else server.disconnect(); // nobody is listening: the port closes at once
        return client;
      },
    },
    tabs: {
      query: async () => (opts.activeTabId === null ? [] : [{ id: opts.activeTabId }]),
      getCurrent: async () => ({ id: 99 }),
      removed: [] as number[],
      remove: async (id: number) => void fake.tabs.removed.push(id),
    },
    tabCapture: {
      getMediaStreamId: (_o: { targetTabId: number }, cb: (id: string) => void) => setTimeout(() => cb('stream-1'), 0),
    },
    sidePanel: {
      open: async (_o: { tabId: number }) => undefined,
    },
    i18n: {
      getUILanguage: () => opts.uiLanguage,
    },
    /** Ports opened by clients (popup / side panel). */
    ports,
    options: opts,
  };
  return fake;
}

export type FakeChrome = ReturnType<typeof createFakeChrome>;

export function installFakeChrome(fake: FakeChrome): void {
  (globalThis as unknown as { chrome: unknown }).chrome = fake;
}

/** Let timers/microtasks run (onChanged arrives via setTimeout 0). */
export const flush = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));
