// Manage every scheduled oscillator so Stop also cancels lookahead audio.
export function playTone(ctx, active, { time, frequency, level, type, attack, release, length }) {
  if (!(level > 0) || ctx.state === "closed") return;
  const start = Math.max(ctx.currentTime, time);
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, start);
  // Exponential ramps require strictly positive values, even at very low volume.
  const floor = Math.min(0.0001, level / 2);
  gain.gain.setValueAtTime(floor, start);
  gain.gain.exponentialRampToValueAtTime(level, start + attack);
  gain.gain.exponentialRampToValueAtTime(floor, start + release);
  oscillator.connect(gain).connect(ctx.destination);
  const voice = { oscillator, gain };
  active.add(voice);
  const dispose = () => {
    active.delete(voice);
    oscillator.disconnect();
    gain?.disconnect();
  };
  oscillator.onended = dispose;
  try {
    oscillator.start(start);
    oscillator.stop(start + length);
  } catch (error) {
    dispose();
    throw error;
  }
}

export function cancelTones(active) {
  for (const { oscillator, gain } of active) {
    oscillator.onended = null;
    try { oscillator.stop(); } catch { /* Already stopped. */ }
    oscillator.disconnect();
    gain?.disconnect();
  }
  active.clear();
}

// Prepare the short monitoring sound before playback. MIDI note-on now needs
// only one buffer source, with no oscillator/gain creation or envelope setup.
export function prepareTapSound(ctx, frequency, level) {
  if (!(level > 0)) return null;
  const length = 0.07;
  const attack = 0.001;
  const sampleRate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.ceil(length * sampleRate), sampleRate);
  const samples = buffer.getChannelData(0);
  const floor = Math.min(0.0001, level / 2);
  for (let i = 0; i < samples.length; i += 1) {
    const t = i / sampleRate;
    const envelope = t < attack ? floor * Math.pow(level / floor, t / attack)
      : t < 0.06 ? level * Math.pow(floor / level, (t - attack) / (0.06 - attack))
        : floor * Math.max(0, (length - t) / 0.01);
    const triangle = 2 / Math.PI * Math.asin(Math.sin(2 * Math.PI * frequency * t));
    samples[i] = envelope * triangle;
  }
  return buffer;
}

export function playTapSound(ctx, active, buffer) {
  if (!buffer || ctx.state !== "running") return;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  // Keep the existing cancellation contract; this voice has no gain node.
  const voice = { oscillator: source, gain: null };
  active.add(voice);
  const dispose = () => { active.delete(voice); source.disconnect(); };
  source.onended = dispose;
  try { source.start(); } catch (error) { dispose(); throw error; }
}

// A numeric hint is an experiment, not a guarantee: browsers and hardware
// choose the real buffer size. Keep the standard interactive mode available.
export function createPracticeAudioContext(AudioContextClass, minimumLatency) {
  if (minimumLatency) {
    try {
      return { context: new AudioContextClass({ latencyHint: 0.005 }), request: "5 ms" };
    } catch { /* Older implementations may reject numeric hints. */ }
  }
  return { context: new AudioContextClass({ latencyHint: "interactive" }), request: minimumLatency ? "interactive (fallback)" : "interactive" };
}

// MIDI keyboards with local audio should not be doubled by a delayed browser
// tone. A silent MIDI controller can explicitly opt into the monitor.
export function shouldMonitorTap(input, touchMonitorEnabled) {
  return input?.source === "midi" ? input.monitor === true : touchMonitorEnabled;
}
