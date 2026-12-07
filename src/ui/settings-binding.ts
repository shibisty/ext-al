/**
 * Audio settings block bound to chrome.storage.local: loading, saving,
 * syncing between the popup and the side panel, rebuilding on a language change.
 */
import { onLocaleChange } from '../shared/i18n';
import { DEFAULT_SETTINGS } from '../shared/settings';
import { settingsStore, type StoredValue } from '../shared/storage';
import type { Settings } from '../shared/types';
import { mountControls, type ControlsHandle } from './controls';

export interface SettingsBinding {
  get(): Settings;
}

export interface SettingsBindingOptions {
  box: HTMLElement;
  /** Called after every change made on this page (not from storage). */
  onLocalChange(settings: Settings): void;
  store?: StoredValue<Settings>;
}

export async function bindSettings({ box, onLocalChange, store = settingsStore() }: SettingsBindingOptions): Promise<SettingsBinding> {
  let settings: Settings = { ...DEFAULT_SETTINGS };
  try {
    settings = await store.load();
  } catch {
    // stay on the defaults
  }

  let controls: ControlsHandle;
  const onChange = (next: Settings): void => {
    settings = next;
    void store.save(next);
    onLocalChange(next);
  };
  const mount = (): void => {
    controls?.dispose();
    controls = mountControls(box, settings, onChange);
  };
  mount();

  // Changes from another page (popup <-> side panel).
  store.watch((next) => {
    settings = next;
    controls.setSettings(next);
  });
  onLocaleChange(mount);

  return { get: () => settings };
}
