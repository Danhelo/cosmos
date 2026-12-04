/**
 * What the error boundaries (components/ErrorBoundary.tsx) decide without React: whether an error is a lazy
 * chunk that failed to load, and whether to reload the page once for it. Pure: storage and the clock are passed in.
 */

/** A failed dynamic import, as Chrome, Firefox, Safari and Vite's preload helper word it. After a deploy the
 * old build's hashed chunks are gone, so an open tab that loads a page or tab for the first time gets one. */
const CHUNK_MESSAGES = [
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS/i,
  /Loading (CSS )?chunk [\w-]+ failed/i,
];

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "ChunkLoadError" || CHUNK_MESSAGES.some((re) => re.test(error.message));
}

/** Where the time of the last reload for a new version is kept, for this tab only. */
export const CHUNK_RELOAD_KEY = "cosmos-chunk-reload";
/** A second chunk failure within this long of the last reload is not a new deploy: no reload loop. */
export const CHUNK_RELOAD_WINDOW_MS = 60_000;

type Store = Pick<Storage, "getItem" | "setItem">;

/** Whether to reload for a failed chunk: not when this tab already reloaded for one in the last minute (the
 * chunk is missing from the new build too, or the network is down). Records the reload when it says yes. With
 * no storage (blocked, private mode) it says no, so it can never loop. */
export function claimChunkReload(store: Store | null, now: number): boolean {
  if (!store) return false;
  try {
    const last = Number(store.getItem(CHUNK_RELOAD_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < CHUNK_RELOAD_WINDOW_MS) return false;
    store.setItem(CHUNK_RELOAD_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

/** The text a crash notice shows: the error's message, never its stack, cut to a readable length. */
export function crashMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "");
  const line = text.trim() || "Unknown error";
  return line.length > 300 ? `${line.slice(0, 299)}…` : line;
}
