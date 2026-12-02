// Real-time presentation only. The audio clock and scoring remain authoritative.
// Feedback containers and viewport visibility are updated without reconciling
// the score, palette or library. React still owns the editable score.
const HANDS = ["R", "L"];
const MAX_MARKERS = 2048;
const blankScore = () => ({ perfect: 0, good: 0, bad: 0, total: 0 });

// Extrapolate between audio timestamp samples. Small clock corrections are
// absorbed gradually; a genuine discontinuity or a long pause re-anchors.
// Never use this filtered clock for judging a player's timing.
export function createVisualClock() {
  let previousTime = null;
  let previousFrame = null;
  return {
    reset() { previousTime = previousFrame = null; },
    sample(measured, frameMs) {
      const dt = (frameMs - previousFrame) / 1000;
      if (previousTime === null || dt < 0 || dt > 0.25) {
        previousTime = measured;
      } else {
        const predicted = previousTime + dt;
        const error = measured - predicted;
        if (Math.abs(error) > 0.12) previousTime = measured;
        else previousTime = predicted + Math.max(-dt * 0.2, Math.min(dt * 0.2, error * 0.15));
      }
      previousFrame = frameMs;
      return previousTime;
    },
  };
}

// One continuous follow position, with no dead band or backward correction
// at the tracking threshold. Native scrolling stays available in edit mode.
export function followScrollPosition(fraction, width, viewport) {
  return Math.round(Math.max(0, Math.min(width - viewport, fraction * width - viewport * 0.4)));
}

export function cursorPosition(fraction, width) {
  return Math.max(0, Math.min(Math.max(0, width - 2), fraction * width - 1));
}

// Group sequential symbols into bounded DOM chunks. Their positions remain
// relative to the complete score; hiding a group cannot change musical geometry.
export function viewportChunks(items, bounds, size = 32) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    const group = items.slice(i, i + size);
    chunks.push({ items: group, start: bounds(group[0])[0], end: bounds(group[group.length - 1])[1] });
  }
  return chunks;
}

// Sorted groups, each with a nondecreasing start and end. Overscan one small
// viewport margin so upcoming notes are ready before they reach the screen.
export function viewportChunkRange(groups, left, width, viewport) {
  if (!(width > 0) || !(viewport > 0)) return [0, groups.length];
  const lo = (left - viewport * 0.6) / width;
  const hi = (left + viewport * 1.6) / width;
  let a = 0, b = groups.length;
  while (a < b) { const mid = (a + b) >>> 1; if (groups[mid].end < lo) a = mid + 1; else b = mid; }
  const first = a;
  b = groups.length;
  while (a < b) { const mid = (a + b) >>> 1; if (groups[mid].start <= hi) a = mid + 1; else b = mid; }
  return [first, a];
}

export function createPlaybackFeedback(root) {
  const node = key => root.querySelector(`[data-live="${key}"]`);
  const beatNode = node("beat");
  const led = node("led");
  const diagnostics = node("diagnostics");
  const hands = Object.fromEntries(HANDS.map(hand => [hand, {
    track: node(`track-${hand}`),
    markers: node(`markers-${hand}`),
    pad: node(`pad-${hand}`),
    readout: node(`tap-${hand}`),
    title: node(`total-${hand}`),
    percentages: Object.fromEntries(["perfect", "good", "bad"].map(key => [key, node(`${key}-${hand}`)])),
    notes: new Map(),
    groups: [],
    active: null,
    score: blankScore(),
    message: "—",
    pending: [],
    dirty: true,
    clear: false,
  }]));
  let cycle = 0;
  let lastBeat = null;
  let lastLed = null;

  function text(el, value) {
    if (el && el.textContent !== value) el.textContent = value;
  }
  function highlight(hand, uid) {
    const state = hands[hand];
    const next = state.notes.get(uid) || null;
    if (state.active === next) return;
    state.active?.classList.remove("playing");
    next?.classList.add("playing");
    state.active = next;
  }
  function bindNotes() {
    for (const hand of HANDS) {
      highlight(hand, null);
      const state = hands[hand];
      state.notes = new Map(Array.from(state.track.querySelectorAll("[data-uid]"), el => [el.dataset.uid, el]));
      state.groups = ["notes", "ticks"].map(kind => ({
        items: Array.from(state.track.querySelectorAll(`[data-viewport-group="${kind}"]`), el => ({
          el, start: Number(el.dataset.start), end: Number(el.dataset.end),
        })),
        range: null,
      }));
    }
  }
  function setViewport(left, width, viewport) {
    for (const hand of HANDS) {
      for (const group of hands[hand].groups) {
        const [first, end] = viewportChunkRange(group.items, left, width, viewport);
        const previous = group.range;
        if (previous && first === previous[0] && end === previous[1]) continue;
        if (!previous) {
          group.items.forEach((item, index) => { item.el.hidden = index < first || index >= end; });
        } else {
          for (let i = previous[0]; i < previous[1]; i++) if (i < first || i >= end) group.items[i].el.hidden = true;
          for (let i = first; i < end; i++) if (i < previous[0] || i >= previous[1]) group.items[i].el.hidden = false;
        }
        group.range = [first, end];
      }
    }
  }
  function setBeat(beat, on) {
    if (lastBeat !== beat) { text(beatNode, beat === null ? "—" : String(beat)); lastBeat = beat; }
    if (lastLed !== on) { led.classList.toggle("on", on); lastLed = on; }
  }
  function clearMarkers() {
    for (const hand of HANDS) {
      hands[hand].pending.length = 0;
      hands[hand].clear = true;
    }
  }
  function advanceCycle(next) {
    if (next < cycle) return false;
    if (next > cycle) { clearMarkers(); cycle = next; }
    return true;
  }
  function recordTap(hand, result) {
    const state = hands[hand];
    const bucket = result.verdict === "perfect" || result.verdict === "good" ? result.verdict : "bad";
    state.score.total += 1;
    state.score[bucket] += 1;
    state.message = `${result.verdict} (${result.offsetMs >= 0 ? "+" : "−"}${Math.abs(result.offsetMs)}ms)`;
    state.dirty = true;
    if (advanceCycle(result.cycle)) {
      state.pending.push(result);
      if (state.pending.length > MAX_MARKERS * 2) state.pending.splice(0, MAX_MARKERS);
    }
  }
  // One batched paint per display frame, but every input was scored on receipt.
  function flush() {
    for (const hand of HANDS) {
      const state = hands[hand];
      if (state.clear) { state.markers.replaceChildren(); state.clear = false; }
      if (state.pending.length) {
        const fragment = root.ownerDocument.createDocumentFragment();
        for (const result of state.pending.slice(-MAX_MARKERS)) {
          const dot = root.ownerDocument.createElement("div");
          dot.className = `timelineDot ${result.verdict}`;
          dot.style.left = `${result.fraction * 100}%`;
          fragment.appendChild(dot);
        }
        state.pending.length = 0;
        // Bound DOM growth in long sessions without dropping any score data.
        while (state.markers.childElementCount + fragment.childElementCount > MAX_MARKERS) state.markers.firstElementChild.remove();
        state.markers.appendChild(fragment);
      }
      if (!state.dirty) continue;
      state.dirty = false;
      text(state.pad, state.message);
      text(state.readout, state.message);
      text(state.title, `${hand}H · ${state.score.total} taps`);
      for (const key of ["perfect", "good", "bad"]) {
        const percent = state.score.total ? Math.round(state.score[key] / state.score.total * 100) : 0;
        text(state.percentages[key], `${key[0].toUpperCase()}${key.slice(1)} ${percent}%`);
      }
    }
  }
  function stop() {
    for (const hand of HANDS) {
      highlight(hand, null);
      hands[hand].notes.clear();
      for (const group of hands[hand].groups) for (const item of group.items) item.el.hidden = false;
      hands[hand].groups = [];
      hands[hand].message = "—";
      hands[hand].dirty = true;
    }
    setBeat(null, false);
    text(beatNode, "—");
    flush();
  }
  function reset() {
    text(diagnostics, "Start an exercise to measure frame timing.");
    cycle = 0;
    clearMarkers();
    for (const hand of HANDS) hands[hand].score = blankScore();
    stop();
  }
  return { bindNotes, setViewport, highlight, setBeat, advanceCycle, recordTap, flush, stop, reset,
    setDiagnostics: value => text(diagnostics, value) };
}
