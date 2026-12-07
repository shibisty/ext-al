import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DICTIONARIES, isI18nKey, resolveLocale, setLocale, t } from '../../src/shared/i18n';
import { en } from '../../src/shared/i18n/en';

const root = path.resolve(__dirname, '../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

function walk(dir: string): string[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : [p];
  });
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('dictionaries', () => {
  it('every language has every key, non-empty, with the same placeholders', () => {
    for (const [locale, dict] of Object.entries(DICTIONARIES)) {
      expect(Object.keys(dict).sort(), locale).toEqual(Object.keys(en).sort());
      for (const key of Object.keys(en) as (keyof typeof en)[]) {
        expect(dict[key].trim().length, `${locale}:${key}`).toBeGreaterThan(0);
        expect(placeholders(dict[key]), `${locale}:${key}`).toEqual(placeholders(en[key]));
      }
    }
  });

  it('Russian strings are actually translated (no English leftovers in sentences)', () => {
    const same = (Object.keys(en) as (keyof typeof en)[]).filter(
      (k) => DICTIONARIES.ru[k] === en[k] && /\s/.test(en[k]) && /[a-z]{4}/.test(en[k]),
    );
    // одинаковыми могут быть только названия и формулы с единицами
    expect(same).toEqual(['app.title']);
  });

  it('every key used in HTML exists', () => {
    for (const page of ['src/popup/index.html', 'src/sidepanel/index.html', 'src/welcome/index.html']) {
      const keys = [...read(page).matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map((m) => m[1]);
      expect(keys.length, page).toBeGreaterThan(5);
      for (const key of keys) expect(isI18nKey(key), `${page}: ${key}`).toBe(true);
    }
  });

  it("every literal t('…') key in the sources exists", () => {
    const files = walk('src').filter((f) => f.endsWith('.ts'));
    let count = 0;
    for (const file of files) {
      for (const m of read(file).matchAll(/\bt\(\s*'([^']+)'/g)) {
        count++;
        expect(isI18nKey(m[1]), `${file}: ${m[1]}`).toBe(true);
      }
    }
    expect(count).toBeGreaterThan(20);
  });

  it('no Cyrillic UI text is left hard-coded outside the Russian dictionary', () => {
    const offenders: string[] = [];
    for (const file of walk('src')) {
      if (!/\.(ts|html)$/.test(file) || file.endsWith(path.join('i18n', 'ru.ts'))) continue;
      read(file)
        .split('\n')
        .forEach((line, i) => {
          if (line.includes('i18n-ok')) return; // намеренно: например, самоназвания языков
          const code = line.replace(/\/\/.*$/, '').replace(/^\s*(\*|\/\*\*?).*$/, '');
          // строковые литералы с кириллицей = непереведённый текст
          if (/(['"`])[^'"`]*[А-Яа-яЁё][^'"`]*\1/.test(code)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});

describe('t() and locale resolution', () => {
  it('substitutes parameters and switches language', () => {
    setLocale('en');
    expect(t('fmt.leveler', { gain: '+1.0', state: 'x' })).toBe('Gain +1.0 dB · x');
    setLocale('ru');
    expect(t('fmt.leveler', { gain: '+1.0', state: 'x' })).toBe('Усиление +1.0 дБ · x');
    expect(t('graph.seconds', { n: 30 })).toBe('−30 с');
    setLocale('en');
  });

  it('auto picks Russian for ru/uk/be and English otherwise', () => {
    expect(resolveLocale('auto', 'ru')).toBe('ru');
    expect(resolveLocale('auto', 'uk-UA')).toBe('ru');
    expect(resolveLocale('auto', 'be_BY')).toBe('ru');
    expect(resolveLocale('auto', 'en-GB')).toBe('en');
    expect(resolveLocale('auto', 'de')).toBe('en');
    expect(resolveLocale('en', 'ru')).toBe('en');
    expect(resolveLocale('ru', 'en')).toBe('ru');
  });
});

describe('chrome _locales', () => {
  it('manifest strings exist in every locale', () => {
    const manifest = read('src/manifest.json');
    const used = [...manifest.matchAll(/__MSG_(\w+)__/g)].map((m) => m[1]!);
    for (const lang of fs.readdirSync(path.join(root, 'public/_locales'))) {
      const messages = JSON.parse(read(`public/_locales/${lang}/messages.json`)) as Record<string, { message: string }>;
      for (const key of used) expect(messages[key]?.message, `${lang}:${key}`).toBeTruthy();
    }
  });
});
