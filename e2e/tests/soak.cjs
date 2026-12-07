/**
 * Real-time soak (optional, ≈ 3 minutes): node e2e/run.cjs soak
 *   E2E_SOAK_S=300 node e2e/run.cjs soak   # longer
 *
 * 1) “Player life” scenario on the real AudioEngine: video changes, player stops,
 *    seeks, mode changes, bypass. Measures: audio thread load (AudioContext.renderCapacity),
 *    frame rate, gaps, JS heap, leveling accuracy.
 * 2) 25 start/stop cycles: heap leaks, the context closes, frames come after every start.
 * 3) Race: two simultaneous start() calls must not leave an extra context.
 */
const SOAK_S = Number(process.env.E2E_SOAK_S || 100);
let failed = 0, passed = 0;
const check = (name, ok, extra = '') => { if (ok) passed++; else { failed++; console.log('FAIL', name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function run({ browser, baseUrl }) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const heapMb = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    const { metrics } = await cdp.send('Performance.getMetrics');
    return Math.round((metrics.find((m) => m.name === 'JSHeapUsedSize').value / 1048576) * 10) / 10;
  };

  await page.goto(`${baseUrl}/engine.html`);
  await page.evaluate(async () => {
    const ctx = new AudioContext(); await ctx.resume();
    const osc = ctx.createOscillator(); osc.frequency.value = 997;
    const gain = ctx.createGain(); gain.gain.value = 10 ** (-30 / 20);
    const dest = ctx.createMediaStreamDestination();
    osc.connect(gain).connect(dest); osc.start();
    // The consumer does not keep frames (otherwise heap growth would be the test's own fault).
    const m = { frames: 0, lastTick: -1, gaps: 0, last: null, maxTp: -100, perTen: [] };
    Object.assign(window, { __src: { ctx, gain, dest }, __m: m, __engine: new window.__AudioEngine() });
    window.__onFrame = (f) => {
      m.frames++;
      if (m.lastTick >= 0 && f.tick !== m.lastTick + 1) m.gaps++;
      m.lastTick = f.tick;
      m.maxTp = Math.max(m.maxTp, f.output.truePeakDb);
      m.last = { out: f.output.loudness.shortTermLufs, gain: f.leveler.gainDb, state: f.leveler.state, tick: f.tick, lim: f.dynamics.limiterGrDb };
    };
  });
  const base = { mode: 'normal', targetLufs: -20, bypass: false, bypassMatch: true };

  // ===== 1. long scenario =====
  await page.evaluate((s) => window.__engine.start(window.__src.dest.stream, window.__onFrame, s), base);

  // Audio thread load: AudioContext.renderCapacity (Chrome 114+), if available.
  const hasCapacity = await page.evaluate(() => {
    const ctx = window.__engine.context;
    if (!ctx || !('renderCapacity' in ctx)) return false;
    window.__cap = { n: 0, avg: 0, peak: 0, underrun: 0 };
    ctx.renderCapacity.addEventListener('update', (e) => {
      const c = window.__cap; c.n++; c.avg += e.averageLoad; c.peak = Math.max(c.peak, e.peakLoad); c.underrun = Math.max(c.underrun, e.underrunRatio);
    });
    ctx.renderCapacity.start({ updateInterval: 1 });
    return true;
  });
  const ctxT0 = await page.evaluate(() => ({ ctx: window.__engine.context.currentTime, wall: performance.now() }));

  const scenario = page.evaluate(async (seconds) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const { gain } = window.__src; const e = window.__engine; const m = window.__m;
    const levels = [-30, -22, -12, -26, -16, -28];
    const target = { v: -20 };
    const checks = [];
    const t0 = performance.now();
    let i = 0;
    while ((performance.now() - t0) / 1000 < seconds) {
      const lvl = levels[i % levels.length];
      gain.gain.value = 10 ** (lvl / 20);
      e.notifyMedia('new-media');
      let note = 'video';
      if (i === 3) { await sleep(3000); gain.gain.value = 0; await sleep(4000); gain.gain.value = 10 ** (lvl / 20); note = 'video+pause'; await sleep(3000); }
      else if (i === 4) { await sleep(5000); e.notifyMedia('seek'); note = 'video+seek'; await sleep(5000); }
      else if (i === 5) { e.setSettings({ mode: 'night', targetLufs: -20, bypass: false, bypassMatch: true }); target.v = -20; note = 'night'; await sleep(10000); }
      else if (i === 6) { e.setSettings({ mode: 'night', targetLufs: -20, bypass: true, bypassMatch: true }); note = 'bypass-matched'; await sleep(5000); e.setSettings({ mode: 'night', targetLufs: -20, bypass: false, bypassMatch: true }); await sleep(5000); }
      else await sleep(10000);
      checks.push({ i, lvl, note, out: m.last.out, state: m.last.state });
      i++;
    }
    return checks;
  }, SOAK_S);

  const heaps = [];
  const t0 = Date.now();
  while (Date.now() - t0 < SOAK_S * 1000 + 3000) { await sleep(10000); heaps.push(await heapMb()); }
  const checks = await scenario;
  const m = await page.evaluate(() => ({ ...window.__m }));
  const cap = hasCapacity ? await page.evaluate(() => ({ ...window.__cap })) : null;
  const drift = await page.evaluate((t0) => ({ audio: window.__engine.context.currentTime - t0.ctx, wall: (performance.now() - t0.wall) / 1000 }), ctxT0);

  console.log(`  [soak] ${SOAK_S} s in real time, frames ${m.frames}, gaps ${m.gaps}`);
  console.log(`  [soak] JS heap, MB: ${heaps.join(' → ')}`);
  if (cap) console.log(`  [soak] audio thread load: mean ${(cap.avg / cap.n * 100).toFixed(2)}%, peak ${(cap.peak * 100).toFixed(1)}%, underrun ${(cap.underrun * 100).toFixed(2)}%`);
  else console.log('  [soak] renderCapacity is not available in this Chromium; checking the audio clock instead');
  console.log(`  [soak] audio clock ${drift.audio.toFixed(2)} s over ${drift.wall.toFixed(2)} s of real time`);
  for (const c of checks) console.log(`  [soak] video ${c.i} (${c.lvl} LUFS, ${c.note}): output ${c.out.toFixed(1)} LUFS, state ${c.state}`);

  const expectedFrames = SOAK_S * 10;
  check('S1 frame cadence ≈ 10 Hz over the whole run', m.frames > expectedFrames * 0.95 && m.frames < expectedFrames * 1.1 + 40, `${m.frames} vs ~${expectedFrames}`);
  check('S1 no tick gaps', m.gaps === 0, String(m.gaps));
  check('S1 audio clock keeps up with wall clock (±2%)', Math.abs(drift.audio / drift.wall - 1) < 0.02, `${drift.audio} / ${drift.wall}`);
  if (cap) {
    check('S1 audio-thread load is low (avg < 25%)', cap.avg / cap.n < 0.25, `${cap.avg / cap.n}`);
    check('S1 no audio underruns (< 0.5%)', cap.underrun < 0.005, String(cap.underrun));
  }
  if (heaps.length >= 4) {
    const warm = heaps[1];
    check('S1 JS heap is flat after warm-up (< 6 MB growth)', heaps[heaps.length - 1] - warm < 6, JSON.stringify(heaps));
  }
  // Accuracy: simple videos (no pauses/seeks/mode changes/bypass) reach the target.
  for (const c of checks.filter((x) => x.note === 'video')) {
    check(`S1 video ${c.i} (${c.lvl} LUFS) leveled to −20 ±2`, Math.abs(c.out - -20) <= 2, `${c.out}`);
  }
  check('S1 true peak never above the loudest ceiling (−1 dBTP + 0.3)', m.maxTp < -0.7, String(m.maxTp));
  await page.evaluate(() => window.__engine.stop());

  // ===== 2. start/stop cycles =====
  const heapBefore = await heapMb();
  let cycleFramesOk = 0, contextsClosed = 0;
  for (let c = 0; c < 25; c++) {
    const r = await page.evaluate(async (s) => {
      window.__m.frames = 0;
      await window.__engine.start(window.__src.dest.stream, window.__onFrame, s);
      await new Promise((r) => setTimeout(r, 1200));
      const frames = window.__m.frames;
      const ctx = window.__engine.context;
      await window.__engine.stop();
      return { frames, closed: ctx.state === 'closed' && window.__engine.context === null };
    }, base);
    if (r.frames >= 8) cycleFramesOk++;
    if (r.closed) contextsClosed++;
    await page.evaluate(() => { window.__m.lastTick = -1; });
  }
  const heapAfter = await heapMb();
  console.log(`  [cycles] 25 start/stop cycles; heap ${heapBefore} → ${heapAfter} MB`);
  check('S2 frames flow after every start', cycleFramesOk === 25, `${cycleFramesOk}/25`);
  check('S2 AudioContext is closed after every stop', contextsClosed === 25, `${contextsClosed}/25`);
  check('S2 no heap leak over 25 cycles (< 8 MB)', heapAfter - heapBefore < 8, `${heapBefore} → ${heapAfter}`);

  // ===== 3. race of two simultaneous start() calls =====
  const race = await page.evaluate(async (s) => {
    window.__m.frames = 0; window.__m.gaps = 0; window.__m.lastTick = -1;
    let threw = null;
    try {
      await Promise.all([
        window.__engine.start(window.__src.dest.stream, window.__onFrame, s),
        window.__engine.start(window.__src.dest.stream, window.__onFrame, s),
      ]);
    } catch (e) { threw = String(e); }
    await new Promise((r) => setTimeout(r, 3000));
    const frames = window.__m.frames, gaps = window.__m.gaps;
    await window.__engine.stop();
    return { threw, frames, gaps };
  }, base);
  console.log(`  [race] two simultaneous start() calls: frames in 3 s ${race.frames} (expect ~30), gaps/duplicates ${race.gaps}`);
  check('S3 concurrent starts do not throw', race.threw === null, race.threw);
  check('S3 only ONE pipeline feeds frames (≈10 Hz, not doubled)', race.frames >= 24 && race.frames <= 36, `${race.frames}`);
  check('S3 tick sequence is clean (no duplicates)', race.gaps === 0, String(race.gaps));

  check('no page errors', errors.length === 0, JSON.stringify(errors));
  await page.close();
  return { name: 'soak', passed, failed };
};
