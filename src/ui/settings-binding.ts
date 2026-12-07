/**
 * Блок настроек звука, привязанный к chrome.storage.local: загрузка, сохранение,
 * синхронизация между popup и боковой панелью, пересборка при смене языка.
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
  /** Вызывается после каждого изменения, сделанного на этой странице (не из storage). */
  onLocalChange(settings: Settings): void;
  store?: StoredValue<Settings>;
}

export async function bindSettings({ box, onLocalChange, store = settingsStore() }: SettingsBindingOptions): Promise<SettingsBinding> {
  let settings: Settings = { ...DEFAULT_SETTINGS };
  try {
    settings = await store.load();
  } catch {
    // остаёмся на значениях по умолчанию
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

  // Изменения с другой страницы (popup <-> side panel).
  store.watch((next) => {
    settings = next;
    controls.setSettings(next);
  });
  onLocaleChange(mount);

  return { get: () => settings };
}
