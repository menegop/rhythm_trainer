import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";

// ============================
// Data model
// ============================
const NOTE_LIBRARY = [
  { id: "whole", name: "Semibreve", beats: 4, label: "4 beat" },
  { id: "half", name: "Minima", beats: 2, label: "2 beat" },
  { id: "quarter", name: "Semiminima", beats: 1, label: "1 beat" },
  { id: "eighth", name: "Croma", beats: 0.5, label: "0.5 beat" },
  { id: "sixteenth", name: "Semicroma", beats: 0.25, label: "0.25 beat" },
  { id: "half_d", name: "Minima puntata", beats: 3, label: "3 beat (×1.5)" },
  { id: "q_d", name: "Semiminima puntata", beats: 1.5, label: "1.5 beat (×1.5)" },
  { id: "e_d", name: "Croma puntata", beats: 0.75, label: "0.75 beat (×1.5)" },
];

function noteGlyphFromId(noteId) {
  // Unicode musical symbols (best-effort across platforms)
  // whole: 𝅝  half: 𝅗𝅥  quarter: ♩  eighth: ♪  sixteenth: 𝅘𝅥𝅯
  const dot = "·";

  switch (noteId) {
    case "whole":
      return "𝅝";
    case "half":
      return "𝅗𝅥";
    case "quarter":
      return "♩";
    case "eighth":
      return "♪";
    case "sixteenth":
      return "𝅘𝅥𝅯";
    case "half_d":
      return `𝅗𝅥${dot}`;
    case "q_d":
      return `♩${dot}`;
    case "e_d":
      return `♪${dot}`;
    default:
      return "♪";
  }
}

function noteGlyphFromItem(item) {
  if (item?.id) return noteGlyphFromId(item.id);

  // Back-compat for sequences created before we stored note id.
  const beats = item?.beats;
  const name = String(item?.name || "").toLowerCase();

  if (beats === 4) return "𝅝";
  if (beats === 2) return "𝅗𝅥";
  if (beats === 1) return "♩";
  if (beats === 0.5) return "♪";
  if (beats === 0.25) return "𝅘𝅥𝅯";
  if (beats === 3 || name.includes("punt")) return `𝅗𝅥·`;
  if (beats === 1.5) return `♩·`;
  if (beats === 0.75) return `♪·`;
  return "♪";
}

// ============================
// Small helpers
// ============================
function uid() {
  // crypto.randomUUID is great but not guaranteed everywhere
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function mod(n, m) {
  return ((n % m) + m) % m;
}

function isTypingInField() {
  const el = document.activeElement;
  const tag = el?.tagName || "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function getCssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// ============================
// Timing / scoring constants
// ============================
const SCHED_LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD_SEC = 0.12;

const PERFECT_MS = 20;
const GOOD_MS = 60;

// ============================
// Main App
// ============================
export default function App() {
  // --- user controls
  const [bps, setBps] = useState(2); // beats per second
  const [vol, setVol] = useState(0.6);
  const [noteVol, setNoteVol] = useState(0.6);
  const [toneHz, setToneHz] = useState(440);
  const [beatsPerBar, setBeatsPerBar] = useState(4); // e.g. 4/4, 3/4 (denominator fixed to 4)
  const [loop, setLoop] = useState(true);
  const [metronome, setMetronome] = useState(true);

  // --- sequence
  const [seqR, setSeqR] = useState([]); // mano destra (chiave di sol)
  const [seqL, setSeqL] = useState([]); // mano sinistra (chiave di basso)

  const totalBeatsR = useMemo(() => seqR.reduce((a, s) => a + s.beats, 0), [seqR]);
  const totalBeatsL = useMemo(() => seqL.reduce((a, s) => a + s.beats, 0), [seqL]);
  const totalBeats = useMemo(() => totalBeatsR + totalBeatsL, [totalBeatsR, totalBeatsL]);

  // --- playback UI
  const [isPlaying, setIsPlaying] = useState(false);
  const [ledOn, setLedOn] = useState(false);
  const [beatOut, setBeatOut] = useState("—");
  const [tapOutL, setTapOutL] = useState("—");
  const [tapOutR, setTapOutR] = useState("—");
  const [playingUidL, setPlayingUidL] = useState(null);
  const [playingUidR, setPlayingUidR] = useState(null);
  const [selectedUidL, setSelectedUidL] = useState(null);
  const [selectedUidR, setSelectedUidR] = useState(null);

  // --- drag UI
  const [dropOverR, setDropOverR] = useState(false);
  const [dropOverL, setDropOverL] = useState(false);

  // ============================
  // Audio + scheduler refs (kept out of React state on purpose)
  // ============================
  const audioCtxRef = useRef(null);
  const schedulerTimerRef = useRef(null);

  const loopStartTimeRef = useRef(0);
  const loopDurationSecRef = useRef(0.001);
  const expectedOnsetsSecRRef = useRef([]); // seconds from loopStartTime
  const expectedOnsetsSecLRef = useRef([]); // seconds from loopStartTime

  const nextNoteTimeRRef = useRef(0);
  const nextNoteTimeLRef = useRef(0);
  const nextBeatTimeRef = useRef(0);
  const seqIndexRRef = useRef(0);
  const seqIndexLRef = useRef(0);
  const beatIndexRef = useRef(0);

  const queuedBeatsRef = useRef([]); // {time, beatNumber}
  const queuedNotesRRef = useRef([]); // {time, uid}
  const queuedNotesLRef = useRef([]); // {time, uid}

  // Live mirrors for values used in scheduler callbacks (avoid stale closures)
  const isPlayingRef = useRef(false);
  const metronomeRef = useRef(true);
  const loopRef = useRef(true);
  const secondsPerBeatRef = useRef(0.5);
  const volRef = useRef(0.6);
  const noteVolRef = useRef(0.6);
  const toneHzRef = useRef(440);
  const beatsPerBarRef = useRef(4);
  const seqRRef = useRef([]);
  const seqLRef = useRef([]);

  // ============================
  // Canvas refs + drawing state
  // ============================
  const baseCanvasRef = useRef(null);
  const tapsCanvasRef = useRef(null);
  const cursorCanvasRef = useRef(null);
  const partitionWrapRef = useRef(null);

  const lastCursorXRef = useRef(0);
  const lastClearedXRef = useRef(0);

  // Tap dots tracking (separate overlay canvas)
  const tapEventsRef = useRef([]); // { loopNo, x, verdict, hand: 'L'|'R' }
  const loopNoRef = useRef(0);
  const clearedPrevUntilXRef = useRef(0);

  // ============================
  // Derived
  // ============================
  const bpm = useMemo(() => Math.round(bps * 60), [bps]);
  const secondsPerBeat = useMemo(() => 1 / Math.max(0.0001, bps), [bps]);

  const barsCount = useMemo(() => {
    const bpb = Math.max(1, Math.floor(beatsPerBar || 4));
    const maxBeats = Math.max(totalBeatsR, totalBeatsL);
    const needed = maxBeats > 0 ? Math.ceil(maxBeats / bpb) : 1;
    return Math.max(1, needed);
  }, [totalBeatsR, totalBeatsL, beatsPerBar]);

  const durationBeats = useMemo(() => {
    const bpb = Math.max(1, Math.floor(beatsPerBar || 4));
    return Math.max(1, barsCount * bpb);
  }, [barsCount, beatsPerBar]);

  const layoutForSequence = useCallback(
    (seq) => {
    let beatCursor = 0;
    const total = Math.max(1, durationBeats);

    const items = seq.map((s) => {
      const startBeat = beatCursor;
      beatCursor += s.beats;

      const leftPct = total > 0 ? (startBeat / total) * 100 : 0;
      const widthPct = total > 0 ? (s.beats / total) * 100 : 0;

      return {
        uid: s.uid,
        id: s.id,
        glyph: noteGlyphFromItem(s),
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

  const layoutR = useMemo(() => layoutForSequence(seqR), [seqR, durationBeats]);
  const layoutL = useMemo(() => layoutForSequence(seqL), [seqL, durationBeats]);

  const selectedItemR = useMemo(
    () => seqR.find((x) => x.uid === selectedUidR) || null,
    [seqR, selectedUidR]
  );

  const selectedItemL = useMemo(
    () => seqL.find((x) => x.uid === selectedUidL) || null,
    [seqL, selectedUidL]
  );

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    metronomeRef.current = metronome;
  }, [metronome]);

  useEffect(() => {
    loopRef.current = loop;
  }, [loop]);

  useEffect(() => {
    secondsPerBeatRef.current = secondsPerBeat;
  }, [secondsPerBeat]);

  useEffect(() => {
    volRef.current = vol;
  }, [vol]);

  useEffect(() => {
    noteVolRef.current = noteVol;
  }, [noteVol]);

  useEffect(() => {
    toneHzRef.current = toneHz;
  }, [toneHz]);

  useEffect(() => {
    beatsPerBarRef.current = Math.max(1, Math.floor(beatsPerBar || 4));
  }, [beatsPerBar]);

  useEffect(() => {
    seqRRef.current = seqR;
  }, [seqR]);

  useEffect(() => {
    seqLRef.current = seqL;
  }, [seqL]);

  // ============================
  // Audio helpers
  // ============================
  function ensureAudio() {
    if (!audioCtxRef.current) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtxRef.current = new Ctx();
    }
    if (audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume();
    }
    return audioCtxRef.current;
  }

  function clickSound(time, accent = false) {
    const ctx = audioCtxRef.current;
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "square";
    osc.frequency.setValueAtTime(accent ? 1800 : 1200, time);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(0.45 * volRef.current, time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.03);

    osc.connect(gain).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.04);
  }

  function noteSound(time) {
    const ctx = audioCtxRef.current;
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(toneHzRef.current, time);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(0.18 * noteVolRef.current, time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.08);

    osc.connect(gain).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.10);
  }

  function tapSound(time) {
    const ctx = audioCtxRef.current;
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(660, time);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(0.16 * volRef.current, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.06);

    osc.connect(gain).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.07);
  }

  // ============================
  // Partition: compute expected onsets
  // ============================
  function computeOnsetsSec(localSequence) {
    let accBeats = 0;
    const onsets = [];
    for (const s of localSequence) {
      onsets.push(accBeats * secondsPerBeat);
      accBeats += s.beats;
    }
    return onsets;
  }

  // ============================
  // Canvas sizing
  // ============================
  function resizeCanvases() {
    const base = baseCanvasRef.current;
    const taps = tapsCanvasRef.current;
    const cursor = cursorCanvasRef.current;
    if (!base || !taps || !cursor) return;

    const rect = base.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));

    for (const c of [base, taps, cursor]) {
      c.width = w;
      c.height = h;
    }

    redrawPartitionBase();
    redrawTaps();
  }

  useEffect(() => {
    // ResizeObserver makes this robust in responsive layouts
    resizeCanvases();

    const wrap = partitionWrapRef.current;
    if (!wrap) return;

    const ro = new ResizeObserver(() => resizeCanvases());
    ro.observe(wrap);

    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Redraw expected ticks whenever sequence or tempo changes (when not playing)
  useEffect(() => {
    if (!isPlaying) redrawPartitionBase();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seqR, seqL, bps, beatsPerBar, isPlaying]);

  // ============================
  // Partition drawing
  // ============================
  function redrawPartitionBase(resetClear = false) {
    const base = baseCanvasRef.current;
    if (!base) return;

    const ctx = base.getContext("2d");
    const w = base.width;
    const h = base.height;

    ctx.clearRect(0, 0, w, h);

    const yTop = Math.round(h * 0.36);
    const yBot = Math.round(h * 0.74);
    const dpr = window.devicePixelRatio || 1;

    // shared loop duration: full bars, long enough for the longer hand
    const durationSec = Math.max(0.001, durationBeats * secondsPerBeat);
    loopDurationSecRef.current = durationSec;

    const onsetsR = computeOnsetsSec(seqR);
    const onsetsL = computeOnsetsSec(seqL);
    expectedOnsetsSecRRef.current = onsetsR;
    expectedOnsetsSecLRef.current = onsetsL;

    // bar lines (including final bar line)
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = Math.max(1, Math.round(dpr));
    for (let i = 0; i <= barsCount; i += 1) {
      const x = Math.round((i / barsCount) * w);
      ctx.beginPath();
      ctx.moveTo(x, yTop - Math.round(h * 0.16));
      ctx.lineTo(x, yBot + Math.round(h * 0.16));
      ctx.stroke();
    }

    // baselines (upper/lower lanes)
    ctx.lineWidth = Math.max(1, Math.round(dpr));
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.beginPath();
    ctx.moveTo(0, yTop);
    ctx.lineTo(w, yTop);
    ctx.moveTo(0, yBot);
    ctx.lineTo(w, yBot);
    ctx.stroke();

    // expected ticks for each hand
    ctx.strokeStyle = getCssVar("--acc");
    ctx.lineWidth = Math.max(2, Math.round(dpr * 1.6));

    const tickHalf = Math.round(h * 0.12);
    for (const t of onsetsR) {
      const x = Math.round((t / durationSec) * w);
      ctx.beginPath();
      ctx.moveTo(x, yTop - tickHalf);
      ctx.lineTo(x, yTop + tickHalf);
      ctx.stroke();
    }

    for (const t of onsetsL) {
      const x = Math.round((t / durationSec) * w);
      ctx.beginPath();
      ctx.moveTo(x, yBot - tickHalf);
      ctx.lineTo(x, yBot + tickHalf);
      ctx.stroke();
    }

    if (resetClear) {
      lastClearedXRef.current = 0;
      lastCursorXRef.current = 0;
    }
  }

  function drawCursor(x) {
    const cursor = cursorCanvasRef.current;
    if (!cursor) return;

    const ctx = cursor.getContext("2d");
    const w = cursor.width;
    const h = cursor.height;
    const dpr = window.devicePixelRatio || 1;

    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.lineWidth = Math.max(2, Math.round(dpr * 1.6));

    const half = ctx.lineWidth / 2;
    const clampedX = Math.min(w - half, Math.max(half, x));

    ctx.beginPath();
    ctx.moveTo(clampedX, 0);
    ctx.lineTo(clampedX, h);
    ctx.stroke();
  }

  function drawTapDotOnCtx(ctx, canvasHeight, x, verdict, hand) {
    const yTop = Math.round(canvasHeight * 0.36);
    const yBot = Math.round(canvasHeight * 0.74);
    const y = hand === "L" ? yBot : yTop;
    const dpr = window.devicePixelRatio || 1;

    let color = getCssVar("--bad");
    if (verdict === "perfetta") color = getCssVar("--ok");
    else if (verdict === "bene") color = getCssVar("--warn");

    const r = Math.max(4, Math.round(dpr * 3));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function redrawTaps() {
    const taps = tapsCanvasRef.current;
    if (!taps) return;

    const ctx = taps.getContext("2d");
    const w = taps.width;
    const h = taps.height;

    ctx.clearRect(0, 0, w, h);

    const currentLoop = loopNoRef.current;
    const prevLoop = currentLoop - 1;
    const clearedPrevUntilX = clearedPrevUntilXRef.current;

    // keep only current + previous loop
    tapEventsRef.current = tapEventsRef.current.filter((e) => e.loopNo >= prevLoop);

    for (const e of tapEventsRef.current) {
      if (e.loopNo === prevLoop && e.x <= clearedPrevUntilX) continue;
      drawTapDotOnCtx(ctx, h, e.x, e.verdict, e.hand);
    }
  }

  // ============================
  // Scheduler
  // ============================
  function scheduleBeat(time) {
    queuedBeatsRef.current.push({ time, beatNumber: beatIndexRef.current + 1 });

    if (metronomeRef.current) {
      const accent = beatIndexRef.current % beatsPerBarRef.current === 0;
      clickSound(time, accent);
    }

    beatIndexRef.current += 1;
    nextBeatTimeRef.current += secondsPerBeatRef.current;
  }

  function scheduleNextNoteForHand(hand, time) {
    const seq = hand === "L" ? seqLRef.current : seqRRef.current;
    if (!seq || seq.length === 0) return;

    const idxRef = hand === "L" ? seqIndexLRef : seqIndexRRef;
    const nextTimeRef = hand === "L" ? nextNoteTimeLRef : nextNoteTimeRRef;
    const qRef = hand === "L" ? queuedNotesLRef : queuedNotesRRef;

    const item = seq[idxRef.current];
    if (!item) return;

    qRef.current.push({ time, uid: item.uid });
    noteSound(time);

    const durSec = item.beats * secondsPerBeatRef.current;
    nextTimeRef.current += durSec;

    idxRef.current += 1;

    if (idxRef.current >= seq.length) {
      if (loopRef.current) {
        idxRef.current = 0;
        nextTimeRef.current = loopStartTimeRef.current + loopDurationSecRef.current;
      } else {
        stop();
      }
    }
  }

  function schedulerTick() {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    if (!isPlayingRef.current) return;

    const now = ctx.currentTime;

    while (nextBeatTimeRef.current < now + SCHEDULE_AHEAD_SEC) {
      scheduleBeat(nextBeatTimeRef.current);
    }

    const seqRNow = seqRRef.current;
    if (seqRNow && seqRNow.length > 0) {
      while (nextNoteTimeRRef.current < now + SCHEDULE_AHEAD_SEC && isPlayingRef.current) {
        scheduleNextNoteForHand("R", nextNoteTimeRRef.current);
      }
    }

    const seqLNow = seqLRef.current;
    if (seqLNow && seqLNow.length > 0) {
      while (nextNoteTimeLRef.current < now + SCHEDULE_AHEAD_SEC && isPlayingRef.current) {
        scheduleNextNoteForHand("L", nextNoteTimeLRef.current);
      }
    }
  }

  // ============================
  // Start / Stop
  // ============================
  function start() {
    if (isPlaying) return;

    ensureAudio();

    // compute onsets & redraw (shared full-bars duration; each hand has its own onsets)
    loopDurationSecRef.current = Math.max(0.001, durationBeats * secondsPerBeatRef.current);
    expectedOnsetsSecRRef.current = computeOnsetsSec(seqR);
    expectedOnsetsSecLRef.current = computeOnsetsSec(seqL);
    redrawPartitionBase(true);

    const ctx = audioCtxRef.current;
    const now = ctx.currentTime;

    const startTime = now + 0.05;
    loopStartTimeRef.current = startTime;

    nextNoteTimeRRef.current = startTime;
    nextNoteTimeLRef.current = startTime;
    nextBeatTimeRef.current = startTime;

    seqIndexRRef.current = 0;
    seqIndexLRef.current = 0;
    beatIndexRef.current = 0;

    queuedBeatsRef.current.length = 0;
    queuedNotesRRef.current.length = 0;
    queuedNotesLRef.current.length = 0;

    lastClearedXRef.current = 0;
    lastCursorXRef.current = 0;
    loopNoRef.current = 0;
    clearedPrevUntilXRef.current = 0;
    tapEventsRef.current = [];

    const taps = tapsCanvasRef.current;
    if (taps) {
      const tctx = taps.getContext("2d");
      tctx.clearRect(0, 0, taps.width, taps.height);
    }

    setTapOutL("—");
    setTapOutR("—");
    setBeatOut("—");
    setPlayingUidL(null);
    setPlayingUidR(null);

    setIsPlaying(true);
    isPlayingRef.current = true;

    schedulerTimerRef.current = window.setInterval(schedulerTick, SCHED_LOOKAHEAD_MS);
  }

  function stop() {
    if (!isPlaying) return;

    setIsPlaying(false);
    isPlayingRef.current = false;

    if (schedulerTimerRef.current) {
      clearInterval(schedulerTimerRef.current);
      schedulerTimerRef.current = null;
    }

    setLedOn(false);
    setBeatOut("—");
    setTapOutL("—");
    setTapOutR("—");
    setPlayingUidL(null);
    setPlayingUidR(null);

    // clear cursor canvas
    const cursor = cursorCanvasRef.current;
    if (cursor) {
      const ctx = cursor.getContext("2d");
      ctx.clearRect(0, 0, cursor.width, cursor.height);
    }

    // clear taps canvas
    const taps = tapsCanvasRef.current;
    if (taps) {
      const ctx = taps.getContext("2d");
      ctx.clearRect(0, 0, taps.width, taps.height);
    }
  }

  // ============================
  // Tap scoring
  // ============================
  function scoreTap(tapTime, hand) {
    if (!isPlaying) return null;
    if (hand === "L" && seqL.length === 0) return null;
    if (hand !== "L" && seqR.length === 0) return null;

    const onsets = hand === "L" ? expectedOnsetsSecLRef.current : expectedOnsetsSecRRef.current;
    const loopStart = loopStartTimeRef.current;
    const loopDur = loopDurationSecRef.current;

    if (!onsets || onsets.length === 0) return null;

    const candidates = [];
    for (const t of onsets) {
      candidates.push(loopStart + t);
      candidates.push(loopStart + t + loopDur);
      candidates.push(loopStart + t - loopDur);
    }

    let best = candidates[0];
    let bestAbs = Math.abs(tapTime - best);

    for (const c of candidates) {
      const a = Math.abs(tapTime - c);
      if (a < bestAbs) {
        bestAbs = a;
        best = c;
      }
    }

    const offsetSec = tapTime - best;
    const offsetMs = Math.round(offsetSec * 1000);
    const absMs = Math.abs(offsetMs);

    let verdict;
    if (absMs <= PERFECT_MS) verdict = "perfetta";
    else if (absMs <= GOOD_MS) verdict = "bene";
    else verdict = offsetMs > 0 ? "ritardo" : "anticipo";

    return { verdict, offsetMs };
  }

  function formatOffset(ms) {
    const sign = ms >= 0 ? "+" : "−";
    return `${sign}${Math.abs(ms)}ms`;
  }

  function handleTap(hand) {
    ensureAudio();
    if (!isPlaying) return;

    const ctx = audioCtxRef.current;
    const tapTime = ctx.currentTime;

    tapSound(tapTime);

    const res = scoreTap(tapTime, hand);
    if (!res) return;

    const msg = `${res.verdict} (${formatOffset(res.offsetMs)})`;
    if (hand === "L") setTapOutL(msg);
    else setTapOutR(msg);

    // save + draw dot at tap position inside current loop
    const taps = tapsCanvasRef.current;
    if (!taps) return;

    const w = taps.width;
    const loopDur = loopDurationSecRef.current;
    const loopStart = loopStartTimeRef.current;

    const rel = mod(tapTime - loopStart, loopDur);
    const x = Math.min(w - 1, Math.max(0, Math.floor((rel / loopDur) * w)));
    tapEventsRef.current.push({ loopNo: loopNoRef.current, x, verdict: res.verdict, hand });
    redrawTaps();
  }

  // ============================
  // Visual RAF loop
  // ============================
  useEffect(() => {
    let rafId = 0;

    function frame() {
      const ctx = audioCtxRef.current;

      if (ctx && isPlaying) {
        const now = ctx.currentTime;

        // beat pulse
        const beatsQueue = queuedBeatsRef.current;
        while (beatsQueue.length && beatsQueue[0].time <= now) {
          const b = beatsQueue.shift();
          setBeatOut(String(b.beatNumber));
          setLedOn(true);
          window.setTimeout(() => setLedOn(false), 60);
        }

        // note highlight (two hands)
        const qR = queuedNotesRRef.current;
        let currentUidR = null;
        while (qR.length && qR[0].time <= now) {
          currentUidR = qR.shift().uid;
        }
        if (currentUidR) setPlayingUidR(currentUidR);

        const qL = queuedNotesLRef.current;
        let currentUidL = null;
        while (qL.length && qL[0].time <= now) {
          currentUidL = qL.shift().uid;
        }
        if (currentUidL) setPlayingUidL(currentUidL);

        // cursor
        const base = baseCanvasRef.current;
        if (base) {
          const w = base.width;
          const loopStart = loopStartTimeRef.current;
          const loopDur = loopDurationSecRef.current;

          const elapsed = now - loopStart;
          let phase = elapsed / loopDur;
          if (!Number.isFinite(phase)) phase = 0;
          if (phase < 0) phase = 0;

          const frac = mod(phase, 1);
          const cursorX = Math.min(w - 1, Math.max(0, Math.floor(frac * w)));

          if (cursorX < lastCursorXRef.current) {
            // wrapped: next loop; clear only previous-loop dots gradually
            loopNoRef.current += 1;
            clearedPrevUntilXRef.current = 0;

            // Advance the loop start to keep it near "now" (also keeps tap scoring stable).
            const loopsPassed = Math.max(1, Math.floor(elapsed / loopDur));
            loopStartTimeRef.current = loopStart + loopsPassed * loopDur;
          }

          clearedPrevUntilXRef.current = cursorX;
          redrawTaps();
          drawCursor(cursorX);

          lastCursorXRef.current = cursorX;
        }
      }

      rafId = requestAnimationFrame(frame);
    }

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, metronome, loop, secondsPerBeat, vol, noteVol, toneHz]);

  // ============================
  // Keyboard shortcuts
  // ============================
  useEffect(() => {
    function onKeyDown(e) {
      const inField = isTypingInField();

      if (e.code === "Space" && !inField) {
        e.preventDefault();
        if (isPlaying) stop();
        else start();
      }

      if ((e.key === "t" || e.key === "T") && !e.repeat) {
        if (!inField) e.preventDefault();
        handleTap("L");
      }

      if ((e.key === "n" || e.key === "N") && !e.repeat) {
        if (!inField) e.preventDefault();
        handleTap("R");
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, seqR, seqL, bps, loop, metronome, vol, noteVol, toneHz]);

  // ============================
  // Drag & drop + editing (virtual staff)
  // ============================
  function onDragStartPalette(e, noteId) {
    e.dataTransfer.setData("text/plain", JSON.stringify({ type: "palette", noteId }));
  }

  function onDragStartStaffItem(e, hand, uid) {
    e.dataTransfer.setData("text/plain", JSON.stringify({ type: "sequence", hand, uid }));
  }

  function beatsAtClientX(e) {
    const track = e.currentTarget;
    const rect = track.getBoundingClientRect();
    const ratio = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
    const clamped = Math.min(1, Math.max(0, ratio));
    return clamped * durationBeats;
  }

  function insertionIndexForBeat(beatPos, seq) {
    let acc = 0;
    for (let i = 0; i < seq.length; i += 1) {
      const next = acc + (seq[i]?.beats || 0);
      if (beatPos <= next) return i;
      acc = next;
    }
    return seq.length;
  }

  function onStaffDrop(hand, e) {
    e.preventDefault();
    if (hand === "L") setDropOverL(false);
    else setDropOverR(false);

    let payload;
    try {
      payload = JSON.parse(e.dataTransfer.getData("text/plain"));
    } catch {
      return;
    }
    if (!payload) return;

    const beatPos = beatsAtClientX(e);

    if (payload.type === "palette") {
      const def = NOTE_LIBRARY.find((n) => n.id === payload.noteId);
      if (!def) return;

      const setter = hand === "L" ? setSeqL : setSeqR;
      setter((prev) => {
        const insertAt = insertionIndexForBeat(beatPos, prev);
        const next = prev.slice();
        next.splice(insertAt, 0, { uid: uid(), id: def.id, name: def.name, beats: def.beats });
        return next;
      });
      return;
    }

    if (payload.type === "sequence") {
      if (payload.hand && payload.hand !== hand) return;
      const draggedUid = payload.uid;

      const setter = hand === "L" ? setSeqL : setSeqR;
      setter((prev) => {
        const fromIdx = prev.findIndex((x) => x.uid === draggedUid);
        if (fromIdx < 0) return prev;

        const next = prev.slice();
        const [moved] = next.splice(fromIdx, 1);

        const insertAt = insertionIndexForBeat(beatPos, next);
        next.splice(insertAt, 0, moved);
        return next;
      });
    }
  }

  function removeSeqItem(hand, itemUid) {
    const setter = hand === "L" ? setSeqL : setSeqR;
    setter((prev) => prev.filter((x) => x.uid !== itemUid));
  }

  function updateSeqItem(hand, itemUid, noteId) {
    const def = NOTE_LIBRARY.find((n) => n.id === noteId);
    if (!def) return;
    const setter = hand === "L" ? setSeqL : setSeqR;
    setter((prev) =>
      prev.map((x) => (x.uid === itemUid ? { ...x, id: def.id, name: def.name, beats: def.beats } : x))
    );
  }

  function clearSequence() {
    setSeqR([]);
    setSeqL([]);
    setSelectedUidR(null);
    setSelectedUidL(null);
    redrawPartitionBase();
  }

  // ============================
  // Render
  // ============================
  return (
    <div className="wrap">
      <h1>Trainer ritmo: metronomo + sequenza note (drag & drop) + tap su tastiera</h1>

      <div className="row">
        <div className="card">
          <div className="controls">
            <div className="ctrlline">
              <label>
                Battiti al secondo (BPS) — base: <b>semiminima</b>
                <input
                  type="range"
                  min="0.5"
                  max="6"
                  step="0.05"
                  value={bps}
                  disabled={isPlaying}
                  onChange={(e) => setBps(Number(e.target.value))}
                />
              </label>

              <div className="meter">
                <div className={`led ${ledOn ? "on" : ""}`} aria-label="Visual pulse" />
                <div className="readout">
                  <div className="pill">
                    BPS: <b>{bps.toFixed(2)}</b>
                  </div>
                  <div className="pill">
                    BPM: <b>{bpm}</b>
                  </div>
                  <div className="pill">
                    Beat: <b>{beatOut}</b>
                  </div>
                  <div className="pill">
                    Tap SX (T): <b>{tapOutL}</b>
                  </div>
                  <div className="pill">
                    Tap DX (N): <b>{tapOutR}</b>
                  </div>
                </div>
              </div>
            </div>

            <div className="ctrlline">
              <label>
                Volume metronomo
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={vol}
                  onChange={(e) => setVol(Number(e.target.value))}
                />
              </label>

              <label>
                Volume note PC
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={noteVol}
                  onChange={(e) => setNoteVol(Number(e.target.value))}
                />
              </label>
            </div>

            <div className="ctrlline">
              <label>
                Suono nota (Hz)
                <input
                  type="range"
                  min="120"
                  max="1200"
                  step="1"
                  value={toneHz}
                  onChange={(e) => setToneHz(Number(e.target.value))}
                />
              </label>

              <label>
                Misura (x/4)
                <input
                  type="number"
                  min="1"
                  max="12"
                  step="1"
                  value={beatsPerBar}
                  disabled={isPlaying}
                  onChange={(e) => setBeatsPerBar(Number(e.target.value))}
                />
              </label>
            </div>

            <div className="btns">
              <button className="primary" onClick={start} disabled={isPlaying}>
                Start
              </button>
              <button onClick={stop} disabled={!isPlaying}>
                Stop
              </button>
              <button
                className="danger"
                onClick={clearSequence}
                disabled={isPlaying && (seqR.length > 0 || seqL.length > 0)}
              >
                Clear sequenza
              </button>

              <label className="check">
                <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
                Loop
              </label>

              <label className="check">
                <input
                  type="checkbox"
                  checked={metronome}
                  onChange={(e) => setMetronome(e.target.checked)}
                />
                Metronomo (click)
              </label>
            </div>

            <div className="hr" />

            <div className="hint">
              - Trascina le note nel pentagramma virtuale.<br />
              - Premi <span className="kbd">T</span> per tap mano sx e <span className="kbd">N</span> per tap mano dx.<br />
              - La partizione ha due corsie: sopra = mano dx, sotto = mano sx.
            </div>
          </div>
        </div>

        <div className="card">
          <div className="palette">
            <div className="hint">
              <b>Palette note</b> (drag)
            </div>

            <div className="paletteGrid">
              {NOTE_LIBRARY.map((n) => (
                <div
                  key={n.id}
                  className="noteTile"
                  draggable
                  onDragStart={(e) => onDragStartPalette(e, n.id)}
                >
                  <div className="noteGlyph" aria-label={n.name} title={n.name}>
                    {noteGlyphFromId(n.id)}
                  </div>
                  <div className="noteMeta">{n.label}</div>
                </div>
              ))}
            </div>

            <div className="hr" />
            <div className="hint">
              Tip: per sincopi, combina <b>crome</b> / <b>puntate</b> con <b>semicrome</b>.
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="sequence">
          <div className="hint">
            <b>Pentagramma virtuale</b> — trascina qui le note — DX: <b>{totalBeatsR.toFixed(2)}</b> · SX:{" "}
            <b>{totalBeatsL.toFixed(2)}</b> · totale: <b>{totalBeats.toFixed(2)}</b> beat
          </div>

          <div className="noteStrip" aria-label="Pentagrammi virtuali (senza pentagramma)">
            <div className="hint">
              <b>Mano destra</b> (chiave di sol) <span className="kbd">𝄞</span>
            </div>

            <div
              className={`noteStripTrack ${dropOverR ? "over" : ""}`}
              onClick={() => setSelectedUidR(null)}
              onDragOver={(e) => {
                e.preventDefault();
                setDropOverR(true);
              }}
              onDragLeave={() => setDropOverR(false)}
              onDrop={(e) => onStaffDrop("R", e)}
              aria-label="Area pentagramma mano destra: drop e trascina"
              role="application"
            >
              {Array.from({ length: barsCount + 1 }).map((_, i) => (
                <div
                  key={`bar-r-${i}`}
                  className="noteStripBar"
                  style={{ left: `${(i / barsCount) * 100}%` }}
                  aria-hidden="true"
                />
              ))}

              {layoutR.items.map((it) => (
                <div
                  key={it.uid}
                  className={`noteStripItem ${playingUidR === it.uid ? "playing" : ""} ${
                    selectedUidR === it.uid ? "selected" : ""
                  }`}
                  style={{ left: `${it.leftPct}%`, width: `${it.widthPct}%` }}
                  title={`${it.name} · ${it.beats} beat`}
                  draggable
                  onDragStart={(e) => onDragStartStaffItem(e, "R", it.uid)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedUidR(it.uid);
                  }}
                >
                  <span className="noteStripGlyph" aria-label={`${it.name}, ${it.beats} beat`}>
                    {it.glyph}
                  </span>
                </div>
              ))}

              {layoutR.items.length === 0 ? (
                <div className="noteStripEmpty">Trascina qui i simboli dalla palette.</div>
              ) : null}
            </div>

            {selectedItemR ? (
              <div className="noteEdit" aria-label="Modifica nota mano destra">
                <label>
                  Tipo
                  <select
                    value={selectedItemR.id || "quarter"}
                    onChange={(e) => updateSeqItem("R", selectedItemR.uid, e.target.value)}
                    disabled={isPlaying}
                  >
                    {NOTE_LIBRARY.map((n) => (
                      <option key={n.id} value={n.id}>
                        {noteGlyphFromId(n.id)}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="btns">
                  <button
                    className="danger"
                    onClick={() => {
                      removeSeqItem("R", selectedItemR.uid);
                      setSelectedUidR(null);
                    }}
                    disabled={isPlaying}
                  >
                    Elimina
                  </button>
                </div>
              </div>
            ) : null}

            <div className="hr" />

            <div className="hint">
              <b>Mano sinistra</b> (chiave di basso) <span className="kbd">𝄢</span>
            </div>

            <div
              className={`noteStripTrack ${dropOverL ? "over" : ""}`}
              onClick={() => setSelectedUidL(null)}
              onDragOver={(e) => {
                e.preventDefault();
                setDropOverL(true);
              }}
              onDragLeave={() => setDropOverL(false)}
              onDrop={(e) => onStaffDrop("L", e)}
              aria-label="Area pentagramma mano sinistra: drop e trascina"
              role="application"
            >
              {Array.from({ length: barsCount + 1 }).map((_, i) => (
                <div
                  key={`bar-l-${i}`}
                  className="noteStripBar"
                  style={{ left: `${(i / barsCount) * 100}%` }}
                  aria-hidden="true"
                />
              ))}

              {layoutL.items.map((it) => (
                <div
                  key={it.uid}
                  className={`noteStripItem ${playingUidL === it.uid ? "playing" : ""} ${
                    selectedUidL === it.uid ? "selected" : ""
                  }`}
                  style={{ left: `${it.leftPct}%`, width: `${it.widthPct}%` }}
                  title={`${it.name} · ${it.beats} beat`}
                  draggable
                  onDragStart={(e) => onDragStartStaffItem(e, "L", it.uid)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedUidL(it.uid);
                  }}
                >
                  <span className="noteStripGlyph" aria-label={`${it.name}, ${it.beats} beat`}>
                    {it.glyph}
                  </span>
                </div>
              ))}

              {layoutL.items.length === 0 ? (
                <div className="noteStripEmpty">Trascina qui i simboli dalla palette.</div>
              ) : null}
            </div>

            {selectedItemL ? (
              <div className="noteEdit" aria-label="Modifica nota mano sinistra">
                <label>
                  Tipo
                  <select
                    value={selectedItemL.id || "quarter"}
                    onChange={(e) => updateSeqItem("L", selectedItemL.uid, e.target.value)}
                    disabled={isPlaying}
                  >
                    {NOTE_LIBRARY.map((n) => (
                      <option key={n.id} value={n.id}>
                        {noteGlyphFromId(n.id)}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="btns">
                  <button
                    className="danger"
                    onClick={() => {
                      removeSeqItem("L", selectedItemL.uid);
                      setSelectedUidL(null);
                    }}
                    disabled={isPlaying}
                  >
                    Elimina
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <div className="hint">
            Tasti rapidi: <span className="kbd">Space</span> = Start/Stop · <span className="kbd">T</span> = Tap SX ·{" "}
            <span className="kbd">N</span> = Tap DX
          </div>
        </div>
      </div>

      <div className="card">
        <div className="hint">
          <b>Vista partizione</b>
        </div>

        <div className="partitionWrap" ref={partitionWrapRef}>
          <canvas ref={baseCanvasRef} className="partitionCanvas" />
          <canvas ref={tapsCanvasRef} className="partitionCanvas taps" />
          <canvas ref={cursorCanvasRef} className="partitionCanvas cursor" />
        </div>

        <div className="partitionLegend">
          <span className="dot">
            <span className="sw acc" /> Note previste (blu)
          </span>
          <span className="dot">
            <span className="sw ok" /> Perfetta (verde)
          </span>
          <span className="dot">
            <span className="sw warn" /> Bene (giallo)
          </span>
          <span className="dot">
            <span className="sw bad" /> Anticipo/Ritardo (rosso)
          </span>
        </div>
      </div>
    </div>
  );
}
