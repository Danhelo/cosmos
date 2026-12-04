// Polling for a live run's pages (spec 21 §3.3): until the server's live feed carries `run_live` and
// `sample_live` (`live_runs.announce` does nothing yet), the run and sample pages ask again on a timer. The
// decision is lib/liveRun.ts's (`runPollDelay`, `samplePollDelay`); this file only keeps the timer and the
// tab's visibility.
import { useEffect, useRef, useState } from "react";

/** True while the tab is hidden (`document.visibilityState`). */
export function useTabHidden(): boolean {
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.visibilityState === "hidden");
  useEffect(() => {
    const onChange = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return hidden;
}

/**
 * Calls `reload` every `decide(hidden)` ms, and not at all while it says null (a final run, a hidden tab). A tab
 * that comes back into view asks again at once when the page would poll, so it never shows what it saw an hour
 * ago. `reload` should keep the page's data while it loads (`useAsync`'s does).
 */
export function useLivePoll(decide: (hidden: boolean) => number | null, reload: () => void): void {
  const hidden = useTabHidden();
  const delay = decide(hidden);
  const wanted = decide(false) !== null;
  const wasHidden = useRef(hidden);
  useEffect(() => {
    if (!hidden && wasHidden.current && wanted) reload();
    wasHidden.current = hidden;
  }, [hidden, wanted, reload]);
  useEffect(() => {
    if (delay === null) return;
    const timer = window.setInterval(reload, delay);
    return () => window.clearInterval(timer);
  }, [delay, reload]);
}
