// Web MIDI input and timing helpers, independent of React.
export function decodeNoteOn(data) {
  if (!data || data.length < 3) return null;
  const [status, note, velocity] = data;
  if (!Number.isInteger(status) || status < 0x90 || status > 0x9f ||
      !Number.isInteger(note) || note < 0 || note > 127 ||
      !Number.isInteger(velocity) || velocity < 1 || velocity > 127) return null;
  return { note, velocity, channel: (status & 0x0f) + 1 };
}

export function midiHand(message, mode = "split", split = 60) {
  if (mode === "L" || mode === "R") return mode;
  if (mode === "channels") return message.channel === 1 ? "R" : message.channel === 2 ? "L" : null;
  return message.note < split ? "L" : "R";
}

export function midiNoteName(note) {
  return `${["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][note % 12]}${Math.floor(note / 12) - 1}`;
}

export function listMidiInputs(access) {
  return Array.from(access.inputs.values()).filter(port => port.state !== "disconnected")
    .map(port => ({ id: port.id, name: port.name || port.manufacturer || "MIDI input" }));
}

// Register exactly one listener per connected port. statechange also fires when
// opening a port; register before calling open() to avoid duplicate listeners.
export function watchMidiInputs(access, onNote, onInputs, onError = () => {}) {
  const listeners = new Map();
  let disposed = false;
  function detach(port, listener) {
    port.removeEventListener("midimessage", listener);
    listeners.delete(port);
  }
  function refresh() {
    if (disposed) return;
    const ports = new Set(Array.from(access.inputs.values()).filter(port => port.state !== "disconnected"));
    for (const [port, listener] of listeners) if (!ports.has(port)) detach(port, listener);
    for (const port of ports) {
      if (listeners.has(port)) continue;
      const listener = event => {
        if (disposed || port.state === "disconnected") return;
        const message = decodeNoteOn(event.data);
        if (message) onNote({ ...message, inputId: port.id, inputName: port.name || "MIDI input", timestamp: event.timeStamp });
      };
      listeners.set(port, listener);
      port.addEventListener("midimessage", listener);
      if (port.connection === "closed" && typeof port.open === "function") {
        const reportError = error => {
          if (!disposed && listeners.has(port)) onError(`${port.name || "MIDI input"}: ${error.message || error}`);
        };
        try { Promise.resolve(port.open()).catch(reportError); } catch (error) { reportError(error); }
      }
    }
    onInputs(listMidiInputs(access));
  }
  access.addEventListener("statechange", refresh);
  refresh();
  return () => {
    disposed = true;
    access.removeEventListener("statechange", refresh);
    for (const [port, listener] of listeners) detach(port, listener);
  };
}

// DOM and Web MIDI events use the performance clock. Do not substitute
// callback arrival time for a valid timestamp, even if dispatch was delayed.
function validTimestamp(timestamp, now) {
  return Number.isFinite(timestamp) && timestamp > 0 && timestamp <= now + 5;
}
export function eventDispatchDelayMs(timestamp, now) {
  return validTimestamp(timestamp, now) ? Math.max(0, now - timestamp) : null;
}

export function estimatedOutputLatency(context) {
  const base = context.baseLatency;
  const output = context.outputLatency;
  return (Number.isFinite(base) && base >= 0 ? base : 0) + (Number.isFinite(output) && output >= 0 ? output : 0);
}

// Map an input timestamp to the audio output clock, not the render-ahead
// clock. The fallback subtracts reported audio latency where available.
export function eventAudioTime(context, timestamp, now, correctionMs = 0) {
  const current = context.currentTime;
  const eventTime = validTimestamp(timestamp, now) ? Math.min(timestamp, now) : now;
  const correction = (Number.isFinite(correctionMs) ? correctionMs : 0) / 1000;
  if (typeof context.getOutputTimestamp === "function") {
    const output = context.getOutputTimestamp();
    if (Number.isFinite(output?.contextTime) && Number.isFinite(output?.performanceTime) &&
        output.performanceTime > 0 && Math.abs(now - output.performanceTime) < 1000) {
      return Math.min(current, output.contextTime + (eventTime - output.performanceTime) / 1000) - correction;
    }
  }
  return current - estimatedOutputLatency(context) - (now - eventTime) / 1000 - correction;
}
