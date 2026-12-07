/**
 * Controls for the interface settings.
 *
 *  compact — a row of drop-downs at the bottom of the popup and side panel (theme, language);
 *  full    — the full accessibility form on the welcome / settings page: groups of
 *            <fieldset> radio buttons with explanations, everything applies at once.
 *
 * On a language change the form is rebuilt (focus returns to the same control);
 * on a settings change from another page only the new values are checked.
 */
import { LOCALE_NAMES, onLocaleChange, t, type I18nKey } from '../shared/i18n';
import {
  CONTRAST_PREFS,
  LANG_PREFS,
  MOTION_PREFS,
  PALETTE_PREFS,
  TEXT_SIZE_PREFS,
  THEME_PREFS,
  type UiPrefs,
} from '../shared/prefs';
import { el } from './dom';
import type { Shell } from './shell';

type ChoiceField = 'theme' | 'lang' | 'textSize' | 'contrast' | 'motion' | 'palette';
export type PrefField = ChoiceField | 'announce';

interface ChoiceSpec {
  label: I18nKey;
  hint?: I18nKey;
  values: readonly string[];
  option(value: string): string;
}

const CHOICES: Record<ChoiceField, ChoiceSpec> = {
  theme: {
    label: 'prefs.theme',
    values: THEME_PREFS,
    option: (v) => t(`prefs.theme.${v as (typeof THEME_PREFS)[number]}`),
  },
  lang: {
    label: 'prefs.lang',
    values: LANG_PREFS,
    option: (v) => (v === 'auto' ? t('prefs.lang.auto') : LOCALE_NAMES[v as 'en' | 'ru']),
  },
  textSize: {
    label: 'prefs.textSize',
    hint: 'prefs.textSize.hint',
    values: TEXT_SIZE_PREFS,
    option: (v) => t(`prefs.textSize.${v as (typeof TEXT_SIZE_PREFS)[number]}`),
  },
  contrast: {
    label: 'prefs.contrast',
    hint: 'prefs.contrast.hint',
    values: CONTRAST_PREFS,
    option: (v) => t(`prefs.contrast.${v as (typeof CONTRAST_PREFS)[number]}`),
  },
  motion: {
    label: 'prefs.motion',
    hint: 'prefs.motion.hint',
    values: MOTION_PREFS,
    option: (v) => t(`prefs.motion.${v as (typeof MOTION_PREFS)[number]}`),
  },
  palette: {
    label: 'prefs.palette',
    hint: 'prefs.palette.hint',
    values: PALETTE_PREFS,
    option: (v) => t(`prefs.palette.${v as (typeof PALETTE_PREFS)[number]}`),
  },
};

export const FULL_FIELDS: readonly PrefField[] = ['lang', 'theme', 'textSize', 'contrast', 'motion', 'palette', 'announce'];
export const COMPACT_FIELDS: readonly PrefField[] = ['theme', 'lang'];

export interface PrefsFormOptions {
  variant: 'compact' | 'full';
  fields?: readonly PrefField[];
}

let uid = 0;

export function mountPrefsForm(box: HTMLElement, shell: Shell, { variant, fields }: PrefsFormOptions): () => void {
  const list = fields ?? (variant === 'full' ? FULL_FIELDS : COMPACT_FIELDS);
  const id = `prefs-${++uid}`;
  const set = (patch: Partial<UiPrefs>) => void shell.setPrefs({ ...shell.prefs, ...patch });

  function compactField(field: ChoiceField): HTMLElement {
    const spec = CHOICES[field];
    const label = el('label', 'pref');
    const select = el('select', `pref-${field === 'textSize' ? 'text-size' : field}`);
    select.dataset.field = field;
    for (const v of spec.values) select.append(Object.assign(el('option', undefined, spec.option(v)), { value: v }));
    select.addEventListener('change', () => set({ [field]: select.value } as Partial<UiPrefs>));
    label.append(el('span', undefined, t(spec.label)), select);
    return label;
  }

  function fullField(field: ChoiceField): HTMLElement {
    const spec = CHOICES[field];
    const fs = el('fieldset', 'pref-group');
    fs.dataset.field = field;
    const legend = el('legend', undefined, t(spec.label));
    fs.append(legend);
    if (spec.hint) {
      const hint = el('p', 'pref-hint', t(spec.hint));
      hint.id = `${id}-${field}-hint`;
      fs.setAttribute('aria-describedby', hint.id);
      fs.append(hint);
    }
    const options = el('div', 'pref-options');
    for (const v of spec.values) {
      const label = el('label', 'pref-option');
      const input = el('input');
      input.type = 'radio';
      input.name = `${id}-${field}`;
      input.value = v;
      input.addEventListener('change', () => input.checked && set({ [field]: v } as Partial<UiPrefs>));
      label.append(input, el('span', undefined, spec.option(v)));
      options.append(label);
    }
    fs.append(options);
    return fs;
  }

  function announceField(): HTMLElement {
    const wrap = el('div', variant === 'full' ? 'pref-group pref-check' : 'pref');
    wrap.dataset.field = 'announce';
    const label = el('label');
    const input = el('input', 'pref-announce');
    input.type = 'checkbox';
    input.addEventListener('change', () => set({ announce: input.checked }));
    label.append(input, el('span', undefined, t('prefs.announce')));
    wrap.append(label);
    if (variant === 'full') {
      const hint = el('p', 'pref-hint', t('prefs.announce.hint'));
      hint.id = `${id}-announce-hint`;
      input.setAttribute('aria-describedby', hint.id);
      wrap.append(hint);
    }
    return wrap;
  }

  function sync(prefs: UiPrefs): void {
    for (const node of box.querySelectorAll<HTMLElement>('[data-field]')) {
      const field = node.dataset.field as PrefField;
      if (field === 'announce') {
        const input = node instanceof HTMLInputElement ? node : node.querySelector('input');
        if (input) input.checked = prefs.announce;
      } else if (node instanceof HTMLSelectElement) {
        node.value = prefs[field];
      } else {
        for (const r of node.querySelectorAll<HTMLInputElement>('input[type="radio"]')) r.checked = r.value === prefs[field];
      }
    }
  }

  function build(): void {
    // A rebuild (language change) must not lose keyboard focus.
    const active = box.ownerDocument.activeElement;
    const focusKey =
      active instanceof HTMLInputElement || active instanceof HTMLSelectElement
        ? `${active.closest<HTMLElement>('[data-field]')?.dataset.field}:${active.value}`
        : null;
    box.replaceChildren(
      ...list.map((field) =>
        field === 'announce' ? announceField() : variant === 'full' ? fullField(field) : compactField(field),
      ),
    );
    sync(shell.prefs);
    if (focusKey) {
      const [field, value] = focusKey.split(':');
      const candidates = box.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`[data-field="${field}"] input, select[data-field="${field}"]`);
      const target = [...candidates].find((c) => c instanceof HTMLSelectElement || c.value === value || c.type === 'checkbox');
      target?.focus();
    }
  }

  build();
  const offLocale = onLocaleChange(build);
  const offChange = shell.onChange(sync);
  return () => {
    offLocale();
    offChange();
  };
}
