# Rhythm Trainer

## v7 — Audio timing diagnosis and screen wake lock

### Playing a physical keyboard

- MIDI note-on events still use their original browser timestamp and are scored immediately. **MIDI monitor sound** in MIDI settings is now off by default: a keyboard with local audio no longer triggers a second, delayed browser tone. A silent MIDI controller can opt in. **Tap sound (touch / computer)** remains independent and on by default.
- To test synchronization with an audible keyboard, select the RH quarter-note preset, enable the metronome, turn off **Suono note** (reference-note audio), leave MIDI monitor off and MIDI timing correction at 0. Play steady quarter notes against the audible click for 20–32 taps.
- Open **Timing diagnostics** during playback or after Stop. The recent raw MIDI timing median is the signed median of up to 32 uncorrected offsets from the nearest expected onset; positive means late. MAD (median absolute deviation) measures the spread. This includes the player's timing and hardware/browser timing; it is not a measurement of physical MIDI or audio latency. Use simple quarter notes, not a dense score, for comparison. A MIDI correction changes scoring only; it cannot speed up an audible tone.
- Audio timing diagnostics show reported base and device output latency (partial if only one is exposed), estimated render lead from the output timestamp, and the requested audio profile. The metronome is now scheduled 250 ms ahead to tolerate main-thread stalls; this does not add 250 ms to live MIDI audio or alter musical onset times.
- **Minimum audio latency (5 ms request)** in Tempo & playback settings is an optional numeric Web Audio latency hint. Stop before changing it; the next Start creates a new context. The browser may ignore this request or choose a larger buffer. If the sound crackles or is unstable, turn the option off to return to the standard interactive profile. A numerical hint rejected at construction falls back to interactive. Use wired USB MIDI, internal or wired speakers/headphones rather than Bluetooth audio. A silent controller whose sound must be produced by the tablet remains subject to audio output buffering.

### Keeping the tablet screen on

**Keep screen awake** is enabled by default in the transport bar while the app is visible, including pauses between exercises. It uses the browser's Screen Wake Lock API (HTTPS/localhost; supported browsers only). The status indicates whether the request succeeded. The lock is released when the setting is unchecked, the page becomes hidden, or the component is removed, and is reacquired when the page becomes visible again. If the system revokes or refuses it, use **Retry** or change the device's battery/power settings. No hidden video, background audio workaround or periodic forced retry is used. Disable the option when not needed to save battery. The browser/OS can still refuse or revoke a lock; physical screen timeout and end-to-end keyboard audio latency require testing on the target device.

### Validation and deployment

50 Node tests pass (the previous 39 plus 11 new timing and wake-lock tests). Offline Chromium integration using React 19.1.1 and transpiled JSX tested simulated wake-lock acquisition, disable, visibility changes, revocation/retry, MIDI scoring with monitor off, monitor opt-in, live diagnostics, and switching between the 5 ms request and interactive audio contexts. MIDI and wake-lock hardware were simulated; no physical tablet or keyboard was available. The exact locked npm dependencies could not be installed (registry DNS/network unavailable), so Vite build and ESLint must still pass in GitHub Actions. No new dependencies or changes to the existing repository-root GitHub Pages workflow are needed. Apply to the same application directory as v6.


## v6 — Low-latency playback and MIDI feedback

- Playback no longer re-renders the React editor on every beat, note highlight or MIDI message. Each input is scored immediately using its original event timestamp; the feedback layer batches display updates on the next animation frame. A delayed JS callback does not change a valid event's timestamp.
- The playhead uses a compositor-friendly pixel transform, a lightly stabilized audio output clock, and a continuous synchronized scroll position. Smoothing is visual only; scoring, beat indications and cycle boundaries use the unfiltered output clock. Track dimensions are cached and refreshed on resize, not measured on each frame.
- Large scores are grouped into small viewport chunks. Only groups near the visible area are laid out during playback; all groups are restored on Stop. The complete score and all onsets remain in the timing engine throughout playback. To bound DOM growth, each hand displays at most its most recent 2048 tap markers in the current cycle; cumulative scoring counts every tap.
- The AudioContext explicitly requests interactive latency (the browser chooses the actual buffering). Short monitoring sounds are prepared before playback, with a 1 ms attack. Each incoming tap starts a buffer source immediately, independently of the metronome's lookahead scheduler. **Tap sound** in Tempo & playback settings can be disabled when using a keyboard's own audio; metronome, reference sounds and scoring remain independent.
- **MIDI dispatch** next to the last received note reports the time from the browser's event timestamp to the callback, plus the peak since connecting. **Timing diagnostics** reports frame rate, longest recent frame and the browser's estimated audio output latency. These are diagnostic components, not measurements of full physical keyboard-to-speaker latency. The existing MIDI timing correction still subtracts an optional offset from the score only; it does not reduce real delay.
- Prefer wired USB MIDI and wired audio or the device's speakers. Bluetooth audio, OS/driver buffers, the physical keyboard and the display refresh rate can add latency which the website cannot eliminate.

### Validation and deployment

39 Node tests pass (the previous 32 plus seven timing/audio/viewport tests). Offline Chromium tests with the available React 19.1.1 runtime cover touch and mouse editing, MIDI routing/hot-plug, a burst of 100 note-on events, loop marker clearing, cumulative totals, count-in exclusion, monitor muting, automatic non-loop stop and restoration of a 1200-note editor. A four-second synthetic comparison (820 x 1180 viewport, 1200 sixteenth notes, 4x CPU throttling, rapid simulated MIDI) measured about 11 fps for v5 and 35 fps for v6; this is a stress-test comparison, not a physical tablet or MIDI latency measurement. The exact npm dependency cache is incomplete in the review environment, so the declared Vite production build and ESLint must still pass in GitHub Actions. No physical MIDI device was available for testing.

Apply the update to the same application directory as v5. Keep the existing repository-root GitHub Pages workflow unchanged. Dependencies and lockfile resolutions are unchanged; only the project version is incremented. Exported JSON and saved library IDs remain compatible.


## v5 — Tablet and MIDI input

### MIDI practice

- Open the app over HTTPS (GitHub Pages already provides HTTPS), or localhost. Plug in a USB MIDI keyboard or connect a Bluetooth MIDI controller supported by the operating system/browser.
- Press **Connect MIDI** and allow access. The status shows detected devices; the latest note displays its note name, MIDI number, channel, velocity and assigned hand even before playback.
- Open **MIDI settings** to select a device and choose keyboard split, left hand only, right hand only, or channel 1 = RH / channel 2 = LH. The default split is MIDI 60 (C4): lower notes = LH, C4 and above = RH. Use **Learn split** to select the first right-hand note by playing it, or move the slider.
- Press **Start** to practice. Each Note On with nonzero velocity scores one tap for its assigned hand. Note Off, zero-velocity Note On, pedals, pitch bend and MIDI clock are ignored. A chord currently counts one tap per Note On, not one tap per chord. MIDI feedback uses the existing synthesized tap sounds, not a sampled piano instrument.
- The timing uses the MIDI event timestamp and the output audio clock where available. The optional correction slider compensates remaining latency; positive values subtract delay from the recorded tap.
- Devices are refreshed automatically after connection/disconnection. If no device appears, check OS MIDI/USB support, the cable/adapter and site permissions. The app cannot detect a device the browser does not expose.
- Web MIDI is supported on Chrome for Android and supported desktop browsers. Safari on iPad/iPhone has no native Web MIDI support; a separate compatible MIDI bridge/browser is necessary. Touch pads and keyboard input remain available without MIDI.

### Tablet editor

The palette sits directly above the two staff rows. Touch, mouse and pen use Pointer Events with pointer capture. Drag a symbol to a hand, or tap a palette symbol and tap the desired position; **+ RH** / **+ LH** append the selected symbol. To move an existing note, drag it within its own staff; to remove it, select it and press **Delete note**, or drag it to that target. Releasing outside the staff and delete target cancels safely. **Pan / scroll** and the left/right arrows allow horizontal navigation; both tracks stay aligned. Dragging near the edge scrolls the score automatically. Starting playback hides the editing tools and enables the two touch practice pads; settings remain in the collapsible section above the editor.

### Deployment

This update is applied to the application directory (the same root as v3, containing `src/` and `package.json`). In the nested Git repository used for GitHub Pages, this directory is `rtmtrn/`. Keep the working repository-root `.github/workflows/deploy.yml` unchanged. The dependency list and lock resolutions are unchanged. Run `npm test`, `npm run lint`, `npm run build`, then commit and push to the existing branch. GitHub Actions performs the usual deployment.


A React + Vite rhythm trainer with a two-hand rhythm editor, Web Audio metronome,
looping playback, keyboard tap feedback, and JSON import/export.

## Run locally

Use Node.js 22.12 or newer (or Node.js 20.19 or newer in the 20.x series).

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. Space starts/stops playback when focus is
outside an input or button; T taps the left hand and N taps the right hand.
Drag symbols from the palette to add them to a staff. Drag an existing symbol
within its staff to reorder it. Drop it elsewhere on the page to delete it;
cancelling a drag or dropping on the opposite staff does not delete it.

```sh
npm test       # Node's built-in test runner; no npm dependencies required
npm run lint   # requires npm ci
npm run build  # requires npm ci
```

## Version 0.0.1 / v2 review

- Replaced the shared mutable loop origin with a fixed, audio-clock-driven timeline.
- Both hands repeat together at full-bar boundaries, including silent tails.
- Non-looping playback stops at the actual end of the complete partition, not the last note onset of either hand.
- Count-in is a separate one-shot timeline. Scoring excludes the count-in and nonexistent repeat cycles. Beat numbering restarts with each new partition cycle.
- Stop cancels queued/active audio. Zero volume is valid, and master volume applies to metronome, notes and tap sounds.
- The playhead and highlights use the audio clock independently of the scheduler. Hidden-tab delays skip stale audio instead of replaying it in a burst.
- Added strict JSON validation (existing v1 files and supported legacy aliases remain compatible). Invalid imports leave the current partition untouched. Time signatures are limited to the UI's supported 2/4–7/4, imports to 2 MB, and each hand to 4096 symbols.
- Browser storage access is guarded. If existing data is unreadable or contains invalid records, recoverable entries remain available in memory and the original stored value is not overwritten.
- Drag/reorder positioning, cancelled drags, cross-hand drops, playback editing guards, keyboard repeats and shortcuts in editable fields are handled safely.
- The mixed 4/4 preset now contains four actual beats. Displayed duration reflects shared full bars rather than the sum of both hands. Live feedback is no longer clipped in narrow control panels.
- Removed unused canvas-based timing code; the existing DOM staff remains the display implementation.

The scoring model is intentionally unchanged in scope: percentages measure recorded taps against the nearest expected onset, not missed notes or one-to-one note completion. The original interface style and dependency versions have been retained.

## Validation performed

- 19 automated Node.js tests: JSON validation, legacy compatibility, corrupted storage, note/rest onsets, equal/unequal hand durations, single-pass and repeat scheduling, count-in, delayed scheduler recovery, timing thresholds, reorder, zero volume and cancellation.
- JSX syntax/transpilation checked with the locally installed TypeScript compiler.
- Chromium smoke tests with a locally available React 19.1.1 runtime and transpiled JSX: repeated two-hand playback, full-duration single pass, count-in, zero volume, locked controls, invalid import, save/delete, drag reorder/deletion/cancellation, recovery of corrupt storage, responsive readouts at 320/390/1024/1280 px; no uncaught browser errors. Storage was mocked and drag events were synthesized for these isolated browser tests.
- The exact dependency installation, Vite production build and ESLint run could not be completed because the review environment could not resolve the npm registry (EAI_AGAIN). Run `npm ci`, `npm run lint` and `npm run build` in the normal development environment. The browser test runtime is not included in the project archive and does not replace the declared React 19.2 dependencies.

## Version 0.0.3 / v3

### Symbols and timing

- The palette is divided into Notes, Dotted, Rests and Triplets. The complete eighth-note triplet is one draggable block: three distinct strikes in one quarter-note beat. Individual triplet notes and rests can also be combined, and quarter-note (two beats per group) and sixteenth-note (half a beat per group) triplets are available.
- Standard notes and rests from whole to sixty-fourth, single- and double-dotted notes, dotted rests, and the previous half-plus-eighth tied note are supported. Tuplet labels are exact fractions. This is a rhythm editor, not full music engraving; arbitrary ties, arbitrary tuplets and non-quarter-note meters are not implemented.
- Integer ticks (192 per quarter-note beat) eliminate accumulated fractional errors. Triplet groups emit three independent audible/scored strikes. Short sounds adapt to symbol duration so rapid subdivisions remain distinct.
- Existing version-1 JSON files and saved rhythms retain their original IDs. New symbol IDs are accepted; a v2 installation cannot interpret these new IDs. Storage is browser-origin-specific, so export JSON before moving a library from localhost to GitHub Pages.

### Editor and long partitions

- Vector notation is independent of music fonts. Both tracks share a scale based on their shortest symbol; the minimum cell width is at least 30 px (larger for groups and dotted symbols). Longer scores scroll horizontally rather than shrinking note symbols.
- Drag insertion has a separate cyan marker snapped to the actual insertion boundary. The marker stays visible at the viewport edge if the boundary is offscreen. Near either edge, drag auto-scroll keeps the two hands aligned. Edits preserve the visible position; loading or clearing a score resets it.
- Bar lines use a repeating CSS background rather than thousands of individual elements. Onset scoring uses binary search. A grouped triplet renders its three strikes at equal thirds of its staff cell.

### GitHub Pages deployment

1. Commit and push the source files, including `.github/workflows/deploy.yml`, to the repository.
2. In GitHub, open **Settings > Pages > Build and deployment > Source** and select **GitHub Actions**. Enable Pages for the repository if needed.
3. Push to the default branch (or run the workflow manually on it). The workflow installs locked dependencies with `npm ci`, runs `npm test` and `npm run lint`, creates the production site with `npm run build`, and publishes only `dist/`. Pull requests are validated but never published. The workflow reports the deployed URL in the `github-pages` environment.

Vite uses a relative base (`./`) so the app works under a GitHub project subpath or a custom domain without editing a repository name into the configuration. There is no backend, secret, CDN font or runtime asset server. The GitHub Actions references are pinned to commit SHAs; Node 22 and npm caching are configured. `node_modules` and `dist` should not be committed.

### v3 validation

- 26/26 automated Node tests passed, including long exact ternary partitions, three-strike scheduling, fractional rests, all new JSON IDs, short-note spacing and 64th-note scheduling at maximum tempo.
- JSX transpilation succeeded. Offline Chromium tests using local React 19.1.1 exercised the triplet preset, actual playback clock, keyboard taps, import of a long score, note cell/glyph sizes, synchronized scroll, native drag/drop with edge scrolling, marker cleanup and mobile-width layout.
- The exact npm dependency installation is still blocked by npm registry DNS resolution (`EAI_AGAIN`) in the review environment; the declared React 19.2/Vite production build and ESLint could not be verified here. GitHub Actions must complete successfully before publication. No deployment to an actual repository has been performed.
