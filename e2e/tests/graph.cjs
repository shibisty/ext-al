const path = require('node:path');
let failed = 0, passed = 0;
const check = (name, ok, extra = '') => { if (ok) passed++; else { failed++; console.log('FAIL', name, extra); } };

module.exports = async function run({ browser, baseUrl, outDir }) {
  for (const scheme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 800, height: 700 }, colorScheme: scheme, deviceScaleFactor: 1.5 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(`${baseUrl}/graph.html`);
    await page.evaluate(() => window.__done);
    await page.screenshot({ path: path.join(outDir, `graph-${scheme}.png`) });

    const painted = (id) => page.evaluate((canvasId) => {
      const c = document.getElementById(canvasId);
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      return n;
    }, id);
    const counts = await page.evaluate(() => window.__counts);
    check(`graph ${scheme}: session has 3 videos worth of ticks and 7 events`, counts.ticks === 3300 && counts.events === 7, JSON.stringify(counts));
    for (const id of ['g1', 'g2', 'g3']) check(`graph ${scheme}: ${id} is painted`, (await painted(id)) > 5000, String(await painted(id)));
    const empty = await painted('g4');
    check(`graph ${scheme}: empty history shows only the "no data" text`, empty > 0 && empty < 2000, String(empty));
    check(`graph ${scheme}: no page errors`, errors.length === 0, JSON.stringify(errors));
    await page.close();
  }
  return { name: 'graph', passed, failed };
};
