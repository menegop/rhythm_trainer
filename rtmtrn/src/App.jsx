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
  const [loop, setLoop] = useState(true);
  const [metronome, setMetronome] = useState(true);

  // --- sequence
  const [sequence, setSequence] = useState([]); // {uid, name, beats}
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
  const sequenceRef = useRef([]);

  // ============================
  // Canvas refs + drawing state
  // ============================
  const baseCanvasRef = useRef(null);
  const cursorCanvasRef = useRef(null);
  const partitionWrapRef = useRef(null);

  const lastCursorXRef = useRef(0);
  const lastClearedXRef = useRef(0);

  // ============================
  // Derived
  // ============================
  const bpm = useMemo(() => Math.round(bps * 60), [bps]);
  const secondsPerBeat = useMemo(() => 1 / Math.max(0.0001, bps), [bps]);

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
    const durationSec = Math.max(0.001, total * secondsPerBeat);

    let accBeats = 0;
    const onsets = localSequence.map((s) => {
      const t = accBeats * secondsPerBeat;
      accBeats += s.beats;
      return t;
    });

    return { durationSec, onsets };
  }

  // ============================
  // Canvas sizing
  // ============================
  function resizeCanvases() {
    const base = baseCanvasRef.current;
    const cursor = cursorCanvasRef.current;
    if (!base || !cursor) return;

    const rect = base.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));

    for (const c of [base, cursor]) {
      c.width = w;
      c.height = h;
    }

    redrawPartitionBase();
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

    // expected ticks
    if (sequence.length > 0) {
      const { durationSec, onsets } = computeExpectedOnsets(sequence);

      loopDurationSecRef.current = durationSec;
      expectedOnsetsSecRef.current = onsets;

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
    }

    if (resetClear) {
      lastClearedXRef.current = 0;
      lastCursorXRef.current = 0;
    }
  }

  function clearBehindCursor(cursorX) {
    const base = baseCanvasRef.current;
    if (!base) return;

    const ctx = base.getContext("2d");
    const w = base.width;
    const h = base.height;

    const last = lastClearedXRef.current;
    if (cursorX <= last) return;

    // Salva i dati dell'immagine nella regione da cancellare
    const imageData = ctx.getImageData(last, 0, cursorX - last, h);
    const data = imageData.data;

    // Calcola il colore CSS delle barre blu (expected ticks)
    const accColor = getCssVar("--acc");
    const rgb = parseRgbColor(accColor);

    // Cancella i pixel che NON sono barre blu
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];

      // Se il pixel non è della baseline o delle barre blu, lo cancelliamo
      if (a > 0) {
        const isTick = rgb && Math.abs(r - rgb.r) < 30 && Math.abs(g - rgb.g) < 30 && Math.abs(b - rgb.b) < 30;
        const isBaseline = r > 200 && g > 200 && b > 200 && a < 100; // baseline grigia semi-trasparente
        
        if (!isTick && !isBaseline) {
          // Cancella questo pixel (è un pallino colorato)
          data[i + 3] = 0;
        }
      }
    }

    // Prima cancella tutto, poi ridisegna solo le barre
    ctx.clearRect(last, 0, cursorX - last, h);
    ctx.putImageData(imageData, last, 0);

    lastClearedXRef.current = Math.min(cursorX, w);
  }

  function parseRgbColor(color) {
    if (!color) return null;
    // Converte colori hex come #5dd6ff in RGB
    if (color.startsWith("#")) {
      const hex = color.slice(1);
      if (hex.length === 6) {
        return {
          r: parseInt(hex.slice(0, 2), 16),
          g: parseInt(hex.slice(2, 4), 16),
          b: parseInt(hex.slice(4, 6), 16),
        };
      }
    }
    return null;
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
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, h);
    ctx.stroke();
  }

  function drawTapDot(x, verdict) {
    const base = baseCanvasRef.current;
    if (!base) return;

    const ctx = base.getContext("2d");
    const h = base.height;
    const y = Math.round(h * 0.58);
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

  // ============================
  // Scheduler
  // ============================
  function scheduleBeat(time) {
    queuedBeatsRef.current.push({ time, beatNumber: beatIndexRef.current + 1 });

    if (metronomeRef.current) {
      const accent = beatIndexRef.current % 4 === 0;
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
        loopStartTimeRef.current += loopDurationSecRef.current;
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
      loopDurationSecRef.current = Math.max(0.001, 4 * secondsPerBeatRef.current);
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

    // draw dot at tap position inside current loop
    const base = baseCanvasRef.current;
    if (!base) return;

    const w = base.width;
    const loopDur = loopDurationSecRef.current;
    const loopStart = loopStartTimeRef.current;

    const rel = mod(tapTime - loopStart, loopDur);
    const x = Math.round((rel / loopDur) * w);
    drawTapDot(x, res.verdict);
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
          const cursorX = Math.round(frac * w);

          if (cursorX < lastCursorXRef.current) {
            // wrapped: redraw expected ticks and reset clear
            redrawPartitionBase(true);
          }

          clearBehindCursor(cursorX);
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
  // Drag & drop logic
  // ============================
  function onDragStartPalette(e, noteId) {
    e.dataTransfer.setData("text/plain", JSON.stringify({ type: "palette", noteId }));
  }

  function onDragStartSequence(e, uid) {
    e.dataTransfer.setData("text/plain", JSON.stringify({ type: "sequence", uid }));
  }

  function onDropZoneDrop(e) {
    e.preventDefault();
    setDropOver(false);

    let payload;
    try {
      payload = JSON.parse(e.dataTransfer.getData("text/plain"));
    } catch {
      return;
    }
    if (!payload) return;

    if (payload.type === "palette") {
      const def = NOTE_LIBRARY.find((n) => n.id === payload.noteId);
      if (!def) return;

      setSequence((prev) => [...prev, { uid: uid(), name: def.name, beats: def.beats }]);
      return;
    }

    if (payload.type === "sequence") {
      const draggedUid = payload.uid;
      const targetEl = e.target.closest(".seqItem");
      if (!targetEl) return;
      const targetUid = targetEl.dataset.uid;
      if (!targetUid || draggedUid === targetUid) return;

      setSequence((prev) => {
        const fromIdx = prev.findIndex((x) => x.uid === draggedUid);
        const toIdx = prev.findIndex((x) => x.uid === targetUid);
        if (fromIdx < 0 || toIdx < 0) return prev;

        const next = prev.slice();
        const [moved] = next.splice(fromIdx, 1);
        next.splice(toIdx, 0, moved);
        return next;
      });
    }
  }

  function removeSeqItem(itemUid) {
    setSequence((prev) => prev.filter((x) => x.uid !== itemUid));
  }

  function clearSequence() {
    setSequence([]);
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
              - Trascina le note nella sequenza.<br />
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
                  <div className="noteName">{n.name}</div>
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
            <b>Sequenza</b> (drop qui) — totale: <b>{totalBeats.toFixed(2)}</b> beat
          </div>

          <div
            className={`dropZone ${dropOver ? "over" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDropOver(true);
            }}
            onDragLeave={() => setDropOver(false)}
            onDrop={onDropZoneDrop}
            aria-label="Sequence drop zone"
          >
            {sequence.map((item) => (
              <div
                key={item.uid}
                className={`seqItem ${playingUid === item.uid ? "playing" : ""}`}
                draggable
                data-uid={item.uid}
                onDragStart={(e) => onDragStartSequence(e, item.uid)}
              >
                <span>
                  <b>{item.name}</b> · {item.beats}b
                </span>
                <button className="x" onClick={() => removeSeqItem(item.uid)} title="Rimuovi" aria-label="Rimuovi">
                  ×
                </button>
              </div>
            ))}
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
