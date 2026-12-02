// A screen lock belongs to the visible document, not to the playback clock.
// A stale asynchronous request must never keep the screen awake after disable.
export function manageScreenWakeLock(doc, wakeLock, onStatus) {
  let disposed = false;
  let generation = 0;
  let pending = false;
  let sentinel = null;
  const visible = () => doc.visibilityState === "visible";
  function release(lock) {
    if (!lock || lock.released) return;
    try { Promise.resolve(lock.release()).catch(() => {}); } catch { /* Already revoked. */ }
  }
  function clear() {
    generation += 1;
    pending = false;
    const old = sentinel;
    sentinel = null;
    release(old);
  }
  async function request() {
    if (disposed || pending || sentinel || !visible()) return;
    if (typeof wakeLock?.request !== "function") {
      onStatus("unsupported");
      return;
    }
    const token = ++generation;
    pending = true;
    onStatus("requesting");
    try {
      const lock = await wakeLock.request("screen");
      if (disposed || token !== generation || !visible()) { release(lock); return; }
      if (lock.released) { onStatus("released"); return; }
      sentinel = lock;
      lock.addEventListener("release", () => {
        if (sentinel !== lock || disposed) return;
        sentinel = null;
        onStatus(visible() ? "released" : "hidden");
      }, { once: true });
      onStatus("active");
    } catch (error) {
      if (!disposed && token === generation) onStatus("denied", error?.message || String(error));
    } finally {
      if (token === generation) pending = false;
    }
  }
  function visibilityChanged() {
    if (visible()) void request();
    else { clear(); onStatus("hidden"); }
  }
  doc.addEventListener("visibilitychange", visibilityChanged);
  visibilityChanged();
  return {
    retry: request,
    dispose() {
      if (disposed) return;
      disposed = true;
      doc.removeEventListener("visibilitychange", visibilityChanged);
      clear();
    },
  };
}
