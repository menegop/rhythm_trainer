import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";

// ============================
// Data model
// ============================
const NOTE_LIBRARY = [
  { id: "whole", name: "Whole note", beats: 4, label: "4 beats" },
  { id: "half", name: "Half note", beats: 2, label: "2 beats" },
  { id: "quarter", name: "Quarter note", beats: 1, label: "1 beat" },
  { id: "eighth", name: "Eighth note", beats: 0.5, label: "0.5 beat" },
  { id: "sixteenth", name: "Sixteenth note", beats: 0.25, label: "0.25 beat" },
  { id: "half_d", name: "Dotted half note", beats: 3, label: "3 beats (×1.5)" },
  { id: "q_d", name: "Dotted quarter note", beats: 1.5, label: "1.5 beats (×1.5)" },
  { id: "e_d", name: "Dotted eighth note", beats: 0.75, label: "0.75 beat (×1.5)" },

  // Rests (silences)
  { id: "rest_whole", name: "Whole rest", beats: 4, label: "Rest · 4 beats" },
  { id: "rest_half", name: "Half rest", beats: 2, label: "Rest · 2 beats" },
  { id: "rest_quarter", name: "Quarter rest", beats: 1, label: "Rest · 1 beat" },
  { id: "rest_eighth", name: "Eighth rest", beats: 0.5, label: "Rest · 0.5 beat" },
  { id: "rest_sixteenth", name: "Sixteenth rest", beats: 0.25, label: "Rest · 0.25 beat" },
];

const RHYTHM_STORAGE_KEY = "rtmtrn.rhythms.v1";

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
    name: "4/4 — ♩ + ♪ + ♪ + ♩ (RH)",
    beatsPerBar: 4,
    seqR: ["quarter", "eighth", "eighth", "quarter"],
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
    id: "preset_both_4_4",
    name: "4/4 — RH quarters + LH halves",
    beatsPerBar: 4,
    seqR: ["quarter", "quarter", "quarter", "quarter"],
    seqL: ["half", "half"],
  },
];

function isRestId(noteId) {
  return String(noteId || "").startsWith("rest_");
}

function computeOnsetsBeats(localSequence) {
  let accBeats = 0;
  const onsets = [];
  for (const s of localSequence || []) {
    if (s && !isRestId(s?.id)) onsets.push(accBeats);
    accBeats += s?.beats || 0;
  }
  return onsets;
}

function noteGlyphFromId(noteId) {
  // Unicode musical symbols (best-effort across platforms)
  // whole: 𝅝  half: 𝅗𝅥  quarter: ♩  eighth: ♪  sixteenth: 𝅘𝅥𝅯
  // rests: whole 𝄻  half 𝄼  quarter 𝄽  eighth 𝄾  sixteenth 𝄿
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
    case "rest_whole":
      return "𝄻";
    case "rest_half":
      return "𝄼";
    case "rest_quarter":
      return "𝄽";
    case "rest_eighth":
      return "𝄾";
    case "rest_sixteenth":
      return "𝄿";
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

function safeParseJson(value, fallback) {
  try {
    const cleaned =
      typeof value === "string"
        ? value
            .replace(/^\uFEFF/, "") // strip UTF-8 BOM
            .trim()
        : value;
    const parsed = JSON.parse(cleaned);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

// ============================
// Timing / scoring constants
// ============================
const SCHED_LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD_SEC = 0.12;

const PERFECT_MS = 20;
const GOOD_MS = 60;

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
  const [noteVolR, setNoteVolR] = useState(0.7);
  const [noteVolL, setNoteVolL] = useState(0.7);
  const [toneHzR, setToneHzR] = useState(660);
  const [toneHzL, setToneHzL] = useState(330);
  const [beatsPerBar, setBeatsPerBar] = useState(4); // e.g. 4/4, 3/4 (denominator fixed to 4)
  const [loop, setLoop] = useState(true);
  const [metronome, setMetronome] = useState(true);
  const [tempoPresetId, setTempoPresetId] = useState("custom");
  const [showPlayhead, setShowPlayhead] = useState(true);
  const [countInBar, setCountInBar] = useState(false);

  // --- rhythm library
  const [rhythmName, setRhythmName] = useState("");
  const savedRhythmsStorageOkRef = useRef(true);
  const [savedRhythms, setSavedRhythms] = useState(() => {
    const raw = window.localStorage?.getItem(RHYTHM_STORAGE_KEY);
    if (!raw) {
      savedRhythmsStorageOkRef.current = true;
      return [];
    }
    try {
      const parsed = safeParseJson(raw, []);
      const list = Array.isArray(parsed) ? parsed : [];
      savedRhythmsStorageOkRef.current = Array.isArray(parsed);
      return list;
    } catch {
      // If storage is corrupted/unreadable, avoid overwriting it with []
      savedRhythmsStorageOkRef.current = false;
      return [];
    }
  }); // {id,name,beatsPerBar,seqR,seqL,createdAt}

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

  useEffect(() => {
    if (!savedRhythmsStorageOkRef.current) return;
    try {
      window.localStorage?.setItem(RHYTHM_STORAGE_KEY, JSON.stringify(savedRhythms));
    } catch {
      // ignore quota / privacy mode
    }
  }, [savedRhythms]);

  function normalizeStoredRhythm(r) {
    if (!r || typeof r !== "object") return null;
    const name = String(r.name || "").trim();
    if (!name) return null;

    const bpb = Math.max(1, Math.floor(r.beatsPerBar || 4));

    // Prefer compact arrays of note ids. Accept legacy shapes.
    const seqRIds = Array.isArray(r.seqR) ? r.seqR : Array.isArray(r.right) ? r.right : [];
    const seqLIds = Array.isArray(r.seqL) ? r.seqL : Array.isArray(r.left) ? r.left : [];

    return {
      id: String(r.id || uid()),
      name,
      beatsPerBar: bpb,
      seqR: seqRIds,
      seqL: seqLIds,
      createdAt: Number(r.createdAt || Date.now()),
    };
  }

  function loadRhythm(rhythm) {
    const r = normalizeStoredRhythm(rhythm);
    if (!r) return;
    if (isPlaying) return;

    setBeatsPerBar(r.beatsPerBar);
    setSeqR(buildSeqFromIds(r.seqR));
    setSeqL(buildSeqFromIds(r.seqL));
  }

  function exportCurrentPartitionJson() {
    if (isPlaying) return;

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

    URL.revokeObjectURL(url);

    setJsonIoMsg("Exported JSON.");
  }

  function importPartitionObject(obj) {
    if (!obj || typeof obj !== "object") return false;

    const bpb = Math.max(1, Math.floor(obj.beatsPerBar || obj.timeSig || 4));
    const seqRRaw = Array.isArray(obj.seqR)
      ? obj.seqR
      : Array.isArray(obj.right)
        ? obj.right
        : Array.isArray(obj.seqRight)
          ? obj.seqRight
          : [];
    const seqLRaw = Array.isArray(obj.seqL)
      ? obj.seqL
      : Array.isArray(obj.left)
        ? obj.left
        : Array.isArray(obj.seqLeft)
          ? obj.seqLeft
          : [];

    const normIds = (arr) =>
      (Array.isArray(arr) ? arr : [])
        .map((x) => {
          if (typeof x === "string") return x;
          if (x && typeof x === "object" && typeof x.id === "string") return x.id;
          return null;
        })
        .filter(Boolean);

    setBeatsPerBar(bpb);
    setSeqR(buildSeqFromIds(normIds(seqRRaw)));
    setSeqL(buildSeqFromIds(normIds(seqLRaw)));
    return true;
  }

  async function onImportJsonFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (isPlaying) return;

    setJsonIoMsg("");

    try {
      const text = await file.text();
      const parsed = safeParseJson(text, null);
      if (!parsed) {
        setJsonIoMsg("Import failed: invalid JSON.");
        return;
      }

      const ok = importPartitionObject(parsed);
      setJsonIoMsg(ok ? "Imported." : "Import failed: unsupported format.");
    } catch {
      setJsonIoMsg("Import failed.");
    }
  }

  function saveCurrentRhythm() {
    const name = rhythmName.trim();
    if (!name) return;
    if (seqR.length === 0 && seqL.length === 0) return;
    if (isPlaying) return;

    const snapshot = {
      id: uid(),
      name,
      beatsPerBar: Math.max(1, Math.floor(beatsPerBar || 4)),
      seqR: seqR.map((x) => x.id).filter(Boolean),
      seqL: seqL.map((x) => x.id).filter(Boolean),
      createdAt: Date.now(),
    };

    setSavedRhythms((prev) => [snapshot, ...prev]);
    setRhythmName("");
  }

  function deleteSavedRhythm(rhythmId) {
    setSavedRhythms((prev) => prev.filter((r) => String(r.id) !== String(rhythmId)));
  }

  // --- sequences
  const [seqR, setSeqR] = useState([]); // right hand (treble clef)
  const [seqL, setSeqL] = useState([]); // left hand (bass clef)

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

  const [scoreL, setScoreL] = useState({ perfect: 0, good: 0, bad: 0, total: 0 });
  const [scoreR, setScoreR] = useState({ perfect: 0, good: 0, bad: 0, total: 0 });

  // --- drag UI
  const [dropOverR, setDropOverR] = useState(false);
  const [dropOverL, setDropOverL] = useState(false);

  const [dragState, setDragState] = useState(null); // { hand: 'R'|'L', uid: string, willDelete: boolean }
  const dragStateRef = useRef(null);
  const didDropOnStaffRef = useRef(false);
  const lastDragPosRef = useRef({ x: null, y: null });

  const [showRhVol, setShowRhVol] = useState(false);
  const [showRhPitch, setShowRhPitch] = useState(false);
  const [showLhVol, setShowLhVol] = useState(false);
  const [showLhPitch, setShowLhPitch] = useState(false);

  const importJsonInputRef = useRef(null);
  const [jsonIoMsg, setJsonIoMsg] = useState("");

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
  const showPlayheadRef = useRef(true);
  const countInBarRef = useRef(false);
  const secondsPerBeatRef = useRef(0.5);
  const volRef = useRef(0.6);
  const noteVolRRef = useRef(0.7);
  const noteVolLRef = useRef(0.7);
  const toneHzRRef = useRef(660);
  const toneHzLRef = useRef(330);
  const beatsPerBarRef = useRef(4);
  const seqRRef = useRef([]);
  const seqLRef = useRef([]);

  // ============================
  // Canvas refs + drawing state
  // ============================
  const baseCanvasRRef = useRef(null);
  const tapsCanvasRRef = useRef(null);
  const cursorCanvasRRef = useRef(null);
  const partitionWrapRRef = useRef(null);

  const baseCanvasLRef = useRef(null);
  const tapsCanvasLRef = useRef(null);
  const cursorCanvasLRef = useRef(null);
  const partitionWrapLRef = useRef(null);

  const staffTrackRRef = useRef(null);
  const staffTrackLRef = useRef(null);

  const lastCursorFracRef = useRef(0);

  // Tap dots tracking (separate overlay canvas)
  const tapEventsRef = useRef([]); // { loopNo, p, verdict, hand: 'L'|'R' }
  const loopNoRef = useRef(0);
  const clearedPrevUntilFracRef = useRef(0);

  // DOM timing bars (robust during playback)
  const [tapDotsR, setTapDotsR] = useState([]); // {id, p, verdict}
  const [tapDotsL, setTapDotsL] = useState([]); // {id, p, verdict}
  const timelineCursorRRef = useRef(null);
  const timelineCursorLRef = useRef(null);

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

  const layoutR = useMemo(() => layoutForSequence(seqR), [seqR, layoutForSequence]);
  const layoutL = useMemo(() => layoutForSequence(seqL), [seqL, layoutForSequence]);

  const onsetsBeatsR = useMemo(() => computeOnsetsBeats(seqR), [seqR]);
  const onsetsBeatsL = useMemo(() => computeOnsetsBeats(seqL), [seqL]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    metronomeRef.current = metronome;
  }, [metronome]);

  useEffect(() => {
    showPlayheadRef.current = showPlayhead;
  }, [showPlayhead]);

  useEffect(() => {
    countInBarRef.current = countInBar;
  }, [countInBar]);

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
    noteVolRRef.current = noteVolR;
  }, [noteVolR]);

  useEffect(() => {
    noteVolLRef.current = noteVolL;
  }, [noteVolL]);

  useEffect(() => {
    toneHzRRef.current = toneHzR;
  }, [toneHzR]);

  useEffect(() => {
    toneHzLRef.current = toneHzL;
  }, [toneHzL]);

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

  function noteSound(time, freqHz, level) {
    const ctx = audioCtxRef.current;
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(Math.max(40, Number(freqHz) || 440), time);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(0.18 * Math.max(0, Math.min(1, Number(level) || 0)), time + 0.004);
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
      if (!isRestId(s?.id)) onsets.push(accBeats * secondsPerBeat);
      accBeats += s.beats;
    }
    return onsets;
  }

  // ============================
  // Canvas sizing
  // ============================
  function getPartitionRefs(hand) {
    if (hand === "L") {
      return {
        base: baseCanvasLRef.current,
        taps: tapsCanvasLRef.current,
        cursor: cursorCanvasLRef.current,
        wrap: partitionWrapLRef.current,
      };
    }
    return {
      base: baseCanvasRRef.current,
      taps: tapsCanvasRRef.current,
      cursor: cursorCanvasRRef.current,
      wrap: partitionWrapRRef.current,
    };
  }

  function resizeCanvasesFor(hand) {
    const { base, taps, cursor, wrap } = getPartitionRefs(hand);
    if (!base || !taps || !cursor || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));

    if (base.width === w && base.height === h && taps.width === w && taps.height === h && cursor.width === w && cursor.height === h) {
      return;
    }

    for (const c of [base, taps, cursor]) {
      c.width = w;
      c.height = h;
    }

    redrawPartitionBaseFor(hand, true);
    redrawTapsFor(hand);
  }

  function resizeAllCanvases() {
    resizeCanvasesFor("R");
    resizeCanvasesFor("L");
  }

  useEffect(() => {
    // ResizeObserver makes this robust in responsive layouts
    resizeAllCanvases();

    const ro = new ResizeObserver(() => resizeAllCanvases());
    if (partitionWrapRRef.current) ro.observe(partitionWrapRRef.current);
    if (partitionWrapLRef.current) ro.observe(partitionWrapLRef.current);

    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Redraw expected ticks whenever sequence or tempo changes (when not playing)
  useEffect(() => {
    if (!isPlaying) {
      redrawPartitionBaseFor("R");
      redrawPartitionBaseFor("L");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seqR, seqL, bps, beatsPerBar, isPlaying]);

  // ============================
  // Partition drawing
  // ============================
  function redrawPartitionBaseFor(hand, resetClear = false) {
    const { base } = getPartitionRefs(hand);
    if (!base) return;

    const ctx = base.getContext("2d");
    const w = base.width;
    const h = base.height;
    const dpr = window.devicePixelRatio || 1;

    ctx.clearRect(0, 0, w, h);

    const y = Math.round(h * 0.5);

    // shared loop duration: full bars, long enough for the longer hand
    const durationSec = Math.max(0.001, durationBeats * secondsPerBeat);
    loopDurationSecRef.current = durationSec;

    const onsets = hand === "L" ? computeOnsetsSec(seqL) : computeOnsetsSec(seqR);
    if (hand === "L") expectedOnsetsSecLRef.current = onsets;
    else expectedOnsetsSecRRef.current = onsets;

    // bar lines (more visible)
    ctx.strokeStyle = "rgba(255,255,255,0.32)";
    ctx.lineWidth = Math.max(2, Math.round(dpr * 1.25));
    for (let i = 0; i <= barsCount; i += 1) {
      const x = Math.round((i / barsCount) * w);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    // baseline
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = Math.max(1, Math.round(dpr));
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();

    // expected ticks for this hand
    ctx.strokeStyle = getCssVar("--acc");
    ctx.lineWidth = Math.max(2, Math.round(dpr * 1.6));
    const tickHalf = Math.max(4, Math.round(h * 0.32));
    for (const t of onsets) {
      const x = Math.round((t / durationSec) * w);
      ctx.beginPath();
      ctx.moveTo(x, y - tickHalf);
      ctx.lineTo(x, y + tickHalf);
      ctx.stroke();
    }

    if (resetClear) {
      lastCursorFracRef.current = 0;
      clearedPrevUntilFracRef.current = 0;
    }
  }

  function drawTapDotOnCtx(ctx, canvasHeight, x, verdict) {
    const y = Math.round(canvasHeight * 0.5);
    const dpr = window.devicePixelRatio || 1;

    let color = getCssVar("--bad");
    if (verdict === "perfect") color = getCssVar("--ok");
    else if (verdict === "good") color = getCssVar("--warn");

    const r = Math.max(4, Math.round(dpr * 3));
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function redrawTapsFor(hand) {
    const { taps } = getPartitionRefs(hand);
    if (!taps) return;

    const ctx = taps.getContext("2d");
    const w = taps.width;
    const h = taps.height;

    ctx.clearRect(0, 0, w, h);

    const currentLoop = loopNoRef.current;
    const prevLoop = currentLoop - 1;
    const clearedPrevUntilP = clearedPrevUntilFracRef.current;

    // keep only current + previous loop
    tapEventsRef.current = tapEventsRef.current.filter((e) => e.loopNo >= prevLoop);

    for (const e of tapEventsRef.current) {
      if (e.hand !== hand) continue;
      if (e.loopNo === prevLoop && e.p <= clearedPrevUntilP) continue;

      const x = Math.min(w - 1, Math.max(0, Math.floor(e.p * w)));
      drawTapDotOnCtx(ctx, h, x, e.verdict);
    }
  }

  // ============================
  // Scheduler
  // ============================
  function scheduleBeat(time) {
    queuedBeatsRef.current.push({ time, beatNumber: beatIndexRef.current + 1 });

    const inCountIn = time + 1e-6 < loopStartTimeRef.current;
    if (metronomeRef.current || inCountIn) {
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
    if (!isRestId(item.id)) {
      const freq = hand === "L" ? toneHzLRef.current : toneHzRRef.current;
      const lvl = hand === "L" ? noteVolLRef.current : noteVolRRef.current;
      noteSound(time, freq, lvl);
    }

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

    const ctx = audioCtxRef.current;
    const now = ctx.currentTime;

    const startTime = now + 0.05;

    const countInBeats = countInBarRef.current ? beatsPerBarRef.current : 0;
    const countInSec = countInBeats * secondsPerBeatRef.current;

    // Notes start after the count-in.
    loopStartTimeRef.current = startTime + countInSec;

    nextNoteTimeRRef.current = loopStartTimeRef.current;
    nextNoteTimeLRef.current = loopStartTimeRef.current;
    nextBeatTimeRef.current = startTime;

    seqIndexRRef.current = 0;
    seqIndexLRef.current = 0;
    beatIndexRef.current = 0;

    queuedBeatsRef.current.length = 0;
    queuedNotesRRef.current.length = 0;
    queuedNotesLRef.current.length = 0;

    lastCursorFracRef.current = 0;
    loopNoRef.current = 0;
    clearedPrevUntilFracRef.current = 0;
    tapEventsRef.current = [];

    setTapDotsR([]);
    setTapDotsL([]);
    if (timelineCursorRRef.current) timelineCursorRRef.current.style.left = "0%";
    if (timelineCursorLRef.current) timelineCursorLRef.current.style.left = "0%";

    setTapOutL("—");
    setTapOutR("—");
    setBeatOut("—");
    setPlayingUidL(null);
    setPlayingUidR(null);

    setScoreL({ perfect: 0, good: 0, bad: 0, total: 0 });
    setScoreR({ perfect: 0, good: 0, bad: 0, total: 0 });

    setIsPlaying(true);
    isPlayingRef.current = true;

    schedulerTimerRef.current = window.setInterval(schedulerTick, SCHED_LOOKAHEAD_MS);
  }

  useEffect(() => {
    if (!isPlaying) {
      setTapDotsR([]);
      setTapDotsL([]);
      if (timelineCursorRRef.current) timelineCursorRRef.current.style.left = "0%";
      if (timelineCursorLRef.current) timelineCursorLRef.current.style.left = "0%";
    }
  }, [isPlaying]);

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

    setTapDotsR([]);
    setTapDotsL([]);
    if (timelineCursorRRef.current) timelineCursorRRef.current.style.left = "0%";
    if (timelineCursorLRef.current) timelineCursorLRef.current.style.left = "0%";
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
    if (absMs <= PERFECT_MS) verdict = "perfect";
    else if (absMs <= GOOD_MS) verdict = "good";
    else verdict = offsetMs > 0 ? "late" : "early";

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

    const bucket = res.verdict === "perfect" ? "perfect" : res.verdict === "good" ? "good" : "bad";
    const setter = hand === "L" ? setScoreL : setScoreR;
    setter((prev) => ({
      ...prev,
      total: prev.total + 1,
      [bucket]: (prev[bucket] || 0) + 1,
    }));

    const loopDur = loopDurationSecRef.current;
    const loopStart = loopStartTimeRef.current;

    const rel = mod(tapTime - loopStart, loopDur);
    const p = loopDur > 0 ? Math.min(0.999999, Math.max(0, rel / loopDur)) : 0;
    tapEventsRef.current.push({ loopNo: loopNoRef.current, p, verdict: res.verdict, hand });

    const dot = { id: uid(), p, verdict: res.verdict };
    if (hand === "L") setTapDotsL((prev) => [...prev, dot]);
    else setTapDotsR((prev) => [...prev, dot]);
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

        // cursor (DOM)
        {
          const loopStart = loopStartTimeRef.current;
          const loopDur = loopDurationSecRef.current;

          const elapsed = now - loopStart;
          let phase = elapsed / loopDur;
          if (!Number.isFinite(phase)) phase = 0;
          if (phase < 0) phase = 0;

          const frac = mod(phase, 1);

          if (frac + 1e-6 < lastCursorFracRef.current) {
            // wrapped: next loop
            loopNoRef.current += 1;
            clearedPrevUntilFracRef.current = 0;

            // Advance the loop start to keep it near "now" (also keeps tap scoring stable).
            const loopsPassed = Math.max(1, Math.floor(elapsed / loopDur));
            loopStartTimeRef.current = loopStart + loopsPassed * loopDur;

            setTapDotsR([]);
            setTapDotsL([]);
          }

          clearedPrevUntilFracRef.current = frac;

          const pct = `${Math.min(100, Math.max(0, frac * 100))}%`;
          if (showPlayheadRef.current) {
            if (timelineCursorRRef.current) timelineCursorRRef.current.style.left = pct;
            if (timelineCursorLRef.current) timelineCursorLRef.current.style.left = pct;
          }

          lastCursorFracRef.current = frac;
        }
      }

      rafId = requestAnimationFrame(frame);
    }

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, metronome, loop, secondsPerBeat, vol, noteVolR, noteVolL, toneHzR, toneHzL]);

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
  }, [isPlaying, seqR, seqL, bps, loop, metronome, vol, noteVolR, noteVolL, toneHzR, toneHzL]);

  // ============================
  // Drag & drop + editing (virtual staff)
  // ============================
  function onDragStartPalette(e, noteId) {
    e.dataTransfer.setData("text/plain", JSON.stringify({ type: "palette", noteId }));
  }

  function onDragStartStaffItem(e, hand, uid) {
    e.dataTransfer.setData("text/plain", JSON.stringify({ type: "sequence", hand, uid }));

    didDropOnStaffRef.current = false;
    lastDragPosRef.current = { x: null, y: null };
    const next = { hand, uid, willDelete: false };
    dragStateRef.current = next;
    setDragState(next);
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
      const beats = seq[i]?.beats || 0;
      const next = acc + beats;

      if (beatPos < next) {
        const within = Math.max(0, beatPos - acc);
        // Drop on left/right half => insert before/after.
        if (beats > 0 && within >= beats / 2) return i + 1;
        return i;
      }

      acc = next;
    }
    return seq.length;
  }

  function shouldDeleteFromDragEnd(hand, clientX, clientY) {
    if (clientX == null || clientY == null) return false;
    const el = hand === "L" ? staffTrackLRef.current : staffTrackRRef.current;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const margin = 14;
    if (clientX < rect.left - margin) return true;
    if (clientX > rect.right + margin) return true;
    if (clientY < rect.top - margin) return true;
    if (clientY > rect.bottom + margin) return true;
    return false;
  }

  useEffect(() => {
    if (!dragStateRef.current) return;

    function onDragOver(e) {
      lastDragPosRef.current = { x: e.clientX, y: e.clientY };

      const st = dragStateRef.current;
      if (!st) return;

      const willDelete = shouldDeleteFromDragEnd(st.hand, e.clientX, e.clientY);
      if (willDelete === st.willDelete) return;

      const next = { ...st, willDelete };
      dragStateRef.current = next;
      setDragState(next);
    }

    window.addEventListener("dragover", onDragOver);
    return () => window.removeEventListener("dragover", onDragOver);
  }, [dragState?.uid]);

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

      didDropOnStaffRef.current = true;
      if (dragStateRef.current?.uid === draggedUid) {
        dragStateRef.current = null;
        setDragState(null);
      }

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

  function clearSequence() {
    setSeqR([]);
    setSeqL([]);
    redrawPartitionBaseFor("R", true);
    redrawPartitionBaseFor("L", true);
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
                  onChange={(e) => setBeatsPerBar(Number(e.target.value))}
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

          </div>
        </div>

        <div className="card">
          <div className="palette" aria-label="Palette">
            <div className="hint">
              <b>Palette</b> (drag symbols into the staff)
            </div>

            <div className="paletteGrid" role="list">
              {NOTE_LIBRARY.map((n) => (
                <div
                  key={n.id}
                  className="noteTile"
                  draggable
                  role="listitem"
                  onDragStart={(e) => onDragStartPalette(e, n.id)}
                  title={n.name}
                >
                  <div className="noteGlyph" aria-hidden="true">
                    {noteGlyphFromId(n.id)}
                  </div>
                  <div className="noteMeta">
                    {n.beats} beat{n.beats === 1 ? "" : "s"}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="hint">
          <b>Virtual staff</b> — RH: <b>{totalBeatsR.toFixed(2)}</b> · LH: <b>{totalBeatsL.toFixed(2)}</b> · total:{" "}
          <b>{totalBeats.toFixed(2)}</b> beats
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
                <div
                  className={`noteStripTrack ${dropOverR ? "over" : ""} ${
                    dragState?.hand === "R" && dragState?.willDelete ? "trashArmed" : ""
                  }`}
                  ref={staffTrackRRef}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropOverR(true);
                  }}
                  onDragLeave={() => setDropOverR(false)}
                  onDrop={(e) => onStaffDrop("R", e)}
                  aria-label="Right hand staff: drop and drag"
                  role="application"
                >
                  {dragState?.hand === "R" && dragState?.willDelete ? (
                    <div className="noteStripDeleteHint" aria-hidden="true">
                      Release to delete
                    </div>
                  ) : null}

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
                        dragState?.uid === it.uid ? "dragging" : ""
                      } ${dragState?.uid === it.uid && dragState?.willDelete ? "deleting" : ""}`}
                      style={{ left: `${it.leftPct}%`, width: `${it.widthPct}%` }}
                      title={`${it.name} · ${it.beats} beats`}
                      draggable
                      onDragStart={(e) => onDragStartStaffItem(e, "R", it.uid)}
                      onDragEnd={() => {
                        if (isPlaying) return;

                        const didDrop = didDropOnStaffRef.current;
                        const pos = lastDragPosRef.current;
                        const willDelete = !didDrop && shouldDeleteFromDragEnd("R", pos?.x, pos?.y);

                        dragStateRef.current = null;
                        setDragState(null);
                        didDropOnStaffRef.current = false;
                        lastDragPosRef.current = { x: null, y: null };

                        if (willDelete) removeSeqItem("R", it.uid);
                      }}
                    >
                      <span className="noteStripGlyph" aria-label={`${it.name}, ${it.beats} beats`}>
                        {it.glyph}
                      </span>
                    </div>
                  ))}

                  {layoutR.items.length === 0 ? <div className="noteStripEmpty">Drag symbols from the palette.</div> : null}
                </div>

                <div className="handPartitionWrap" aria-label="Right hand timing bar">
                  <div className="handTimeline" ref={partitionWrapRRef}>
                    {Array.from({ length: barsCount + 1 }).map((_, i) => (
                      <div
                        key={`pt-bar-r-${i}`}
                        className="timelineBar"
                        style={{ left: `${(i / barsCount) * 100}%` }}
                        aria-hidden="true"
                      />
                    ))}

                    {onsetsBeatsR.map((b, i) => (
                      <div
                        key={`pt-onset-r-${i}`}
                        className="timelineTick"
                        style={{ left: `${durationBeats > 0 ? (b / durationBeats) * 100 : 0}%` }}
                        aria-hidden="true"
                      />
                    ))}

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
                  </div>
                </div>
              </div>

              <div className="handScore" aria-label="Right hand score">
                <div className="handScoreTitle">RH</div>
                <div className="handScoreLine">
                  Perfect {scoreR.total ? Math.round((scoreR.perfect / scoreR.total) * 100) : 0}%
                </div>
                <div className="handScoreLine">Good {scoreR.total ? Math.round((scoreR.good / scoreR.total) * 100) : 0}%</div>
                <div className="handScoreLine">Bad {scoreR.total ? Math.round((scoreR.bad / scoreR.total) * 100) : 0}%</div>
              </div>

              <div className="staffControls" aria-label="Right hand sound controls">
                <button
                  type="button"
                  className={showRhVol ? "primary" : ""}
                  onClick={() => setShowRhVol((v) => !v)}
                  aria-label="Toggle RH volume"
                  title="Volume"
                >
                  🔊
                </button>
                <button
                  type="button"
                  className={showRhPitch ? "primary" : ""}
                  onClick={() => setShowRhPitch((v) => !v)}
                  aria-label="Toggle RH pitch"
                  title="Pitch"
                >
                  ♪
                </button>

                {showRhVol || showRhPitch ? (
                  <div className="staffPopup" role="group" aria-label="RH sound sliders">
                    {showRhVol ? (
                      <label>
                        Vol
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.01"
                          value={noteVolR}
                          onChange={(e) => setNoteVolR(Number(e.target.value))}
                        />
                      </label>
                    ) : null}
                    {showRhPitch ? (
                      <label>
                        Hz
                        <input
                          type="range"
                          min="120"
                          max="1200"
                          step="1"
                          value={toneHzR}
                          onChange={(e) => setToneHzR(Number(e.target.value))}
                        />
                      </label>
                    ) : null}
                  </div>
                ) : null}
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
                <div
                  className={`noteStripTrack ${dropOverL ? "over" : ""} ${
                    dragState?.hand === "L" && dragState?.willDelete ? "trashArmed" : ""
                  }`}
                  ref={staffTrackLRef}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropOverL(true);
                  }}
                  onDragLeave={() => setDropOverL(false)}
                  onDrop={(e) => onStaffDrop("L", e)}
                  aria-label="Left hand staff: drop and drag"
                  role="application"
                >
                  {dragState?.hand === "L" && dragState?.willDelete ? (
                    <div className="noteStripDeleteHint" aria-hidden="true">
                      Release to delete
                    </div>
                  ) : null}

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
                        dragState?.uid === it.uid ? "dragging" : ""
                      } ${dragState?.uid === it.uid && dragState?.willDelete ? "deleting" : ""}`}
                      style={{ left: `${it.leftPct}%`, width: `${it.widthPct}%` }}
                      title={`${it.name} · ${it.beats} beats`}
                      draggable
                      onDragStart={(e) => onDragStartStaffItem(e, "L", it.uid)}
                      onDragEnd={() => {
                        if (isPlaying) return;

                        const didDrop = didDropOnStaffRef.current;
                        const pos = lastDragPosRef.current;
                        const willDelete = !didDrop && shouldDeleteFromDragEnd("L", pos?.x, pos?.y);

                        dragStateRef.current = null;
                        setDragState(null);
                        didDropOnStaffRef.current = false;
                        lastDragPosRef.current = { x: null, y: null };

                        if (willDelete) removeSeqItem("L", it.uid);
                      }}
                    >
                      <span className="noteStripGlyph" aria-label={`${it.name}, ${it.beats} beats`}>
                        {it.glyph}
                      </span>
                    </div>
                  ))}

                  {layoutL.items.length === 0 ? <div className="noteStripEmpty">Drag symbols from the palette.</div> : null}
                </div>

                <div className="handPartitionWrap" aria-label="Left hand timing bar">
                  <div className="handTimeline" ref={partitionWrapLRef}>
                    {Array.from({ length: barsCount + 1 }).map((_, i) => (
                      <div
                        key={`pt-bar-l-${i}`}
                        className="timelineBar"
                        style={{ left: `${(i / barsCount) * 100}%` }}
                        aria-hidden="true"
                      />
                    ))}

                    {onsetsBeatsL.map((b, i) => (
                      <div
                        key={`pt-onset-l-${i}`}
                        className="timelineTick"
                        style={{ left: `${durationBeats > 0 ? (b / durationBeats) * 100 : 0}%` }}
                        aria-hidden="true"
                      />
                    ))}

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
                  </div>
                </div>
              </div>

              <div className="handScore" aria-label="Left hand score">
                <div className="handScoreTitle">LH</div>
                <div className="handScoreLine">
                  Perfect {scoreL.total ? Math.round((scoreL.perfect / scoreL.total) * 100) : 0}%
                </div>
                <div className="handScoreLine">Good {scoreL.total ? Math.round((scoreL.good / scoreL.total) * 100) : 0}%</div>
                <div className="handScoreLine">Bad {scoreL.total ? Math.round((scoreL.bad / scoreL.total) * 100) : 0}%</div>
              </div>

              <div className="staffControls" aria-label="Left hand sound controls">
                <button
                  type="button"
                  className={showLhVol ? "primary" : ""}
                  onClick={() => setShowLhVol((v) => !v)}
                  aria-label="Toggle LH volume"
                  title="Volume"
                >
                  🔊
                </button>
                <button
                  type="button"
                  className={showLhPitch ? "primary" : ""}
                  onClick={() => setShowLhPitch((v) => !v)}
                  aria-label="Toggle LH pitch"
                  title="Pitch"
                >
                  ♪
                </button>

                {showLhVol || showLhPitch ? (
                  <div className="staffPopup" role="group" aria-label="LH sound sliders">
                    {showLhVol ? (
                      <label>
                        Vol
                        <input
                          type="range"
                          min="0"
                          max="1"
                          step="0.01"
                          value={noteVolL}
                          onChange={(e) => setNoteVolL(Number(e.target.value))}
                        />
                      </label>
                    ) : null}
                    {showLhPitch ? (
                      <label>
                        Hz
                        <input
                          type="range"
                          min="80"
                          max="800"
                          step="1"
                          value={toneHzL}
                          onChange={(e) => setToneHzL(Number(e.target.value))}
                        />
                      </label>
                    ) : null}
                  </div>
                ) : null}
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

          {jsonIoMsg ? <div className="hint">{jsonIoMsg}</div> : null}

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
