// The live feed's web client (spec 15 §4.7, §5.4). One EventSource per page, on `/api/live` for the scopes the
// page asks for, while the tab is visible. The server only says that a stream moved ("thread:run:abc" reached
// seq 12); whoever shows that stream reads what changed through REST. After `hello` (first connect and every
// reconnect) everything shown reloads. When live updates cannot be had (no `hello` within 10 s, three errors in
// a minute, the server answers 503) the page polls every 4 s instead, every listener told to reload, and tries
// the stream again after 30 s, then after twice as long each time it fails again (at most 5 minutes), and at
// once when the tab shows again or the browser comes back online. Without a stream to open (mock mode) it only
// polls. Stream kinds are an open set; a stream's name is "<kind>:<key>" as the server sends it.
// A pure hub (testable without a DOM, with any EventSource) and two thin hooks.
import { useEffect, useRef } from "react";
import { api, type LiveScopes } from "../api";

export const POLL_MS = 4000;
export const HELLO_MS = 10_000;
export const ERROR_WINDOW_MS = 60_000;
export const MAX_ERRORS = 3;
/** The first wait before trying the stream again after falling back to polling; doubled on each failure. */
export const RETRY_MS = 30_000;
export const RETRY_MAX_MS = 5 * 60_000;
const MAX_SCOPES = 3;
const CLOSED = 2; // EventSource.CLOSED: the browser will not reconnect by itself

/** What a listener hears: its stream moved to `seq`, or everything shown should be read again. */
export type LiveSignal = { type: "moved"; seq: number } | { type: "reload" };
export type LiveMode = "off" | "connecting" | "live" | "polling";

/** The part of `EventSource` the hub uses. */
export interface EventSourceLike {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
}

export type LiveHubOptions = {
  /** Opens the event stream, or null when there is none to open (mock mode, no EventSource): the hub polls. */
  open: (url: string) => EventSourceLike | null;
  url?: (scopes: LiveScopes) => string;
};

export type LiveHub = {
  /** Asks for live updates on these scopes until the returned function is called. Several requests share one
   * connection: their scopes are merged (at most three, the newest kept). */
  request(scopes: LiveScopes): () => void;
  /** Listens to one stream; reloads reach every listener. */
  subscribe(name: string, listener: (signal: LiveSignal) => void): () => void;
  setVisible(visible: boolean): void;
  /** Tries the stream again now when polling after a failure (the browser came back online). */
  retry(): void;
  mode(): LiveMode;
};

/** The scopes of several requests as one query: the newest value of each, at most three, the newest kept. */
export function mergeScopes(requests: LiveScopes[]): LiveScopes {
  const merged = new Map<keyof LiveScopes, LiveScopes[keyof LiveScopes]>();
  for (const scopes of requests) {
    for (const [key, value] of Object.entries(scopes) as [keyof LiveScopes, LiveScopes[keyof LiveScopes]][]) {
      if (value === undefined || value === null || value === "") continue;
      merged.delete(key);
      merged.set(key, value);
    }
  }
  return Object.fromEntries([...merged].slice(-MAX_SCOPES)) as LiveScopes;
}

export function createLiveHub(options: LiveHubOptions): LiveHub {
  const url = options.url ?? api.liveUrl;
  const listeners = new Map<string, Set<(signal: LiveSignal) => void>>();
  const requests: { scopes: LiveScopes }[] = [];
  let visible = true;
  let unavailable = false; // no stream to open at all (mock mode): this page only polls
  let failures = 0; // falls back since the last hello: the next wait doubles with each
  let retryAt: number | null = null; // while falling back: when the stream may be tried again
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let current: string | null = null;
  let source: EventSourceLike | null = null;
  let helloTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let errors: number[] = [];
  let state: LiveMode = "off";

  const tell = (name: string, signal: LiveSignal) => {
    for (const listener of [...(listeners.get(name) ?? [])]) listener(signal);
  };
  const reloadAll = () => {
    for (const name of [...listeners.keys()]) tell(name, { type: "reload" });
  };

  const disconnect = () => {
    source?.close();
    source = null;
    if (helloTimer !== null) clearTimeout(helloTimer);
    if (pollTimer !== null) clearInterval(pollTimer);
    if (retryTimer !== null) clearTimeout(retryTimer);
    helloTimer = pollTimer = retryTimer = null;
    errors = [];
  };

  const retryNow = () => {
    retryAt = null;
    if (current !== null) connect(current);
  };

  const poll = () => {
    disconnect();
    state = "polling";
    pollTimer = setInterval(reloadAll, POLL_MS);
    if (retryAt !== null) retryTimer = setTimeout(retryNow, Math.max(0, retryAt - Date.now()));
  };

  const fallBack = () => {
    failures += 1;
    retryAt = Date.now() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (failures - 1));
    poll();
  };

  const armHello = () => {
    if (helloTimer !== null) clearTimeout(helloTimer);
    helloTimer = setTimeout(fallBack, HELLO_MS);
  };

  function connect(target: string) {
    disconnect();
    if (unavailable || (retryAt !== null && Date.now() < retryAt)) return poll();
    retryAt = null;
    const opened = options.open(target);
    if (opened === null) {
      unavailable = true;
      return poll();
    }
    source = opened;
    state = "connecting";
    armHello();
    opened.addEventListener("hello", () => {
      if (source !== opened) return;
      if (helloTimer !== null) clearTimeout(helloTimer);
      helloTimer = null;
      state = "live";
      failures = 0;
      reloadAll();
    });
    opened.addEventListener("moved", (event) => {
      if (source !== opened) return;
      let data: { stream?: unknown; seq?: unknown };
      try {
        data = JSON.parse(String(event.data)) as typeof data;
      } catch {
        return;
      }
      if (typeof data.stream === "string" && typeof data.seq === "number") tell(data.stream, { type: "moved", seq: data.seq });
    });
    opened.addEventListener("error", () => {
      if (source !== opened) return;
      const now = Date.now();
      errors = [...errors.filter((at) => now - at < ERROR_WINDOW_MS), now];
      // CLOSED: refused (503, 401, 404) and not retried; three errors in a minute: something in between breaks it
      if (opened.readyState === CLOSED || errors.length >= MAX_ERRORS) return fallBack();
      state = "connecting";
      armHello();
    });
  }

  const settle = () => {
    const wanted = requests.length > 0 && visible ? url(mergeScopes(requests.map((r) => r.scopes))) : null;
    if (wanted === null) {
      disconnect();
      current = null;
      state = "off";
      return;
    }
    if (wanted === current && state !== "off") return;
    current = wanted;
    connect(wanted);
  };

  return {
    request(scopes) {
      const entry = { scopes };
      requests.push(entry);
      settle();
      return () => {
        const i = requests.indexOf(entry);
        if (i >= 0) requests.splice(i, 1);
        settle();
      };
    },
    subscribe(name, listener) {
      const set = listeners.get(name) ?? new Set();
      set.add(listener);
      listeners.set(name, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(name);
      };
    },
    setVisible(next) {
      if (next === visible) return;
      visible = next;
      // back on the tab: the stream is tried at once, whatever the wait after a failure
      if (visible) retryAt = null;
      settle();
    },
    retry() {
      if (state === "polling" && !unavailable) retryNow();
    },
    mode: () => state,
  };
}

/** Signals to one listener at most once per `ms`, after the last one: a reload wins, else the highest seq. */
export function debounceSignals(listener: (signal: LiveSignal) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let held: LiveSignal | null = null;
  return {
    push(signal: LiveSignal) {
      if (held === null || signal.type === "reload") held = signal;
      else if (held.type === "moved" && signal.type === "moved") held = { type: "moved", seq: Math.max(held.seq, signal.seq) };
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const signal = held;
        held = null;
        if (signal) listener(signal);
      }, ms);
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      held = null;
    },
  };
}

const MOCK = import.meta.env.VITE_MOCK === "1";

let shared: LiveHub | null = null;

/** The page's hub: EventSource in the browser (none in mock mode, which polls), and the tab's visibility. */
function hub(): LiveHub {
  if (shared) return shared;
  const made = createLiveHub({
    open: (target) => (MOCK || typeof EventSource === "undefined" ? null : new EventSource(target)),
  });
  if (typeof document !== "undefined") {
    made.setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", () => made.setVisible(document.visibilityState === "visible"));
  }
  if (typeof window !== "undefined") window.addEventListener("online", () => made.retry());
  shared = made;
  return made;
}

/** Live updates for these scopes while the component is mounted (null: none). The caller passes scopes only
 * while the side panel is open, a mention in scope is open, or on Home and the Agents page (§5.4). */
export function useLiveStream(scopes: LiveScopes | null): void {
  const key = scopes ? JSON.stringify(mergeScopes([scopes])) : null;
  useEffect(() => {
    if (key === null) return;
    return hub().request(JSON.parse(key) as LiveScopes);
  }, [key]);
}

/** Calls `onSignal` when the stream "<kind>:<key>" moves, and on every reload (after `hello`, and each poll
 * while polling); with `debounceMs`, at most once per that many ms. */
export function useStream(name: string | null, onSignal: (signal: LiveSignal) => void, debounceMs = 0): void {
  const latest = useRef(onSignal);
  useEffect(() => {
    latest.current = onSignal;
  });
  useEffect(() => {
    if (name === null) return;
    const call = (signal: LiveSignal) => latest.current(signal);
    if (debounceMs <= 0) return hub().subscribe(name, call);
    const debounced = debounceSignals(call, debounceMs);
    const off = hub().subscribe(name, debounced.push);
    return () => {
      off();
      debounced.cancel();
    };
  }, [name, debounceMs]);
}
