import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listMidiInputs, midiHand, midiNoteName, watchMidiInputs, eventDispatchDelayMs } from "./midi.js";

export default function MidiPanel({ onTap, isPlaying }) {
  const [access, setAccess] = useState(null);
  const [inputs, setInputs] = useState([]);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [device, setDevice] = useState("all");
  const [mode, setMode] = useState("split");
  const [split, setSplit] = useState(60);
  const [offset, setOffset] = useState(0);
  const [monitor, setMonitor] = useState(false);
  const activityRef = useRef(null);
  const activityFrame = useRef(0);
  const pendingActivity = useRef(null);
  const peakDispatch = useRef(0);
  const request = useRef(0);
  const configuration = useRef(null);
  const learning = useRef(false);
  const [learnSplit, setLearnSplit] = useState(false);
  useLayoutEffect(() => {
    configuration.current = { device, mode, split, offset, monitor, onTap, isPlaying };
  }, [device, mode, split, offset, monitor, onTap, isPlaying]);
  useEffect(() => () => { request.current += 1; cancelAnimationFrame(activityFrame.current); activityFrame.current = 0; }, []);

  const clearActivity = useCallback(() => {
    cancelAnimationFrame(activityFrame.current);
    activityFrame.current = 0;
    pendingActivity.current = null;
    peakDispatch.current = 0;
    if (activityRef.current) activityRef.current.textContent = "Waiting for MIDI notes…";
  }, []);

  const publishActivity = useCallback((message, hand, receivedAt) => {
    const dispatch = eventDispatchDelayMs(message.timestamp, receivedAt);
    if (dispatch !== null) peakDispatch.current = Math.max(peakDispatch.current, dispatch);
    pendingActivity.current = { message, hand, dispatch };
    if (activityFrame.current) return;
    activityFrame.current = requestAnimationFrame(() => {
      activityFrame.current = 0;
      const last = pendingActivity.current;
      if (!last || !activityRef.current) return;
      const { note, channel, velocity } = last.message;
      const label = last.hand === "split" ? "Split set" : last.hand ? `${last.hand}H` : "Ignored";
      const delay = last.dispatch === null ? "unknown" : `${last.dispatch.toFixed(1)} ms`;
      const value = `${midiNoteName(note)} (${note}) · Ch ${channel} · Vel ${velocity} · ${label} · MIDI dispatch ${delay} (peak ${peakDispatch.current.toFixed(1)} ms)`;
      activityRef.current.textContent = value;
      activityRef.current.title = value;
    });
  }, []);

  const receive = useCallback(message => {
    const receivedAt = performance.now();
    const config = configuration.current;
    if (!config || (config.device !== "all" && config.device !== message.inputId)) return;
    if (learning.current && !config.isPlaying) {
      learning.current = false;
      setLearnSplit(false);
      setSplit(message.note);
      publishActivity(message, "split", receivedAt);
      return;
    }
    const hand = midiHand(message, config.mode, config.split);
    // Score every strike synchronously; only the diagnostic paint is batched.
    if (hand) config.onTap(hand, message.timestamp, config.offset, receivedAt, { source: "midi", monitor: config.monitor });
    publishActivity(message, hand, receivedAt);
  }, [publishActivity]);

  useEffect(() => {
    if (!access) return;
    return watchMidiInputs(access, receive, setInputs, setError);
  }, [access, receive]);

  async function connect() {
    if (connecting) return;
    if (!window.isSecureContext || typeof navigator.requestMIDIAccess !== "function") {
      setError(!window.isSecureContext ? "MIDI requires HTTPS (or localhost)." : "Web MIDI is not available in this browser. Use Chrome on Android, or a supported desktop browser. On iPad a MIDI-capable bridge/browser is required.");
      return;
    }
    const generation = ++request.current;
    setConnecting(true);
    setError("");
    try {
      const next = await navigator.requestMIDIAccess({ sysex: false });
      if (generation !== request.current) return;
      setInputs(listMidiInputs(next));
      setAccess(next);
      clearActivity();
    } catch (reason) {
      if (generation === request.current) setError(`MIDI access failed: ${reason.message || reason}. Check the site's MIDI permission.`);
    } finally {
      if (generation === request.current) setConnecting(false);
    }
  }

  function disconnect() {
    request.current += 1;
    const previousAccess = access;
    setAccess(null);
    if (previousAccess) for (const port of previousAccess.inputs.values()) {
      if (typeof port.close === "function") Promise.resolve(port.close()).catch(() => {});
    }
    setInputs([]);
    clearActivity();
    setError("");
    setConnecting(false);
    learning.current = false;
    setLearnSplit(false);
  }

  const supported = typeof navigator.requestMIDIAccess === "function" && window.isSecureContext;
  const activeInputs = inputs.filter(input => device === "all" || input.id === device);
  const status = !supported ? "Unsupported browser" : !access ? "Not connected" : !activeInputs.length ? "No selected input detected" : activeInputs.length === 1 ? `${activeInputs[0].name} ready` : `${activeInputs.length} inputs ready`;
  return <section className="midiPanel" aria-label="MIDI input">
    <div className="midiTop">
      <button type="button" className={access ? "" : "primary"} disabled={connecting || isPlaying} onClick={access ? disconnect : connect}>
        {connecting ? "Connecting…" : access ? "Disconnect MIDI" : "Connect MIDI"}
      </button>
      <span className={`midiStatus ${activeInputs.length ? "ready" : ""}`} role="status">{status}</span>
      {access && <span className="midiStatus">Monitor {monitor ? "on" : "off (keyboard audio)"}</span>}
      <span ref={activityRef} className="midiActivity" aria-label="Last MIDI note" hidden={!access} />
    </div>
    {!supported && <div className="hint">MIDI requires HTTPS and a supported browser. Safari on iPad does not provide native Web MIDI.</div>}
    {error && <div className="midiError" role="alert">{error}</div>}
    {access && <>
      {!activeInputs.length && <div className="hint">Connect or reconnect a USB/Bluetooth MIDI device recognized by your OS. Inputs refresh automatically.</div>}
      <details className="midiSettings">
        <summary>MIDI settings · {mode === "split" ? `LH < ${midiNoteName(split)} / RH ≥ ${midiNoteName(split)}` : mode === "channels" ? "Ch 1 RH / Ch 2 LH" : `${mode}H only`}</summary>
        <div className="midiFields">
          <label>Input device<select value={device} disabled={isPlaying} onChange={event => setDevice(event.target.value)}>
            <option value="all">All inputs</option>
            {device !== "all" && !inputs.some(input => input.id === device) && <option value={device}>Selected device (disconnected)</option>}
            {inputs.map(input => <option key={input.id} value={input.id}>{input.name}</option>)}
          </select></label>
          <label>Hand assignment<select value={mode} disabled={isPlaying} onChange={event => { setMode(event.target.value); learning.current = false; setLearnSplit(false); }}>
            <option value="split">Keyboard split</option><option value="R">Right hand only</option><option value="L">Left hand only</option><option value="channels">Channel 1 RH / 2 LH</option>
          </select></label>
          {mode === "split" && <div className="splitControls"><label>First RH note: {midiNoteName(split)} ({split})<input type="range" min="0" max="127" value={split} disabled={isPlaying} onChange={event => setSplit(Number(event.target.value))} /></label>
            <button type="button" disabled={isPlaying || !activeInputs.length} onClick={() => { learning.current = !learning.current; setLearnSplit(learning.current); }}>{learnSplit && !isPlaying ? "Press a MIDI key… (cancel)" : "Learn split"}</button></div>}
          <label className="check" title="Only for a silent MIDI controller; a keyboard with its own sound should leave this off."><input type="checkbox" checked={monitor} onChange={event => setMonitor(event.target.checked)} /> MIDI monitor sound</label>
          <label>MIDI timing correction: {offset > 0 ? "+" : ""}{offset} ms<input type="range" min="-200" max="200" step="5" disabled={isPlaying} value={offset} onChange={event => setOffset(Number(event.target.value))} /></label>
        </div>
        <div className="hint">Leave MIDI monitor sound off if your keyboard produces audio: the browser tone is delayed by its audio output buffer. Enable it only for silent controllers. Positive timing correction changes the score only, never actual sound latency. MIDI dispatch measures browser event delivery, not hardware/audio delay. Note-off, pedals and MIDI clock are ignored.</div>
      </details>
    </>}
  </section>;
}
