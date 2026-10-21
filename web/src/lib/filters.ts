export type Filters<K extends string> = Partial<Record<K, string>>;

/** Read the given keys from the URL; empty values are dropped. */
export function readFilters<K extends string>(params: URLSearchParams, keys: readonly K[]): Filters<K> {
  const out: Filters<K> = {};
  for (const key of keys) {
    const value = params.get(key);
    if (value !== null && value !== "") out[key] = value;
  }
  return out;
}

/**
 * Apply a patch to URL params. `undefined`/empty removes a key. Changing any filter other than
 * `offset` resets `offset`, so a new filter always starts on the first page.
 */
export function applyFilters(params: URLSearchParams, patch: Record<string, string | undefined | null>): URLSearchParams {
  const next = new URLSearchParams(params);
  let changed = false;
  for (const [key, value] of Object.entries(patch)) {
    const before = next.get(key);
    if (value === undefined || value === null || value === "") next.delete(key);
    else next.set(key, value);
    if (key !== "offset" && before !== next.get(key)) changed = true;
  }
  if (changed && !("offset" in patch)) next.delete("offset");
  return next;
}

/** Clicking the active facet value clears it; any other value selects it. */
export function toggleValue(current: string | undefined, value: string): string | undefined {
  return current === value ? undefined : value;
}

export function activeCount<K extends string>(filters: Filters<K>, ignore: readonly string[] = ["offset"]): number {
  return Object.keys(filters).filter((k) => !ignore.includes(k)).length;
}

/**
 * A PR filter as people type it ("#21", " 21 ") reduced to its number. Undefined when empty,
 * null when it is not a PR number (so the page can say so instead of sending it to the API).
 */
export function normalizePr(value: string | undefined): string | undefined | null {
  const v = (value ?? "").trim().replace(/^#/, "").trim();
  if (!v) return undefined;
  return /^\d{1,9}$/.test(v) ? String(Number(v)) : null;
}
