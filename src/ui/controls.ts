/**
 * Блок настроек (одинаковый в popup и side panel):
 *  - режим;
 *  - целевая громкость: ПОЛЗУНОК и ТЕКСТОВОЕ ПОЛЕ связаны между собой;
 *    в поле можно вставить значение вручную («−23,5», «-14 LUFS»),
 *    стрелки ↑/↓ меняют на 0.5 (с Shift — на 0.1), рядом быстрые пресеты;
 *  - bypass и подгонка громкости при bypass (честный A/B).
 */
import { t, type I18nKey } from '../shared/i18n';
import { MODE_IDS, TARGET_LUFS_MAX, TARGET_LUFS_MIN, normalizeSettings } from '../shared/settings';
import type { ModeId, Settings } from '../shared/types';
import { el } from './dom';
import { clampTarget, formatTargetForInput, parseLufsInput } from './lufs-input';

export interface ControlsHandle {
  /** Обновить значения в интерфейсе (без вызова onChange). */
  setSettings(settings: Settings): void;
  /** Снять таймеры отложенного применения (перед пересборкой блока). */
  dispose(): void;
}

const MODE_LABELS: Record<ModeId, I18nKey> = {
  normal: 'controls.mode.normal',
  night: 'controls.mode.night',
  maximum: 'controls.mode.maximum',
};
const PRESETS: readonly { value: number; hint: I18nKey }[] = [
  { value: -14, hint: 'controls.preset.youtube' },
  { value: -16, hint: 'controls.preset.podcasts' },
  { value: -20, hint: 'controls.preset.default' },
  { value: -23, hint: 'controls.preset.ebu' },
];
const SLIDER_STEP = 0.5;
/** Пока пользователь двигает ползунок или печатает, применяем с задержкой. */
const SLIDER_DEBOUNCE_MS = 120;
const TEXT_DEBOUNCE_MS = 600;

export function mountControls(
  container: HTMLElement,
  initial: Settings,
  onChange: (settings: Settings) => void,
): ControlsHandle {
  let settings = normalizeSettings(initial);

  // ----- режим -----
  const modeRow = el('label', 'row');
  modeRow.append(el('span', undefined, t('controls.mode')));
  const mode = el('select');
  for (const id of MODE_IDS) {
    const option = el('option', undefined, t(MODE_LABELS[id]));
    option.value = id;
    mode.append(option);
  }
  modeRow.append(mode);

  // ----- целевая громкость: поле + ползунок + пресеты -----
  const targetBox = el('div', 'target');
  const targetRow = el('div', 'row');
  targetRow.append(el('span', undefined, t('controls.target')));
  const field = el('span', 'field');
  const text = el('input', 'target-text');
  text.type = 'text';
  text.inputMode = 'decimal';
  text.autocomplete = 'off';
  text.spellcheck = false;
  text.setAttribute('aria-label', t('controls.targetAria'));
  text.title = t('controls.targetTitle');
  field.append(text, el('span', 'unit', 'LUFS'));
  targetRow.append(field);

  const range = el('input', 'target-range');
  range.type = 'range';
  range.min = String(TARGET_LUFS_MIN);
  range.max = String(TARGET_LUFS_MAX);
  range.step = String(SLIDER_STEP);
  range.setAttribute('aria-label', t('controls.sliderAria'));

  const presets = el('div', 'presets');
  for (const p of PRESETS) {
    const b = el('button', 'preset', String(p.value).replace('-', '−'));
    b.type = 'button';
    b.title = t(p.hint);
    b.dataset.value = String(p.value);
    presets.append(b);
  }
  targetBox.append(targetRow, range, presets);

  // ----- bypass -----
  const bypassRow = el('label', 'row check');
  const bypass = el('input');
  bypass.type = 'checkbox';
  bypassRow.append(bypass, el('span', undefined, t('controls.bypass')));

  const matchRow = el('label', 'row check sub');
  const match = el('input');
  match.type = 'checkbox';
  matchRow.append(match, el('span', undefined, t('controls.bypassMatch')));
  matchRow.title = t('controls.bypassMatchTitle');

  // Якоря для тура по окну (ui/tour.ts).
  modeRow.dataset.tour = 'mode';
  targetBox.dataset.tour = 'target';
  const bypassBox = el('div', 'bypass-box');
  bypassBox.dataset.tour = 'bypass';
  bypassBox.append(bypassRow, matchRow);
  container.replaceChildren(modeRow, targetBox, bypassBox);

  // ----- применение изменений -----
  let timer: ReturnType<typeof setTimeout> | undefined;
  const commit = (patch: Partial<Settings>): void => {
    settings = normalizeSettings({ ...settings, ...patch });
    onChange(settings);
  };
  const commitLater = (patch: Partial<Settings>, delay: number): void => {
    clearTimeout(timer);
    timer = setTimeout(() => commit(patch), delay);
  };
  const commitNow = (patch: Partial<Settings>): void => {
    clearTimeout(timer);
    commit(patch);
  };

  const showTarget = (value: number, { keepText = false } = {}): void => {
    range.value = String(Math.min(TARGET_LUFS_MAX, Math.max(TARGET_LUFS_MIN, value)));
    if (!keepText) text.value = formatTargetForInput(value);
  };

  const render = (): void => {
    mode.value = settings.mode;
    // Не затираем то, что пользователь печатает прямо сейчас.
    if (document.activeElement !== text) showTarget(settings.targetLufs);
    else range.value = String(settings.targetLufs);
    bypass.checked = settings.bypass;
    match.checked = settings.bypassMatch;
    matchRow.classList.toggle('dim', !settings.bypass);
  };

  // ----- ползунок -----
  range.addEventListener('input', () => {
    const value = clampTarget(Number(range.value));
    text.value = formatTargetForInput(value);
    commitLater({ targetLufs: value }, SLIDER_DEBOUNCE_MS);
  });
  range.addEventListener('change', () => {
    const value = clampTarget(Number(range.value));
    clearTimeout(timer);
    if (value !== settings.targetLufs) commit({ targetLufs: value });
  });

  // ----- текстовое поле -----
  text.addEventListener('input', () => {
    const value = parseLufsInput(text.value);
    // Во время набора применяем только значение, уже лежащее в допустимых границах:
    // промежуточное «-2» на пути к «-23» не должно менять громкость.
    if (value === null || value < TARGET_LUFS_MIN || value > TARGET_LUFS_MAX) return;
    showTarget(value, { keepText: true });
    commitLater({ targetLufs: clampTarget(value) }, TEXT_DEBOUNCE_MS);
  });
  const commitText = (): void => {
    const value = parseLufsInput(text.value);
    const next = value === null ? settings.targetLufs : clampTarget(value);
    showTarget(next); // перепишет поле нормализованным значением («−90» → −40)
    clearTimeout(timer);
    // При уходе из поля приходят и change, и blur: не отправляем одно и то же дважды.
    if (next !== settings.targetLufs) commit({ targetLufs: next });
  };
  text.addEventListener('change', commitText);
  text.addEventListener('blur', commitText);
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitText();
      text.select();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const step = e.shiftKey ? 0.1 : SLIDER_STEP;
      const current = parseLufsInput(text.value) ?? settings.targetLufs;
      const next = clampTarget(current + (e.key === 'ArrowUp' ? step : -step));
      showTarget(next);
      commitLater({ targetLufs: next }, SLIDER_DEBOUNCE_MS);
    }
  });
  text.addEventListener('focus', () => text.select());

  // ----- пресеты, режим, bypass -----
  presets.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest<HTMLButtonElement>('button.preset');
    if (!target?.dataset.value) return;
    const value = Number(target.dataset.value);
    showTarget(value);
    commitNow({ targetLufs: value });
  });
  mode.addEventListener('change', () => commitNow({ mode: mode.value as ModeId }));
  bypass.addEventListener('change', () => {
    commitNow({ bypass: bypass.checked });
    render();
  });
  match.addEventListener('change', () => commitNow({ bypassMatch: match.checked }));

  render();
  return {
    setSettings(next) {
      settings = normalizeSettings(next);
      render();
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}
