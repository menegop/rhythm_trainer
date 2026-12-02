// Pure rhythm data, validation and playback timing (independent of React/Web Audio).
// A quarter note is one beat. Integer ticks avoid cumulative errors with tuplets.
export const TICKS_PER_BEAT = 192;
export const beatsToTicks = (beats) => Math.round(beats * TICKS_PER_BEAT);
export const ticksToBeats = (ticks) => ticks / TICKS_PER_BEAT;
const values = [
  ["whole", "Whole", 4, 0], ["half", "Half", 2, 0],
  ["quarter", "Quarter", 1, 0], ["eighth", "Eighth", 1 / 2, 1],
  ["sixteenth", "Sixteenth", 1 / 4, 2], ["thirtysecond", "Thirty-second", 1 / 8, 3],
  ["sixtyfourth", "Sixty-fourth", 1 / 16, 4],
];
const dottedIds = { whole: "whole_d", half: "half_d", quarter: "q_d", eighth: "e_d", sixteenth: "sixteenth_d", thirtysecond: "thirtysecond_d", sixtyfourth: "sixtyfourth_d" };
const note = (id, name, beats, base, flags, category, extra = {}) => ({
  id, name, beats, base, flags, category, ...extra,
});
export const NOTE_LIBRARY = [
  ...values.map(([id, name, beats, flags]) => note(id, `${name} note`, beats, id, flags, "notes")),
  note("half_tie_eighth", "Half note tied to eighth note", 2.5, "half", 0, "notes", { tie: true }),
  ...values.flatMap(([id, name, beats, flags]) => [
    note(dottedIds[id], `Dotted ${name.toLowerCase()} note`, beats * 1.5, id, flags, "dotted", { dots: 1 }),
    note(`${id}_dd`, `Double-dotted ${name.toLowerCase()} note`, beats * 1.75, id, flags, "dotted", { dots: 2 }),
  ]),
  ...values.map(([id, name, beats, flags]) => note(`rest_${id}`, `${name} rest`, beats, id, flags, "rests")),
  ...values.map(([id, name, beats, flags]) => note(`rest_${id}_d`, `Dotted ${name.toLowerCase()} rest`, beats * 1.5, id, flags, "rests", { dots: 1 })),
  ...values.filter(([id]) => ["quarter", "eighth", "sixteenth"].includes(id)).flatMap(([id, name, beats, flags]) => [
    note(`triplet_${id}_group`, `${name} triplet (three notes)`, beats * 2, id, flags, "triplets", { count: 3, tuplet: 3 }),
    note(`triplet_${id}`, `${name} triplet (single note)`, beats * 2 / 3, id, flags, "triplets", { tuplet: 3 }),
    note(`rest_triplet_${id}`, `${name} triplet rest`, beats * 2 / 3, id, flags, "triplets", { tuplet: 3 }),
  ]),
];
const definitions = new Map(NOTE_LIBRARY.map((item) => [item.id, item]));
export const getNote = (id) => definitions.get(id);
export function sequenceTicks(sequence) {
  return sequence.reduce((sum, item) => sum + beatsToTicks(item.beats), 0);
}
export function sequenceBeats(sequence) { return ticksToBeats(sequenceTicks(sequence)); }
export function partitionDurationBeats(seqR, seqL, beatsPerBar) {
  const barTicks = beatsPerBar * TICKS_PER_BEAT;
  return Math.max(1, Math.ceil(Math.max(sequenceTicks(seqR), sequenceTicks(seqL)) / barTicks)) * beatsPerBar;
}
// Scale to the shortest actual symbol (not to the length of the score).
export function staffPixelsPerBeat(seqR, seqL) {
  let scale = 96;
  for (const seq of [seqR, seqL]) {
    for (const item of seq) {
      const def = getNote(item.id);
      const minWidth = def?.count === 3 ? 84 : def?.tie ? 66 : def?.dots === 2 ? 42 : def?.dots ? 36 : 30;
      scale = Math.max(scale, Math.ceil(minWidth / item.beats));
    }
  }
  return scale;
}
export function insertionBeatForIndex(sequence, index) {
  let ticks = 0;
  for (let i = 0; i < Math.min(index, sequence.length); i += 1) ticks += beatsToTicks(sequence[i].beats);
  return ticksToBeats(ticks);
}
export function formatBeats(beats) {
  const ticks = beatsToTicks(beats);
  if (ticks % TICKS_PER_BEAT === 0) return String(ticks / TICKS_PER_BEAT);
  // Ordinary binary durations are exact decimals; ternary values are fractions.
  if (ticks % 3 !== 0) {
    let a = ticks, b = TICKS_PER_BEAT;
    while (b) { const remainder = a % b; a = b; b = remainder; }
    return `${ticks / a}/${TICKS_PER_BEAT / a}`;
  }
  return String(ticksToBeats(ticks));
}

export const MAX_NOTES_PER_HAND = 4096;
export const STORAGE_KEY = "rtmtrn.rhythms.v1";
const noteIds = new Set(NOTE_LIBRARY.map((note) => note.id));
const EPSILON = 1e-8;

export function isRestId(id) {
  return typeof id === "string" && id.startsWith("rest_");
}

export function parseJson(text) {
  return JSON.parse(text.replace(/^\uFEFF/, "").trim());
}

export function normalizePartition(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.version !== undefined && value.version !== 1) return null;
  const meter = value.beatsPerBar !== undefined ? value.beatsPerBar : value.timeSig !== undefined ? value.timeSig : 4;
  // Accept numeric strings from older files, but not booleans or arbitrary strings.
  const beatsPerBar = typeof meter === "number" || (typeof meter === "string" && /^[2-7]$/.test(meter)) ? Number(meter) : NaN;
  if (!Number.isInteger(beatsPerBar) || beatsPerBar < 2 || beatsPerBar > 7) return null;
  function readHand(keys) {
    const key = keys.find((candidate) => Object.prototype.hasOwnProperty.call(value, candidate));
    if (!key) return undefined;
    const raw = value[key];
    if (!Array.isArray(raw) || raw.length > MAX_NOTES_PER_HAND) return null;
    const ids = raw.map((note) => typeof note === "string" ? note : note?.id);
    return ids.every((id) => noteIds.has(id)) ? ids : null;
  }
  const seqR = readHand(["seqR", "right", "seqRight"]);
  const seqL = readHand(["seqL", "left", "seqLeft"]);
  if (seqR === null || seqL === null || (seqR === undefined && seqL === undefined)) return null;
  return { beatsPerBar, seqR: seqR ?? [], seqL: seqL ?? [] };
}

export function normalizeSavedRhythms(value) {
  if (!Array.isArray(value)) return { rhythms: [], valid: false };
  const rhythms = [];
  const ids = new Set();
  let valid = true;
  for (const entry of value) {
    const partition = normalizePartition(entry);
    const id = typeof entry?.id === "string" || typeof entry?.id === "number" ? String(entry.id) : "";
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    if (!partition || !id || !name || ids.has(id)) {
      valid = false;
      continue;
    }
    ids.add(id);
    rhythms.push({ ...partition, id, name, createdAt: Number.isFinite(entry.createdAt) ? entry.createdAt : 0 });
  }
  return { rhythms, valid };
}

export function readLibrary(getStorage) {
  try {
    const raw = getStorage().getItem(STORAGE_KEY);
    if (raw === null) return { rhythms: [], writable: true, warning: "" };
    const { rhythms, valid } = normalizeSavedRhythms(parseJson(raw));
    return { rhythms, writable: valid, warning: valid ? "" : "Saved library contains invalid entries. Original storage is protected; edits are temporary." };
  } catch {
    return { rhythms: [], writable: false, warning: "Saved library could not be read. Original storage is protected; edits are temporary." };
  }
}

// Yield every individual strike, even when a triplet is one draggable item.
function* sequenceEvents(sequence) {
  let tick = 0;
  for (const item of sequence) {
    const durationTicks = beatsToTicks(item.beats);
    const count = getNote(item.id)?.count ?? 1;
    const step = durationTicks / count;
    for (let i = 0; i < count; i += 1) {
      yield { tick: tick + i * step, durationTicks: step, uid: item.uid, rest: isRestId(item.id) };
    }
    tick += durationTicks;
  }
}
export function onsetsBeats(sequence) {
  return Array.from(sequenceEvents(sequence)).filter((event) => !event.rest).map((event) => ticksToBeats(event.tick));
}

export function buildTimeline(seqR, seqL, beatsPerBar, secondsPerBeat) {
  const durationBeats = partitionDurationBeats(seqR, seqL, beatsPerBar);
  const duration = durationBeats * secondsPerBeat;
  const events = [];
  const onsets = { R: [], L: [] };
  for (let beat = 0; beat < durationBeats; beat += 1) {
    events.push({ type: "beat", offset: beat * secondsPerBeat, beatNumber: beat + 1, accent: beat % beatsPerBar === 0 });
  }
  for (const [hand, seq] of [["R", seqR], ["L", seqL]]) {
    for (const event of sequenceEvents(seq)) {
      const offset = ticksToBeats(event.tick) * secondsPerBeat;
      events.push({ type: "note", offset, hand, uid: event.uid, rest: event.rest, noteDuration: ticksToBeats(event.durationTicks) * secondsPerBeat });
      if (!event.rest) onsets[hand].push(offset);
    }
    const beat = sequenceBeats(seq);
    if (seq.length && beat < durationBeats) {
      events.push({ type: "note", offset: beat * secondsPerBeat, hand, uid: null, rest: true });
    }
  }
  events.sort((a, b) => a.offset - b.offset);
  return { duration, durationBeats, events, onsets };
}

// A cursor advances independently of the visual playhead. Every event is emitted once.
// A throttled tab skips stale audio events rather than playing a burst of old clicks.
export function collectDueEvents(events, cursor, origin, period, repeat, now, horizon, maxLag = 0.04) {
  if (!events.length || period <= 0) return [];
  const due = [];
  const earliest = now - maxLag;
  if (repeat && cursor.cycle < Math.floor((earliest - origin) / period)) {
    cursor.cycle = Math.max(0, Math.floor((earliest - origin) / period));
    cursor.index = 0;
  }
  while (repeat || cursor.cycle === 0) {
    const event = events[cursor.index];
    const time = origin + cursor.cycle * period + event.offset;
    if (time >= horizon - EPSILON) break;
    if (time >= earliest - EPSILON) due.push({ ...event, time, cycle: cursor.cycle });
    cursor.index += 1;
    if (cursor.index === events.length) {
      cursor.index = 0;
      cursor.cycle += 1;
    }
  }
  return due;
}

export function playbackPosition(time, origin, duration, repeat) {
  const elapsed = time - origin;
  if (elapsed < 0) return { cycle: 0, fraction: 0, started: false, ended: false };
  if (!repeat && elapsed >= duration) return { cycle: 0, fraction: 1, started: true, ended: true };
  const cycle = repeat ? Math.floor(elapsed / duration) : 0;
  return { cycle, fraction: Math.min(1, Math.max(0, (elapsed - cycle * duration) / duration)), started: true, ended: false };
}

// Keep the original nearest-onset scoring; missed notes are not counted as taps.
export function scoreTap(time, origin, duration, repeat, onsets) {
  const pos = playbackPosition(time, origin, duration, repeat);
  if (!pos.started || pos.ended || !onsets.length) return null;
  let best = Infinity;
  let bestOffset = 0;
  const firstCycle = repeat ? Math.max(0, pos.cycle - 1) : 0;
  const lastCycle = repeat ? pos.cycle + 1 : 0;
  for (let cycle = firstCycle; cycle <= lastCycle; cycle += 1) {
    const localTime = time - (origin + cycle * duration);
    let lo = 0;
    let hi = onsets.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (onsets[mid] < localTime) lo = mid + 1;
      else hi = mid;
    }
    for (const i of [lo - 1, lo]) {
      if (i < 0 || i >= onsets.length) continue;
      const offset = time - (origin + cycle * duration + onsets[i]);
      if (Math.abs(offset) < best) { best = Math.abs(offset); bestOffset = offset; }
    }
  }
  const offsetMs = Math.round(bestOffset * 1000);
  const absMs = Math.abs(offsetMs);
  const verdict = absMs <= 20 ? "perfect" : absMs <= 60 ? "good" : offsetMs > 0 ? "late" : "early";
  return { verdict, offsetMs, cycle: pos.cycle, fraction: pos.fraction };
}

export function insertionIndexForBeat(beatPos, seq) {
  let acc = 0;
  const position = beatPos * TICKS_PER_BEAT;
  for (let i = 0; i < seq.length; i += 1) {
    const length = beatsToTicks(seq[i].beats);
    if (position < acc + length / 2) return i;
    acc += length;
  }
  return seq.length;
}

export function moveSequenceItem(sequence, uid, beatPos) {
  const from = sequence.findIndex((item) => item.uid === uid);
  if (from < 0) return sequence;
  // Resolve the target against the original layout, then adjust for removal.
  const target = insertionIndexForBeat(beatPos, sequence);
  const to = target > from ? target - 1 : target;
  if (to === from) return sequence;
  const next = sequence.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
