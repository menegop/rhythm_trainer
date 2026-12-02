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
    gain.disconnect();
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
    gain.disconnect();
  }
  active.clear();
}
