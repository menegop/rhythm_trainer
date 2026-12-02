import { test } from "node:test";
import assert from "node:assert/strict";
import { manageScreenWakeLock } from "../src/wakeLock.js";
import { createPracticeAudioContext, shouldMonitorTap } from "../src/audio.js";
import { createTimingOffsetTracker, outputClockLeadMs, eventAudioTime } from "../src/midi.js";
import { collectDueEvents, scoreTap } from "../src/rhythm.js";

function fakeDocument(visibilityState = "visible") {
  const doc = Object.assign(new EventTarget(), { visibilityState });
  doc.show = value => { doc.visibilityState = value; doc.dispatchEvent(new Event("visibilitychange")); };
  return doc;
}
function fakeSentinel() {
  const lock = Object.assign(new EventTarget(), { released: false, releases: 0 });
  lock.release = async () => {
    if (lock.released) return;
    lock.released = true;
    lock.releases += 1;
    lock.dispatchEvent(new Event("release"));
  };
  return lock;
}
const tick = () => Promise.resolve();

test("wake lock is acquired while visible, released while hidden, reacquired on return and freed on cleanup", async () => {
  const doc = fakeDocument(), locks = [], statuses = [];
  const api = { request: async type => { assert.equal(type, "screen"); const lock = fakeSentinel(); locks.push(lock); return lock; } };
  const manager = manageScreenWakeLock(doc, api, status => statuses.push(status));
  await tick();
  assert.equal(statuses.at(-1), "active");
  doc.show("hidden");
  assert.equal(locks[0].released, true);
  assert.equal(statuses.at(-1), "hidden");
  doc.show("visible"); await tick();
  assert.equal(locks.length, 2);
  assert.equal(statuses.at(-1), "active");
  manager.dispose();
  assert.equal(locks[1].released, true);
  doc.show("visible"); await tick();
  assert.equal(locks.length, 2);
});
test("wake lock denied or revoked reports status and supports explicit retry", async () => {
  const doc = fakeDocument(), statuses = [], lock = fakeSentinel(), next = fakeSentinel();
  let requests = 0;
  const api = { request: async () => { requests++; if (requests === 1) throw new Error("Battery saver"); return requests === 2 ? lock : next; } };
  const manager = manageScreenWakeLock(doc, api, (status, reason) => statuses.push({ status, reason }));
  await tick();
  assert.deepEqual(statuses.at(-1), { status: "denied", reason: "Battery saver" });
  await manager.retry();
  assert.equal(statuses.at(-1).status, "active");
  await lock.release();
  assert.equal(statuses.at(-1).status, "released");
  assert.equal(requests, 2); // No battery-draining retry loop.
  await manager.retry();
  assert.equal(statuses.at(-1).status, "active");
  manager.dispose(); assert.equal(next.released, true);
});
test("an asynchronous wake request resolving after disable is immediately released", async () => {
  const doc = fakeDocument(), lock = fakeSentinel();
  let resolve;
  const api = { request: () => new Promise(done => { resolve = done; }) };
  const statuses = [];
  const manager = manageScreenWakeLock(doc, api, status => statuses.push(status));
  manager.dispose(); resolve(lock); await tick();
  assert.equal(lock.released, true);
  assert.deepEqual(statuses, ["requesting"]);
});
test("stale wake request cannot replace a newer visible request", async () => {
  const doc = fakeDocument(), statuses = [], requests = [];
  const manager = manageScreenWakeLock(doc, { request: () => new Promise(resolve => requests.push(resolve)) }, status => statuses.push(status));
  doc.show("hidden"); doc.show("visible");
  assert.equal(requests.length, 2);
  const old = fakeSentinel(), current = fakeSentinel();
  requests[1](current); await tick();
  requests[0](old); await tick();
  assert.equal(old.released, true);
  assert.equal(current.released, false);
  assert.equal(statuses.at(-1), "active");
  manager.dispose(); assert.equal(current.released, true);
});
test("unsupported wake lock is reported without affecting playback", () => {
  const statuses = [];
  const manager = manageScreenWakeLock(fakeDocument(), undefined, status => statuses.push(status));
  assert.deepEqual(statuses, ["unsupported"]); manager.dispose();
});
test("MIDI monitor is opt-in and independent from touch/computer monitor", () => {
  assert.equal(shouldMonitorTap({ source: "midi" }, true), false);
  assert.equal(shouldMonitorTap({ source: "midi", monitor: false }, true), false);
  assert.equal(shouldMonitorTap({ source: "midi", monitor: true }, false), true);
  assert.equal(shouldMonitorTap(null, true), true);
  assert.equal(shouldMonitorTap(null, false), false);
});
test("the optional 5 ms audio request falls back to interactive if unsupported", () => {
  class Supported { constructor(options) { this.options = options; } }
  class Legacy { constructor(options) { if (typeof options.latencyHint === "number") throw new Error("not supported"); this.options = options; } }
  assert.equal(createPracticeAudioContext(Supported, true).context.options.latencyHint, 0.005);
  assert.equal(createPracticeAudioContext(Supported, false).request, "interactive");
  assert.equal(createPracticeAudioContext(Legacy, true).context.options.latencyHint, "interactive");
  assert.equal(createPracticeAudioContext(Legacy, true).request, "interactive (fallback)");
});
test("output-clock lead estimates buffering separately from MIDI dispatch", () => {
  const ctx = { currentTime: 10, getOutputTimestamp: () => ({ contextTime: 9.94, performanceTime: 990 }) };
  assert.ok(Math.abs(outputClockLeadMs(ctx, 1000) - 50) < 1e-8);
  assert.equal(outputClockLeadMs(ctx, 3000), null);
  assert.equal(outputClockLeadMs({ currentTime: 10 }, 1000), null);
  assert.equal(outputClockLeadMs({ currentTime: 10, getOutputTimestamp() { throw new Error(); } }, 1000), null);
});
test("50 ms render-ahead alone does not introduce a 50 ms scoring error", () => {
  const ctx = { currentTime: 10.05, getOutputTimestamp: () => ({ contextTime: 10, performanceTime: 1000 }) };
  const audibleBeat = eventAudioTime(ctx, 1000, 1000);
  const result = scoreTap(audibleBeat, 10, 2, true, [0, 0.5, 1, 1.5]);
  assert.equal(result.offsetMs, 0);
  assert.equal(result.verdict, "perfect");
  const late = eventAudioTime({ ...ctx, currentTime: 10.1 }, 1050, 1050);
  assert.equal(scoreTap(late, 10, 2, true, [0, 0.5, 1, 1.5]).offsetMs, 50);
});
test("raw MIDI median ignores outliers and retains only a bounded rolling history", () => {
  const tracker = createTimingOffsetTracker(4);
  assert.equal(tracker.summary(), null);
  [0, 48, 50, 52, 200].forEach(value => tracker.record(value));
  tracker.record(NaN);
  assert.deepEqual(tracker.summary(), { count: 4, medianMs: 51, madMs: 2 });
});
test("lookahead changes when beats are queued, not their musical times", () => {
  const beats = [0, 0.5, 1, 1.5].map(offset => ({ type: "beat", offset }));
  const oldCursor = { cycle: 0, index: 0 }, newCursor = { cycle: 0, index: 0 };
  const old = [], next = [];
  for (let i = 0; i < 80; i++) {
    const now = i / 40;
    old.push(...collectDueEvents(beats, oldCursor, 0.05, 2, false, now, now + 0.12));
    next.push(...collectDueEvents(beats, newCursor, 0.05, 2, false, now, now + 0.25));
  }
  assert.deepEqual(next, old);
  assert.deepEqual(next.map(event => event.time), [0.05, 0.55, 1.05, 1.55]);
});
