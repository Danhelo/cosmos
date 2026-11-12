// Which project a run's, a sample's or a study's page belongs to, as far as the app has seen (docs/SPEC.md "v2:
// Projects › Frontend routes", "Scope"). The header shows a project's switcher, pages and search on `/runs/...` and
// `/samples/...` only once it knows the run's or sample's project, never the project opened last: the API
// client notes the project of every run and sample it reads (`api.ts`), and a run or sample it could not read
// as belonging to none. A small store with listeners, for `useSyncExternalStore` in the header.

const known = new Map<string, string | null>();
const listeners = new Set<() => void>();

/** The key of the run, sample or study a page is about: `run:<slug>` for `/runs/<slug>` and its compare page,
 * `sample:<id>` for `/samples/<id>`, `study:<slug>` for `/studies/<slug>` (not its review pages); undefined for
 * any other path. */
export function scopeKey(pathname: string): string | undefined {
  const run = /^\/runs\/([^/]+)(?:\/compare)?\/?$/.exec(pathname);
  if (run) return `run:${safeDecode(run[1]!)}`;
  const study = /^\/studies\/([^/]+)\/?$/.exec(pathname);
  if (study) return `study:${safeDecode(study[1]!)}`;
  const sample = /^\/samples\/([^/]+)\/?$/.exec(pathname);
  return sample ? `sample:${safeDecode(sample[1]!)}` : undefined;
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function note(key: string, project: string | null): void {
  if (known.get(key) === project) return;
  known.set(key, project);
  for (const listener of listeners) listener();
}

/** A run's project, or null when the run could not be read. */
export function noteRunProject(slug: string, project: string | null): void {
  note(`run:${slug}`, project);
}

/** A run that a call about it could not read (a comparison that failed, perhaps over its baseline): none, unless
 * its project is known already. */
export function noteRunUnread(slug: string): void {
  if (!known.has(`run:${slug}`)) note(`run:${slug}`, null);
}

/** A sample's project, or null when the sample could not be read. */
export function noteSampleProject(id: number | string, project: string | null): void {
  note(`sample:${id}`, project);
}

/** A study's project, or null when the study could not be read. */
export function noteStudyProject(slug: string, project: string | null): void {
  note(`study:${slug}`, project);
}

/** The project of the run or sample `pathname` is about: its slug, null when it belongs to none the caller can
 * open, undefined while unknown (or when the path is about no run or sample). */
export function knownProject(pathname: string): string | null | undefined {
  const key = scopeKey(pathname);
  return key ? known.get(key) : undefined;
}

export function subscribeScope(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Forget everything (tests). */
export function resetScope(): void {
  known.clear();
}
