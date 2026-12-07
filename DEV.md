# Getting started

```bash
npm install
npm run build        # dist/: pages, service worker, worklet, content script, theme-init, manifest
npm run check        # typecheck + unit tests + build (what must be green before a commit)
npm test             # unit tests (DSP, services, i18n, build, popup and panel in jsdom)
npm run dev          # rebuild dist/ on changes (all parts at once)
npm run e2e          # browser tests: controls, graph, the real AudioEngine (≈ 1 min)
npm run e2e:ext      # the whole built extension in Chrome: welcome page, tour, themes, languages, capture (≈ 40 s)
npm run screenshots  # README screenshots in docs/screenshots/ on real capture (≈ 2 min)
npm run e2e:soak     # real-time soak (≈ 3 min), see stage 7
npm run bench:dsp    # load of each DSP stage
npm run soak -- 3600 1                      # soak: 1 hour of audio, seed 1, chaotic scenario
npm run soak -- 1500 7 night -20 calm       # accuracy measurement: night mode, target −20, no disturbances
```

The browser tests use the installed Google Chrome (`channel: 'chrome'`);
another browser can be set with the `CHROME_PATH` variable. There is no need to download Chromium for Playwright.
`HEADED=1 npm run e2e:ext` runs the same with a visible window.

`dist/` contains: `manifest.json`, `service-worker.js`, `audio-processors.js` (a single file
without `import`), `media-change-detector.js` and `theme-init.js` (IIFE), `popup/`, `sidepanel/`,
`welcome/`, `offscreen/`, `_locales/`. The build checks that dist is complete and fails if anything is missing.

Installing in Chrome (123+):
1. `chrome://extensions` → turn on “Developer mode”.
2. “Load unpacked” → the `dist/` folder
   (after a rebuild, press “Reload” on the extension card).
3. Open a YouTube tab, click the extension icon → “Enable for this tab”.

## What stage 9 adds (accessibility, first run, tour, screenshots)

**Accessibility.** `UiPrefs` gained the fields `textSize`, `contrast`, `motion`, `palette`, `announce`.
They all become attributes on `<html>` (`ui/theme.ts → applyAppearance`), which theme-init also sets before
the first paint. CSS: `--scale` for every font size and the popup width, a `[data-contrast='high']` block,
animations off with `data-motion='reduce'` or the system prefers-reduced-motion, the Okabe–Ito palette
in `--graph-*`. The graph takes its colours from `--graph-*`, draws thicker lines with high contrast,
scales its labels and with reduced motion redraws at most once a second.
Announcements — `ui/announcer.ts` (aria-live, 4 s pause, the last change is not lost).

**First run.** `background/onboarding.ts`: on `onInstalled` with reason `install` it opens
`welcome/index.html` (which is also the `options_ui` page). Steps: accessibility with a live preview → tour → “getting started”.
The tour is `ui/tour.ts` on top of the real popup in a frame (`?demo=1&tour=1&embedded=1`): the demo stream
`ui/demo/demo-feed.ts` drives the real `SessionCore` with synthetic samples of three clips;
in demo mode audio settings live in memory. State — the `onboarding` key (`welcomeDone`, `tourDone`);
until the tour is done the popup offers it; the “Tour” button at the bottom starts it again.

**Fixed:** a window opened mid-processing (the side panel, a reopened popup)
started the graph from scratch. chrome.runtime ports serialise messages as JSON, and the history
was sent as `Float32Array`s, which turned into objects and were rejected by the check. Now
the history travels as plain arrays (`encodeHistory` / `decodeHistory`, NaN → null), and the fake
ports in the tests serialise through JSON too — so this bug is caught by a unit test.

## What stage 8 adds (stack, architecture, themes, languages)

**Stack.** TypeScript 7 (strict, `verbatimModuleSyntax`), Vite 8, Vitest 5, jsdom, playwright-core.
Instead of three Vite configs there is one: `build/extension-plugin.ts` builds the worklet, the content
script and theme-init as self-contained files, generates the manifest (version from `package.json`)
and checks dist. The build root is `src/`, so paths are shorter: `popup/index.html`.

**Architecture.** `src/audio` was split into `dsp/` (no Web Audio, runs in Node) and `engine/`
(AudioContext, graph, worklets). The service worker and the offscreen document are thin chrome.* subscriptions on top of
`background/capture-service.ts` and `offscreen/offscreen-host.ts`, into which the platform is injected: both
parts are now covered by tests. Code shared by the popup and the panel moved to `ui/` (`shell.ts`,
`settings-binding.ts`, `readouts.ts`); the pages are `popup-app.ts` and `panel-app.ts`.
Storage — `shared/storage.ts` (typed values with subscriptions).

**Themes.** System / Light / Dark: all colours in `ui/styles.css` use `light-dark()`,
the choice is `data-theme` on `<html>`. `theme-init.js` applies the theme from the localStorage mirror
before the first paint. The graph reads theme colours through a probe (`ui/theme.ts → resolveColors`) and
redraws on a theme change, including the system one. The minimum Chrome version is now 123
(`light-dark()`).

**Languages.** English (reference, `shared/i18n/en.ts`) and Russian; “Auto” follows the browser language
(ru / uk / be → Russian). Static markup uses `data-i18n*` attributes, dynamic text uses `t()`.
The language switches on the fly in all pages. The extension name and description are in `public/_locales`.
`i18n.test.ts` checks that the dictionaries are complete, the placeholders, the keys in HTML and in `t('…')`,
and that no Cyrillic text is left in the code outside the dictionary.

**Fixed along the way:**
- The side panel polled the background every 1.5 s (waking the service worker); now it watches
  `storage.session` and reconnects by itself if the port drops mid-processing.
- If the offscreen document closed without the background knowing, the popup kept showing
  “processing”: `get-state` now checks the state against a live document.
- If the offscreen document did not answer the start, it stayed open; now it
  is closed, and the popup gets an ordinary `{ ok: false, error }` response.
- The popup notices that processing stopped (tab closed, page reloaded)
  without being reopened.

## What stage 2 should produce

- The tab's audio plays without noticeable changes (passing through the graph with Gain = 1).
- The popup shows two meters under the button, “Input” and “Output”: RMS (bar) and peak (mark), dBFS.
- While Gain = 1, input and output values must match. A mismatch means a bug in the graph.
- When the video is paused the meters show “silence”.

## What stage 7 adds (reliability and long-session verification)

**Session core** (`src/dsp/session-core.ts`). All logic that does not depend on Web Audio (leveler,
history, events, statistics) was moved out of `AudioEngine`, which now only holds the `AudioContext`
and the node graph. Thanks to this the core can run in Node on hours of audio together with the real DSP.

**Soak in Node** (`bench/`): `pipeline.ts` — the real analyzers, compressor and limiter plus the core;
`scenario.ts` — “player life” (videos at −42…−8 LUFS, phrases, pauses, shouts, ads without an event, seeks,
player stops, mode and bypass changes), deterministic for a given seed; `soak.ts` checks the invariants:
no NaN, the output never above the limiter ceiling, gain and trim within the mode limits, no gain jumps,
frames without gaps, structures and the heap do not grow, every “clean” video reaches the target.
Speed ≈ 22× real time. Short versions are part of `npm test`.

**Soak in the browser** (`npm run e2e:soak`): a real-time scenario on the real `AudioEngine`,
measuring frames, heap, the audio clock; 25 start/stop cycles; a race of two simultaneous `start()` calls.

**What changed as a result:**
- The guard became a separate, quickly released offset (previously a one-second shout choked the sound for 20–40 s).
- The measurement window is exactly 100 ms (the quantum remainder is carried over); it used to be 101.3 ms.
- `start()` / `stop()` in the engine, the offscreen document and the service worker run in turn (`shared/serial-queue.ts`).
- Turning processing on mid-video triggers fast-lock; the trim does not learn from the gain ramp-up.

The measured numbers and limitations are in section 17 of the README.

## What stage 6 adds (graph, history, statistics, target setting)

**Target loudness: slider + field.** The value can be moved with the slider or typed / pasted
into the field (`−23`, `−23,5`, `-14 LUFS`); there are presets −14 / −16 / −20 / −23 and ↑↓ arrows (Shift — 0.1).
The same settings are in the popup and in the side panel; changes in one show up in the other.

**Scrolling graph** (the “Graph ▸” button in the popup opens the side panel; a mini graph is in the popup itself):
- grey line — input (“without the leveler”), coloured — output (“with the leveler”), dashed — target;
- bottom strip — the applied gain in dB;
- markers: video change (triangle and line), seek (dashed), guard (orange tick),
  limiter (red tick);
- windows of 1 / 5 / 30 minutes; the history (~30 min, 10 Hz) is kept in the offscreen document and sent on connect.

**Per video** (side panel): integrated input and output loudness, gain, LRA input → output.
The key number is the **output loudness spread between videos** next to the input spread.

**A/B.** “Bypass” + “Match loudness in bypass” (on by default): no compressor, but the same
program level. During bypass the leveler keeps running “idle”, so
switching is instant and the learned compression compensation is kept.

**What changed after the browser tests:**
- Turning processing on mid-video now triggers fast-lock (previously leveling took ~15–20 s).
- The output-based trim does not learn while the gain is ramping up; the output meter is reset
  when the ramp-up ends. Previously, after every new video the output stayed ~1 LU above the target for about a minute.

### Browser tests (`npm run e2e`)

Chromium via Playwright, without the extension itself (`chrome.runtime.getURL` is enough):
- **controls** — slider, field, pasting, limits, presets, arrows, no duplicate `onChange` calls;
- **graph** — Canvas rendering in the light and dark themes (screenshots in `e2e/.out/`);
- **engine** — the real `AudioEngine` and the real AudioWorklet processors on a live `MediaStream`:
  frame rate, analyzer, convergence to the target, video change, both kinds of bypass, target change,
  history and statistics, limiter ceiling.

## What stage 5 adds (compressor and limiter)

The fallback `DynamicsCompressorNode` was replaced with a real chain, both stages in AudioWorklet:

```text
Source -> [in meter] -> Gain -> Compressor -> Limiter -> [out meter] -> destination
```

- **Compressor** (`processing/compressor.ts`): feed-forward, soft knee, linked channels. The detector works on
  K-weighted power (LUFS scale), the threshold is tied to the target loudness. Modes: ratio 1.5 / 3 / 5.
- **Limiter** (`processing/limiter.ts`): 2 ms lookahead, true peak, ceiling −1 / −6 / −3 dBTP.
  Audio delay ≈ 2.1 ms. Guarantee: at the peak the gain is never above the required one.
- **True peak** (`analysis/true-peak-analyzer.ts`): 4× oversampling, 12 taps per phase.
  Underestimates by up to ~0.2 dB near 0.4·fs (the 4× grid limit), practically never overestimates.
- **Output-level trim** (`trim` in the Program Leveler): compensates the loudness lost
  to compression. The loop is slow (≈ the program loudness window), with anti-windup when it hits
  the gain limits. On a new video the trim is halved and quickly re-learned.
- **Popup:** a “Compressor −x.x dB · limiter −x.x dB” line and TP (dBTP) on each meter.
- **Bypass** turns both stages off (they smoothly become transparent).

**How to check by ear:**
1. Night mode, target −20 LUFS, a video with quiet speech and loud music or claps.
   Loud parts should come noticeably closer to the speech but not disappear (a shout is still louder than a whisper).
2. On loud parts “Compressor −x dB” in the popup grows; the limiter should engage rarely.
3. Output TP should not exceed the mode's ceiling (−1 / −6 / −3 dBTP) by more than 0.2–0.3 dB.
4. Switching Normal → Night → Maximum gives progressively stronger compression.

## What stage 4 added (Program Leveler)

Now `Gain` changes: quiet videos are lifted, loud ones are brought down to the target loudness.

**How to check:**
1. Rebuild, press “Reload” on the extension card and **reload the YouTube tab**
   (the content script is injected only when the page loads).
2. Turn the extension on, set the system volume as usual, leave “Target loudness” at −20 LUFS.
3. Open a quiet and a loud video one after another. The “Output” line should stay near the target (P ≈ −20),
   while “Gain” in the popup changes (e.g. +9 dB for the quiet one, −6 dB for the loud one).
4. After a video change the “fast start” state lasts ~5 s, then “leveling”.
5. The “Bypass (no leveling)” checkbox smoothly returns the gain to 0 dB for listening comparisons.
   (Loudness matching for A/B came later, together with the graph in stage 6.)

**Leveler states in the popup:**
- *leveling*: normal slow tracking of the program loudness;
- *fast start*: after a video change, a seek, a target change or leaving bypass;
- *silence — gain frozen*: a pause, silence or noise below −50 LUFS, the gain is left alone;
- *loud-sound guard*: the output suddenly exceeded the target + margin (a sudden ad);
- *bypass*.

**Modes** (parameters in `src/dsp/modes/`): Normal, Night (tames loud sound faster, boost up to +15 dB),
Maximum (10 s window, boost up to +18 dB). These are starting values to be tuned by ear.

**How it works.** The gain is driven by the program loudness at the INPUT (a gated sliding window):
`gain = target − program loudness`, with time constants of seconds. The loop is feed-forward and does not
depend on its own output, so it cannot oscillate. Individual phrases and shouts barely
affect it, so the dynamics within a video are preserved.

Video changes are caught by the content script on youtube.com (`loadstart`, `emptied`, `seeked`,
`yt-navigate-finish`); an ad also counts as a new video.

## What stage 3 added (LUFS)

Under each meter the popup shows a line like:
`M −23.1 · S −24.0 · P −24.5 LUFS · LRA 6.2 LU`

- **M** momentary (0.4 s window), **S** short-term (3 s).
- **P** program loudness: a 20 s sliding window, double gating (−70 LUFS and −10 LU).
  Pauses and quiet parts do not drag it down.
- **LRA** loudness range (EBU Tech 3342), appears ~8 s after the start.
- Reference check: a 997 Hz stereo sine at −23 dBFS must read −23.0 LUFS.
- While Gain = 1, “Input” and “Output” must show the same values.

K-weighting is computed in the worklet (`k-weighting.ts`); 100 ms blocks go to the offscreen document,
where `loudness-meter.ts` computes the windows, gating and LRA (10 Hz, off the audio thread).

## Stage 2 architecture

```text
MediaStreamSource -> [analyzer in] -> Gain(1.0) -> [analyzer out] -> destination
                          |                             |
                    RMS/Peak, 10 Hz              RMS/Peak, 10 Hz
                          \_______ offscreen _______/
                                      | chrome.runtime port "meter"
                                      v
                                    popup
```

- `src/engine/worklets/analyzer-processor.ts`: a pass-through AudioWorklet, built
  as a separate entry point (today it is part of `dist/audio-processors.js`).
- `src/dsp/analysis/*`: pure allocation-free RMS/Peak accumulators, also used by the worklet.
- Measurements travel over a long-lived popup <-> offscreen port; the service worker is not involved.

Known limitation: only one tab is processed at a time.
