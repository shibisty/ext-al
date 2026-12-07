const path = require('node:path');
let failed = 0, passed = 0;
const check = (name, ok, extra = '') => { if (ok) passed++; else { failed++; console.log('FAIL', name, extra); } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

module.exports = async function run({ browser, baseUrl, outDir }) {
  const page = await browser.newPage({ viewport: { width: 340, height: 420 } });
  page.on('pageerror', e => { failed++; console.log('PAGE ERROR', e.message); });
  await page.goto(`${baseUrl}/controls.html`);
  await page.evaluate(() => {
    window.__calls = [];
    window.__initial = { mode: 'normal', targetLufs: -20, bypass: false, bypassMatch: true };
    window.__handle = window.__ui.mountControls(document.getElementById('controls'), window.__initial, s => window.__calls.push(s));
  });
  const calls = () => page.evaluate(() => window.__calls.slice());
  const clear = () => page.evaluate(() => { window.__calls.length = 0; });
  const text = page.locator('.target-text'), range = page.locator('.target-range');

  // T1: initial state
  check('T1 text', await text.inputValue() === '-20', await text.inputValue());
  check('T1 slider', await range.inputValue() === '-20');
  check('T1 slider bounds', await range.getAttribute('min') === '-40' && await range.getAttribute('max') === '-5' && await range.getAttribute('step') === '0.5');

  // T2: manual input with a Unicode minus and a comma (as when pasting from elsewhere)
  await text.fill('−23,5'); await sleep(800);
  let c = await calls();
  check('T2 applied −23.5', c.length >= 1 && c[c.length - 1].targetLufs === -23.5, JSON.stringify(c));
  check('T2 slider follows', await range.inputValue() === '-23.5', await range.inputValue());
  check('T2 other fields untouched', c[c.length - 1].mode === 'normal' && c[c.length - 1].bypassMatch === true);

  // T3: pasting text with units + blur
  await clear(); await text.fill('-14 LUFS'); await text.blur(); await sleep(100);
  c = await calls();
  check('T3 −14 from "-14 LUFS"', c.length >= 1 && c[c.length - 1].targetLufs === -14, JSON.stringify(c));
  check('T3 field normalised', await text.inputValue() === '-14', await text.inputValue());

  // T4: a positive number = negative, Enter
  await clear(); await text.fill('16'); await text.press('Enter'); await sleep(100);
  c = await calls();
  check('T4 "16" → −16', c.length >= 1 && c[c.length - 1].targetLufs === -16, JSON.stringify(c));

  // T5: out of range → clamped, the field is rewritten
  await clear(); await text.fill('-90'); await text.press('Enter'); await sleep(100);
  c = await calls();
  check('T5 clamp −40', c[c.length - 1]?.targetLufs === -40, JSON.stringify(c));
  check('T5 field shows −40', await text.inputValue() === '-40' && await range.inputValue() === '-40', await text.inputValue());
  await text.fill('-3'); await text.press('Enter'); await sleep(100);
  c = await calls();
  check('T5b clamp −5', c[c.length - 1]?.targetLufs === -5, JSON.stringify(c));

  // T6: an out-of-range intermediate value while typing is NOT applied
  await clear(); await text.fill('-2'); await sleep(900);
  check('T6 out-of-range typing ignored', (await calls()).length === 0, JSON.stringify(await calls()));
  await text.press('Enter'); await sleep(100);
  // The value was already −5: the field is normalised, and there must be no extra onChange.
  check('T6 Enter clamps field to −5 without a redundant onChange', await text.inputValue() === '-5' && (await calls()).length === 0, `${await text.inputValue()} ${JSON.stringify(await calls())}`);

  // T13: typing character by character: "-", "-2", "-23" — only the final value is applied
  await clear(); await text.fill(''); await text.pressSequentially('-23', { delay: 120 }); await sleep(900);
  c = await calls();
  check('T13 only final value applied', c.length === 1 && c[0].targetLufs === -23, JSON.stringify(c));

  // T7: slider
  await clear();
  await range.evaluate(el => { el.value = '-31.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  check('T7 text follows slider', await text.inputValue() === '-31.5', await text.inputValue());
  await range.evaluate(el => el.dispatchEvent(new Event('change', { bubbles: true })));
  await sleep(50);
  c = await calls();
  check('T7 slider applied', c.length >= 1 && c[c.length - 1].targetLufs === -31.5, JSON.stringify(c));

  // T8: presets apply immediately
  await clear(); await page.locator('button.preset', { hasText: '−23' }).click(); await sleep(50);
  c = await calls();
  check('T8 preset −23', c.length === 1 && c[0].targetLufs === -23, JSON.stringify(c));
  check('T8 field+slider', await text.inputValue() === '-23' && await range.inputValue() === '-23');
  check('T8 four presets', await page.locator('button.preset').count() === 4);

  // T9: arrows in the field: 0.5, with Shift — 0.1
  await clear(); await text.focus(); await text.press('ArrowUp'); await sleep(250);
  check('T9 ArrowUp +0.5', (await calls()).slice(-1)[0]?.targetLufs === -22.5, JSON.stringify(await calls()));
  await clear(); await text.press('Shift+ArrowDown'); await sleep(250);
  check('T9 Shift+ArrowDown −0.1', (await calls()).slice(-1)[0]?.targetLufs === -22.6, JSON.stringify(await calls()));
  await text.blur();

  // T10: mode
  await clear(); await page.selectOption('select', 'night'); await sleep(50);
  c = await calls();
  check('T10 mode night', c.length === 1 && c[0].mode === 'night', JSON.stringify(c));

  // T11: bypass and matching
  await clear();
  const matchRow = page.locator('.row.sub');
  check('T11 match row dimmed while bypass off', (await matchRow.getAttribute('class')).includes('dim'));
  await page.locator('label.check').first().locator('input').check(); await sleep(50);
  c = await calls();
  check('T11 bypass on', c.slice(-1)[0]?.bypass === true, JSON.stringify(c));
  check('T11 match row active', !(await matchRow.getAttribute('class')).includes('dim'));
  await matchRow.locator('input').uncheck(); await sleep(50);
  check('T11 bypassMatch off', (await calls()).slice(-1)[0]?.bypassMatch === false);

  // T12: an external update does not call onChange and does not overwrite the focused field
  await clear();
  await page.evaluate(() => window.__handle.setSettings({ mode: 'maximum', targetLufs: -18.5, bypass: false, bypassMatch: true }));
  check('T12 no onChange on external update', (await calls()).length === 0);
  check('T12 UI updated', await text.inputValue() === '-18.5' && await range.inputValue() === '-18.5' && await page.locator('select').inputValue() === 'maximum');
  await text.focus(); await text.fill('-2'); // the user is typing
  await page.evaluate(() => window.__handle.setSettings({ mode: 'maximum', targetLufs: -10, bypass: false, bypassMatch: true }));
  check('T12 focused field not overwritten', await text.inputValue() === '-2', await text.inputValue());

  // T14: garbage does not break the state
  await text.fill('abc'); await text.press('Enter'); await sleep(100);
  check('T14 junk restores the previous value, no bogus change', await text.inputValue() === '-10' && (await calls()).every(x => x.targetLufs === -10), `${await text.inputValue()} ${JSON.stringify(await calls())}`);

  // T15: no duplicates: input → blur → exactly one onChange
  await clear(); await text.fill('-17'); await text.blur(); await sleep(900);
  check('T15 exactly one onChange for typed + blur + debounce', (await calls()).length === 1 && (await calls())[0].targetLufs === -17, JSON.stringify(await calls()));
  await clear(); await page.locator('button.preset', { hasText: '−14' }).click(); await sleep(900);
  check('T15b preset click: exactly one onChange', (await calls()).length === 1 && (await calls())[0].targetLufs === -14, JSON.stringify(await calls()));

  await page.screenshot({ path: path.join(outDir, 'controls.png') });
  await page.close();
  return { name: 'controls', passed, failed };
};
