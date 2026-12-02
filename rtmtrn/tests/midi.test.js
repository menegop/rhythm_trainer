import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeNoteOn, midiHand, midiNoteName, listMidiInputs, watchMidiInputs, eventAudioTime } from "../src/midi.js";

test("MIDI Note On accepts all channels and excludes releases, pedals, clock and malformed data", () => {
  assert.deepEqual(decodeNoteOn(Uint8Array.of(0x90, 60, 127)), { note: 60, velocity: 127, channel: 1 });
  assert.deepEqual(decodeNoteOn([0x9f, 0, 1]), { note: 0, velocity: 1, channel: 16 });
  for (const data of [[0x90,60,0], [0x80,60,100], [0xb0,64,127], [0xf8], [0xe0,0,64], [0x90,128,100], [0x90,60,128], [0x90,60], null]) assert.equal(decodeNoteOn(data), null);
});
test("split and channel routing work at their exact boundaries", () => {
  const message = (note, channel = 1) => ({ note, channel });
  assert.equal(midiHand(message(59)), "L");
  assert.equal(midiHand(message(60)), "R");
  assert.equal(midiHand(message(63), "split", 64), "L");
  assert.equal(midiHand(message(63), "L"), "L");
  assert.equal(midiHand(message(1), "R"), "R");
  assert.equal(midiHand(message(30, 1), "channels"), "R");
  assert.equal(midiHand(message(80, 2), "channels"), "L");
  assert.equal(midiHand(message(80, 3), "channels"), null);
  assert.equal(midiNoteName(60), "C4");
  assert.equal(midiNoteName(0), "C-1");
  assert.equal(midiNoteName(127), "G9");
});
function fakeAccess() {
  const access = Object.assign(new EventTarget(), { inputs: new Map() });
  const change = () => access.dispatchEvent(new Event("statechange"));
  function port(id) {
    const input = Object.assign(new EventTarget(), { id, name: `Keyboard ${id}`, state: "connected", connection: "closed", opened: 0 });
    input.open = () => { input.opened++; input.connection = "open"; change(); return Promise.resolve(input); };
    input.send = data => input.dispatchEvent(Object.assign(new Event("midimessage"), { data }));
    return input;
  }
  return { access, change, port };
}
test("enumeration, hot-plug, repeated state changes, disconnection and cleanup deliver exactly one event per strike", () => {
  const { access, change, port } = fakeAccess();
  const first = port("1");
  access.inputs.set(first.id, first);
  const messages = [], snapshots = [];
  const dispose = watchMidiInputs(access, message => messages.push(message), inputs => snapshots.push(inputs));
  assert.equal(first.opened, 1);
  change(); change();
  first.send([0x90, 60, 90]);
  first.send([0x90, 60, 0]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].inputId, "1");
  const second = port("2");
  access.inputs.set(second.id, second); change();
  second.send([0x91, 48, 80]);
  assert.equal(messages.length, 2);
  first.state = "disconnected"; change();
  first.send([0x90, 61, 90]);
  assert.equal(messages.length, 2);
  assert.deepEqual(listMidiInputs(access), [{ id: "2", name: "Keyboard 2" }]);
  first.state = "connected"; change();
  first.send([0x90, 60, 90]);
  assert.equal(messages.length, 3);
  assert.equal(snapshots.at(-1).length, 2);
  dispose(); second.send([0x90, 60, 80]); change();
  assert.equal(messages.length, 3);
});
test("a port open failure is surfaced rather than becoming an unhandled rejection", async () => {
  const { access, port } = fakeAccess();
  const broken = port("broken"); broken.open = () => Promise.reject(new Error("unavailable"));
  access.inputs.set(broken.id, broken);
  const errors = [];
  const dispose = watchMidiInputs(access, () => {}, () => {}, error => errors.push(error));
  await Promise.resolve();
  assert.deepEqual(errors, ["Keyboard broken: unavailable"]);
  dispose();
});
test("MIDI timestamps map to the actual output audio clock with adjustable latency", () => {
  const ctx = { currentTime: 10, getOutputTimestamp: () => ({ contextTime: 9.94, performanceTime: 990 }) };
  assert.ok(Math.abs(eventAudioTime(ctx, 995, 1000) - 9.945) < 1e-8);
  assert.ok(Math.abs(eventAudioTime(ctx, 995, 1000, 25) - 9.92) < 1e-8);
  assert.ok(Math.abs(eventAudioTime(ctx, 995, 1000, -25) - 9.97) < 1e-8);
});
test("missing, stale and invalid event or output timestamps use a safe fallback", () => {
  const ctx = { currentTime: 10 };
  assert.ok(Math.abs(eventAudioTime(ctx, 980, 1000) - 9.98) < 1e-8);
  assert.equal(eventAudioTime(ctx, undefined, 1000), 10);
  assert.equal(eventAudioTime(ctx, Date.now(), 1000), 10);
  assert.equal(eventAudioTime({ ...ctx, getOutputTimestamp: () => ({contextTime: 0, performanceTime: 0}) }, 1000, 1000), 10);
});
