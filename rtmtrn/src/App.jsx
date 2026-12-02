import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  NOTE_LIBRARY, STORAGE_KEY, MAX_NOTES_PER_HAND, isRestId, onsetsBeats,
  parseJson, normalizePartition, readLibrary, buildTimeline, collectDueEvents,
  playbackPosition, scoreTap, insertionIndexForBeat, moveSequenceItem,
  beatsToTicks, ticksToBeats, sequenceBeats, partitionDurationBeats, staffPixelsPerBeat, insertionBeatForIndex, formatBeats,
} from "./rhythm.js";
import { playTone, cancelTones } from "./audio.js";
import NoteGlyph from "./NoteGlyph.jsx";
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
const SCHEDULE_AHEAD_SEC = 0.12;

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
  const [ledOn, setLedOn] = useState(false);
  const [beatOut, setBeatOut] = useState("—");
  const [tapOutL, setTapOutL] = useState("—");
  const [tapOutR, setTapOutR] = useState("—");
  const [playingUidL, setPlayingUidL] = useState(null);
  const [playingUidR, setPlayingUidR] = useState(null);

  const [scoreL, setScoreL] = useState({ perfect: 0, good: 0, bad: 0, total: 0 });
  const [scoreR, setScoreR] = useState({ perfect: 0, good: 0, bad: 0, total: 0 });

  const [noteSoundEnabled, setNoteSoundEnabled] = useState(true);

  // --- drag UI
  const [dropOverR, setDropOverR] = useState(false);
  const [dropOverL, setDropOverL] = useState(false);

  const [dragState, setDragState] = useState(null); // { hand: 'R'|'L', uid: string, willDelete: boolean }
  const dragStateRef = useRef(null);

  const importJsonInputRef = useRef(null);
  const [jsonIoMsg, setJsonIoMsg] = useState("");

  const audioCtxRef = useRef(null);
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
  const dragPayloadRef = useRef(null);
  const dragPointerRef = useRef(null);
  const dragFrameRef = useRef(0);
  const tapCycleRef = useRef(0);
  const [tapDotsR, setTapDotsR] = useState([]);
  const [tapDotsL, setTapDotsL] = useState([]);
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
      if (Math.abs(to.scrollLeft - from.scrollLeft) > 0.5) {
        isSyncingStaffScrollRef.current = true;
        to.scrollLeft = from.scrollLeft;
        isSyncingStaffScrollRef.current = false;
      }
      const geometry = scrollGeometryRef.current;
      if (geometry) geometry.left = from.scrollLeft;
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
    scrollGeometryRef.current = { width, duration: durationBeats, left: elL.scrollLeft };
    // Refresh the geometry when the viewport changes, including mobile resizing.
    const observer = new ResizeObserver(() => {
      const geometry = scrollGeometryRef.current;
      if (!geometry || geometry.width <= 0) return;
      const newWidth = elL.firstElementChild.getBoundingClientRect().width;
      if (newWidth <= 0 || newWidth === geometry.width) return;
      const beat = geometry.left / geometry.width * geometry.duration;
      elL.scrollLeft = Math.max(0, beat / geometry.duration * newWidth);
      elR.scrollLeft = elL.scrollLeft;
      scrollGeometryRef.current = { ...geometry, width: newWidth, left: elL.scrollLeft };
    });
    observer.observe(elL);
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

  const resetFeedback = useCallback(() => {
    setTapDotsR([]);
    setTapDotsL([]);
    setScoreR({ perfect: 0, good: 0, bad: 0, total: 0 });
    setScoreL({ perfect: 0, good: 0, bad: 0, total: 0 });
    setTapOutR("—");
    setTapOutL("—");
    tapCycleRef.current = 0;
  }, []);

  const syncTapCycle = useCallback((cycle) => {
    if (cycle !== tapCycleRef.current) {
      tapCycleRef.current = cycle;
      setTapDotsR([]);
      setTapDotsL([]);
    }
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
    setLedOn(false);
    setBeatOut("—");
    setTapOutR("—");
    setTapOutL("—");
    setPlayingUidR(null);
    setPlayingUidL(null);
    if (timelineCursorRRef.current) timelineCursorRRef.current.style.setProperty("--playhead-position", "0%");
    if (timelineCursorLRef.current) timelineCursorLRef.current.style.setProperty("--playhead-position", "0%");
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
    dragStateRef.current = null;
    dragPayloadRef.current = null;
    dragPointerRef.current = null;
    cancelAnimationFrame(dragFrameRef.current);
    dragFrameRef.current = 0;
    if (insertionCursorRRef.current) insertionCursorRRef.current.hidden = true;
    if (insertionCursorLRef.current) insertionCursorLRef.current.hidden = true;
    setDragState(null);
    setDropOverL(false);
    setDropOverR(false);
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) throw new Error("Web Audio is not supported by this browser.");
      if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
        audioCtxRef.current = new AudioContext();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state !== "running") await ctx.resume();
      if (generation !== startGenerationRef.current || !isPlayingRef.current) return;
      if (ctx.state !== "running") throw new Error("The audio context could not start.");

      const timeline = buildTimeline(seqR, seqL, beatsPerBar, secondsPerBeat);
      const countInBeats = countInBar ? beatsPerBar : 0;
      const countDuration = countInBeats * secondsPerBeat;
      const countOrigin = ctx.currentTime + 0.05;
      const origin = countOrigin + countDuration;
      const countEvents = Array.from({ length: countInBeats }, (_, i) => ({
        type: "beat", offset: i * secondsPerBeat, beatNumber: i + 1, accent: i === 0,
      }));
      const session = {
        ...timeline, origin, countOrigin, countDuration, countEvents, countInBeats,
        cursor: { cycle: 0, index: 0 }, countCursor: { cycle: 0, index: 0 },
        loop, vol, secondsPerBeat,
        visualR: timeline.events.filter((event) => event.type === "note" && event.hand === "R"),
        visualL: timeline.events.filter((event) => event.type === "note" && event.hand === "L"),
      };
      sessionRef.current = session;
      resetFeedback();
      setBeatOut("—");
      setLedOn(false);
      setPlayingUidR(null);
      setPlayingUidL(null);
      if (timelineCursorRRef.current) timelineCursorRRef.current.style.setProperty("--playhead-position", "0%");
      if (timelineCursorLRef.current) timelineCursorLRef.current.style.setProperty("--playhead-position", "0%");
      if (staffScrollRRef.current) staffScrollRRef.current.scrollLeft = 0;
      if (staffScrollLRef.current) staffScrollLRef.current.scrollLeft = 0;

      function schedulerTick() {
        if (sessionRef.current !== session) return;
        try {
          const now = ctx.currentTime;
          if (!loop && now >= origin + timeline.duration) {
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
  }, [seqR, seqL, beatsPerBar, secondsPerBeat, countInBar, loop, vol, metronome, noteSoundEnabled, resetFeedback, stop]);

  const handleTap = useCallback((hand) => {
    const session = sessionRef.current;
    const ctx = audioCtxRef.current;
    if (!session || !ctx || !isPlayingRef.current) return;
    const tapTime = ctx.currentTime;
    try {
      playTone(ctx, activeTonesRef.current, {
        time: tapTime, frequency: 660, level: 0.16 * session.vol,
        type: "triangle", attack: 0.003, release: 0.06, length: 0.07,
      });
    } catch (error) {
      stop();
      setPlaybackError(`Playback failed: ${error.message || error}`);
      return;
    }
    const result = scoreTap(tapTime, session.origin, session.duration, session.loop, session.onsets[hand]);
    if (!result) return;
    syncTapCycle(result.cycle);
    const sign = result.offsetMs >= 0 ? "+" : "−";
    const msg = `${result.verdict} (${sign}${Math.abs(result.offsetMs)}ms)`;
    const setTapOut = hand === "L" ? setTapOutL : setTapOutR;
    const setScore = hand === "L" ? setScoreL : setScoreR;
    const setDots = hand === "L" ? setTapDotsL : setTapDotsR;
    setTapOut(msg);
    const bucket = result.verdict === "perfect" || result.verdict === "good" ? result.verdict : "bad";
    setScore((prev) => ({ ...prev, total: prev.total + 1, [bucket]: prev[bucket] + 1 }));
    const dot = { id: uid(), p: result.fraction, verdict: result.verdict };
    setDots((prev) => [...prev, dot]);
  }, [stop, syncTapCycle]);

  // The UI reads the audio clock; it never mutates the scheduler's origin.
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastCycle = 0;
    let previousBeat = null;
    let previousLed = null;
    let previousUidR = null;
    let previousUidL = null;
    function scrollStaff(el, fraction, wrapped) {
      if (!el) return;
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      if (wrapped) { el.scrollLeft = 0; return; }
      if (!max) return;
      const target = el.clientWidth * 0.4;
      const band = Math.max(10, Math.floor(el.clientWidth * 0.03));
      const x = fraction * el.scrollWidth;
      const visibleX = x - el.scrollLeft;
      if (visibleX > target + band) el.scrollLeft = Math.min(max, Math.max(0, x - target - band));
      else if (visibleX < target - band) el.scrollLeft = Math.min(max, Math.max(0, x - target + band));
    }
    function frame() {
      const session = sessionRef.current;
      const ctx = audioCtxRef.current;
      if (session && ctx && isPlayingRef.current) {
        const now = ctx.currentTime;
        const pos = playbackPosition(now, session.origin, session.duration, session.loop);
        const elapsed = pos.started ? pos.fraction * session.duration : now - session.countOrigin;
        const hasBeat = elapsed >= 0 && !pos.ended;
        const beat = hasBeat ? Math.floor(elapsed / session.secondsPerBeat) + 1 : null;
        const led = hasBeat && elapsed - (beat - 1) * session.secondsPerBeat < 0.06;
        if (beat !== previousBeat) { setBeatOut(beat === null ? "—" : String(beat)); previousBeat = beat; }
        if (led !== previousLed) { setLedOn(led); previousLed = led; }
        const noteR = pos.started && !pos.ended ? currentUidAt(session.visualR, elapsed) : null;
        const noteL = pos.started && !pos.ended ? currentUidAt(session.visualL, elapsed) : null;
        if (noteR !== previousUidR) { setPlayingUidR(noteR); previousUidR = noteR; }
        if (noteL !== previousUidL) { setPlayingUidL(noteL); previousUidL = noteL; }
        const wrapped = pos.cycle !== lastCycle;
        syncTapCycle(pos.cycle);
        lastCycle = pos.cycle;
        if (showPlayhead) {
          const pct = `${pos.fraction * 100}%`;
          if (timelineCursorRRef.current) timelineCursorRRef.current.style.setProperty("--playhead-position", pct);
          if (timelineCursorLRef.current) timelineCursorLRef.current.style.setProperty("--playhead-position", pct);
          scrollStaff(staffScrollLRef.current, pos.fraction, wrapped);
          if (staffScrollRRef.current && staffScrollLRef.current) {
            staffScrollRRef.current.scrollLeft = staffScrollLRef.current.scrollLeft;
          }
        }
      }
      rafId = requestAnimationFrame(frame);
    }
    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, showPlayhead, syncTapCycle]);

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
        handleTap(e.key.toLowerCase() === "t" ? "L" : "R");
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [start, stop, handleTap]);

  // ============================
  // Drag & drop + editing (virtual staff)
  // ============================
  function onDragStartPalette(e, noteId) {
    if (isPlayingRef.current) { e.preventDefault(); return; }
    e.dataTransfer.effectAllowed = "copy";
    const payload = { type: "palette", noteId };
    dragPayloadRef.current = payload;
    e.dataTransfer.setData("text/plain", JSON.stringify(payload));
  }

  function onDragStartStaffItem(e, hand, itemUid) {
    if (isPlayingRef.current) { e.preventDefault(); return; }
    e.dataTransfer.effectAllowed = "move";
    const payload = { type: "sequence", hand, uid: itemUid };
    dragPayloadRef.current = payload;
    e.dataTransfer.setData("text/plain", JSON.stringify(payload));
    const next = { hand, uid: itemUid, willDelete: false };
    dragStateRef.current = next;
    setDragState(next);
  }

  const endDrag = useCallback(() => {
    dragStateRef.current = null;
    dragPayloadRef.current = null;
    dragPointerRef.current = null;
    cancelAnimationFrame(dragFrameRef.current);
    dragFrameRef.current = 0;
    if (insertionCursorRRef.current) insertionCursorRRef.current.hidden = true;
    if (insertionCursorLRef.current) insertionCursorLRef.current.hidden = true;
    setDragState(null);
    setDropOverL(false);
    setDropOverR(false);
  }, []);

  const beatAtX = useCallback((track, x) => {
    const rect = track.getBoundingClientRect();
    return Math.max(0, Math.min(1, rect.width > 0 ? (x - rect.left) / rect.width : 0)) * durationBeats;
  }, [durationBeats]);

  // Native dragleave fires when crossing children. Use the actual viewport bounds
  // instead, and update the insertion marker without re-rendering the score.
  useEffect(() => {
    const rows = [
      { hand: "R", scroll: staffScrollRRef.current, marker: insertionCursorRRef.current, seq: seqR },
      { hand: "L", scroll: staffScrollLRef.current, marker: insertionCursorLRef.current, seq: seqL },
    ];
    function updatePointer(autoScroll = false) {
      const pointer = dragPointerRef.current;
      const payload = dragPayloadRef.current;
      let active = null;
      if (pointer && payload && !isPlayingRef.current) {
        active = rows.find(({ scroll, hand }) => {
          if (!scroll || (payload.type === "sequence" && payload.hand !== hand)) return false;
          const rect = scroll.getBoundingClientRect();
          const track = scroll.firstElementChild.getBoundingClientRect();
          return pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= track.top && pointer.y <= track.bottom;
        });
      }
      for (const row of rows) {
        if (row.marker) row.marker.hidden = row !== active;
      }
      setDropOverR(active?.hand === "R");
      setDropOverL(active?.hand === "L");
      if (!active) return;
      const { scroll, marker, seq } = active;
      if (autoScroll) {
        const rect = scroll.getBoundingClientRect();
        const edge = Math.min(64, rect.width / 4);
        const delta = pointer.x < rect.left + edge ? -Math.ceil((rect.left + edge - pointer.x) / edge * 20)
          : pointer.x > rect.right - edge ? Math.ceil((pointer.x - rect.right + edge) / edge * 20) : 0;
        if (delta) {
          scroll.scrollLeft += delta;
          for (const row of rows) if (row.scroll !== scroll && row.scroll) row.scroll.scrollLeft = scroll.scrollLeft;
        }
      }
      const beat = beatAtX(scroll.firstElementChild, pointer.x);
      const snapped = insertionBeatForIndex(seq, insertionIndexForBeat(beat, seq));
      if (marker) {
        // A very wide note or an empty tail can put the snapped boundary offscreen.
        // Keep the indicator visible at the nearest viewport edge, without changing
        // the actual drop index. The arrow shows which way the true boundary lies.
        const trackWidth = scroll.firstElementChild.getBoundingClientRect().width;
        const target = snapped / durationBeats * trackWidth;
        const min = scroll.scrollLeft + 5;
        const max = scroll.scrollLeft + scroll.clientWidth - 5;
        const visible = Math.max(min, Math.min(max, target));
        marker.style.setProperty("--insertion-position", `${visible}px`);
        marker.dataset.edge = target < min ? "left" : target > max ? "right" : "none";
      }
    }
    function tick() {
      if (!dragPayloadRef.current) { dragFrameRef.current = 0; return; }
      updatePointer(true);
      dragFrameRef.current = requestAnimationFrame(tick);
    }
    function onDragOver(e) {
      if (!dragPayloadRef.current) return;
      dragPointerRef.current = { x: e.clientX, y: e.clientY };
      updatePointer();
      if (!dragFrameRef.current) dragFrameRef.current = requestAnimationFrame(tick);
    }
    function onDragLeave(e) {
      if (e.target === document.documentElement && !e.relatedTarget) {
        dragPointerRef.current = null;
        updatePointer();
      }
    }
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("dragend", endDrag);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("dragend", endDrag);
      cancelAnimationFrame(dragFrameRef.current);
      dragFrameRef.current = 0;
    };
  }, [seqR, seqL, durationBeats, beatAtX, endDrag]);

  const shouldDeleteFromDrop = useCallback((hand, clientX, clientY) => {
    const el = hand === "L" ? staffScrollLRef.current : staffScrollRRef.current;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const margin = 14;
    return clientX < rect.left - margin || clientX > rect.right + margin ||
      clientY < rect.top - margin || clientY > rect.bottom + margin;
  }, []);

  const removeSeqItem = useCallback((hand, itemUid) => {
    if (isPlayingRef.current) return;
    const setter = hand === "L" ? setSeqL : setSeqR;
    setter((prev) => prev.filter((x) => x.uid !== itemUid));
    resetFeedback();
  }, [resetFeedback]);

  useEffect(() => {
    if (!dragState) return;
    function onDragOver(e) {
      const state = dragStateRef.current;
      if (!state || isPlayingRef.current) return;
      const onStaff = e.target instanceof Element && e.target.closest(".staffTab");
      const willDelete = !onStaff && shouldDeleteFromDrop(state.hand, e.clientX, e.clientY);
      if (willDelete) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }
      if (willDelete !== state.willDelete) {
        const next = { ...state, willDelete };
        dragStateRef.current = next;
        setDragState(next);
      }
    }
    function onDrop(e) {
      const state = dragStateRef.current;
      if (!state || isPlayingRef.current || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest(".staffTab")) return;
      if (!shouldDeleteFromDrop(state.hand, e.clientX, e.clientY)) return;
      e.preventDefault();
      removeSeqItem(state.hand, state.uid);
      endDrag();
    }
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [dragState, shouldDeleteFromDrop, removeSeqItem, endDrag]);

  function onStaffDrop(hand, e) {
    e.preventDefault();
    let payload;
    try { payload = JSON.parse(e.dataTransfer.getData("text/plain")); }
    catch { endDrag(); return; }
    const localPayload = dragPayloadRef.current;
    endDrag();
    if (isPlayingRef.current || !payload || typeof payload !== "object") return;
    if (localPayload && (payload.type !== localPayload.type || payload.uid !== localPayload.uid || payload.noteId !== localPayload.noteId)) return;
    const beatPos = beatAtX(e.currentTarget, e.clientX);
    const setter = hand === "L" ? setSeqL : setSeqR;
    const sequence = hand === "L" ? seqL : seqR;
    const scroll = hand === "L" ? staffScrollLRef.current : staffScrollRRef.current;
    const index = insertionIndexForBeat(beatPos, sequence);
    const anchor = { beat: insertionBeatForIndex(sequence, index), viewportX: e.clientX - scroll.getBoundingClientRect().left };
    if (payload.type === "palette") {
      const def = defById.get(payload.noteId);
      if (!def) return;
      if (sequence.length >= MAX_NOTES_PER_HAND) {
        setJsonIoMsg(`Maximum ${MAX_NOTES_PER_HAND} notes per hand.`);
        return;
      }
      const item = { uid: uid(), id: def.id, name: def.name, beats: def.beats };
      // Only carry an anchor into a geometry-changing update.
      const next = sequence.slice();
      next.splice(index, 0, item);
      const r = hand === "R" ? next : seqR;
      const l = hand === "L" ? next : seqL;
      if (partitionDurationBeats(r, l, beatsPerBar) !== durationBeats || staffPixelsPerBeat(r, l) !== pixelsPerBeat) pendingScrollAnchorRef.current = anchor;
      setter(next);
      resetFeedback();
    } else if (payload.type === "sequence") {
      if (payload.hand !== hand) return;
      const next = moveSequenceItem(sequence, payload.uid, beatPos);
      if (next !== sequence) { setter(next); resetFeedback(); }
    }
  }

  function resetStaffView() {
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
    <div className="wrap">
      <h1>Rhythm Trainer: metronome + two hands (RH/LH) + keyboard tap</h1>

      <div className="row">
        <div className="card">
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

              <div className="meter">
                <div className={`led ${ledOn ? "on" : ""}`} aria-label="Visual pulse" />
                <div className="readout" aria-label="Live readouts">
                  <span className="pill">
                    Beat <b>{beatOut}</b>
                  </span>
                  <span className="pill">
                    Tap LH (T) <b>{tapOutL}</b>
                  </span>
                  <span className="pill">
                    Tap RH (N) <b>{tapOutR}</b>
                  </span>
                </div>
              </div>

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
              <button className="primary" onClick={isPlaying ? stop : start}>
                {isPlaying ? "Stop" : "Start"}
              </button>
              <button onClick={clearSequence} disabled={isPlaying}>
                Clear
              </button>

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

              <span className="pill" aria-label="BPM">
                BPM <b>{bpm}</b>
              </span>
            </div>
            {playbackError && <div role="alert" className="hint">{playbackError}</div>}

          </div>
        </div>

        <div className="card">
          <div className="palette" aria-label="Palette">
            <div className="hint">
              <b>Palette</b> (drag symbols into the staff)
            </div>

            <div className="paletteTabs" aria-label="Symbol categories">
              {[["notes", "Notes"], ["dotted", "Dotted"], ["rests", "Rests"], ["triplets", "Triplets"]].map(([id, label]) => (
                <button key={id} type="button" className={paletteCategory === id ? "selected" : ""}
                  aria-pressed={paletteCategory === id} onClick={() => setPaletteCategory(id)}>{label}</button>
              ))}
            </div>
            <div className="paletteGrid" role="list">
              {NOTE_LIBRARY.filter((n) => n.category === paletteCategory).map((n) => (
                <div
                  key={n.id}
                  className="noteTile"
                  draggable={!isPlaying}
                  role="listitem"
                  onDragStart={(e) => onDragStartPalette(e, n.id)}
                  onDragEnd={endDrag}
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
        </div>
      </div>

      <div className="card">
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
                    className={`noteStripTrack ${dropOverR ? "over" : ""} ${
                      dragState?.hand === "R" && dragState?.willDelete ? "trashArmed" : ""
                    }`}
                    style={{ width: "100%", minWidth: `${staffTrackMinWidth}px`, "--bar-width": `${100 / barsCount}%` }}
                    onDragOver={(e) => {
                      const payload = dragPayloadRef.current;
                      if (isPlayingRef.current || (payload?.type === "sequence" && payload.hand !== "R")) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = payload?.type === "sequence" ? "move" : "copy";
                    }}
                    onDrop={(e) => onStaffDrop("R", e)}
                    aria-label="Right hand staff: drop and drag"
                    role="application"
                  >
                  {dragState?.hand === "R" && dragState?.willDelete ? (
                    <div className="noteStripDeleteHint" aria-hidden="true">
                      Release to delete
                    </div>
                  ) : null}

                  <div className="noteStripOverlayBack" aria-hidden="true">
                    {onsetsBeatsR.map((b, i) => (
                      <div
                        key={`pt-onset-r-${i}`}
                        className="timelineTick"
                        style={{ left: `${durationBeats > 0 ? (b / durationBeats) * 100 : 0}%` }}
                        aria-hidden="true"
                      />
                    ))}
                  </div>

                  {layoutR.items.map((it) => (
                    <div
                      key={it.uid}
                      className={`noteStripItem ${playingUidR === it.uid ? "playing" : ""} ${
                        dragState?.uid === it.uid ? "dragging" : ""
                      } ${dragState?.uid === it.uid && dragState?.willDelete ? "deleting" : ""} ${
                        isRestId(it.id) ? "rest" : ""
                      }`}
                      style={{ left: `${it.leftPct}%`, width: `${it.widthPct}%` }}
                      title={`${it.name} · ${formatBeats(it.beats)} beats`}
                      draggable={!isPlaying}
                      data-note-id={it.id}
                      onDragStart={(e) => onDragStartStaffItem(e, "R", it.uid)}
                      onDragEnd={endDrag}
                    >
                      <span className={`noteStripGlyph${it.id.endsWith("_group") ? " grouped" : ""}`} aria-label={`${it.name}, ${formatBeats(it.beats)} beats`}>
                        <NoteGlyph id={it.id} staff />
                      </span>
                    </div>
                  ))}

                  <div className="noteStripOverlayFront" aria-hidden="true">
                    {tapDotsR.map((d) => (
                      <div
                        key={d.id}
                        className={`timelineDot ${d.verdict}`}
                        style={{ left: `${d.p * 100}%` }}
                        aria-hidden="true"
                      />
                    ))}

                    <div
                      ref={timelineCursorRRef}
                      className="timelineCursor"
                      aria-hidden="true"
                      style={{ opacity: showPlayhead ? 1 : 0 }}
                    />
                    <div ref={insertionCursorRRef} className="insertionCursor" aria-hidden="true" hidden />
                  </div>

                    {layoutR.items.length === 0 ? <div className="noteStripEmpty">Drag symbols from the palette.</div> : null}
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
                    className={`noteStripTrack ${dropOverL ? "over" : ""} ${
                      dragState?.hand === "L" && dragState?.willDelete ? "trashArmed" : ""
                    }`}
                    style={{ width: "100%", minWidth: `${staffTrackMinWidth}px`, "--bar-width": `${100 / barsCount}%` }}
                    onDragOver={(e) => {
                      const payload = dragPayloadRef.current;
                      if (isPlayingRef.current || (payload?.type === "sequence" && payload.hand !== "L")) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = payload?.type === "sequence" ? "move" : "copy";
                    }}
                    onDrop={(e) => onStaffDrop("L", e)}
                    aria-label="Left hand staff: drop and drag"
                    role="application"
                  >
                  {dragState?.hand === "L" && dragState?.willDelete ? (
                    <div className="noteStripDeleteHint" aria-hidden="true">
                      Release to delete
                    </div>
                  ) : null}

                  <div className="noteStripOverlayBack" aria-hidden="true">
                    {onsetsBeatsL.map((b, i) => (
                      <div
                        key={`pt-onset-l-${i}`}
                        className="timelineTick"
                        style={{ left: `${durationBeats > 0 ? (b / durationBeats) * 100 : 0}%` }}
                        aria-hidden="true"
                      />
                    ))}
                  </div>

                  {layoutL.items.map((it) => (
                    <div
                      key={it.uid}
                      className={`noteStripItem ${playingUidL === it.uid ? "playing" : ""} ${
                        dragState?.uid === it.uid ? "dragging" : ""
                      } ${dragState?.uid === it.uid && dragState?.willDelete ? "deleting" : ""} ${
                        isRestId(it.id) ? "rest" : ""
                      }`}
                      style={{ left: `${it.leftPct}%`, width: `${it.widthPct}%` }}
                      title={`${it.name} · ${formatBeats(it.beats)} beats`}
                      draggable={!isPlaying}
                      data-note-id={it.id}
                      onDragStart={(e) => onDragStartStaffItem(e, "L", it.uid)}
                      onDragEnd={endDrag}
                    >
                      <span className={`noteStripGlyph${it.id.endsWith("_group") ? " grouped" : ""}`} aria-label={`${it.name}, ${formatBeats(it.beats)} beats`}>
                        <NoteGlyph id={it.id} staff />
                      </span>
                    </div>
                  ))}

                  <div className="noteStripOverlayFront" aria-hidden="true">
                    {tapDotsL.map((d) => (
                      <div
                        key={d.id}
                        className={`timelineDot ${d.verdict}`}
                        style={{ left: `${d.p * 100}%` }}
                        aria-hidden="true"
                      />
                    ))}

                    <div
                      ref={timelineCursorLRef}
                      className="timelineCursor"
                      aria-hidden="true"
                      style={{ opacity: showPlayhead ? 1 : 0 }}
                    />
                    <div ref={insertionCursorLRef} className="insertionCursor" aria-hidden="true" hidden />
                  </div>

                    {layoutL.items.length === 0 ? <div className="noteStripEmpty">Drag symbols from the palette.</div> : null}
                  </div>
                </div>

              </div>
            </div>
          </div>

        </div>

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

        <div className="hint">Accuracy is calculated from recorded taps, not missed notes.</div>
        <div className="handStatsPanel" aria-label="Hand statistics">
          <div className="handScore" aria-label="Right hand statistics">
            <div className="handScoreTitle">RH</div>
            <div className="handScoreLine">Perfect {scoreR.total ? Math.round((scoreR.perfect / scoreR.total) * 100) : 0}%</div>
            <div className="handScoreLine">Good {scoreR.total ? Math.round((scoreR.good / scoreR.total) * 100) : 0}%</div>
            <div className="handScoreLine">Bad {scoreR.total ? Math.round((scoreR.bad / scoreR.total) * 100) : 0}%</div>
          </div>

          <div className="handScore" aria-label="Left hand statistics">
            <div className="handScoreTitle">LH</div>
            <div className="handScoreLine">Perfect {scoreL.total ? Math.round((scoreL.perfect / scoreL.total) * 100) : 0}%</div>
            <div className="handScoreLine">Good {scoreL.total ? Math.round((scoreL.good / scoreL.total) * 100) : 0}%</div>
            <div className="handScoreLine">Bad {scoreL.total ? Math.round((scoreL.bad / scoreL.total) * 100) : 0}%</div>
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
    </div>
  );
}
