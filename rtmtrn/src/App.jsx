import React, { useEffect, useMemo, useRef, useState } from "react";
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
  const [sequence, setSequence] = useState([]); // {uid, id, name, beats}
  const totalBeats = useMemo(
    () => sequence.reduce((a, s) => a + s.beats, 0),
    [sequence]
  );

  // --- playback UI
  const [isPlaying, setIsPlaying] = useState(false);
  const [ledOn, setLedOn] = useState(false);
  const [beatOut, setBeatOut] = useState("—");
  const [tapOut, setTapOut] = useState("—");
  const [playingUid, setPlayingUid] = useState(null);
  const [selectedUid, setSelectedUid] = useState(null);

  // --- drag UI
  const [dropOver, setDropOver] = useState(false);

  // ============================
  // Audio + scheduler refs (kept out of React state on purpose)
  // ============================
  const audioCtxRef = useRef(null);
  const schedulerTimerRef = useRef(null);

  const loopStartTimeRef = useRef(0);
  const loopDurationSecRef = useRef(0.001);
  const expectedOnsetsSecRef = useRef([]); // seconds from loopStartTime

  const nextNoteTimeRef = useRef(0);
  const nextBeatTimeRef = useRef(0);
  const seqIndexRef = useRef(0);
  const beatIndexRef = useRef(0);

  const queuedBeatsRef = useRef([]); // {time, beatNumber}
  const queuedNotesRef = useRef([]); // {time, uid}

  // Live mirrors for values used in scheduler callbacks (avoid stale closures)
  const isPlayingRef = useRef(false);
  const metronomeRef = useRef(true);
  const loopRef = useRef(true);
  const secondsPerBeatRef = useRef(0.5);
  const volRef = useRef(0.6);
  const noteVolRef = useRef(0.6);
  const toneHzRef = useRef(440);
  const beatsPerBarRef = useRef(4);
  const sequenceRef = useRef([]);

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
  const tapEventsRef = useRef([]); // { loopNo, x, verdict }
  const loopNoRef = useRef(0);
  const clearedPrevUntilXRef = useRef(0);

  // ============================
  // Derived
  // ============================
  const bpm = useMemo(() => Math.round(bps * 60), [bps]);
  const secondsPerBeat = useMemo(() => 1 / Math.max(0.0001, bps), [bps]);

  const barsCount = useMemo(() => {
    const bpb = Math.max(1, Math.floor(beatsPerBar || 4));
    const needed = totalBeats > 0 ? Math.ceil(totalBeats / bpb) : 1;
    return Math.max(1, needed);
  }, [totalBeats, beatsPerBar]);

  const durationBeats = useMemo(() => {
    const bpb = Math.max(1, Math.floor(beatsPerBar || 4));
    return Math.max(1, barsCount * bpb);
  }, [barsCount, beatsPerBar]);

  const sequenceLayout = useMemo(() => {
    let beatCursor = 0;
    // Use full-bars length so the strip includes the trailing rest to complete the last bar
    const total = Math.max(1, durationBeats);

    const items = sequence.map((s) => {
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
  }, [sequence, durationBeats]);

  const selectedItem = useMemo(
    () => sequence.find((x) => x.uid === selectedUid) || null,
    [sequence, selectedUid]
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
    sequenceRef.current = sequence;
  }, [sequence]);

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
  function computeExpectedOnsets(localSequence) {
    const total = localSequence.reduce((a, s) => a + s.beats, 0);
    const bpb = Math.max(1, Math.floor(beatsPerBarRef.current || 4));
    const bars = total > 0 ? Math.max(1, Math.ceil(total / bpb)) : 1;
    const durBeats = Math.max(1, bars * bpb);
    const durationSec = Math.max(0.001, durBeats * secondsPerBeat);

    let accBeats = 0;
    const onsets = localSequence.map((s) => {
      const t = accBeats * secondsPerBeat;
      accBeats += s.beats;
      return t;
    });

    return { durationSec, onsets, bars, durBeats };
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
  }, [sequence, bps, isPlaying]);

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

    const y = Math.round(h * 0.58);
    const dpr = window.devicePixelRatio || 1;

    // baseline
    ctx.lineWidth = Math.max(1, Math.round(dpr));
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();

    // expected ticks + bar lines
    if (sequence.length > 0) {
      const { durationSec, onsets, bars } = computeExpectedOnsets(sequence);

      loopDurationSecRef.current = durationSec;
      expectedOnsetsSecRef.current = onsets;

      // bar lines (including final bar line)
      ctx.strokeStyle = "rgba(255,255,255,0.14)";
      ctx.lineWidth = Math.max(1, Math.round(dpr));
      for (let i = 0; i <= bars; i += 1) {
        const x = Math.round((i / bars) * w);
        ctx.beginPath();
        ctx.moveTo(x, y - Math.round(h * 0.28));
        ctx.lineTo(x, y + Math.round(h * 0.28));
        ctx.stroke();
      }

      ctx.strokeStyle = getCssVar("--acc");
      ctx.lineWidth = Math.max(2, Math.round(dpr * 1.6));

      for (const t of onsets) {
        const x = Math.round((t / durationSec) * w);
        ctx.beginPath();
        ctx.moveTo(x, y - Math.round(h * 0.22));
        ctx.lineTo(x, y + Math.round(h * 0.22));
        ctx.stroke();
      }
    } else {
      loopDurationSecRef.current = 0.001;
      expectedOnsetsSecRef.current = [];

      // bar lines for empty sequence (one bar)
      const bars = 1;
      ctx.strokeStyle = "rgba(255,255,255,0.14)";
      ctx.lineWidth = Math.max(1, Math.round(dpr));
      for (let i = 0; i <= bars; i += 1) {
        const x = Math.round((i / bars) * w);
        ctx.beginPath();
        ctx.moveTo(x, y - Math.round(h * 0.28));
        ctx.lineTo(x, y + Math.round(h * 0.28));
        ctx.stroke();
      }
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

  function drawTapDotOnCtx(ctx, canvasHeight, x, verdict) {
    const y = Math.round(canvasHeight * 0.58);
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
      drawTapDotOnCtx(ctx, h, e.x, e.verdict);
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

  function scheduleNextNote(time) {
    const seq = sequenceRef.current;
    if (!seq || seq.length === 0) return;

    const item = seq[seqIndexRef.current];
    queuedNotesRef.current.push({ time, uid: item.uid });

    noteSound(time);

    const durSec = item.beats * secondsPerBeatRef.current;
    nextNoteTimeRef.current += durSec;

    seqIndexRef.current += 1;

    if (seqIndexRef.current >= seq.length) {
      if (loopRef.current) {
        seqIndexRef.current = 0;
        // The loop can be longer than the sequence (we round up to full bars).
        // So we do NOT move loopStartTimeRef here (that would freeze the cursor).
        // Instead, jump the next note to the next loop boundary.
        nextNoteTimeRef.current = loopStartTimeRef.current + loopDurationSecRef.current;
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

    const seq = sequenceRef.current;
    if (seq && seq.length > 0) {
      while (nextNoteTimeRef.current < now + SCHEDULE_AHEAD_SEC && isPlayingRef.current) {
        scheduleNextNote(nextNoteTimeRef.current);
      }
    }
  }

  // ============================
  // Start / Stop
  // ============================
  function start() {
    if (isPlaying) return;

    ensureAudio();

    // compute onsets & redraw
    if (sequence.length > 0) {
      const { durationSec, onsets } = computeExpectedOnsets(sequence);
      loopDurationSecRef.current = durationSec;
      expectedOnsetsSecRef.current = onsets;
    } else {
      // Metronomo-only: give a sensible loop length (1 bar = 4 beats)
      loopDurationSecRef.current = Math.max(0.001, beatsPerBarRef.current * secondsPerBeatRef.current);
      expectedOnsetsSecRef.current = [];
    }
    redrawPartitionBase(true);

    const ctx = audioCtxRef.current;
    const now = ctx.currentTime;

    const startTime = now + 0.05;
    loopStartTimeRef.current = startTime;

    nextNoteTimeRef.current = startTime;
    nextBeatTimeRef.current = startTime;

    seqIndexRef.current = 0;
    beatIndexRef.current = 0;

    queuedBeatsRef.current.length = 0;
    queuedNotesRef.current.length = 0;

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

    setTapOut("—");
    setBeatOut("—");
    setPlayingUid(null);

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
    setTapOut("—");
    setPlayingUid(null);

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
  function scoreTap(tapTime) {
    if (!isPlaying) return null;
    if (sequence.length === 0) return null;

    const onsets = expectedOnsetsSecRef.current;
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

  function handleTap() {
    ensureAudio();
    if (!isPlaying) return;

    const ctx = audioCtxRef.current;
    const tapTime = ctx.currentTime;

    tapSound(tapTime);

    const res = scoreTap(tapTime);
    if (!res) return;

    setTapOut(`${res.verdict} (${formatOffset(res.offsetMs)})`);

    // save + draw dot at tap position inside current loop
    const taps = tapsCanvasRef.current;
    if (!taps) return;

    const w = taps.width;
    const loopDur = loopDurationSecRef.current;
    const loopStart = loopStartTimeRef.current;

    const rel = mod(tapTime - loopStart, loopDur);
    const x = Math.min(w - 1, Math.max(0, Math.floor((rel / loopDur) * w)));
    tapEventsRef.current.push({ loopNo: loopNoRef.current, x, verdict: res.verdict });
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

        // note highlight
        const notesQueue = queuedNotesRef.current;
        let currentUid = null;
        while (notesQueue.length && notesQueue[0].time <= now) {
          currentUid = notesQueue.shift().uid;
        }
        if (currentUid) setPlayingUid(currentUid);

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
        handleTap();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, sequence, bps, loop, metronome, vol, noteVol, toneHz]);

  // ============================
  // Drag & drop + editing (virtual staff)
  // ============================
  function onDragStartPalette(e, noteId) {
    e.dataTransfer.setData("text/plain", JSON.stringify({ type: "palette", noteId }));
  }

  function onDragStartStaffItem(e, uid) {
    e.dataTransfer.setData("text/plain", JSON.stringify({ type: "sequence", uid }));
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

  function onStaffDrop(e) {
    e.preventDefault();
    setDropOver(false);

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

      setSequence((prev) => {
        const insertAt = insertionIndexForBeat(beatPos, prev);
        const next = prev.slice();
        next.splice(insertAt, 0, { uid: uid(), id: def.id, name: def.name, beats: def.beats });
        return next;
      });
      return;
    }

    if (payload.type === "sequence") {
      const draggedUid = payload.uid;
      setSequence((prev) => {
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

  function removeSeqItem(itemUid) {
    setSequence((prev) => prev.filter((x) => x.uid !== itemUid));
  }

  function updateSeqItem(itemUid, noteId) {
    const def = NOTE_LIBRARY.find((n) => n.id === noteId);
    if (!def) return;
    setSequence((prev) =>
      prev.map((x) => (x.uid === itemUid ? { ...x, id: def.id, name: def.name, beats: def.beats } : x))
    );
  }

  function clearSequence() {
    setSequence([]);
    setSelectedUid(null);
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
                    Tap (T): <b>{tapOut}</b>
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
              <button className="danger" onClick={clearSequence} disabled={isPlaying && sequence.length > 0}>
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
              - Premi <span className="kbd">T</span> per “tap”: perfetta / bene / anticipo / ritardo + ms.<br />
              - La linea è la partizione: tratti blu = attacchi previsti, cursore = avanzamento, pallini = i tuoi tap.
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
            <b>Pentagramma virtuale</b> — trascina qui le note — totale: <b>{totalBeats.toFixed(2)}</b> beat
          </div>

          <div className="noteStrip" aria-label="Pentagramma virtuale (senza pentagramma)">
            <div
              className={`noteStripTrack ${dropOver ? "over" : ""}`}
              onClick={() => setSelectedUid(null)}
              onDragOver={(e) => {
                e.preventDefault();
                setDropOver(true);
              }}
              onDragLeave={() => setDropOver(false)}
              onDrop={onStaffDrop}
              aria-label="Area pentagramma: drop e trascina"
              role="application"
            >
              {Array.from({ length: barsCount + 1 }).map((_, i) => (
                <div
                  key={`bar-${i}`}
                  className="noteStripBar"
                  style={{ left: `${(i / barsCount) * 100}%` }}
                  aria-hidden="true"
                />
              ))}

              {sequenceLayout.items.map((it) => (
                <div
                  key={it.uid}
                  className={`noteStripItem ${playingUid === it.uid ? "playing" : ""} ${
                    selectedUid === it.uid ? "selected" : ""
                  }`}
                  style={{ left: `${it.leftPct}%`, width: `${it.widthPct}%` }}
                  title={`${it.name} · ${it.beats} beat`}
                  draggable
                  onDragStart={(e) => onDragStartStaffItem(e, it.uid)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedUid(it.uid);
                  }}
                >
                  <span className="noteStripGlyph" aria-label={`${it.name}, ${it.beats} beat`}>
                    {it.glyph}
                  </span>
                </div>
              ))}

              {sequenceLayout.items.length === 0 ? (
                <div className="noteStripEmpty">Trascina qui i simboli dalla palette.</div>
              ) : null}
            </div>

            {selectedItem ? (
              <div className="noteEdit" aria-label="Modifica nota">
                <label>
                  Tipo
                  <select
                    value={selectedItem.id || "quarter"}
                    onChange={(e) => updateSeqItem(selectedItem.uid, e.target.value)}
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
                      removeSeqItem(selectedItem.uid);
                      setSelectedUid(null);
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
            Tasti rapidi: <span className="kbd">Space</span> = Start/Stop · <span className="kbd">T</span> = Tap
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
