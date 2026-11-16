// Which project a run's, a sample's or a study's page belongs to, as far as the app has seen (docs/SPEC.md "v2:
// Projects › Frontend routes", "Scope"). The header shows a project's switcher, pages and search on `/runs/...` and
// `/samples/...` only once it knows the run's or sample's project, never the project opened last: the API
// client notes the project of every run and sample it reads (`api.ts`), and a run or sample it could not read
// as belonging to none. A small store with listeners, for `useSyncExternalStore` in the header.

const known = new Map<string, string | null>();
const listeners = new Set<() => void>();

/** A report view's or a page's parent, once its page has read it: `run:<slug>` or `study:<slug>`, by the view's
 * key (`report:<pathname>`, `page:<id>`, `page:new`). A study's audit run file and a page belong to their study
 * or run, whose project the sidebar shows and whose place it marks (docs/specs/16 §2.2). */
const parents = new Map<string, string>();

/** The key of the run, sample or study a page is about: `run:<slug>` for `/runs/<slug>` and its compare page,
 * `sample:<id>` for `/samples/<id>`, `study:<slug>` for `/studies/<slug>` (not its review pages); for a run's
 * report view (`/runs/<slug>/reports/...`) its parent, else `run:<slug>`; for a page and its editor
 * (`/pages/<id>`, `/pages/<id>/edit`, `/pages/new`) its parent, else `page:<id>` (none for a new page);
 * undefined for any other path. */
export function scopeKey(pathname: string): string | undefined {
  const run = /^\/runs\/([^/]+)(?:\/compare)?\/?$/.exec(pathname);
  if (run) return `run:${safeDecode(run[1]!)}`;
  const report = /^\/runs\/([^/]+)\/reports\/./.exec(pathname);
  if (report) return parents.get(`report:${pathname}`) ?? `run:${safeDecode(report[1]!)}`;
  const page = /^\/pages\/(?:(\d+)(?:\/edit)?|new)\/?$/.exec(pathname);
  if (page) return parents.get(`page:${page[1] ?? "new"}`) ?? (page[1] ? `page:${page[1]}` : undefined);
  const study = /^\/studies\/([^/]+)\/?$/.exec(pathname);
  if (study) return `study:${safeDecode(study[1]!)}`;
  const sample = /^\/samples\/([^/]+)\/?$/.exec(pathname);
  return sample ? `sample:${safeDecode(sample[1]!)}` : undefined;
}

/** The run or study a report view or a page belongs to (`run:<slug>` or `study:<slug>`), by its key
 * (`report:<pathname>`, `page:<id>` or `page:new`); undefined forgets it (a new page's editor, on leaving). */
export function noteParent(key: string, parent: string | undefined): void {
  if (parents.get(key) === parent) return;
  if (parent === undefined) parents.delete(key);
  else parents.set(key, parent);
  for (const listener of listeners) listener();
}

/** A page's project, or null when the page could not be read. */
export function notePageProject(id: string, project: string | null): void {
  note(`page:${id}`, project);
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
  parents.clear();
}

/** A page's run or study and its project, as its read answered (the view and the editor); null when the page
 * could not be read. */
export function notePage(id: string, page: { project: string; target: { kind: "study" | "run"; slug: string } } | null): void {
  if (!page) return notePageProject(id, null);
  const parent = `${page.target.kind}:${page.target.slug}`;
  note(parent, page.project);
  notePageProject(id, page.project);
  noteParent(`page:${id}`, parent);
}

/** A study's audit run file (`pathname`, a run's report view): it belongs to the study, in its run's project. */
export function noteStudyReport(pathname: string, study: string, project: string): void {
  noteStudyProject(study, project);
  noteParent(`report:${pathname}`, `study:${study}`);
}
