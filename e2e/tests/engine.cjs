const path = require('node:path');
let failed = 0, passed = 0;
const check = (name, ok, extra = '') => { if (ok) passed++; else { failed++; console.log('FAIL', name, extra); } };
const near = (name, v, expected, tol) => check(name, Math.abs(v - expected) <= tol, `${v?.toFixed?.(2)} vs ${expected} ±${tol}`);

module.exports = async function run({ browser, baseUrl }) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${baseUrl}/engine.html`);

  // Источник: стерео-синус 997 Гц, уровень задаётся gain-узлом; поток — настоящий MediaStream.
  await page.evaluate(async () => {
    const ctx = new AudioContext(); await ctx.resume();
    const osc = ctx.createOscillator(); osc.frequency.value = 997;
    const gain = ctx.createGain(); gain.gain.value = 10 ** (-30 / 20);
    const dest = ctx.createMediaStreamDestination();
    osc.connect(gain).connect(dest); osc.start();
    Object.assign(window, { __src: { ctx, gain, dest }, __frames: [], __engine: new window.__AudioEngine() });
  });
  const last = () => page.evaluate(() => window.__frames[window.__frames.length - 1] ?? null);
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const start = (settings) => page.evaluate(async (s) => {
    window.__frames.length = 0;
    await window.__engine.start(window.__src.dest.stream, f => window.__frames.push(f), s);
  }, settings);

  const base = { mode: 'normal', targetLufs: -20, bypass: false, bypassMatch: true };

  // ===== A. старт: реальные worklet-процессоры, выравнивание тихого сигнала =====
  await start(base);
  await wait(12000);
  const framesA = await page.evaluate(() => window.__frames.map(f => ({ tick: f.tick })));
  check('A frames arrive at ~10 Hz', framesA.length >= 105 && framesA.length <= 135, `got ${framesA.length}`);
  const gaps = framesA.slice(1).filter((f, i) => f.tick !== framesA[i].tick + 1).length;
  check('A ticks are consecutive (no gaps or dupes)', gaps === 0, `gaps=${gaps}`);
  let f = await last();
  near('A input RMS ≈ −33 dBFS (−30 dBFS sine, power averaged)', f.input.rmsDb, -33.0, 0.4);
  near('A input sample peak ≈ −30 dBFS', f.input.peakDb, -30, 0.3);
  near('A input true peak ≈ −30 dBTP', f.input.truePeakDb, -30, 0.4);
  near('A input short-term ≈ −30 LUFS (EBU: stereo sine = its dBFS)', f.input.loudness.shortTermLufs, -30, 0.7);
  near('A leveler gain ≈ +10 dB (no trim overshoot)', f.leveler.gainDb, 10, 1.0);
  near('A output short-term ≈ target −20 LUFS', f.output.loudness.shortTermLufs, -20, 1.0);
  near('A output program ≈ −20 LUFS', f.output.loudness.programLufs, -20, 1.5);
  check('A state tracking after fast-lock', f.leveler.state === 'tracking', f.leveler.state);
  check('A compressor idle on a steady tone at target', f.dynamics.compressorGrDb < 1, String(f.dynamics.compressorGrDb));
  check('A output true peak stays under the −1 dBTP ceiling', f.output.truePeakDb < -1, String(f.output.truePeakDb));
  check('A targetLufs reported', f.targetLufs === -20);

  // ===== B. смена видео =====
  await page.evaluate(() => window.__engine.notifyMedia('new-media'));
  await wait(1500);
  const afterB = await page.evaluate(() => {
    const fr = window.__frames; const recent = fr.slice(-25);
    return { events: fr.flatMap(x => x.events), states: recent.map(x => x.leveler.state), gains: recent.map(x => x.leveler.gainDb), statsFrames: fr.filter(x => x.stats).map(x => x.stats.videos.length) };
  });
  check('B new-media event delivered in a frame', afterB.events.some(e => e.kind === 'new-media'), JSON.stringify(afterB.events));
  check('B fast-lock engaged right after new video', afterB.states.includes('fast-lock'), JSON.stringify(afterB.states));
  check('B gain reset toward 0 (no stale boost on a new video)', Math.min(...afterB.gains) < 4, `min ${Math.min(...afterB.gains).toFixed(2)}`);
  check('B stats now list 2 videos', afterB.statsFrames.slice(-1)[0] === 2, JSON.stringify(afterB.statsFrames.slice(-3)));
  await wait(7000);
  f = await last();
  near('B output back at target within 7 s', f.output.loudness.shortTermLufs, -20, 1.5);

  // ===== C. bypass: как есть и с подгонкой громкости =====
  await page.evaluate((b) => window.__engine.setSettings({ ...b, bypass: true, bypassMatch: false }), base);
  await wait(3500);
  f = await last();
  check('C raw bypass state', f.leveler.state === 'bypass', f.leveler.state);
  near('C raw bypass gain ≈ 0 dB', f.leveler.gainDb, 0, 0.15);
  near('C raw bypass: output ≈ input (−30 LUFS)', f.output.loudness.shortTermLufs, -30, 1.0);

  await page.evaluate((b) => window.__engine.setSettings({ ...b, bypass: true, bypassMatch: true }), base);
  await wait(4000);
  f = await last();
  check('C matched bypass state', f.leveler.state === 'bypass-matched', f.leveler.state);
  near('C matched bypass: output at target (loudness matched)', f.output.loudness.shortTermLufs, -20, 1.5);
  check('C matched bypass: compressor off', f.dynamics.compressorGrDb < 0.05, String(f.dynamics.compressorGrDb));

  await page.evaluate((b) => window.__engine.setSettings({ ...b, bypass: false }), base);
  await wait(3000);
  f = await last();
  check('C back to processing: tracking/fast-lock', ['tracking', 'fast-lock'].includes(f.leveler.state), f.leveler.state);
  near('C back to processing: output at target', f.output.loudness.shortTermLufs, -20, 1.5);

  // ===== D. смена целевой громкости на лету =====
  await page.evaluate((b) => window.__engine.setSettings({ ...b, targetLufs: -26 }), base);
  await wait(7000);
  f = await last();
  near('D output follows new target −26 LUFS', f.output.loudness.shortTermLufs, -26, 1.5);
  check('D targetLufs in frames updated', f.targetLufs === -26);

  // ===== E. история и статистика для подключившегося клиента =====
  const h = await page.evaluate(() => {
    const p = window.__engine.getHistory(); const fr = window.__frames;
    return p && { len: p.snapshot.length, endTick: p.snapshot.endTick, lastTick: fr[fr.length - 1].tick, ev: p.events.map(e => e.kind), videos: p.stats.videos.map(v => ({ live: v.live, in: v.inputLufs, out: v.outputLufs, dur: v.durationS })), spread: p.stats.outputSpreadLu, types: [p.snapshot.inShortLufs.constructor.name, p.snapshot.state.constructor.name], tgt: Array.from(new Set(Array.from(p.snapshot.targetLufs))) };
  });
  check('E history available', !!h);
  check('E history covers all frames', h.len === h.endTick && h.endTick === h.lastTick + 1, JSON.stringify({ len: h.len, endTick: h.endTick, lastTick: h.lastTick }));
  check('E typed arrays survive', h.types[0] === 'Float32Array' && h.types[1] === 'Uint8Array');
  check('E events recorded', h.ev.includes('new-media'), JSON.stringify(h.ev));
  check('E two videos in stats, last is live', h.videos.length === 2 && h.videos[1].live === true && h.videos[0].live === false, JSON.stringify(h.videos));
  near('E video 1 input integrated ≈ −30 LUFS', h.videos[0].in, -30, 0.8);
  near('E video 1 output integrated ≈ −20 LUFS (leveled)', h.videos[0].out, -20, 2.0);
  check('E target history includes both −20 and −26', h.tgt.includes(-20) && h.tgt.includes(-26), JSON.stringify(h.tgt));

  // ===== F. потолок лимитера (night: −6 dBTP) =====
  await page.evaluate(() => window.__engine.stop());
  await page.evaluate(() => { window.__src.gain.gain.value = 10 ** (-10 / 20); });
  await start({ mode: 'night', targetLufs: -5, bypass: false, bypassMatch: true });
  await wait(10000);
  const fl = await page.evaluate(() => { const fr = window.__frames.slice(-30); return { tp: Math.max(...fr.map(x => x.output.truePeakDb)), lim: Math.max(...fr.map(x => x.dynamics.limiterGrDb)), outShort: fr[fr.length - 1].output.loudness.shortTermLufs, ev: window.__frames.flatMap(x => x.events).map(e => e.kind) }; });
  check('F night: true peak stays at/below the −6 dBTP ceiling (+0.3 dB)', fl.tp < -5.7, `tp=${fl.tp.toFixed(2)}`);
  check('F night: limiter actually engaged', fl.lim > 0.5, `lim=${fl.lim.toFixed(2)}`);
  check('F night: peak reaches the ceiling (not crushed far below)', fl.tp > -7.5, `tp=${fl.tp.toFixed(2)}`);
  check('F limiter marker events emitted', fl.ev.includes('limiter'), JSON.stringify(fl.ev));

  await page.evaluate(() => window.__engine.stop());
  check('no page errors', errors.length === 0, JSON.stringify(errors));
  await page.close();
  return { name: 'engine', passed, failed };
};
