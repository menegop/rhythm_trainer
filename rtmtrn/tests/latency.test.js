import { test } from "node:test";
import assert from "node:assert/strict";
import { createVisualClock, cursorPosition, followScrollPosition, viewportChunks, viewportChunkRange } from "../src/livePlayback.js";
import { estimatedOutputLatency, eventAudioTime, eventDispatchDelayMs } from "../src/midi.js";
import { prepareTapSound, playTapSound, cancelTones } from "../src/audio.js";

const near = (a, b, epsilon = 1e-8) => assert.ok(Math.abs(a - b) < epsilon, `${a} != ${b}`);

test("visual interpolation advances smoothly and monotonically despite clock jitter", () => {
  const clock = createVisualClock();
  let previous = clock.sample(2, 0);
  for (let i = 1; i <= 240; i++) {
    const elapsed = i / 120;
    const measured = 2 + elapsed + (i % 2 ? 0.004 : -0.004);
    const next = clock.sample(measured, elapsed * 1000);
    assert.ok(next > previous);
    assert.ok(Math.abs(next - previous - 1 / 120) < 0.0017);
    assert.ok(Math.abs(next - (2 + elapsed)) < 0.004);
    previous = next;
  }
});
test("the visual clock reanchors after a pause or discontinuity, without influencing scoring", () => {
  const clock = createVisualClock();
  near(clock.sample(1, 1000), 1);
  near(clock.sample(1.02, 1020), 1.02);
  near(clock.sample(1.02, 1500), 1.02);
  near(clock.sample(3, 1510), 3);
  clock.reset();
  near(clock.sample(0.1, 2000), 0.1);
});
test("cursor and follow positions stay bounded, continuous and synchronized on long scores", () => {
  assert.equal(cursorPosition(0, 100), 0);
  assert.equal(cursorPosition(1, 100), 98);
  assert.equal(followScrollPosition(0, 2000, 500), 0);
  assert.equal(followScrollPosition(0.1, 2000, 500), 0);
  assert.equal(followScrollPosition(0.11, 2000, 500), 20);
  assert.equal(followScrollPosition(1, 2000, 500), 1500);
  assert.equal(followScrollPosition(1, 300, 500), 0);
  let previous = 0;
  for (let i = 0; i <= 1000; i++) {
    const left = followScrollPosition(i / 1000, 2000, 500);
    assert.ok(left >= previous && left - previous <= 2);
    previous = left;
  }
});
test("scoring retains the original event timestamp even after delayed JS dispatch", () => {
  const ctx = { currentTime: 20, getOutputTimestamp: () => ({ contextTime: 19.96, performanceTime: 5000 }) };
  near(eventAudioTime(ctx, 4990, 5000), 19.95);
  near(eventAudioTime(ctx, 4990, 5025), 19.95);
  near(eventAudioTime(ctx, 3500, 5000), 18.46);
  near(eventAudioTime(ctx, 4990, 5025, 15), 19.935);
  assert.equal(eventDispatchDelayMs(4990, 5025), 35);
  assert.equal(eventDispatchDelayMs(undefined, 5000), null);
  assert.equal(eventDispatchDelayMs(Date.now(), 5000), null);
});
test("audio output latency is used only when the output timestamp is unavailable", () => {
  const ctx = { currentTime: 5, baseLatency: 0.006, outputLatency: 0.03 };
  near(estimatedOutputLatency(ctx), 0.036);
  near(eventAudioTime(ctx, 990, 1000), 4.954);
  near(eventAudioTime({ ...ctx, getOutputTimestamp: () => ({contextTime: 4.96, performanceTime: 1000}) }, 990, 1000), 4.95);
  assert.equal(estimatedOutputLatency({ baseLatency: NaN, outputLatency: -1 }), 0);
});
function audioMock() {
  const log = [];
  const ctx = { sampleRate: 48000, state: "running", destination: {},
    createBuffer(channels, length, sampleRate) {
      const data = new Float32Array(length);
      log.push(["buffer", channels, length, sampleRate]);
      return { getChannelData: () => data };
    },
    createBufferSource() { return { connect: () => log.push(["connect"]), disconnect: () => log.push(["disconnect"]), start: (...args) => log.push(["start", ...args]), stop: () => log.push(["stop"]) }; },
  };
  return { ctx, log };
}
test("tap monitor prepares its envelope once, starts immediately, and is cancellable", () => {
  const { ctx, log } = audioMock();
  const active = new Set();
  assert.equal(prepareTapSound(ctx, 660, 0), null);
  const buffer = prepareTapSound(ctx, 660, 0.1);
  const data = buffer.getChannelData(0);
  assert.equal(data.length, Math.ceil(0.07 * ctx.sampleRate));
  assert.ok(data.every(value => Number.isFinite(value) && Math.abs(value) <= 0.1));
  assert.ok(data.some(value => Math.abs(value) > 0.05));
  assert.ok(Math.abs(data.at(-1)) < 0.00001);
  playTapSound(ctx, active, null);
  playTapSound(ctx, active, buffer);
  playTapSound(ctx, active, buffer);
  assert.equal(log.filter(entry => entry[0] === "buffer").length, 1);
  assert.deepEqual(log.filter(entry => entry[0] === "start"), [["start"], ["start"]]);
  assert.equal(active.size, 2);
  [...active][0].oscillator.onended();
  assert.equal(active.size, 1);
  cancelTones(active);
  assert.equal(active.size, 0);
  assert.equal(log.filter(entry => entry[0] === "disconnect").length, 2);
});


test("long-score viewport groups retain geometry and select only nearby chunks", () => {
  const items = Array.from({ length: 1200 }, (_, i) => ({ start: i / 1200, end: (i + 1) / 1200 }));
  const chunks = viewportChunks(items, item => [item.start, item.end], 32);
  assert.equal(chunks.length, 38);
  assert.equal(chunks.at(-1).end, 1);
  assert.deepEqual(chunks.flatMap(chunk => chunk.items), items);
  const first = viewportChunkRange(chunks, 0, 36000, 800);
  assert.equal(first[0], 0);
  assert.ok(first[1] < 4);
  const middle = viewportChunkRange(chunks, 18000, 36000, 800);
  assert.ok(middle[0] > 0 && middle[1] - middle[0] <= 4);
  const end = viewportChunkRange(chunks, 35200, 36000, 800);
  assert.equal(end[1], chunks.length);
  assert.deepEqual(viewportChunkRange(chunks, 0, 0, 800), [0, chunks.length]);
  assert.deepEqual(viewportChunkRange([], 0, 36000, 800), [0, 0]);
});
