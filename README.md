# Audio Leveler

> Real-time loudness leveling for YouTube and browser media.
> A loudness leveler: set your volume once and never touch it again. Different videos play equally loud, while the dynamics within each video are preserved.

## Screenshots

Taken on real tab audio capture (`npm run screenshots`): a test program of three
“clips” — a quiet podcast (−30 LUFS), loud music (−13 LUFS) and a conversation with a shout (−20 LUFS).
At the output all three are around −20 LUFS: a spread of 0.3 LU between videos instead of 16.6.

| Popup while processing | Side panel: graph and per-video statistics |
|---|---|
| ![Popup: leveling on, input and output meters, one-minute graph](docs/screenshots/popup-processing.png) | ![Side panel: loudness graph, per-video table, output spread 0.3 LU](docs/screenshots/sidepanel-light.png) |

| Dark theme | Accessibility: large text, high contrast, colour-blind safe colours |
|---|---|
| ![Popup in the dark theme](docs/screenshots/popup-dark.png) | ![Side panel with large text, high contrast and the colour-blind safe palette](docs/screenshots/sidepanel-accessibility.png) |

**First install.** A page with accessibility settings opens first (language, theme, text
size, contrast, motion, graph colours, screen reader announcements) with a live preview,
followed by a tour of the extension window on demo data.

![Welcome page, step 1: accessibility settings with a live preview](docs/screenshots/welcome-accessibility.png)

![Welcome page, step 2: guided tour of the extension window](docs/screenshots/welcome-tour.png)

| First popup open: tour offer | Side panel, dark theme |
|---|---|
| ![Popup on first open offers a one-minute tour](docs/screenshots/popup-first-run.png) | ![Side panel in the dark theme](docs/screenshots/sidepanel-dark.png) |

## 1. About

**Audio Leveler** is a browser extension that evens out the perceived loudness of audio between different videos and clips in real time.

The problem: videos on YouTube have very different loudness levels. One is quiet, the next one is deafening. The browser's standard volume control applies a fixed factor and does not analyse the actual sound, so you keep having to move it.

### Key idea: a leveler, not another slider

Audio Leveler **is not a volume control**. You set a comfortable volume once in the system, the browser or the tab and leave it alone. The extension brings every video to a single target level by itself.

The extension also **does not make the sound flat**. It levels *programs* (whole videos), not individual moments within a video:

- video A (−28 LUFS) and video B (−12 LUFS) end up at the same target level;
- within each video a shout is still louder than a quiet voice; the difference is only moderately reduced.

All processing happens locally on the user's device.

## 2. Goals

### Main goals

1. **Consistent loudness between videos (inter-program leveling)**
   - Minimise the loudness difference between videos.
   - Require no manual adjustment when switching videos.
   - Measurable criterion: the spread of integrated output loudness between videos is within ±1–2 LU.

2. **Preserving dynamics within a video (intra-program dynamics)**
   - A shout must not sound the same as a quiet voice.
   - Dynamics are reduced moderately and in a controlled way (depending on the mode), not eliminated.
   - Avoid pumping.

3. **Comfortable listening**
   - A night mode with stronger dynamics compression and a low peak ceiling.
   - Less chance of being woken up by sudden sounds.
   - Speech stays intelligible at a low overall volume.

4. **Transparency**
   - A scrolling graph shows what the loudness looks like with and without the leveler.
   - Per-video statistics: input → output.

5. **Self-contained**
   - Works without any server infrastructure or registration.
   - Audio is never sent anywhere.
   - Minimal resource usage.

6. **Extensibility**
   - Other video platforms and other tabs.
   - Additional processing algorithms.

### What the project must not do

- Modify the original video or audio file.
- Change the playback speed.
- Depend on YouTube's built-in volume settings.
- Require system audio drivers.
- Send the audio stream to a remote server.
- **Provide an output volume slider.** There is only the target loudness (a calibration), set once.
- **Reduce the dynamics within a video to zero.**

## 3. Core principles

We need to distinguish between:

- **Signal level** — measurable characteristics (RMS, peaks).
- **Perceived loudness** — subjective perception (LUFS).
- **Peak level** — short-term maxima.
- **Program loudness** — the average perceived loudness of a whole video (on a scale of tens of seconds). This is what gets leveled between videos.
- **Program dynamics** — the difference between loud and quiet moments within a video (LRA). This is what gets preserved.

Equal RMS does not mean equal perceived loudness, so measuring amplitude alone is not enough.

### 3.1. Audio analysis

- RMS, Peak, True Peak (inter-sample peak estimate).
- **Momentary LUFS** (400 ms), **Short-term LUFS** (3 s), **Program loudness** (a 10–30 s gated sliding window).
- **LRA** — loudness range (for input and output).
- Crest factor.

The loudness algorithms follow ITU-R BS.1770 (K-weighting, gating) and EBU R128 (LRA).

### 3.2. Program Leveler (the main AGC loop)

A slow automatic gain control loop. It is what levels loudness between videos.

- Gain is computed from the **program loudness** (a 10–30 s window) relative to the target level.
- Gain changes smoothly, over seconds. The loop does not react to individual phrases and shouts, so the dynamics within a video are not flattened.
- Different speeds: gain goes **down** faster (a loud clip is tamed at once) and **up** slower (a quiet one is lifted without fuss).
- Limits on the maximum gain up and down.

### 3.3. Fast-lock (fast start of a video)

Waiting half a minute for the loudness to “arrive” is not acceptable. So:

- on a video change, a `src` change, a seek or playback resuming, the loop switches to fast mode for 3–5 seconds and follows the short-term LUFS (3 s);
- then it smoothly returns to slow mode.

### 3.4. Gating

Silence and pauses **freeze** gain adaptation:

- absolute threshold around −50 LUFS;
- relative threshold around −10 LU below the current program loudness.

This prevents the gain from inflating during pauses and a loudness jump after silence. The noise floor must also be taken into account: boosting a quiet signal boosts its noise too, so the maximum gain is limited.

### 3.5. Dynamic range compression

The compressor **softens** dynamics; it does not level loudness phrase by phrase.

- Threshold, Ratio, Attack, Release, Knee.
- Strength depends on the mode (see section 7).
- Works together with the Program Leveler rather than replacing it.

### 3.6. Limiter

Protection against peaks above the ceiling.

- Prevents digital clipping and sudden peaks.
- Controls the output level.
- The first version could use a software limiter, moving later to our own true-peak limiter.

Important: the limiter does not guarantee a safe or comfortable volume on speakers or headphones.

## 4. Architecture

### 4.1. Overview

```text
┌───────────────────────────────┐
│          YouTube Tab          │
│          Audio Source         │
└───────────────┬───────────────┘
                │
                ▼
┌───────────────────────────────┐
│       Chrome Tab Capture      │
└───────────────┬───────────────┘
                │
                ▼
┌─────────────────────────────────────────────────┐
│               Offscreen Document                │
│                  Web Audio API                  │
│                                                 │
│  Input ──┬────────────────────────────┐         │
│          │                            ▼         │
│          │   ┌──────────────────────────────┐   │
│          │   │ Input Analyzer (LUFS/LRA)    │──┐│
│          │   └──────────────────────────────┘  ││
│          ▼                                     ││
│   ┌───────────────────────┐                    ││
│   │ Program Leveler       │◄───────────────────┘│
│   │ (slow gain + fast-lock│                     │
│   │  + gating)            │                     │
│   └──────────┬────────────┘                     │
│              ▼                                  │
│   ┌───────────────────────┐                     │
│   │ Compressor (gentle)   │                     │
│   └──────────┬────────────┘                     │
│              ▼                                  │
│   ┌───────────────────────┐                     │
│   │ Limiter               │                     │
│   └──────────┬────────────┘                     │
│              ├────────────────────────┐         │
│              ▼                        ▼         │
│   ┌───────────────────────┐  ┌─────────────────┐│
│   │ Output Gain / Bypass  │  │ Output Analyzer ││
│   └──────────┬────────────┘  └────────┬────────┘│
│              │                        │         │
│              │             ┌──────────▼───────┐ │
│              │             │ History Buffer   │ │
│              │             │ (~30 min, 10 Hz) │ │
│              │             └──────────┬───────┘ │
└──────────────┼────────────────────────┼─────────┘
               ▼                        ▼
   Browser Audio Output        Popup / Side Panel
                               (graph, statistics)
```

The input analyzer sits **before** processing: both the gain loop and the graph (“without the leveler”) need it. No separate recording of the unprocessed signal is required.

### 4.2. Main components

**Browser Extension** — Chrome integration, managing tab audio capture, starting and stopping processing, passing settings, the extension lifecycle.

**Background Service Worker** — extension state, tab events, control of the active capture session, communication with the Offscreen Document, restoring state after a restart. It does no audio processing.

**Offscreen Document** — the main audio context: getting the MediaStream, AudioContext, the audio graph, AudioWorklet. **Keeps the measurement history** for the graph.

**Audio Analyzer** — RMS, Peak, True Peak, Momentary/Short-term/Program LUFS, LRA. One instance at the input and one at the output.

**Program Leveler** — gain calculation from program loudness, fast-lock, gating, gain limiting and smoothing.

**Compressor / Limiter** — dynamics control and peak protection.

**Media Change Detector** — detects video changes, seeks, pauses and resumes (`<video>` events on the page) to trigger fast-lock and graph markers.

**Popup UI** — compact controls and a mini graph.

**Side Panel** (`chrome.sidePanel`) — a persistent full-size graph and statistics. The popup closes when it loses focus, so long-term monitoring needs the side panel.

**Welcome page** — opens after installation: accessibility settings first, then a tour of the window. It is also the extension's options page.

## 5. Tech stack

| Component | Technology |
|---|---|
| Browser Extension | Chrome Extension Manifest V3 |
| Main language | TypeScript 7 (strict) |
| Audio Processing | Web Audio API |
| Audio Thread | AudioWorklet |
| Audio Capture | chrome.tabCapture |
| Background | Service Worker |
| Audio Context | Offscreen Document |
| UI | HTML / CSS / TypeScript |
| Graph | Canvas 2D |
| Persistent panel | chrome.sidePanel |
| Build | Vite 8 (a single command, plugin `build/extension-plugin.ts`) |
| Testing | Vitest 5 (+ jsdom for the interface pages) |
| E2E Testing | playwright-core + the installed Chrome |
| Themes | system / light / dark: `color-scheme` + `light-dark()` |
| Languages | English, Russian (auto — from the browser language) |

WebAssembly is not needed in the first version, but the option is kept open for the future.

## 6. Project structure

Layers only depend “downwards”: `dsp` depends on nothing and runs in Node; `engine`
adds Web Audio; `background` and `offscreen` hold logic with injected
dependencies (`*-service.ts`, `*-host.ts`) plus thin files with chrome.* subscriptions;
`ui` holds the blocks shared by the popup, side panel and welcome page.

```text
audio-leveler/
├── build/extension-plugin.ts      # manifest, self-contained scripts, dist check
├── public/_locales/{en,ru}/       # extension name and description for Chrome
├── src/
│   ├── manifest.json              # the version is filled in from package.json at build time
│   ├── background/
│   │   ├── capture-service.ts     # start / stop / state, action queue
│   │   ├── router.ts              # message -> service method
│   │   ├── platform.ts            # offscreen document and storage.session on chrome.*
│   │   ├── onboarding.ts          # open the welcome page on install
│   │   └── index.ts               # chrome.* subscriptions (service-worker.js)
│   ├── offscreen/
│   │   ├── offscreen-host.ts      # capture + engine + distributing frames to clients
│   │   └── main.ts, index.html
│   ├── content/                   # media-change-detector (YouTube) + pure event logic
│   ├── dsp/                       # no Web Audio: analysis, leveler, compressor,
│   │   ├── analysis/              #   limiter, modes, session core (session-core.ts)
│   │   ├── processing/
│   │   ├── modes/
│   │   └── session-core.ts
│   ├── engine/                    # AudioContext, node graph, AudioWorklet processors, capture
│   ├── shared/
│   │   ├── i18n/                  # en.ts (reference), ru.ts, t(), applyI18n()
│   │   ├── storage.ts             # typed values in chrome.storage + subscriptions
│   │   ├── prefs.ts               # interface theme, language and accessibility
│   │   ├── settings.ts            # audio settings and normalisation
│   │   └── messages.ts, types.ts, constants.ts, serial-queue.ts
│   ├── ui/
│   │   ├── shell.ts               # applying and syncing theme, language, accessibility
│   │   ├── prefs-form.ts, footer.ts  # settings forms: compact (window footer) and full
│   │   ├── tour.ts                # step-by-step tour (highlight, dialog, keyboard)
│   │   ├── demo/demo-feed.ts      # demo stream for the tour: the real SessionCore on synthetic data
│   │   ├── announcer.ts           # screen reader announcements
│   │   ├── theme.ts, theme-init.ts  # appearance attributes, localStorage mirror, colours for canvas
│   │   ├── settings-binding.ts    # settings block <-> chrome.storage.local
│   │   ├── controls.ts, readouts.ts, loudness-graph.ts, chart-model.ts
│   │   ├── meter-client.ts, format.ts, lufs-input.ts, dom.ts
│   │   └── styles.css             # light-dark() for every colour
│   ├── popup/                     # index.html, popup-app.ts (logic, tour demo mode), main.ts
│   ├── welcome/                   # welcome and settings page: accessibility → tour → ready
│   └── sidepanel/                 # index.html, panel-app.ts, main.ts
├── tests/
│   ├── unit/                      # DSP, services, i18n, build, popup and panel in jsdom
│   └── helpers/                   # chrome.* fake, page environment
├── e2e/
│   ├── run.cjs + tests/           # controls, graph, the real AudioEngine in Chrome
│   ├── extension.mjs              # the whole built extension in Chrome
│   └── screenshots.mjs            # README screenshots on real capture
├── bench/                         # soak (hours of audio in Node) and DSP load
└── docs/screenshots/              # screenshots for README (npm run screenshots)
```

How to build, test and load the extension is described in [DEV.md](DEV.md).

## 7. Modes

All modes level **programs** between videos. They differ in how strongly the dynamics within a video are compressed.

| | Normal | Night | Maximum |
|---|---|---|---|
| Leveling between videos | yes | yes | yes |
| Program loudness window | 20 s | 30 s | 10 s |
| Compressor ratio | 1.5:1 | 3:1 | 5:1 |
| Compressor threshold (relative to the target loudness) | +0 LU | +1 LU | +2 LU |
| Compressor attack / release | 20 / 400 ms | 10 / 300 ms | 5 / 250 ms |
| Gain speed up / down (time constants) | 15 s / 3 s | 20 s / 1 s | 10 s / 0.5 s |
| Max gain up / down | +12 / −24 dB | +15 / −30 dB | +18 / −30 dB |
| Guard: headroom above the target before fast taming | 12 LU | 6 LU | 4 LU |
| Limiter ceiling (true peak) | −1 dBTP | −6 dBTP | −3 dBTP |
| **Dynamics preserved** (measured on synthetic audio, output / input LRA) | ≈ 77% | ≈ 53% | ≈ 45% |

The values are configurable (`src/dsp/modes/`) and were tuned experimentally; the measurements were made on a synthetic speech-like signal and need re-checking on real clips.

**Normal** — natural sound, moderate compression, smooth gain changes.

**Night** — the project's main mode. Loud excursions are compressed more noticeably, quiet parts are lifted by the overall gain, sudden loud sounds get a fast reaction and a smooth recovery, the peak ceiling is low. A shout is still louder than a whisper, but it won't wake anyone up.

**Maximum** — the most aggressive leveling. The goal of “keeping 30% of the dynamics” was not reached: with the threshold at the target level you cannot compress further than ≈ 40–45% without squashing the whole signal (see below).

### Compressor threshold and level trim

The compressor threshold is set **relative to the target loudness** and must be **at or above the target**. Compression lowers the program loudness at the output, and a slow trim loop on the output level (Program Leveler, `trim`) compensates for that. If the threshold is below the target, the compressor squashes almost the whole signal, each dB of trim raises the output by only 1/ratio dB, and the loop hits its limit: the mean reduction goes beyond 10 dB (measured with a threshold of −4…−8 LU: ratio 3–5 → trim 11.8 dB at the limit). That is why the mode thresholds are never negative.

## 8. Automatic gain control algorithm

The Program Leveler is the key component of the project.

1. Take an audio chunk and compute momentary and short-term LUFS (with K-weighting).
2. Apply gating: silence and pauses do not update the estimate.
3. Update the program loudness (a 10–30 s sliding window).
4. Compare with the target loudness and compute the required gain.
5. Limit the gain up and down.
6. Smooth the gain change (different rise and fall times).
7. If a video change or a seek is detected, turn on fast-lock for 3–5 seconds (following short-term), then smoothly return to slow mode.
8. Pass the gain to the audio graph.

These are kept strictly separate:

- **program loudness** → the slow loop (leveling between videos);
- **suddenly loud** (an ad without an event, a shout) → guard: a fast **separate** downward offset
  (0.15–0.3 s attack) that returns just as fast (2–3 s) once the loud part is over. The guard does not touch
  the slow program gain: otherwise a one-second shout would choke the sound for tens of seconds;
- **dynamics within a video** → the compressor (moderately, depending on the mode);
- **sudden peaks** → the limiter.

## 9. User interface

### 9.1. What the UI has

- ON/OFF.
- Mode selection (Normal / Night / Maximum).
- **Target loudness** (calibrated once; matches the user's usual system volume):
  a **slider** (−40…−5 LUFS, step 0.5) and a **text field**, linked together. A value can be
  typed or pasted into the field (`−23`, `−23,5`, `-14 LUFS`; a positive number is read
  as negative), ↑/↓ arrows change it by 0.5 (with Shift — by 0.1), with quick presets alongside:
  −14 (like YouTube) / −16 / −20 / −23 (EBU R128). While typing, only values within the
  allowed range are applied, so an intermediate “−2” on the way to “−23” does not change the loudness.
- Leveling intensity (how much of the dynamics within a video is preserved) — set by the mode.
- Maximum gain and the limiter ceiling are mode parameters (`src/dsp/modes/`).
- **Bypass** and “match loudness in bypass” (a fair A/B): with matching, bypass plays at the same
  program level but without the compressor; without matching — the sound as is, 0 dB gain.
- **Appearance** (at the bottom of the popup and side panel): theme “System / Light / Dark” and language
  “Auto / English / Русский”. The choice is shared by all pages and applies on the fly; the theme is applied
  before the first paint (no flash of a light background), and the graph repaints itself.
- **Accessibility** (the “Accessibility” button at the bottom of the window; it is also the extension's options page):
  text size 100 / 115 / 130 %, high contrast (dark text, visible borders, thick
  focus outline and graph lines), reduced motion (the graph updates once a second, no animations;
  “as in system” by default), colour-blind safe graph colours (Okabe–Ito), screen reader announcements
  of leveler state changes (aria-live, at most once every 4 s).
- **First run.** After installation a welcome page opens by itself: first the
  accessibility settings, then a tour of the window (the real popup on demo data, 10 steps,
  keyboard-operable), then “how to get started”. If the tour is skipped, the popup offers it on
  its first open; it can be replayed with the “Tour” button.

### 9.2. Scrolling loudness graph

Shows what the loudness looks like with and without the leveler. A shared time axis, a single view.

**Graph elements:**

1. **Grey line — input (“without the leveler”).** Short-term LUFS of the original signal.
2. **Coloured line — output (“with the leveler”).** Short-term LUFS after the whole chain.
3. **Dashed line — the target level.**
4. **Bottom strip — the applied gain (dB).**
5. **Vertical markers:** video change, seek, pause, limiter activity.

**How to read the graph when everything works:**

- the grey line jumps between videos (for example, −28 → −12 → −20 LUFS);
- the coloured line stays near the target line;
- within each video the coloured line follows the shape of the grey one (peaks and dips are preserved), only slightly smoothed. The graph is **not flat**; it is shifted towards the target.

**Metrics next to the graph:**

- integrated loudness per video: input → output (the output spread between videos is the project's key number);
- input and output LRA (how much of the dynamics is preserved);
- current gain and the number of limiter events.

**Window size:** 1 min / 5 min / 30 min.

**A/B comparison:** the Bypass button switches to the unprocessed sound. When switching, the bypass loudness is **matched** to the processed signal (loudness-matched A/B); otherwise the louder variant always seems better. Matching only affects listening, not the graph.

**Technical details:**

- The AudioWorklet analyzers produce measurements at ~10 Hz.
- The history ring buffer (~30 min) lives in the **Offscreen Document**, not in the popup. When the popup or side panel opens, it receives the history first and then the updates.
- For continuous monitoring there is the **side panel**; the popup has a compact version.
- Rendering uses Canvas 2D and `requestAnimationFrame`, only while the panel is visible.

### 9.2.1. Later

- Measurement history across sessions.
- Per-site settings.
- User profiles.
- Automatic activation on selected sites.

## 10. Development plan

### Stage 1. Basic infrastructure

- Project, TypeScript, Vite, Manifest V3.
- Service Worker, Offscreen Document.
- Capturing tab audio and routing it back to the output.

**Result:** the extension captures YouTube audio and plays it back without noticeable changes.

### Stage 2. Audio graph and measurements

- AudioContext, AudioWorklet.
- RMS, Peak.
- Building the processing graph.
- Analyzers at the input and output.

**Result:** the signal is analysed in real time.

### Stage 3. LUFS measurements

- K-weighting.
- Momentary / Short-term / Program loudness.
- Absolute and relative gating.
- LRA.

**Result:** a reliable estimate of perceived loudness and dynamic range. Needed before the AGC, because the whole leveler relies on these measurements.

### Stage 4. Program Leveler

- A slow loop on program loudness.
- Different gain rise and fall times.
- Gain limits.
- Freezing the gain during pauses (gating).
- Fast-lock and the Media Change Detector.

**Result:** different videos arrive at a single target level, with the dynamics within each video preserved.

### Stage 5. Compressor and limiter

- Gentle compression per mode.
- Peak limiting, clipping protection.
- Coordination with the Program Leveler.

**Result:** stable loudness with controlled dynamics compression.

### Stage 6. History and graph

- History Buffer in the Offscreen Document.
- Canvas graph (input, output, target, gain, markers).
- Per-video statistics (input → output, LRA).
- Side panel, a mini graph in the popup.
- Loudness-matched Bypass.

**Result:** the user sees how the leveling works.

### Stage 7. Interface and settings

- Popup, mode selection.
- Target loudness calibration.
- Saving the configuration.

**Result:** full user control.

### Stage 8. Testing and optimisation

- Different kinds of material, sudden jumps, long playback.
- Switching between videos, pause and resume, seeking.
- CPU and memory.
- No clipping or clicks.
- Automated dynamics tests (section 11).

**Result:** the first stable version.

## 11. Dynamics testing

Synthetic files: speech with whispers and shouts at −30 LUFS and at −10 LUFS. Run through `OfflineAudioContext`. Checks:

1. The integrated output loudness of the two files differs by at most 1.5 LU (leveling between videos).
2. The “shout minus whisper” difference at the output is at least a given share of the input one (depending on the mode; at least ~80% in Normal). The dynamics are not flattened.
3. There is no gain jump after a pause.
4. After a video change the loudness settles within 5 s.
5. The output does not exceed the limiter ceiling.

## 12. MVP definition of done

- [ ] The extension installs in Chrome.
- [ ] Processing can be turned on and off.
- [ ] YouTube audio is captured without losing playback.
- [ ] The processed audio is routed back to the audio output.
- [ ] Perceived loudness (LUFS) and LRA are measured.
- [ ] The Program Leveler works in real time.
- [ ] On a sequence of 3 videos of different loudness the output differs by at most ±2 LU.
- [ ] Output LRA in Normal keeps at least 70% of the input (the dynamics are not flattened).
- [ ] A shout in a quiet clip stays clearly louder than normal speech.
- [ ] There is no loudness jump after a pause.
- [ ] After a video change the loudness settles within ≤5 s.
- [ ] The compressor moderately reduces the dynamic range depending on the mode.
- [ ] The limiter limits peaks.
- [ ] The scrolling graph shows input, output, target and gain.
- [ ] Per-video statistics (input → output).
- [ ] Bypass with loudness matching for a fair comparison.
- [ ] The UI has no output volume slider, only the target loudness (calibration).
- [ ] There is a night mode.
- [ ] No noticeable clicks, distortion or instability.
- [ ] Processing happens locally.

## 13. Future possibilities

- Other video platforms and audio sources.
- Advanced DSP, frequency-dependent compression.
- Automatic speech / music detection.
- Adaptive profiles and user presets.
- Per-site settings.
- Custom algorithms in WebAssembly.
- Remembering the loudness of known videos.

## 14. Technical constraints and risks

1. **Browser limitations.** Audio capture needs permissions and management of the tab lifecycle. The specifics of Manifest V3 and the Offscreen Document must be taken into account.
2. **Processing latency.** Heavy computation must not run on the main UI thread. Analysis happens in an AudioWorklet.
3. **Processing quality.** Excessive compression creates audible artefacts, boosts background noise and makes the sound less natural.
4. **Perceived loudness estimation.** RMS is not enough. K-weighting, gating and temporal loudness models are needed.
5. **Hearing safety.** Limiting the digital level does not guarantee a safe physical volume: that depends on the headphones, the amplifier and the acoustics.
6. **Audio session lifecycle.** Correct handling of tab closing, navigation, extension restarts and capture stopping.
7. **Detecting video changes.** YouTube's SPA navigation does not always reload the page. The detector must rely on `<video>` events and `src` changes.
8. **Graph load.** Rendering only while the panel is visible; the history lives in a bounded buffer.

## 15. Development principles

- Audio processing is separated from the user interface.
- Algorithms are independent of each other; DSP components can be replaced.
- A minimum of third-party dependencies.
- TypeScript for the core logic.
- Unit tests of the algorithms on synthetic signals.
- Predictable and reproducible results.
- Configurable parameters instead of hard-coded values.
- Performance measured on real audio streams.

## 16. The project's main task

Build a leveler that evens out **program loudness** rather than smoothing the sound. The user sets a comfortable volume once, and from then on the extension keeps it for any video without turning the live dynamics within a clip into a flat line.

## 17. Verification results (stage 7)

Everything below was obtained on a synthetic speech-like signal (phrases, pauses, shouts +10…15 LU, videos at
−42…−8 LUFS, ads, seeks, player stops, mode and bypass changes) through the **real DSP and session
core**; the browser part ran in real Chromium with AudioWorklet. At that stage the Chrome extension as a whole
(tabCapture, side panel) had not been run; since then it is covered by `npm run e2e:ext` and `npm run screenshots`
(real tab capture in Chrome, see [DEV.md](DEV.md)).

| What was checked | Result |
|---|---|
| DSP load (Node, 48 kHz, stereo) | ≈ 3.5–3.7% of one core for the whole chain (2 analyzers, compressor, limiter); 0.09 ms out of 2.67 ms per quantum |
| Continuous operation | 90 min of a chaotic scenario: 54,000 frames without gaps, no NaN, no gain jumps > 1.5 dB per 100 ms |
| Limiter ceiling | never exceeded in any run (≈ 4.5 h of audio in total) |
| Memory | JS heap 4.3 → 4.5 MB over 90 min; history, events and the video archive do not grow |
| Real time in Chromium | 100 s scenario: 0 dropped frames, heap 0.7 → 0.8 MB, 25 start/stop cycles without leaks |
| Per-video accuracy (calm scenario, 10 videos per mode, target −20) | Normal: mean 0.37 / max 0.80 LU; Night: 0.76 / 1.61 LU; Maximum: 0.77 / 1.06 LU |

**What the verification found, and what was fixed:** the output-based trim “overshot” after a new video and hit
its limit in Night/Maximum; the guard choked the sound for tens of seconds after a shout; the measurement window was
101.3 ms instead of 100 ms; turning on mid-video took 15–20 s to level; two simultaneous `start()` calls
left an extra pipeline behind (a doubled stream of frames).

**Known limitations:**
- Program loudness is a mean of powers (as in BS.1770). Rare loud events (a shout, applause,
  gunshots) raise it and lower the overall gain for the length of the window (up to ≈ 3 dB with a +14 LU shout every 20 s).
  That is how the standard behaves, but for speech a more robust (percentile-based) estimate is possible.
- Videos that need a boost above the mode's limit (+12 / +15 / +18 dB) do not reach the target: this protects
  against amplifying noise.
- The audio thread load in the browser has not been measured directly (`AudioContext.renderCapacity` is not
  available in the test Chromium); the Node estimate is a few percent of one core.
