// One message by its place, for the evidence peek on message citations (RULINGS seventh round): a page-life
// cache of the last 50 places read, keyed by who reads (the member or a share link) and the place. Two cards
// asking for one place share one request; a load that fails or that every asker left is not kept, and is
// aborted once no one waits for it.
import type { MessageKind } from "../api";

/** How many places are kept; the oldest read goes first. */
export const MESSAGE_CACHE_MAX = 50;

export interface MessagePlace {
  sample: number;
  /** null: the sample's default branch, as the sample page opens it. */
  branch: string | null;
  seq: number;
  /** The transcript the place is in; null: the one the Transcript tab opens on. */
  kind: MessageKind | null;
}

const abortError = () => new DOMException("The load was left", "AbortError");

interface Flight<T> {
  promise: Promise<T>;
  abort: AbortController;
  waiting: number;
}

/**
 * Values by key, kept for the life of the page: at most `max`, the least recently read dropped first. `load`
 * asks once per key at a time; each caller's `signal` leaves the wait alone, and the request itself is aborted
 * when the last caller leaves. A failed or aborted load keeps nothing.
 */
export function createLoadCache<T>(max = MESSAGE_CACHE_MAX) {
  const kept = new Map<string, T>();
  const flying = new Map<string, Flight<T>>();

  function keep(key: string, value: T) {
    kept.delete(key);
    kept.set(key, value);
    while (kept.size > max) kept.delete(kept.keys().next().value as string);
  }

  function load(key: string, fetch: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(abortError());
    if (kept.has(key)) return Promise.resolve(peek(key) as T);
    let flight = flying.get(key);
    if (!flight) {
      const abort = new AbortController();
      const promise = fetch(abort.signal).then(
        (value) => {
          if (flying.get(key) === flight) flying.delete(key);
          if (!abort.signal.aborted) keep(key, value);
          return value;
        },
        (error: unknown) => {
          if (flying.get(key) === flight) flying.delete(key);
          throw error;
        },
      );
      promise.catch(() => undefined);
      flight = { promise, abort, waiting: 0 };
      flying.set(key, flight);
    }
    const mine = flight;
    mine.waiting += 1;
    return new Promise<T>((resolve, reject) => {
      const leave = () => {
        mine.waiting -= 1;
        if (mine.waiting === 0 && flying.get(key) === mine) {
          flying.delete(key);
          mine.abort.abort();
        }
        reject(abortError());
      };
      signal.addEventListener("abort", leave, { once: true });
      mine.promise.then(
        (value) => {
          signal.removeEventListener("abort", leave);
          mine.waiting -= 1;
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", leave);
          mine.waiting -= 1;
          reject(error);
        },
      );
    });
  }

  /** The kept value, read now (and so kept longer), or undefined. */
  function peek(key: string): T | undefined {
    if (!kept.has(key)) return undefined;
    const value = kept.get(key) as T;
    keep(key, value);
    return value;
  }

  return { load, peek, has: (key: string) => kept.has(key), size: () => kept.size };
}

/** A place's cache key: who reads it (`""` for the member, a share link's token) and the place. */
export function placeKey(reader: string, place: MessagePlace): string {
  return `${reader}|${place.sample}:${place.branch ?? ""}:${place.seq}:${place.kind ?? ""}`;
}

/** The transcript a citation's path names (`?kind=`), or null for the one the sample opens on. */
export function placeKind(href: string): MessageKind | null {
  const query = href.indexOf("?");
  if (query === -1) return null;
  const hash = href.indexOf("#", query);
  const kind = new URLSearchParams(href.slice(query + 1, hash === -1 ? undefined : hash)).get("kind");
  return kind === "chat" || kind === "channel" || kind === "agent" ? kind : null;
}

/** What `cachedMessage` reads with: one message by its place, and a sample's default branch. */
export interface MessageSource<M> {
  /** `""` for the member's API, a share link's token: what the cache keeps apart. */
  key: string;
  message: (sample: number, branch: string, seq: number, kind: MessageKind | null, signal: AbortSignal) => Promise<M>;
  defaultBranch: (sample: number, signal: AbortSignal) => Promise<string>;
}

const messages = createLoadCache<unknown>();
const branches = createLoadCache<string>();

/** One message by its place, from the page's cache or read once (see `createLoadCache`). */
export async function cachedMessage<M>(source: MessageSource<M>, place: MessagePlace, signal: AbortSignal): Promise<M> {
  const key = placeKey(source.key, place);
  const branch =
    place.branch ?? (messages.has(key) ? "" : await branches.load(`${source.key}|${place.sample}`, (s) => source.defaultBranch(place.sample, s), signal));
  return messages.load(key, (s) => source.message(place.sample, branch, place.seq, place.kind, s), signal) as Promise<M>;
}

/** The message at a place if the page has read it already: the card shows it at once, with no loading state. */
export function keptMessage<M>(source: MessageSource<M>, place: MessagePlace): M | undefined {
  return messages.peek(placeKey(source.key, place)) as M | undefined;
}
