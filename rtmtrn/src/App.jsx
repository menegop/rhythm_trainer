import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  NOTE_LIBRARY, STORAGE_KEY, MAX_NOTES_PER_HAND, isRestId, onsetsBeats,
  parseJson, normalizePartition, readLibrary, buildTimeline, collectDueEvents,
  playbackPosition, scoreTap, insertionIndexForBeat, moveSequenceItem,
  beatsToTicks, ticksToBeats, sequenceBeats, partitionDurationBeats, staffPixelsPerBeat, insertionBeatForIndex, formatBeats,
} from "./rhythm.js";
import { playTone, cancelTones, prepareTapSound, playTapSound, createPracticeAudioContext, shouldMonitorTap } from "./audio.js";
import NoteGlyph from "./NoteGlyph.jsx";
import MidiPanel from "./MidiPanel.jsx";
import WakeLockControl from "./WakeLockControl.jsx";
import { eventAudioTime, estimatedOutputLatency, outputClockLeadMs, createTimingOffsetTracker } from "./midi.js";
import { createPlaybackFeedback, createVisualClock, cursorPosition, followScrollPosition, viewportChunks } from "./livePlayback.js";
import "./App.css";

// ============================
// Data model
// ============================
const RHYTHM_PRESETS = [
  {
    id: "preset_quarters_4_4",
    name: "4/4 — 4× ♩ (RH)",
    beatsPerBar: 4,
    seqR: ["quarter", "quarter", "quarter", "quarter"],
    seqL: [],
  },
  {
    id: "preset_eighths_4_4",
    name: "4/4 — 8× ♪ (RH)",
    beatsPerBar: 4,
    seqR: Array.from({ length: 8 }).map(() => "eighth"),
    seqL: [],
  },
  {
    id: "preset_mixed_4_4",
    name: "4/4 — ♩ + ♪ + ♪ + ♩ + ♩ (RH)",
    beatsPerBar: 4,
    seqR: ["quarter", "eighth", "eighth", "quarter", "quarter"],
    seqL: [],
  },
  {
    id: "preset_sixteenths_4_4",
    name: "4/4 — 16× 𝅘𝅥𝅯 (LH)",
    beatsPerBar: 4,
    seqR: [],
    seqL: Array.from({ length: 16 }).map(() => "sixteenth"),
  },
  {
    id: "preset_triplets_4_4",
    name: "4/4 — RH triplets + LH quarters",
    beatsPerBar: 4,
    seqR: Array(4).fill("triplet_eighth_group"),
    seqL: Array(4).fill("quarter"),
  },
  {
    id: "preset_both_4_4",
    name: "4/4 — RH quarters + LH halves",
    beatsPerBar: 4,
    seqR: ["quarter", "quarter", "quarter", "quarter"],
    seqL: ["half", "half"],
  },
];

// ============================
// Small helpers
// ============================
function uid() {
  // crypto.randomUUID is great but not guaranteed everywhere
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isTypingInField(target) {
  return target instanceof Element && Boolean(target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
}

// Find the current symbol, including rests and the silent tail, in a sorted hand timeline.
function currentUidAt(events, offset) {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (events[mid].offset <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo ? events[lo - 1].uid : null;
}

// ============================
// Timing / scoring constants
// ============================
const SCHED_LOOKAHEAD_MS = 25;
// Schedule predictable beats early to absorb main-thread stalls. This does
// not add latency to MIDI taps: live monitor audio is never queued here.
const SCHEDULE_AHEAD_SEC = 0.25;

const TEMPO_PRESETS = [
  { id: "largo", label: "Largo", bpm: 50 },
  { id: "adagio", label: "Adagio", bpm: 66 },
  { id: "andante", label: "Andante", bpm: 84 },
  { id: "moderato", label: "Moderato", bpm: 108 },
  { id: "allegro", label: "Allegro", bpm: 132 },
  { id: "presto", label: "Presto", bpm: 168 },
];

// ============================
// Main App
// ============================
export default function App() {
  // --- user controls
  const [bps, setBps] = useState(2); // beats per second
  const [vol, setVol] = useState(0.6);
  const [beatsPerBar, setBeatsPerBar] = useState(4); // e.g. 4/4, 3/4 (denominator fixed to 4)
  const [loop, setLoop] = useState(true);
  const [metronome, setMetronome] = useState(true);
  const [tempoPresetId, setTempoPresetId] = useState("custom");
  const [showPlayhead, setShowPlayhead] = useState(true);
  const [countInBar, setCountInBar] = useState(false);

  // --- rhythm library
  const [rhythmName, setRhythmName] = useState("");
  const [paletteCategory, setPaletteCategory] = useState("notes");
  const [library, setLibrary] = useState(() => readLibrary(() => window.localStorage));
  const savedRhythms = library.rhythms;

  const defById = useMemo(() => {
    const m = new Map();
    for (const n of NOTE_LIBRARY) m.set(n.id, n);
    return m;
  }, []);

  const buildSeqFromIds = useCallback(
    (ids) => {
      const arr = Array.isArray(ids) ? ids : [];
      const out = [];
      for (const noteId of arr) {
        const def = defById.get(noteId);
        if (!def) continue;
        out.push({ uid: uid(), id: def.id, name: def.name, beats: def.beats });
      }
      return out;
    },
    [defById]
  );

  function persistLibrary(rhythms) {
    let warning = library.warning;
    const writable = library.writable;
    if (writable) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rhythms));
        warning = "";
      } catch {
        warning = "Could not save library to browser storage. Edits are temporary.";
      }
    }
    setLibrary({ rhythms, writable, warning });
  }

  function loadRhythm(rhythm) {
    if (isPlayingRef.current) return;
    const partition = normalizePartition(rhythm);
    if (!partition) return;
    resetStaffView();
    setBeatsPerBar(partition.beatsPerBar);
    setSeqR(buildSeqFromIds(partition.seqR));
    setSeqL(buildSeqFromIds(partition.seqL));
    resetFeedback();
  }

  function exportCurrentPartitionJson() {
    if (isPlayingRef.current) return;

    const snapshot = {
      version: 1,
      beatsPerBar: Math.max(1, Math.floor(beatsPerBar || 4)),
      seqR: seqR.map((x) => x.id).filter(Boolean),
      seqL: seqL.map((x) => x.id).filter(Boolean),
      exportedAt: new Date().toISOString(),
    };

    const json = JSON.stringify(snapshot, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = `rtmtrn-partition-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();

    window.setTimeout(() => URL.revokeObjectURL(url), 1000);

    setJsonIoMsg("Exported JSON.");
  }

  async function onImportJsonFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || isPlayingRef.current) return;
    const request = ++importRequestRef.current;
    const playbackGeneration = startGenerationRef.current;
    setJsonIoMsg("");
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error("File too large (maximum 2 MB).");
      const parsed = parseJson(await file.text());
      if (request !== importRequestRef.current) return;
      if (isPlayingRef.current || startGenerationRef.current !== playbackGeneration) {
        setJsonIoMsg("Import cancelled: playback started.");
        return;
      }
      const partition = normalizePartition(parsed);
      if (!partition) {
        setJsonIoMsg("Import failed: unsupported format, time signature or note ID.");
        return;
      }
      resetStaffView();
      setBeatsPerBar(partition.beatsPerBar);
      setSeqR(buildSeqFromIds(partition.seqR));
      setSeqL(buildSeqFromIds(partition.seqL));
      resetFeedback();
      setJsonIoMsg("Imported.");
    } catch (error) {
      if (request === importRequestRef.current) {
        setJsonIoMsg(`Import failed: ${error.message || "invalid JSON"}`);
      }
    }
  }

  function saveCurrentRhythm() {
    const name = rhythmName.trim();
    if (!name) return;
    if (seqR.length === 0 && seqL.length === 0) return;
    if (isPlayingRef.current) return;

    const snapshot = {
      id: uid(),
      name,
      beatsPerBar: Math.max(1, Math.floor(beatsPerBar || 4)),
      seqR: seqR.map((x) => x.id).filter(Boolean),
      seqL: seqL.map((x) => x.id).filter(Boolean),
      createdAt: Date.now(),
    };

    persistLibrary([snapshot, ...savedRhythms]);
    setRhythmName("");
  }

  function deleteSavedRhythm(rhythmId) {
    if (isPlayingRef.current) return;
    persistLibrary(savedRhythms.filter((r) => r.id !== rhythmId));
  }

  // --- sequences
  const [seqR, setSeqR] = useState([]); // right hand (treble clef)
  const [seqL, setSeqL] = useState([]); // left hand (bass clef)

  const totalBeatsR = useMemo(() => sequenceBeats(seqR), [seqR]);
  const totalBeatsL = useMemo(() => sequenceBeats(seqL), [seqL]);

  // --- playback UI
  const [isPlaying, setIsPlaying] = useState(false);
  const [noteSoundEnabled, setNoteSoundEnabled] = useState(true);
  const [tapSoundEnabled, setTapSoundEnabled] = useState(true);
  const [minimumAudioLatency, setMinimumAudioLatency] = useState(false);
  const editorRef = useRef(null);
  const feedbackRef = useRef(null);

  // --- drag UI
  const [dropOverR, setDropOverR] = useState(false);
  const [dropOverL, setDropOverL] = useState(false);

  const [dragState, setDragState] = useState(null);
  const [selectedSymbol, setSelectedSymbol] = useState(null);
  const [selectedItem, setSelectedItem] = useState(null);
  const [panMode, setPanMode] = useState(false);
  const gestureRef = useRef(null);
  const dragGhostRef = useRef(null);
  const trashRef = useRef(null);

  const importJsonInputRef = useRef(null);
  const [jsonIoMsg, setJsonIoMsg] = useState("");

  const audioCtxRef = useRef(null);
  const audioProfileRef = useRef(null);
  const activeTonesRef = useRef(new Set());
  const schedulerTimerRef = useRef(null);
  const isPlayingRef = useRef(false);
  const startGenerationRef = useRef(0);
  const importRequestRef = useRef(0);
  const sessionRef = useRef(null);
  const [playbackError, setPlaybackError] = useState("");

  const staffScrollRRef = useRef(null);
  const staffScrollLRef = useRef(null);
  const isSyncingStaffScrollRef = useRef(false);
  const scrollGeometryRef = useRef(null);
  const pendingScrollAnchorRef = useRef(null);
  const insertionCursorRRef = useRef(null);
  const insertionCursorLRef = useRef(null);
  const dragFrameRef = useRef(0);
  const timelineCursorRRef = useRef(null);
  const timelineCursorLRef = useRef(null);

  // ============================
  // Derived
  // ============================
  const bpm = useMemo(() => Math.round(bps * 60), [bps]);
  const secondsPerBeat = useMemo(() => 1 / Math.max(0.0001, bps), [bps]);

  const durationBeats = useMemo(() => partitionDurationBeats(seqR, seqL, beatsPerBar), [seqR, seqL, beatsPerBar]);
  const barsCount = durationBeats / beatsPerBar;
  const pixelsPerBeat = useMemo(() => staffPixelsPerBeat(seqR, seqL), [seqR, seqL]);
  const staffTrackMinWidth = Math.ceil(durationBeats * pixelsPerBeat);

  // Both tracks have identical geometry. Synchronize by pixels, never by ratio.
  useEffect(() => {
    const elR = staffScrollRRef.current;
    const elL = staffScrollLRef.current;
    if (!elR || !elL) return;
    function sync(from, to) {
      if (isSyncingStaffScrollRef.current) return;
      const left = from.scrollLeft;
      const geometry = scrollGeometryRef.current;
      // A playback frame already moved both tracks together.
      if (isPlayingRef.current && geometry && Math.abs(geometry.left - left) < 0.5) return;
      if (Math.abs(to.scrollLeft - left) > 0.5) {
        isSyncingStaffScrollRef.current = true;
        to.scrollLeft = left;
        isSyncingStaffScrollRef.current = false;
      }
      if (geometry) geometry.left = left;
    }
    const onScrollR = () => sync(elR, elL);
    const onScrollL = () => sync(elL, elR);
    elR.addEventListener("scroll", onScrollR, { passive: true });
    elL.addEventListener("scroll", onScrollL, { passive: true });
    return () => {
      elR.removeEventListener("scroll", onScrollR);
      elL.removeEventListener("scroll", onScrollL);
    };
  }, []);

  // Preserve the beat at the left of the viewport when the score grows or zoom changes.
  // A drop can instead anchor the actual insertion point under the pointer.
  useLayoutEffect(() => {
    const elR = staffScrollRRef.current;
    const elL = staffScrollLRef.current;
    if (!elR || !elL) return;
    const width = elL.firstElementChild.getBoundingClientRect().width;
    const previous = scrollGeometryRef.current;
    const anchor = pendingScrollAnchorRef.current;
    pendingScrollAnchorRef.current = null;
    if (previous && previous.width > 0 && width > 0 && !isPlayingRef.current) {
      const beat = anchor ? anchor.beat : previous.left / previous.width * previous.duration;
      const x = beat / durationBeats * width - (anchor?.viewportX ?? 0);
      elL.scrollLeft = Math.max(0, x);
      elR.scrollLeft = elL.scrollLeft;
    }
    scrollGeometryRef.current = { width, viewport: elL.clientWidth, duration: durationBeats, left: elL.scrollLeft };
    // Refresh the geometry when the viewport changes, including mobile resizing.
    const observer = new ResizeObserver(() => {
      const geometry = scrollGeometryRef.current;
      if (!geometry || geometry.width <= 0) return;
      const newWidth = elL.firstElementChild.getBoundingClientRect().width;
      const viewport = elL.clientWidth;
      if (newWidth <= 0 || (newWidth === geometry.width && viewport === geometry.viewport)) return;
      if (!isPlayingRef.current) {
        const beat = geometry.left / geometry.width * geometry.duration;
        elL.scrollLeft = Math.max(0, beat / geometry.duration * newWidth);
        elR.scrollLeft = elL.scrollLeft;
      }
      scrollGeometryRef.current = { ...geometry, width: newWidth, viewport, left: elL.scrollLeft };
    });
    observer.observe(elL);
    observer.observe(elL.firstElementChild);
    return () => observer.disconnect();
  }, [staffTrackMinWidth, durationBeats]);

  const layoutForSequence = useCallback(
    (seq) => {
      let tickCursor = 0;
      const total = Math.max(1, durationBeats);

      const items = seq.map((s) => {
        const startBeat = ticksToBeats(tickCursor);
        tickCursor += beatsToTicks(s.beats);

        const leftPct = total > 0 ? (startBeat / total) * 100 : 0;
        const widthPct = total > 0 ? (s.beats / total) * 100 : 0;

        return {
          uid: s.uid,
          id: s.id,
          name: s.name,
          beats: s.beats,
          leftPct,
          widthPct,
        };
      });

      return { total, items };
    },
    [durationBeats]
  );

  const layoutR = useMemo(() => layoutForSequence(seqR), [seqR, layoutForSequence]);
  const layoutL = useMemo(() => layoutForSequence(seqL), [seqL, layoutForSequence]);

  const onsetsBeatsR = useMemo(() => onsetsBeats(seqR), [seqR]);
  const onsetsBeatsL = useMemo(() => onsetsBeats(seqL), [seqL]);
  const noteChunksR = useMemo(() => viewportChunks(layoutR.items, item => [item.leftPct / 100, (item.leftPct + item.widthPct) / 100]), [layoutR]);
  const noteChunksL = useMemo(() => viewportChunks(layoutL.items, item => [item.leftPct / 100, (item.leftPct + item.widthPct) / 100]), [layoutL]);
  const tickChunksR = useMemo(() => viewportChunks(onsetsBeatsR, beat => [beat / durationBeats, beat / durationBeats], 64), [onsetsBeatsR, durationBeats]);
  const tickChunksL = useMemo(() => viewportChunks(onsetsBeatsL, beat => [beat / durationBeats, beat / durationBeats], 64), [onsetsBeatsL, durationBeats]);

  // The live feedback layer owns its DOM nodes, independently of React's editor.
  useLayoutEffect(() => {
    const feedback = createPlaybackFeedback(editorRef.current);
    feedbackRef.current = feedback;
    feedback.reset();
    return () => { feedback.stop(); feedbackRef.current = null; };
  }, []);

  const resetFeedback = useCallback(() => {
    feedbackRef.current?.reset();
  }, []);

  const endDrag = useCallback(() => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    cancelAnimationFrame(dragFrameRef.current);
    dragFrameRef.current = 0;
    if (gesture?.source.hasPointerCapture?.(gesture.pointerId)) {
      gesture.source.releasePointerCapture(gesture.pointerId);
    }
    if (insertionCursorRRef.current) insertionCursorRRef.current.hidden = true;
    if (insertionCursorLRef.current) insertionCursorLRef.current.hidden = true;
    if (dragGhostRef.current) dragGhostRef.current.hidden = true;
    setDragState(null);
    setDropOverL(false);
    setDropOverR(false);
  }, []);

  // Stop must use the live ref, not the state captured by the scheduler's closure.
  const stop = useCallback(() => {
    startGenerationRef.current += 1;
    isPlayingRef.current = false;
    sessionRef.current = null;
    if (schedulerTimerRef.current !== null) {
      window.clearInterval(schedulerTimerRef.current);
      schedulerTimerRef.current = null;
    }
    cancelTones(activeTonesRef.current);
    setIsPlaying(false);
    feedbackRef.current?.stop();
    if (timelineCursorRRef.current) timelineCursorRRef.current.style.transform = "translate3d(0,0,0)";
    if (timelineCursorLRef.current) timelineCursorLRef.current.style.transform = "translate3d(0,0,0)";
  }, []);

  useEffect(() => {
    const active = activeTonesRef.current;
    return () => {
      startGenerationRef.current += 1;
      importRequestRef.current += 1;
      isPlayingRef.current = false;
      sessionRef.current = null;
      if (schedulerTimerRef.current !== null) window.clearInterval(schedulerTimerRef.current);
      schedulerTimerRef.current = null;
      cancelTones(active);
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx && ctx.state !== "closed") ctx.close().catch(() => {});
    };
  }, []);

  const start = useCallback(async () => {
    if (isPlayingRef.current) return;
    const generation = ++startGenerationRef.current;
    isPlayingRef.current = true;
    setIsPlaying(true);
    setPlaybackError("");
    endDrag();
    setSelectedSymbol(null);
    setSelectedItem(null);
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) throw new Error("Web Audio is not supported by this browser.");
      if (!audioCtxRef.current || audioCtxRef.current.state === "closed" || audioProfileRef.current?.minimum !== minimumAudioLatency) {
        const previous = audioCtxRef.current;
        audioCtxRef.current = null;
        if (previous && previous.state !== "closed") previous.close().catch(() => {});
        const created = createPracticeAudioContext(AudioContext, minimumAudioLatency);
        audioCtxRef.current = created.context;
        audioProfileRef.current = { minimum: minimumAudioLatency, request: created.request };
      }
      const ctx = audioCtxRef.current;
      if (ctx.state !== "running") await ctx.resume();
      if (generation !== startGenerationRef.current || !isPlayingRef.current) return;
      if (ctx.state !== "running") throw new Error("The audio context could not start.");

      const timeline = buildTimeline(seqR, seqL, beatsPerBar, secondsPerBeat);
      // Prepare both monitors once, even if touch feedback is off: MIDI
      // monitoring is a separate, opt-in setting for silent controllers.
      const tapBuffers = {
        L: prepareTapSound(ctx, 330, 0.16 * vol),
        R: prepareTapSound(ctx, 660, 0.16 * vol),
      };
      // Finish the Start commit and prepare note lookup before choosing the
      // musical origin. Large scores must not consume the first audio beat.
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (generation !== startGenerationRef.current || !isPlayingRef.current) return;
      if (ctx.state !== "running") throw new Error("The audio context stopped before playback.");
      resetFeedback();
      feedbackRef.current?.bindNotes();
      if (timelineCursorRRef.current) timelineCursorRRef.current.style.transform = "translate3d(0,0,0)";
      if (timelineCursorLRef.current) timelineCursorLRef.current.style.transform = "translate3d(0,0,0)";
      if (staffScrollRRef.current) staffScrollRRef.current.scrollLeft = 0;
      if (staffScrollLRef.current) staffScrollLRef.current.scrollLeft = 0;
      if (scrollGeometryRef.current) {
        const geometry = scrollGeometryRef.current;
        geometry.left = 0;
        feedbackRef.current?.setViewport(0, geometry.width, geometry.viewport);
      }
      const countInBeats = countInBar ? beatsPerBar : 0;
      const countDuration = countInBeats * secondsPerBeat;
      const visualR = timeline.events.filter((event) => event.type === "note" && event.hand === "R");
      const visualL = timeline.events.filter((event) => event.type === "note" && event.hand === "L");
      const countEvents = Array.from({ length: countInBeats }, (_, i) => ({
        type: "beat", offset: i * secondsPerBeat, beatNumber: i + 1, accent: i === 0,
      }));
      const countOrigin = ctx.currentTime + 0.05;
      const origin = countOrigin + countDuration;
      const session = {
        ...timeline, origin, countOrigin, countDuration, countEvents, countInBeats,
        cursor: { cycle: 0, index: 0 }, countCursor: { cycle: 0, index: 0 },
        loop, vol, secondsPerBeat, tapBuffers, visualR, visualL, tapSoundEnabled,
        midiTiming: createTimingOffsetTracker(), audioRequest: audioProfileRef.current.request,
      };
      sessionRef.current = session;

      function schedulerTick() {
        if (sessionRef.current !== session || ctx.state !== "running") return;
        try {
          const now = ctx.currentTime;
          if (!loop && eventAudioTime(ctx, undefined, performance.now()) >= origin + timeline.duration) {
            stop();
            return;
          }
          const horizon = now + SCHEDULE_AHEAD_SEC;
          const count = collectDueEvents(countEvents, session.countCursor, countOrigin, countDuration, false, now, horizon);
          const events = collectDueEvents(timeline.events, session.cursor, origin, timeline.duration, loop, now, horizon);
          for (const event of [...count, ...events]) {
            if (event.type === "beat") {
              if (metronome || event.time < origin) {
                playTone(ctx, activeTonesRef.current, {
                  time: event.time, frequency: event.accent ? 1800 : 1200, level: 0.45 * vol,
                  type: "square", attack: 0.002, release: 0.03, length: 0.04,
                });
              }
            } else if (noteSoundEnabled && !event.rest) {
              const length = Math.min(0.10, event.noteDuration * 0.9);
              playTone(ctx, activeTonesRef.current, {
                time: event.time, frequency: event.hand === "R" ? 660 : 330, level: 0.18 * 0.7 * vol,
                type: "sine", attack: Math.min(0.004, length * 0.2), release: length * 0.8, length,
              });
            }
          }
        } catch (error) {
          stop();
          setPlaybackError(`Playback failed: ${error.message || error}`);
        }
      }
      schedulerTick();
      if (sessionRef.current === session) schedulerTimerRef.current = window.setInterval(schedulerTick, SCHED_LOOKAHEAD_MS);
    } catch (error) {
      if (generation !== startGenerationRef.current) return;
      stop();
      setPlaybackError(`Playback failed: ${error.message || error}`);
    }
  }, [seqR, seqL, beatsPerBar, secondsPerBeat, countInBar, loop, vol, metronome, noteSoundEnabled, tapSoundEnabled, minimumAudioLatency, resetFeedback, stop, endDrag]);

  const handleTap = useCallback((hand, timestamp, correctionMs = 0, receivedAt = performance.now(), input = null) => {
    const session = sessionRef.current;
    const ctx = audioCtxRef.current;
    if (!session || !ctx || ctx.state !== "running" || !isPlayingRef.current) return;
    // Use the event timestamp, before any presentation work. The monitor is
    // immediate and never passes through the metronome's lookahead scheduler.
    const tapTime = eventAudioTime(ctx, timestamp, receivedAt, correctionMs);
    try {
      if (shouldMonitorTap(input, session.tapSoundEnabled)) playTapSound(ctx, activeTonesRef.current, session.tapBuffers[hand]);
    } catch (error) {
      stop();
      setPlaybackError(`Playback failed: ${error.message || error}`);
      return;
    }
    const result = scoreTap(tapTime, session.origin, session.duration, session.loop, session.onsets[hand]);
    if (result) feedbackRef.current?.recordTap(hand, result);
    if (input?.source === "midi") {
      const rawTime = tapTime + correctionMs / 1000;
      const raw = correctionMs ? scoreTap(rawTime, session.origin, session.duration, session.loop, session.onsets[hand]) : result;
      if (raw) session.midiTiming.record(raw.offsetMs);
    }
  }, [stop]);

  // One animation frame updates two compositor transforms and the small live
  // feedback layer. No React renders or geometry measurement on the hot path.
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const clock = createVisualClock();
    let diagnosticStart = 0;
    let diagnosticFrames = 0;
    let previousFrame = 0;
    let longestFrame = 0;
    function frame(frameMs) {
      const session = sessionRef.current;
      const ctx = audioCtxRef.current;
      const feedback = feedbackRef.current;
      if (session && ctx && isPlayingRef.current && ctx.state === "running") {
        const now = eventAudioTime(ctx, undefined, performance.now());
        const rawPos = playbackPosition(now, session.origin, session.duration, session.loop);
        const visualNow = clock.sample(now, frameMs);
        let pos = playbackPosition(visualNow, session.origin, session.duration, session.loop);
        // Smoothing applies only within a cycle. The first beat, count-in and
        // loop boundaries must follow the actual output audio time.
        if (pos.cycle !== rawPos.cycle || pos.started !== rawPos.started || pos.ended !== rawPos.ended) {
          clock.reset();
          clock.sample(now, frameMs);
          pos = rawPos;
        }
        const elapsed = rawPos.started ? rawPos.fraction * session.duration : now - session.countOrigin;
        const hasBeat = elapsed >= 0 && !rawPos.ended;
        const beat = hasBeat ? Math.floor(elapsed / session.secondsPerBeat) + 1 : null;
        const led = hasBeat && elapsed - (beat - 1) * session.secondsPerBeat < 0.06;
        feedback?.setBeat(beat, led);
        feedback?.highlight("R", rawPos.started && !rawPos.ended ? currentUidAt(session.visualR, elapsed) : null);
        feedback?.highlight("L", rawPos.started && !rawPos.ended ? currentUidAt(session.visualL, elapsed) : null);
        feedback?.advanceCycle(rawPos.cycle);
        const geometry = scrollGeometryRef.current;
        if (showPlayhead && geometry?.width > 0) {
          const x = cursorPosition(pos.fraction, geometry.width);
          const transform = `translate3d(${x}px,0,0)`;
          if (timelineCursorRRef.current) timelineCursorRRef.current.style.transform = transform;
          if (timelineCursorLRef.current) timelineCursorLRef.current.style.transform = transform;
          const left = followScrollPosition(pos.fraction, geometry.width, geometry.viewport);
          feedback?.setViewport(left, geometry.width, geometry.viewport);
          if (Math.abs(left - geometry.left) >= 0.5) {
            geometry.left = left;
            if (staffScrollLRef.current) staffScrollLRef.current.scrollLeft = left;
            if (staffScrollRRef.current) staffScrollRRef.current.scrollLeft = left;
          }
        } else if (geometry?.width > 0) {
          feedback?.setViewport(geometry.left, geometry.width, geometry.viewport);
        }
        feedback?.flush();
        if (!diagnosticStart) diagnosticStart = frameMs;
        if (previousFrame) longestFrame = Math.max(longestFrame, frameMs - previousFrame);
        previousFrame = frameMs;
        diagnosticFrames += 1;
        const interval = frameMs - diagnosticStart;
        if (interval >= 1000) {
          const fps = Math.round(diagnosticFrames * 1000 / interval);
          const hasBase = Number.isFinite(ctx.baseLatency);
          const hasDevice = Number.isFinite(ctx.outputLatency);
          const output = hasBase || hasDevice
            ? `${(estimatedOutputLatency(ctx) * 1000).toFixed(1)} ms${hasBase && hasDevice ? "" : " (partial)"}` : "unknown";
          const lead = outputClockLeadMs(ctx, performance.now());
          const base = Number.isFinite(ctx.baseLatency) ? `${(ctx.baseLatency * 1000).toFixed(1)} ms` : "unknown";
          const device = Number.isFinite(ctx.outputLatency) ? `${(ctx.outputLatency * 1000).toFixed(1)} ms` : "unknown";
          const timing = session.midiTiming.summary();
          const timingText = timing ? `${timing.medianMs >= 0 ? "+" : ""}${timing.medianMs.toFixed(1)} ms · MAD ${timing.madMs.toFixed(1)} ms · ${timing.count} taps` : "waiting for MIDI taps";
          feedback?.setDiagnostics(`${fps} fps · Longest frame ${longestFrame.toFixed(1)} ms · Audio output estimate ${output} (base ${base}, device ${device}) · Render lead ${lead === null ? "unknown" : `${lead.toFixed(1)} ms`} · Request ${session.audioRequest} · Raw MIDI timing median ${timingText}`);
          diagnosticStart = frameMs;
          diagnosticFrames = 0;
          longestFrame = 0;
        }
      } else {
        clock.reset();
        diagnosticStart = diagnosticFrames = previousFrame = longestFrame = 0;
      }
      rafId = requestAnimationFrame(frame);
    }
    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, showPlayhead]);

  useEffect(() => {
    function onKeyDown(e) {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || isTypingInField(e.target)) return;
      if (e.code === "Space") {
        // Focused buttons already have native Space activation.
        if (e.target instanceof Element && e.target.closest('button, a[href], [role="button"]')) return;
        e.preventDefault();
        if (isPlayingRef.current) stop();
        else start();
      } else if (e.key.toLowerCase() === "t" || e.key.toLowerCase() === "n") {
        e.preventDefault();
        handleTap(e.key.toLowerCase() === "t" ? "L" : "R", e.timeStamp);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [start, stop, handleTap]);

  // ============================
  // Pointer-based editor: mouse, pen and touchscreen use the same path.
  // Only actual note surfaces block touch scrolling. Pan mode and the navigation
  // buttons keep full-length scores navigable even when every cell is occupied.
  // ============================
  const beatAtX = useCallback((track, x) => {
    const rect = track.getBoundingClientRect();
    return Math.max(0, Math.min(1, rect.width > 0 ? (x - rect.left) / rect.width : 0)) * durationBeats;
  }, [durationBeats]);

  function staffForHand(hand) {
    return hand === "L" ? staffScrollLRef.current : staffScrollRRef.current;
  }

  function sequenceForHand(hand) {
    return hand === "L" ? seqL : seqR;
  }

  function containsPoint(element, x, y) {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  function targetAt(x, y, payload) {
    if (payload.type === "sequence" && containsPoint(trashRef.current, x, y)) return "trash";
    for (const hand of ["R", "L"]) {
      const scroll = staffForHand(hand);
      if (!scroll || !containsPoint(scroll, x, y) || !containsPoint(scroll.firstElementChild, x, y)) continue;
      if (payload.type === "sequence" && payload.hand !== hand) continue;
      return hand;
    }
    return null;
  }

  function updateDrag(gesture, autoScroll = false) {
    if (gestureRef.current !== gesture || !gesture.active || isPlayingRef.current) return;
    const { x, y, payload } = gesture;
    const ghost = dragGhostRef.current;
    if (ghost) {
      ghost.hidden = false;
      ghost.style.transform = `translate3d(${Math.min(window.innerWidth - 76, Math.max(0, x + 12))}px, ${Math.max(4, y - 64)}px, 0)`;
    }
    const target = targetAt(x, y, payload);
    if (gesture.target !== target) {
      gesture.target = target;
      setDropOverR(target === "R");
      setDropOverL(target === "L");
      setDragState({ ...payload, willDelete: target === "trash" });
    }
    const rows = [["R", insertionCursorRRef.current], ["L", insertionCursorLRef.current]];
    for (const [hand, marker] of rows) if (marker) marker.hidden = hand !== target;
    if (target === "R" || target === "L") {
      const scroll = staffForHand(target);
      const track = scroll.firstElementChild;
      const marker = target === "R" ? insertionCursorRRef.current : insertionCursorLRef.current;
      if (autoScroll) {
        const rect = scroll.getBoundingClientRect();
        const edge = Math.min(64, rect.width / 4);
        const delta = x < rect.left + edge ? -Math.ceil((rect.left + edge - x) / edge * 20)
          : x > rect.right - edge ? Math.ceil((x - rect.right + edge) / edge * 20) : 0;
        if (delta) {
          scroll.scrollLeft += delta;
          const other = staffForHand(target === "R" ? "L" : "R");
          if (other) other.scrollLeft = scroll.scrollLeft;
        }
      }
      const seq = sequenceForHand(target);
      const snapped = insertionBeatForIndex(seq, insertionIndexForBeat(beatAtX(track, x), seq));
      if (marker) {
        const position = snapped / durationBeats * track.getBoundingClientRect().width;
        const min = scroll.scrollLeft + 5;
        const max = Math.max(min, scroll.scrollLeft + scroll.clientWidth - 5);
        marker.style.setProperty("--insertion-position", `${Math.max(min, Math.min(max, position))}px`);
        marker.dataset.edge = position < min ? "left" : position > max ? "right" : "none";
      }
    } else if (autoScroll && target !== "trash") {
      // Scroll the page only deliberately near its top/bottom edge, not during
      // normal dragging. This also reaches the LH row on very short screens.
      const edge = 40;
      if (y < edge) window.scrollBy(0, -Math.ceil((edge - y) / 4));
      else if (y > window.innerHeight - edge) window.scrollBy(0, Math.ceil((y - window.innerHeight + edge) / 4));
    }
  }

  function beginGesture(event, payload) {
    if (isPlayingRef.current || gestureRef.current || (panMode && payload.type === "sequence") || !event.isPrimary || event.button !== 0) return;
    event.stopPropagation();
    // Set capture immediately: a touch that leaves a tile still delivers move,
    // up and cancel to the same source, irrespective of the element underneath.
    const source = event.currentTarget;
    source.setPointerCapture(event.pointerId);
    gestureRef.current = { payload, pointerId: event.pointerId, source, startX: event.clientX, startY: event.clientY,
      x: event.clientX, y: event.clientY, active: false, target: undefined };
  }

  function onPointerMove(event) {
    const gesture = gestureRef.current;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    if (!gesture.active) {
      if (Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) < 6) return;
      gesture.active = true;
      setDragState({ ...gesture.payload, willDelete: false });
      setSelectedItem(null);
      setSelectedSymbol(null);
    }
    event.preventDefault();
    updateDrag(gesture);
    if (!dragFrameRef.current) {
      function frame() {
        if (gestureRef.current !== gesture) { dragFrameRef.current = 0; return; }
        updateDrag(gesture, true);
        dragFrameRef.current = requestAnimationFrame(frame);
      }
      dragFrameRef.current = requestAnimationFrame(frame);
    }
  }

  function insertSymbol(hand, noteId, beatPos, viewportX) {
    if (isPlayingRef.current) return;
    const sequence = sequenceForHand(hand);
    const def = defById.get(noteId);
    if (!def) return;
    if (sequence.length >= MAX_NOTES_PER_HAND) {
      setJsonIoMsg(`Maximum ${MAX_NOTES_PER_HAND} notes per hand.`);
      return;
    }
    const index = insertionIndexForBeat(beatPos, sequence);
    const next = sequence.slice();
    next.splice(index, 0, { uid: uid(), id: def.id, name: def.name, beats: def.beats });
    const r = hand === "R" ? next : seqR;
    const l = hand === "L" ? next : seqL;
    if (Number.isFinite(viewportX) && (partitionDurationBeats(r, l, beatsPerBar) !== durationBeats || staffPixelsPerBeat(r, l) !== pixelsPerBeat)) {
      pendingScrollAnchorRef.current = { beat: insertionBeatForIndex(sequence, index), viewportX };
    }
    (hand === "L" ? setSeqL : setSeqR)(next);
    setSelectedItem(null);
    resetFeedback();
  }

  function insertAtPointer(hand, noteId, x) {
    const scroll = staffForHand(hand);
    if (!scroll) return;
    insertSymbol(hand, noteId, beatAtX(scroll.firstElementChild, x), x - scroll.getBoundingClientRect().left);
  }

  function removeSeqItem(hand, itemUid) {
    if (isPlayingRef.current) return;
    (hand === "L" ? setSeqL : setSeqR)(prev => prev.filter(item => item.uid !== itemUid));
    setSelectedItem(null);
    resetFeedback();
  }

  function onPointerUp(event) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const { payload, active } = gesture;
    const x = event.clientX, y = event.clientY;
    const target = active ? targetAt(x, y, payload) : null;
    endDrag();
    if (isPlayingRef.current) return;
    if (active) {
      // An outside drop cancels instead of deleting a note by mistake.
      if (target === "trash" && payload.type === "sequence") removeSeqItem(payload.hand, payload.uid);
      else if (target === "R" || target === "L") {
        if (payload.type === "palette") insertAtPointer(target, payload.noteId, x);
        else {
          const sequence = sequenceForHand(target);
          const next = moveSequenceItem(sequence, payload.uid, beatAtX(staffForHand(target).firstElementChild, x));
          if (next !== sequence) { (target === "L" ? setSeqL : setSeqR)(next); resetFeedback(); }
          setSelectedItem({ hand: target, uid: payload.uid });
        }
      }
      return;
    }
    if (payload.type === "palette") {
      setSelectedSymbol(previous => previous === payload.noteId ? null : payload.noteId);
      setSelectedItem(null);
      setPanMode(false);
    } else if (selectedSymbol) insertAtPointer(payload.hand, selectedSymbol, x);
    else setSelectedItem({ hand: payload.hand, uid: payload.uid });
  }

  function onPointerCancel(event) {
    if (gestureRef.current?.pointerId === event.pointerId) endDrag();
  }

  useEffect(() => {
    const cancel = () => { if (gestureRef.current) endDrag(); };
    const onKey = event => { if (event.key === "Escape") cancel(); };
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", cancel);
      cancelAnimationFrame(dragFrameRef.current);
    };
  }, [endDrag]);

  function scrollByPage(direction) {
    const scroll = staffScrollLRef.current;
    if (!scroll) return;
    scroll.scrollLeft += direction * scroll.clientWidth * 0.8;
    if (staffScrollRRef.current) staffScrollRRef.current.scrollLeft = scroll.scrollLeft;
  }

  function onStaffClick(hand, event) {
    // Note clicks are handled by the pointer gesture. The track click is only
    // for the empty background; never insert twice from the same gesture.
    if (panMode || isPlayingRef.current || !selectedSymbol || event.target.closest(".noteStripItem")) return;
    insertAtPointer(hand, selectedSymbol, event.clientX);
  }

  function resetStaffView() {
    endDrag();
    setSelectedItem(null);
    setSelectedSymbol(null);
    pendingScrollAnchorRef.current = null;
    if (scrollGeometryRef.current) scrollGeometryRef.current.left = 0;
    if (staffScrollRRef.current) staffScrollRRef.current.scrollLeft = 0;
    if (staffScrollLRef.current) staffScrollLRef.current.scrollLeft = 0;
  }

  function clearSequence() {
    if (isPlayingRef.current) return;
    resetStaffView();
    setSeqR([]);
    setSeqL([]);
    resetFeedback();
  }

  // ============================
  // Render
  // ============================
  return (
    <div className="wrap" onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onLostPointerCapture={onPointerCancel}>
      <h1>Rhythm Trainer</h1>

      <details className="card settingsCard">
        <summary>Tempo &amp; playback settings · {bpm} BPM · {beatsPerBar}/4</summary>
          <div className="controls" aria-label="Metronome">
            <div className="ctrlline">
              <label>
                Beats per second (BPS) — base: <b>quarter note</b>
                <input
                  type="range"
                  min="0.5"
                  max="6"
                  step="0.05"
                  value={bps}
                  disabled={isPlaying}
                  onChange={(e) => {
                    setTempoPresetId("custom");
                    setBps(Number(e.target.value));
                    resetFeedback();
                  }}
                />

                <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
                  <span style={{ fontSize: 12, color: "var(--muted)" }}>Tempo (preset)</span>
                  <select
                    value={tempoPresetId}
                    disabled={isPlaying}
                    onChange={(e) => {
                      const id = String(e.target.value);
                      setTempoPresetId(id);
                      if (id === "custom") return;
                      const preset = TEMPO_PRESETS.find((p) => p.id === id);
                      if (!preset) return;
                      setBps(preset.bpm / 60);
                      resetFeedback();
                    }}
                  >
                    <option value="custom">Custom</option>
                    {TEMPO_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} — {p.bpm} BPM
                      </option>
                    ))}
                  </select>
                </div>
              </label>
            </div>

            <div className="ctrlline">
              <label>
                Master volume
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={vol}
                  disabled={isPlaying}
                  onChange={(e) => setVol(Number(e.target.value))}
                />
              </label>

              <label>
                Beats per bar (time signature)
                <select
                  value={Math.max(1, Math.floor(beatsPerBar || 4))}
                  disabled={isPlaying}
                  onChange={(e) => { setBeatsPerBar(Number(e.target.value)); resetFeedback(); }}
                >
                  {[2, 3, 4, 5, 6, 7].map((n) => (
                    <option key={n} value={n}>
                      {n}/4
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="btns" aria-label="Playback and options">
              <label className="check">
                <input
                  type="checkbox"
                  checked={metronome}
                  disabled={isPlaying}
                  onChange={(e) => setMetronome(Boolean(e.target.checked))}
                />
                Metronome
              </label>

              <label className="check">
                <input
                  type="checkbox"
                  checked={noteSoundEnabled}
                  disabled={isPlaying}
                  onChange={(e) => setNoteSoundEnabled(Boolean(e.target.checked))}
                />
                Suono note
              </label>

              <label className="check">
                <input type="checkbox" checked={tapSoundEnabled} disabled={isPlaying} onChange={(e) => setTapSoundEnabled(Boolean(e.target.checked))} />
                Tap sound (touch / computer)
              </label>

              <label className="check" title="Experimental 5 ms audio buffer request. The browser may ignore it. Turn off if audio crackles.">
                <input type="checkbox" checked={minimumAudioLatency} disabled={isPlaying} onChange={e => setMinimumAudioLatency(e.target.checked)} />
                Minimum audio latency (5 ms request)
              </label>

              <label className="check">
                <input type="checkbox" checked={loop} disabled={isPlaying} onChange={(e) => setLoop(Boolean(e.target.checked))} />
                Loop
              </label>

              <label className="check">
                <input
                  type="checkbox"
                  checked={countInBar}
                  disabled={isPlaying}
                  onChange={(e) => setCountInBar(Boolean(e.target.checked))}
                />
                Battuta introduzione
              </label>

              <label className="check">
                <input
                  type="checkbox"
                  checked={showPlayhead}
                  disabled={isPlaying}
                  onChange={(e) => setShowPlayhead(Boolean(e.target.checked))}
                />
                Mostra cursore
              </label>

            </div>

          </div>
      </details>

      <div ref={editorRef} className={`card editorCard ${panMode ? "panMode" : ""} ${isPlaying ? "isPlaying" : ""}`}>
        <div className="transportBar">
          <button type="button" className="primary" onClick={isPlaying ? stop : start}>{isPlaying ? "Stop" : "Start"}</button>
          <button type="button" onClick={clearSequence} disabled={isPlaying}>Clear</button>
          <span className="pill">BPM <b>{bpm}</b></span>
          <WakeLockControl />
        </div>
        <MidiPanel onTap={handleTap} isPlaying={isPlaying} />
        <div className="editorTools" aria-label="Staff editing tools">
          <button type="button" aria-pressed={panMode} className={panMode ? "selected" : ""} disabled={isPlaying} onClick={() => { endDrag(); setPanMode(previous => !previous); setSelectedSymbol(null); setSelectedItem(null); }}>{panMode ? "Pan mode · switch to edit" : "Pan / scroll"}</button>
          <button type="button" onClick={() => scrollByPage(-1)} disabled={isPlaying} aria-label="Scroll staff left">←</button>
          <button type="button" onClick={() => scrollByPage(1)} disabled={isPlaying} aria-label="Scroll staff right">→</button>
          <>
            <button type="button" onClick={() => insertSymbol("R", selectedSymbol, totalBeatsR)} disabled={isPlaying || !selectedSymbol}>+ RH</button>
            <button type="button" onClick={() => insertSymbol("L", selectedSymbol, totalBeatsL)} disabled={isPlaying || !selectedSymbol}>+ LH</button>
            <button type="button" disabled={!selectedSymbol} onClick={() => setSelectedSymbol(null)}>Cancel selection</button>
          </>
          <button ref={trashRef} type="button" className={`danger trashTarget ${dragState?.willDelete ? "armed" : ""}`} disabled={isPlaying || (!selectedItem && dragState?.type !== "sequence")} onClick={() => { if (selectedItem) removeSeqItem(selectedItem.hand, selectedItem.uid); }}>Delete note</button>
        </div>
        <div className="hint editorHint">{panMode ? "Swipe the score to scroll. Switch back to edit to move notes." : selectedSymbol ? `Selected: ${defById.get(selectedSymbol)?.name}. Tap a staff position or use + RH / + LH.` : "Drag to move a note. Tap to select it; drop on Delete note to remove it."}</div>
          <div className="palette" aria-label="Palette">
            <div className="hint">
              <b>Palette</b> · Drag a symbol, or select it and tap the staff
            </div>

            <div className="paletteTabs" aria-label="Symbol categories">
              {[["notes", "Notes"], ["dotted", "Dotted"], ["rests", "Rests"], ["triplets", "Triplets"]].map(([id, label]) => (
                <button key={id} type="button" disabled={isPlaying} className={paletteCategory === id ? "selected" : ""}
                  aria-pressed={paletteCategory === id} onClick={() => setPaletteCategory(id)}>{label}</button>
              ))}
            </div>
            <div className="paletteGrid" role="group" aria-label="Rhythm symbols">
              {NOTE_LIBRARY.filter((n) => n.category === paletteCategory).map((n) => (
                <div
                  key={n.id}
                  className={`noteTile ${selectedSymbol === n.id ? "chosen" : ""}`}
                  role="button"
                  tabIndex={isPlaying ? -1 : 0}
                  aria-disabled={isPlaying}
                  aria-pressed={selectedSymbol === n.id}
                  onPointerDown={(event) => beginGesture(event, { type: "palette", noteId: n.id })}
                  onContextMenu={(event) => event.preventDefault()}
                  onDragStart={(event) => event.preventDefault()}
                  onKeyDown={(event) => {
                    if (!isPlaying && (event.key === "Enter" || event.key === " ")) {
                      event.preventDefault();
                      setSelectedSymbol(previous => previous === n.id ? null : n.id);
                      setSelectedItem(null);
                      setPanMode(false);
                    }
                  }}
                  title={n.name}
                  data-note-id={n.id}
                  aria-label={n.name}
                >
                  <div className="noteGlyph" aria-hidden="true">
                    <NoteGlyph id={n.id} />
                  </div>
                  <div className="noteMeta">
                    {formatBeats(n.beats)} beat{n.beats === 1 ? "" : "s"}{n.count === 3 ? " · 3 notes" : ""}
                  </div>
                </div>
              ))}
            </div>
          </div>
        <div className="hint">
          <b>Virtual staff</b> — RH: <b>{totalBeatsR.toFixed(2)}</b> · LH: <b>{totalBeatsL.toFixed(2)}</b> · duration:{" "}
          <b>{durationBeats.toFixed(2)}</b> beats
        </div>

        <div className="noteStrip" aria-label="Virtual staff editor">
          <div className="staffTab" aria-label="Right hand staff">
            <div className="staffLine" aria-label="Right hand staff row">
              <div className="staffClef" aria-hidden="true">
                𝄞
              </div>
              <div className="staffTime" aria-label="Time signature">
                {Math.max(1, Math.floor(beatsPerBar || 4))}/4
              </div>

              <div className="staffTrackStack" aria-label="Right hand editor and timing bar">
                <div className="noteStripTrackScroll staffScrollHidden" ref={staffScrollRRef} aria-label="Right hand staff scroll container">
                  <div
                    data-live="track-R"
                    className={`noteStripTrack ${dropOverR ? "over" : ""} ${
                      dragState?.hand === "R" && dragState?.willDelete ? "trashArmed" : ""
                    }`}
                    style={{ width: "100%", minWidth: `${staffTrackMinWidth}px`, "--bar-width": `${100 / barsCount}%` }}
                    onClick={(event) => onStaffClick("R", event)}
                    aria-label="Right hand staff: drop and drag"
                    role="application"
                  >
                  {dragState?.hand === "R" && dragState?.willDelete ? (
                    <div className="noteStripDeleteHint" aria-hidden="true">
                      Release to delete
                    </div>
                  ) : null}

                  <div className="noteStripOverlayBack" aria-hidden="true">
                    {tickChunksR.map(chunk => (
                      <div key={chunk.start} className="viewportChunk" data-viewport-group="ticks" data-start={chunk.start} data-end={chunk.end}>
                        {chunk.items.map(b => (
                          <div key={b} className="timelineTick" style={{ left: `${(b / durationBeats) * 100}%` }} />
                        ))}
                      </div>
                    ))}
                  </div>

                  {noteChunksR.map(chunk => (
                    <div key={chunk.items[0].uid} className="viewportChunk" data-viewport-group="notes" data-start={chunk.start} data-end={chunk.end}>
                      {chunk.items.map((it) => (
                    <div
                      key={it.uid}
                      className={`noteStripItem ${
                        dragState?.uid === it.uid ? "dragging" : selectedItem?.uid === it.uid ? "chosen" : ""
                      } ${dragState?.uid === it.uid && dragState?.willDelete ? "deleting" : ""} ${
                        isRestId(it.id) ? "rest" : ""
                      }`}
                      style={{ left: `${it.leftPct}%`, width: `${it.widthPct}%` }}
                      title={`${it.name} · ${formatBeats(it.beats)} beats`}
                      data-note-id={it.id}
                      data-uid={it.uid}
                      onContextMenu={(event) => event.preventDefault()}
                      onDragStart={(event) => event.preventDefault()}
                      onPointerDown={(event) => beginGesture(event, { type: "sequence", hand: "R", uid: it.uid, noteId: it.id })}
                    >
                      <span className={`noteStripGlyph${it.id.endsWith("_group") ? " grouped" : ""}`} aria-label={`${it.name}, ${formatBeats(it.beats)} beats`}>
                        <NoteGlyph id={it.id} staff />
                      </span>
                    </div>
                      ))}
                    </div>
                  ))}

                  <div className="noteStripOverlayFront" aria-hidden="true">
                    <div className="liveMarkers" data-live="markers-R" />

                    <div
                      ref={timelineCursorRRef}
                      className="timelineCursor"
                      aria-hidden="true"
                      style={{ opacity: showPlayhead ? 1 : 0 }}
                    />
                    <div ref={insertionCursorRRef} className="insertionCursor" aria-hidden="true" hidden />
                  </div>

                    {layoutR.items.length === 0 ? <div className="noteStripEmpty">Drag or tap a selected symbol.</div> : null}
                  </div>
                </div>

              </div>
            </div>
          </div>

          <div className="hr" />

          <div className="staffTab" aria-label="Left hand staff">
            <div className="staffLine" aria-label="Left hand staff row">
              <div className="staffClef" aria-hidden="true">
                𝄢
              </div>
              <div className="staffTime" aria-label="Time signature">
                {Math.max(1, Math.floor(beatsPerBar || 4))}/4
              </div>

              <div className="staffTrackStack" aria-label="Left hand editor and timing bar">
                <div className="noteStripTrackScroll staffScrollMain" ref={staffScrollLRef} aria-label="Left hand staff scroll container">
                  <div
                    data-live="track-L"
                    className={`noteStripTrack ${dropOverL ? "over" : ""} ${
                      dragState?.hand === "L" && dragState?.willDelete ? "trashArmed" : ""
                    }`}
                    style={{ width: "100%", minWidth: `${staffTrackMinWidth}px`, "--bar-width": `${100 / barsCount}%` }}
                    onClick={(event) => onStaffClick("L", event)}
                    aria-label="Left hand staff: drop and drag"
                    role="application"
                  >
                  {dragState?.hand === "L" && dragState?.willDelete ? (
                    <div className="noteStripDeleteHint" aria-hidden="true">
                      Release to delete
                    </div>
                  ) : null}

                  <div className="noteStripOverlayBack" aria-hidden="true">
                    {tickChunksL.map(chunk => (
                      <div key={chunk.start} className="viewportChunk" data-viewport-group="ticks" data-start={chunk.start} data-end={chunk.end}>
                        {chunk.items.map(b => (
                          <div key={b} className="timelineTick" style={{ left: `${(b / durationBeats) * 100}%` }} />
                        ))}
                      </div>
                    ))}
                  </div>

                  {noteChunksL.map(chunk => (
                    <div key={chunk.items[0].uid} className="viewportChunk" data-viewport-group="notes" data-start={chunk.start} data-end={chunk.end}>
                      {chunk.items.map((it) => (
                    <div
                      key={it.uid}
                      className={`noteStripItem ${
                        dragState?.uid === it.uid ? "dragging" : selectedItem?.uid === it.uid ? "chosen" : ""
                      } ${dragState?.uid === it.uid && dragState?.willDelete ? "deleting" : ""} ${
                        isRestId(it.id) ? "rest" : ""
                      }`}
                      style={{ left: `${it.leftPct}%`, width: `${it.widthPct}%` }}
                      title={`${it.name} · ${formatBeats(it.beats)} beats`}
                      data-note-id={it.id}
                      data-uid={it.uid}
                      onContextMenu={(event) => event.preventDefault()}
                      onDragStart={(event) => event.preventDefault()}
                      onPointerDown={(event) => beginGesture(event, { type: "sequence", hand: "L", uid: it.uid, noteId: it.id })}
                    >
                      <span className={`noteStripGlyph${it.id.endsWith("_group") ? " grouped" : ""}`} aria-label={`${it.name}, ${formatBeats(it.beats)} beats`}>
                        <NoteGlyph id={it.id} staff />
                      </span>
                    </div>
                      ))}
                    </div>
                  ))}

                  <div className="noteStripOverlayFront" aria-hidden="true">
                    <div className="liveMarkers" data-live="markers-L" />

                    <div
                      ref={timelineCursorLRef}
                      className="timelineCursor"
                      aria-hidden="true"
                      style={{ opacity: showPlayhead ? 1 : 0 }}
                    />
                    <div ref={insertionCursorLRef} className="insertionCursor" aria-hidden="true" hidden />
                  </div>

                    {layoutL.items.length === 0 ? <div className="noteStripEmpty">Drag or tap a selected symbol.</div> : null}
                  </div>
                </div>

              </div>
            </div>
          </div>

        </div>

        <div className="practicePads" aria-label="Touch rhythm pads">
          {[["L", "LH (T)"], ["R", "RH (N)"]].map(([hand, label]) => <button key={hand} type="button" className="tapPad" disabled={!isPlaying}
            onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); handleTap(hand, event.timeStamp); }}
            onClick={event => { if (event.detail === 0) handleTap(hand, event.timeStamp); }}>{label}<span data-live={`pad-${hand}`} /></button>)}
        </div>
              <div className="meter">
                <div className="led" data-live="led" aria-label="Visual pulse" />
                <div className="readout" aria-label="Live readouts">
                  <span className="pill">
                    Beat <b data-live="beat" />
                  </span>
                  <span className="pill">
                    Tap LH (T) <b data-live="tap-L" />
                  </span>
                  <span className="pill">
                    Tap RH (N) <b data-live="tap-R" />
                  </span>
                </div>
              </div>
        {playbackError && <div role="alert" className="hint">{playbackError}</div>}
        <div className="partitionLegend compact">
          <span className="dot">
            <span className="sw acc" /> Barre attese (blu) · pallini = i tuoi tap
          </span>
          <span className="dot">
            <span className="sw ok" /> Perfect
          </span>
          <span className="dot">
            <span className="sw acc" /> Insertion cursor
          </span>
          <span className="dot">
            <span className="sw warn" /> Good
          </span>
          <span className="dot">
            <span className="sw bad" /> Early/Late
          </span>
        </div>

        <div className="hint">
          Shortcuts: <span className="kbd">Space</span> = Start/Stop · <span className="kbd">T</span> = Tap LH ·{" "}
          <span className="kbd">N</span> = Tap RH
        </div>

        <details className="timingDiagnostics">
          <summary>Timing diagnostics</summary>
          <div className="hint" data-live="diagnostics" />
          <div className="hint">Audio output latency is a browser estimate, not the full keyboard-to-speaker delay. Raw MIDI timing median uses the last 32 uncorrected taps; positive means late. MAD measures the spread. Test with quarter notes at a slow tempo, MIDI monitor off and reference note sound off. This measures playing against the reference, not hardware latency.</div>
        </details>
        <div className="hint">Accuracy is calculated from recorded taps, not missed notes. MIDI note-on events count as individual taps.</div>
        <div className="handStatsPanel" aria-label="Hand statistics">
          <div className="handScore" aria-label="Right hand statistics">
            <div className="handScoreTitle" data-live="total-R" />
            <div className="handScoreLine" data-live="perfect-R" />
            <div className="handScoreLine" data-live="good-R" />
            <div className="handScoreLine" data-live="bad-R" />
          </div>

          <div className="handScore" aria-label="Left hand statistics">
            <div className="handScoreTitle" data-live="total-L" />
            <div className="handScoreLine" data-live="perfect-L" />
            <div className="handScoreLine" data-live="good-L" />
            <div className="handScoreLine" data-live="bad-L" />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="rhythmLib" aria-label="Rhythm library">
          <div className="hint">
            <b>Rhythm library</b> (presets + browser storage)
          </div>

          <div className="btns" aria-label="Partition JSON import/export">
            <button onClick={exportCurrentPartitionJson} disabled={isPlaying}>
              Export JSON
            </button>
            <button onClick={() => importJsonInputRef.current?.click()} disabled={isPlaying}>
              Import JSON
            </button>
            <input
              ref={importJsonInputRef}
              type="file"
              accept="application/json,.json"
              style={{ display: "none" }}
              onChange={onImportJsonFile}
            />
          </div>

          {jsonIoMsg ? <div className="hint" role="status">{jsonIoMsg}</div> : null}

          <div className="rhythmSection">
            <div className="hint">
              <b>Presets</b>
            </div>
            <div className="rhythmList" role="list">
              {RHYTHM_PRESETS.map((r) => (
                <div key={r.id} className="rhythmItem" role="listitem">
                  <div className="rhythmMain">
                    <div className="rhythmName">{r.name}</div>
                    <div className="rhythmMeta">Time: {r.beatsPerBar}/4</div>
                  </div>
                  <div className="rhythmActions">
                    <button onClick={() => loadRhythm(r)} disabled={isPlaying}>
                      Load
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="hr" />

          <div className="rhythmSection">
            <div className="hint">
              <b>Save current rhythm</b>
            </div>
            <div className="rhythmSave">
              <label>
                Name
                <input
                  type="text"
                  value={rhythmName}
                  placeholder="e.g. RH quarters"
                  disabled={isPlaying}
                  onChange={(e) => setRhythmName(e.target.value)}
                />
              </label>
              <div className="btns">
                <button
                  className="primary"
                  onClick={saveCurrentRhythm}
                  disabled={isPlaying || !rhythmName.trim() || (seqR.length === 0 && seqL.length === 0)}
                >
                  Save
                </button>
              </div>
            </div>
          </div>

          <div className="hr" />

          {library.warning && <div className="hint" role="alert">{library.warning}</div>}
          <div className="rhythmSection">
            <div className="hint">
              <b>Saved</b>
            </div>

            {savedRhythms.length === 0 ? (
              <div className="hint">No saved rhythms yet (use “Save”).</div>
            ) : (
              <div className="rhythmList" role="list">
                {savedRhythms.map((r) => (
                  <div key={r.id} className="rhythmItem" role="listitem">
                    <div className="rhythmMain">
                      <div className="rhythmName">{r.name}</div>
                      <div className="rhythmMeta">Time: {Math.max(1, Math.floor(r.beatsPerBar || 4))}/4</div>
                    </div>
                    <div className="rhythmActions">
                      <button onClick={() => loadRhythm(r)} disabled={isPlaying}>
                        Load
                      </button>
                      <button
                        className="danger"
                        onClick={() => deleteSavedRhythm(r.id)}
                        disabled={isPlaying}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      <div ref={dragGhostRef} className="dragGhost" hidden={!dragState} aria-hidden="true">{dragState && <NoteGlyph id={dragState.noteId} />}</div>
    </div>
  );
}
