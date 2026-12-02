import { useEffect, useRef, useState } from "react";
import { manageScreenWakeLock } from "./wakeLock.js";

const LABELS = {
  requesting: "Requesting…",
  active: "Screen stays on",
  hidden: "Paused while hidden",
  released: "Released by system",
  denied: "Not granted",
  unsupported: "Not supported",
};

export default function WakeLockControl() {
  const [enabled, setEnabled] = useState(true);
  const [status, setStatus] = useState({ code: "requesting", reason: "" });
  const controller = useRef(null);
  useEffect(() => {
    if (!enabled) return;
    const lock = manageScreenWakeLock(document, navigator.wakeLock, (code, reason = "") => setStatus({ code, reason }));
    controller.current = lock;
    return () => { controller.current = null; lock.dispose(); };
  }, [enabled]);
  const retry = enabled && ["denied", "released"].includes(status.code);
  return <div className="wakeLockControl">
    <label className="check"><input type="checkbox" checked={enabled} onChange={event => {
      const checked = event.target.checked;
      if (checked) setStatus({ code: "requesting", reason: "" });
      setEnabled(checked);
    }} /> Keep screen awake</label>
    <span role="status" className={`wakeLockStatus ${enabled && status.code === "active" ? "ready" : ""}`} title={enabled ? status.reason || "Only while this page is visible. The system can revoke the lock." : "Screen timeout follows system settings."}>{enabled ? LABELS[status.code] : "Off"}</span>
    {retry && <button type="button" className="wakeRetry" onClick={() => controller.current?.retry()}>Retry</button>}
  </div>;
}
