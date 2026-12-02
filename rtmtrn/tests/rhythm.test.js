import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NOTE_LIBRARY, MAX_NOTES_PER_HAND, STORAGE_KEY, normalizePartition, normalizeSavedRhythms,
  parseJson, readLibrary, buildTimeline, collectDueEvents, playbackPosition,
  scoreTap, onsetsBeats, insertionIndexForBeat, moveSequenceItem,
} from "../src/rhythm.js";
import { playTone, cancelTones } from "../src/audio.js";

const sequence = (...ids) => ids.map((id, i) => ({ ...NOTE_LIBRARY.find((note) => note.id === id), uid: String(i) }));
const offsets = (events) => events.map((event) => Math.round(event.time * 1000));
const newCursor = () => ({ cycle: 0, index: 0 });

// Data and import validation.
test("partition JSON round trip and UTF-8 BOM", () => {
  const input = { version: 1, beatsPerBar: 3, seqR: ["quarter", "rest_half"], seqL: ["half_d"] };
  assert.deepEqual(normalizePartition(parseJson("\uFEFF " + JSON.stringify(input))), {
    beatsPerBar: 3, seqR: input.seqR, seqL: input.seqL,
  });
});
test("legacy aliases and note objects remain compatible", () => {
  assert.deepEqual(normalizePartition({ timeSig: "5", right: [{ id: "quarter", beats: 99 }], seqLeft: ["rest_quarter"] }), {
    beatsPerBar: 5, seqR: ["quarter"], seqL: ["rest_quarter"],
  });
  assert.deepEqual(normalizePartition({ seqRight: ["half"] }), { beatsPerBar: 4, seqR: ["half"], seqL: [] });
});
test("invalid JSON, schemas, meters, note IDs and oversize arrays are rejected", () => {
  assert.throws(() => parseJson("{"));
  for (const invalid of [null, [], {}, "abc", { seqR: null }, { seqR: "quarter" },
    { seqR: [], beatsPerBar: Infinity }, { seqR: [], beatsPerBar: 1000000000 },
    { seqR: [], beatsPerBar: 1 }, { seqR: [], beatsPerBar: 7.5 }, { seqR: [], beatsPerBar: "oops" },
    { seqR: [], beatsPerBar: true }, { seqR: [], beatsPerBar: null }, { seqR: ["unknown"] }, { seqR: [null] },
    { version: 2, seqR: [] }, { seqR: Array(MAX_NOTES_PER_HAND + 1).fill("quarter") }]) {
    assert.equal(normalizePartition(invalid), null, JSON.stringify(invalid).slice(0, 100));
  }
  assert.deepEqual(normalizePartition({ seqR: [], seqL: [] }), { beatsPerBar: 4, seqR: [], seqL: [] });
});
test("storage corruption is detected and valid entries are recoverable", () => {
  const valid = { id: "a", name: "My rhythm", beatsPerBar: 4, seqR: ["half"], seqL: [], createdAt: 123 };
  const normalized = normalizeSavedRhythms([null, valid, { ...valid, name: "duplicate" }, { ...valid, id: "b", seqR: ["unknown"] }]);
  assert.equal(normalized.valid, false);
  assert.deepEqual(normalized.rhythms, [valid]);
  assert.equal(normalizeSavedRhythms({}).valid, false);
  const loaded = readLibrary(() => ({ getItem: (key) => { assert.equal(key, STORAGE_KEY); return JSON.stringify([null, valid]); } }));
  assert.equal(loaded.writable, false);
  assert.deepEqual(loaded.rhythms, [valid]);
});
test("missing, invalid and blocked localStorage never throw", () => {
  assert.deepEqual(readLibrary(() => ({ getItem: () => null })), { rhythms: [], writable: true, warning: "" });
  assert.equal(readLibrary(() => ({ getItem: () => "{" })).writable, false);
  assert.equal(readLibrary(() => { throw new Error("SecurityError"); }).writable, false);
});
// Musical timing.
test("rests advance time but do not produce expected note onsets", () => {
  const seq = sequence("rest_quarter", "eighth", "rest_eighth", "half_tie_eighth");
  assert.deepEqual(onsetsBeats(seq), [1, 2]);
  const timeline = buildTimeline(seq, [], 4, 0.5);
  assert.deepEqual(timeline.onsets.R, [0.5, 1]);
  assert.equal(timeline.durationBeats, 8);
  assert.equal(timeline.duration, 4);
});
test("two hands share the same full-bar duration and shorter hand has silent tail", () => {
  const timeline = buildTimeline(sequence("quarter"), sequence("half", "half", "quarter"), 4, 0.5);
  assert.equal(timeline.duration, 4);
  assert.deepEqual(timeline.onsets, { R: [0], L: [0, 1, 2] });
  assert.deepEqual(timeline.events.filter((e) => e.hand === "R").map(({ offset, uid }) => [offset, uid]), [[0, "0"], [0.5, null]]);
  assert.equal(timeline.events.filter((e) => e.type === "beat").length, 8);
  assert.deepEqual(timeline.events.filter((e) => e.accent).map((e) => e.offset), [0, 2]);
});
test("empty and all-rest partitions still have a finite metronome timeline", () => {
  const empty = buildTimeline([], [], 3, 0.5);
  assert.equal(empty.duration, 1.5);
  assert.equal(empty.events.length, 3);
  const rest = buildTimeline(sequence("rest_whole"), [], 4, 0.5);
  assert.deepEqual(rest.onsets.R, []);
  assert.equal(rest.events.filter((e) => e.type === "note" && !e.rest).length, 0);
});
test("one-shot scheduling never stops at the last note onset or repeats", () => {
  const timeline = buildTimeline(sequence("quarter"), sequence("half", "half"), 4, 0.5);
  const cursor = newCursor();
  const emitted = [];
  for (let tick = 0; tick <= 100; tick += 1) {
    const now = tick * 0.025;
    emitted.push(...collectDueEvents(timeline.events, cursor, 0.05, timeline.duration, false, now, now + 0.12));
  }
  assert.equal(emitted.length, timeline.events.length);
  assert.deepEqual(emitted.filter((e) => e.hand === "L" && !e.rest).map((e) => e.time), [0.05, 1.05]);
  assert.equal(emitted.at(-1).time, 1.55);
  assert.equal(cursor.cycle, 1);
  assert.equal(playbackPosition(2.049, 0.05, 2, false).ended, false);
  assert.equal(playbackPosition(2.051, 0.05, 2, false).ended, true);
});
test("loop scheduler has no duplicate or lost notes at boundaries (both hands, fast tempo)", () => {
  const timeline = buildTimeline(sequence("quarter"), sequence(...Array(16).fill("sixteenth")), 4, 1 / 6);
  const cursor = newCursor();
  const origin = 0.05;
  const emitted = [];
  for (let tick = 0; tick < 240; tick += 1) {
    const now = tick * 0.025;
    emitted.push(...collectDueEvents(timeline.events, cursor, origin, timeline.duration, true, now, now + 0.12));
  }
  for (let cycle = 0; cycle < 8; cycle += 1) {
    const events = emitted.filter((e) => e.cycle === cycle);
    assert.equal(events.length, timeline.events.length);
    assert.equal(events.filter((e) => e.hand === "R" && !e.rest).length, 1);
    assert.equal(events.filter((e) => e.hand === "L" && !e.rest).length, 16);
    assert.ok(Math.abs(events[0].time - (origin + cycle * timeline.duration)) < 1e-8);
  }
  const keys = emitted.map((e) => `${e.cycle}-${e.type}-${e.hand}-${e.uid}-${e.beatNumber}`);
  assert.equal(new Set(keys).size, emitted.length);
});
test("count-in schedules exactly once and has no notes", () => {
  const count = Array.from({ length: 4 }, (_, i) => ({ type: "beat", offset: i * 0.5 }));
  const cursor = newCursor();
  assert.deepEqual(offsets(collectDueEvents(count, cursor, 0.05, 2, false, 0, 0.12)), [50]);
  assert.deepEqual(offsets(collectDueEvents(count, cursor, 0.05, 2, false, 1.5, 1.62, 2)), [550, 1050, 1550]);
  assert.deepEqual(collectDueEvents(count, cursor, 0.05, 2, false, 2.5, 2.62), []);
});
test("throttled tab skips stale cycles rather than bursting old audio", () => {
  const events = [{ offset: 0 }, { offset: 0.5 }];
  const cursor = newCursor();
  collectDueEvents(events, cursor, 0, 1, true, 0, 0.12);
  const resumed = collectDueEvents(events, cursor, 0, 1, true, 1000.49, 1000.61);
  assert.deepEqual(resumed, [{ offset: 0.5, time: 1000.5, cycle: 1000 }]);
});
test("playhead works across multi-loop jumps and before count-in ends", () => {
  assert.deepEqual(playbackPosition(0.5, 2, 1, true), { cycle: 0, fraction: 0, started: false, ended: false });
  assert.deepEqual(playbackPosition(5.25, 2, 1, true), { cycle: 3, fraction: 0.25, started: true, ended: false });
});
// Scoring.
test("scoring thresholds and sign are preserved", () => {
  assert.equal(scoreTap(10.02, 10, 2, false, [0]).verdict, "perfect");
  assert.equal(scoreTap(10.06, 10, 2, false, [0]).verdict, "good");
  assert.equal(scoreTap(10.061, 10, 2, false, [0]).verdict, "late");
  assert.equal(scoreTap(10.9, 10, 2, false, [1]).verdict, "early");
});
test("count-in, all-rest hands and finished playback cannot receive scores", () => {
  assert.equal(scoreTap(9.98, 10, 2, true, [0]), null);
  assert.equal(scoreTap(10.5, 10, 2, true, []), null);
  assert.equal(scoreTap(12, 10, 2, false, [0]), null);
});
test("only actual repeat cycles are eligible for nearest-onset matching", () => {
  assert.equal(scoreTap(11.98, 10, 2, true, [0]).offsetMs, -20);
  assert.equal(scoreTap(11.98, 10, 2, false, [0]).offsetMs, 1980);
  assert.equal(scoreTap(10.01, 10, 2, true, [1.99]).offsetMs, -1980);
  const result = scoreTap(16.03, 10, 2, true, [0]);
  assert.equal(result.cycle, 3);
  assert.equal(result.offsetMs, 30);
});
// Editor.
test("same-position drag and moves over unequal durations resolve correctly", () => {
  const seq = sequence("whole", "quarter", "half");
  assert.equal(moveSequenceItem(seq, "0", 2.1), seq);
  assert.deepEqual(moveSequenceItem(seq, "0", 4.75).map((e) => e.uid), ["1", "0", "2"]);
  assert.deepEqual(moveSequenceItem(seq, "2", 0).map((e) => e.uid), ["2", "0", "1"]);
  assert.deepEqual(moveSequenceItem(seq, "1", 7).map((e) => e.uid), ["0", "2", "1"]);
  assert.equal(insertionIndexForBeat(4.5, seq), 2);
});
// Audio cancellation and zero-volume handling, using a strict fake Web Audio API.
function mockAudio() {
  const log = [];
  const ctx = {
    state: "running", currentTime: 5,
    destination: {},
    createOscillator() {
      return { frequency: { setValueAtTime: (value, time) => log.push(["frequency", value, time]) },
        connect: (gain) => gain, start: (time) => log.push(["start", time]),
        stop: (time) => log.push(["stop", time]), disconnect: () => log.push(["oscDisconnect"]) };
    },
    createGain() {
      return { gain: { setValueAtTime: (value) => assert.ok(value > 0), exponentialRampToValueAtTime: (value) => assert.ok(value > 0) },
        connect() {}, disconnect: () => log.push(["gainDisconnect"]) };
    },
  };
  return { ctx, log };
}
const tone = { time: 5.1, frequency: 660, level: 0.1, type: "sine", attack: 0.004, release: 0.08, length: 0.1 };
test("zero volume creates no oscillator and very low volume remains valid", () => {
  const { ctx, log } = mockAudio();
  const active = new Set();
  playTone(ctx, active, { ...tone, level: 0 });
  assert.deepEqual(log, []);
  assert.equal(active.size, 0);
  playTone(ctx, active, { ...tone, level: 0.000001 });
  assert.equal(active.size, 1);
});
test("stop cancels and disconnects every scheduled voice; ended voices self-clean", () => {
  const { ctx, log } = mockAudio();
  const active = new Set();
  playTone(ctx, active, tone);
  playTone(ctx, active, { ...tone, time: 4.9 });
  assert.equal(active.size, 2);
  assert.ok(log.some((entry) => entry[0] === "start" && entry[1] === 5));
  const voice = [...active][0];
  voice.oscillator.onended();
  assert.equal(active.size, 1);
  cancelTones(active);
  assert.equal(active.size, 0);
  assert.ok(log.some((entry) => entry[0] === "stop" && entry[1] === undefined));
  assert.equal(log.filter((entry) => entry[0] === "gainDisconnect").length, 2);
});

// v3: ternary subdivisions and exact arithmetic, including large partitions.
test('all added symbols have unique IDs and exact integer ticks', async () => {
  const { TICKS_PER_BEAT, beatsToTicks, getNote, formatBeats } = await import('../src/rhythm.js');
  assert.equal(new Set(NOTE_LIBRARY.map(n => n.id)).size, NOTE_LIBRARY.length);
  for (const note of NOTE_LIBRARY) {
    assert.ok(note.beats > 0);
    assert.ok(Math.abs(beatsToTicks(note.beats) - note.beats * TICKS_PER_BEAT) < 1e-8, note.id);
    assert.equal(getNote(note.id), note);
  }
  assert.equal(formatBeats(1 / 3), '1/3');
  assert.equal(formatBeats(2 / 3), '2/3');
  assert.equal(formatBeats(1 / 6), '1/6');
  assert.equal(formatBeats(0.5), '0.5');
  assert.equal(formatBeats(7 / 64), '0.109375');
});
test('an eighth-note triplet group produces three strikes in exactly one beat', () => {
  const seq = sequence('triplet_eighth_group', 'quarter');
  assert.deepEqual(onsetsBeats(seq), [0, 1 / 3, 2 / 3, 1]);
  const timeline = buildTimeline(seq, sequence('quarter'), 4, 0.6);
  const notes = timeline.events.filter(e => e.hand === 'R' && !e.rest);
  assert.equal(notes.length, 4);
  assert.deepEqual(notes.map(e => e.uid), ['0', '0', '0', '1']);
  notes.slice(0, 3).forEach((e, i) => {
    assert.ok(Math.abs(e.offset - i * 0.2) < 1e-12);
    assert.ok(Math.abs(e.noteDuration - 0.2) < 1e-12);
  });
  assert.equal(scoreTap(10.2, 10, timeline.duration, false, timeline.onsets.R).verdict, 'perfect');
});
test('triplet variants and ternary rests share the ordinary beat grid', async () => {
  const { sequenceBeats } = await import('../src/rhythm.js');
  const seq = sequence('triplet_eighth', 'rest_triplet_eighth', 'triplet_eighth', 'triplet_quarter_group', 'triplet_sixteenth_group', 'eighth');
  assert.equal(sequenceBeats(seq), 4);
  assert.deepEqual(onsetsBeats(seq), [0, 2/3, 1, 5/3, 7/3, 3, 19/6, 10/3, 3.5]);
  assert.equal(buildTimeline(seq, [], 4, 0.5).durationBeats, 4);
});
test('a long score of 4092 ternary notes has no phantom measure or drift', async () => {
  const { sequenceBeats, partitionDurationBeats, insertionBeatForIndex } = await import('../src/rhythm.js');
  const seq = sequence(...Array(4092).fill('triplet_eighth'));
  assert.equal(sequenceBeats(seq), 1364);
  assert.equal(partitionDurationBeats(seq, [], 4), 1364);
  assert.equal(onsetsBeats(seq).at(-1), 4091 / 3);
  assert.equal(insertionBeatForIndex(seq, 4092), 1364);
  assert.equal(insertionIndexForBeat(1000, seq), 3000);
});
test('staff spacing protects the shortest symbol and grouped tuplets on either hand', async () => {
  const { staffPixelsPerBeat } = await import('../src/rhythm.js');
  assert.equal(staffPixelsPerBeat(sequence('quarter'), []), 96);
  const long = sequence(...Array(100).fill('quarter'), 'sixteenth');
  assert.ok(staffPixelsPerBeat(long, []) * 0.25 >= 30);
  const scale = staffPixelsPerBeat(long, sequence('sixtyfourth', 'triplet_sixteenth_group'));
  assert.ok(scale / 16 >= 30);
  assert.ok(scale * 0.5 >= 84);
  assert.ok(staffPixelsPerBeat(sequence('sixteenth_dd'), []) * (7/16) >= 42);
});
test('all new symbols can be exported and restored without changing legacy IDs', () => {
  const seqR = NOTE_LIBRARY.map(n => n.id);
  const partition = { version: 1, beatsPerBar: 4, seqR, seqL: ['q_d', 'half_tie_eighth', 'rest_sixteenth'] };
  assert.deepEqual(normalizePartition(parseJson(JSON.stringify(partition))), { beatsPerBar: 4, seqR, seqL: partition.seqL });
});
test('rapid subdivisions produce individual scheduled events at maximum tempo', () => {
  const timeline = buildTimeline(sequence(...Array(64).fill('sixtyfourth')), [], 4, 1/6);
  const cursor = newCursor();
  const emitted = [];
  for (let i = 0; i < 80; i++) {
    const now = i * 0.025;
    emitted.push(...collectDueEvents(timeline.events, cursor, 0.05, timeline.duration, true, now, now + 0.12));
  }
  for (const cycle of [0, 1, 2]) {
    const notes = emitted.filter(e => e.cycle === cycle && e.type === 'note' && !e.rest);
    assert.equal(notes.length, 64);
    assert.equal(new Set(notes.map(e => e.uid)).size, 64);
    assert.ok(notes.every(e => Math.abs(e.noteDuration - 1/96) < 1e-12));
  }
});
