import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { api, type Comment, type ThreadPage, type ThreadSummary } from "../../api";
import { useShare } from "../../hooks";
import type { LiveSignal } from "../../lib/liveStream";
import { branchHref } from "../../lib/links";
import { useStream } from "../../lib/liveStream";
import { knownProject, subscribeScope } from "../../lib/scope";
import type { PanelScope, ThreadTarget, TranscriptFacts } from "../../lib/sidePanel";
import { anchorLabel, asTarget, reduceRows, rowKey, sampleGroups, samplePlace, scopeKey, scopeQuery, threadKey, type RowChange } from "../../lib/threads";
import { ScopedLink } from "../ScopedLink";
import { Button, Callout, EmptyState, Skeleton } from "../ui";
import { hasDraft, sharedComments, useDrafts } from "./store";
import { ThreadRow } from "./ThreadRow";
import { ThreadView } from "./ThreadView";

/** Project scope: rows per page ("Show more"). */
const PAGE = 50;

/** Follows one thread's stream: the list reloads when it moves (debounced, §5.4). */
function RowStream({ name, onSignal }: { name: string; onSignal: (s: LiveSignal) => void }) {
  useStream(name, onSignal, 500);
  return null;
}

/** The project whose stream says a thread of the list moved or began (`project:<slug>`, §4.7): the scope's own,
 * else the project the app knows the page by, else the project of a row; null while none is known. */
export function listProject(scope: PanelScope, known: string | null | undefined, rows: readonly { project: string }[]): string | null {
  if ("project" in scope) return scope.project;
  return known ?? rows[0]?.project ?? null;
}

/** `listProject` for the page in view: the Threads tab asks for the project's stream with it (one connection
 * while the tab is open, a thread or the list), and the list follows that stream. */
export function useListProject(scope: PanelScope, rows: readonly { project: string }[]): string | null {
  const { pathname } = useLocation();
  const known = useSyncExternalStore(subscribeScope, () => knownProject(pathname));
  return listProject(scope, known, rows);
}

type Rows = { items: ThreadSummary[]; counts: ThreadPage["counts"]; truncated: boolean; more: boolean };
type Load = { rows?: Rows; resolved?: ThreadSummary[]; error?: Error };

function rowsReducer(state: ThreadSummary[], change: RowChange<ThreadSummary>) {
  return reduceRows(state, change, rowKey);
}

export interface PanelListProps {
  scope: PanelScope;
  /** The branch being read on a sample page ("On <branch>"). */
  branch?: string | null;
  transcript?: TranscriptFacts;
  /** The page's `threadsAfter`. */
  after?: ReactNode;
  /** A row was chosen. */
  onOpen: (target: ThreadTarget) => void;
  /** The rows the list holds, whenever they change (the tab finds an open thread's row there). */
  onRows?: (rows: ThreadSummary[]) => void;
  /** The open count, once known (the tab's count). */
  onCount?: (open: number | null) => void;
  /** The row that takes focus when the list shows again ("All threads"). */
  focusKey?: string | null;
  /** Rows changed (a thread view posted or resolved): bumps to reload. */
  version?: number;
}

/**
 * The threads list of the side panel's Threads tab (docs/specs/15 §2.1, §2.2): the open rows in the server's
 * order (a sample page groups them by branch), "Resolved <n>" and the resolved rows, the empty, loading and
 * error states, "Show more" on project pages, then the page's `threadsAfter`.
 */
function PanelThreadList({ scope, branch = null, transcript, after, onOpen, onRows, onCount, focusKey, version = 0 }: PanelListProps) {
  const project = "project" in scope;
  const key = scopeKey(scope);
  const [load, setLoad] = useState<Load>({});
  const [open, dispatchOpen] = useReducer(rowsReducer, []);
  const [resolved, dispatchResolved] = useReducer(rowsReducer, []);
  const [showResolved, setShowResolved] = useState(false);
  const [tick, setTick] = useState(0);
  const [pages, setPages] = useState(1);
  useDrafts();

  // a new scope: start again
  useEffect(() => {
    setLoad({});
    setShowResolved(false);
    setPages(1);
    dispatchOpen({ type: "reset", items: [] });
    dispatchResolved({ type: "reset", items: [] });
  }, [key]);

  useEffect(() => {
    let live = true;
    const query = scopeQuery(scope);
    // project scope: every page shown so far, one request per page (the server sends at most 100 a request)
    const fetch: Promise<Rows> = project
      ? Promise.all(Array.from({ length: pages }, (_, i) => api.threads({ ...query, status: "open", limit: PAGE, offset: i * PAGE } as typeof query))).then((all) => {
          const last = all[all.length - 1]!;
          // a row that moved between two pages' requests shows once
          const items = [...new Map(all.flatMap((r) => r.items).map((t) => [rowKey(t), t])).values()];
          return { items, counts: last.counts, truncated: false, more: items.length < last.counts.open };
        })
      : api.threads({ ...query, status: "all" }).then((r) => ({ items: r.items, counts: r.counts, truncated: r.truncated, more: false }));
    fetch.then(
      (rows) => {
        if (!live) return;
        const items = project ? rows.items : rows.items.filter((t) => t.status === "open");
        dispatchOpen({ type: "reset", items });
        if (!project) dispatchResolved({ type: "reset", items: rows.items.filter((t) => t.status === "resolved") });
        setLoad((before) => ({ ...before, rows, error: undefined }));
      },
      (error: unknown) => live && setLoad((before) => ({ ...before, error: error instanceof Error ? error : new Error(String(error)) })),
    );
    return () => {
      live = false;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names the project and scope
  }, [key, tick, pages, version]);

  // the project's resolved threads load when they are unfolded
  useEffect(() => {
    if (!project || !showResolved) return;
    let live = true;
    api.threads({ ...scopeQuery(scope), status: "resolved", limit: PAGE, offset: 0 } as ReturnType<typeof scopeQuery>).then(
      (r) => live && dispatchResolved({ type: "reset", items: r.items }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names the project and scope
  }, [key, showResolved, tick, version]);

  const counts = load.rows?.counts ?? null;
  useEffect(() => {
    onCount?.(counts ? counts.open : null);
  }, [counts, onCount]);

  useEffect(() => {
    onRows?.([...open, ...resolved]);
  }, [open, resolved, onRows]);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  // "All threads" gives focus back to the row of the thread that was open
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const focused = useRef<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusKey || focused.current === focusKey || !load.rows) return;
    focused.current = focusKey;
    // the thread's row; else "New thread" (a new thread was dropped), else what follows the open rows (resolved)
    const tab = box.current?.closest(".threads-tab");
    const row = rowRefs.current.get(focusKey) ?? tab?.querySelector<HTMLElement>("button.thread-new, .thread-new > summary") ?? box.current?.querySelector<HTMLElement>(".thread-resolved-toggle") ?? box.current?.querySelector<HTMLElement>(".thread-row") ?? null;
    row?.focus({ preventScroll: false });
  }, [focusKey, load.rows, open, resolved]);

  const label = (t: ThreadSummary) => anchorLabel(t, { scope, transcript });
  const row = (t: ThreadSummary) => {
    const k = rowKey(t);
    return (
      <li key={k}>
        <ThreadRow
          ref={(el) => {
            if (el) rowRefs.current.set(k, el);
            else rowRefs.current.delete(k);
          }}
          thread={t}
          label={label(t)}
          draft={hasDraft(k)}
          onOpen={() => onOpen(asTarget(t, label(t)))}
        />
      </li>
    );
  };

  // a thread someone else starts shows through the project's stream (each row's own stream says only that it moved)
  const home = useListProject(scope, open.length ? open : resolved);
  useStream(home ? `project:${home}` : null, reload, 500);

  const streams = useMemo(() => [...open, ...resolved].map((t) => `thread:${rowKey(t)}`), [open, resolved]);
  const live = streams.map((name) => <RowStream key={name} name={name} onSignal={reload} />);

  if (load.error && !load.rows)
    return (
      <Callout tone="danger" role="alert" title="Couldn't load the threads." className="thread-error">
        <Button size="sm" onClick={reload}>
          Try again
        </Button>
      </Callout>
    );
  if (!load.rows || !counts) return <Skeleton rows={3} label="Loading the threads" />;

  const total = counts.open + counts.resolved;
  const sample = "sample" in scope;
  let openList: ReactNode;
  if (sample && branch) {
    const groups = sampleGroups(open, branch);
    openList = (
      <>
        {groups.top.length ? <ul className="thread-rows">{groups.top.map(row)}</ul> : null}
        {groups.onBranch.length ? (
          <div className="thread-group" role="group" aria-label={`On ${branch}`}>
            <h3 className="thread-group-title">On {branch}</h3>
            <ul className="thread-rows">{groups.onBranch.map(row)}</ul>
          </div>
        ) : null}
        {groups.elsewhere.length ? (
          <p className="thread-also">
            Also on{" "}
            {groups.elsewhere.map(([b, n], i) => (
              <Fragment key={b}>
                {i ? ", " : ""}
                {"sample" in scope ? (
                  <ScopedLink to={branchHref(scope.sample, b)} className="mono">
                    {b}
                  </ScopedLink>
                ) : (
                  b
                )}{" "}
                <span className="num">{n}</span>
              </Fragment>
            ))}
          </p>
        ) : null}
      </>
    );
  } else if ("run" in scope) {
    const own = open.filter((t) => t.target_type === "run");
    const inSamples = open.filter((t) => samplePlace(t) !== null);
    const rest = open.filter((t) => t.target_type !== "run" && samplePlace(t) === null);
    openList = (
      <>
        {own.length ? <ul className="thread-rows">{own.map(row)}</ul> : null}
        {inSamples.length ? (
          <div className="thread-group" role="group" aria-label="In this run's samples">
            <h3 className="thread-group-title">In this run's samples</h3>
            <ul className="thread-rows">{inSamples.map(row)}</ul>
          </div>
        ) : null}
        {rest.length ? <ul className="thread-rows">{rest.map(row)}</ul> : null}
      </>
    );
  } else {
    openList = open.length ? <ul className="thread-rows">{open.map(row)}</ul> : null;
  }

  return (
    <div ref={box} className="thread-list">
      {live}
      {total === 0 ? (
        <EmptyState drawing="clear" title="No comments yet">
          {sample ? (transcript?.anchors === false ? "Comment on the sample for now: comments on single messages open when the run's files are uploaded." : "Pick a message and press c, or use its comment button, to start one. Shift-click a second message number to comment on a range.") : undefined}
        </EmptyState>
      ) : (
        <>
          {counts.open === 0 ? <p className="thread-none">No open threads</p> : openList}
          {counts.resolved > 0 ? (
            <>
              <button type="button" className="thread-button thread-resolved-toggle" aria-expanded={showResolved} onClick={() => setShowResolved(!showResolved)}>
                Resolved <span className="num">{counts.resolved}</span>
              </button>
              {showResolved ? <ul className="thread-rows is-resolved">{resolved.map(row)}</ul> : null}
            </>
          ) : null}
          {project && load.rows.more ? (
            <button type="button" className="thread-button thread-more" onClick={() => setPages((p) => p + 1)}>
              Show more
            </button>
          ) : null}
          {load.rows.truncated ? <p className="thread-none">Showing the 500 newest threads</p> : null}
        </>
      )}
      {after}
    </div>
  );
}

/** A share link's scope: a run or a sample. */
export type SharedScope = { run: string } | { sample: number };

/**
 * A share link's comments (§2.14): every thread of the link's scope as a read-only thread view, under the
 * heading "Comments". Spec 18 places it.
 */
function SharedThreadList({ scope }: { scope: SharedScope }) {
  const share = useShare();
  const token = share?.token;
  const [data, setData] = useState<{ items: Comment[]; threads: { target_type: string; target_id: string; status: string }[] }>();
  const [error, setError] = useState<Error>();
  const [tick, setTick] = useState(0);
  const query = "run" in scope ? { run: scope.run } : { sample: scope.sample };
  const queryKey = JSON.stringify(query);
  useEffect(() => {
    if (!token) return;
    let live = true;
    sharedComments(token, JSON.parse(queryKey) as SharedScope, tick > 0).then(
      (r) => live && (setData(r), setError(undefined)),
      (e: unknown) => live && setError(e instanceof Error ? e : new Error(String(e))),
    );
    return () => {
      live = false;
    };
  }, [token, queryKey, tick]);

  const threads = useMemo(() => {
    const byKey = new Map<string, Comment[]>();
    for (const c of data?.items ?? []) {
      const k = threadKey(c);
      byKey.set(k, [...(byKey.get(k) ?? []), c]);
    }
    return [...byKey].map(([k, items]) => ({ key: k, items, resolved: data?.threads.find((t) => threadKey(t) === k)?.status === "resolved" }));
  }, [data]);

  return (
    <section className="thread-list is-readonly" aria-label="Comments">
      <h2 className="thread-list-title">Comments</h2>
      {error ? (
        <Callout tone="danger" role="alert" title="Couldn't load the threads." className="thread-error">
          <Button size="sm" onClick={() => setTick((t) => t + 1)}>
            Try again
          </Button>
        </Callout>
      ) : !data ? (
        <Skeleton rows={3} label="Loading the threads" />
      ) : threads.length === 0 ? (
        <EmptyState drawing="clear" title="No threads here" />
      ) : (
        <ul className="thread-views">
          {threads.map((t) => {
            const first = t.items[0]!;
            const target = asTarget(first, anchorLabel(first, { scope }));
            return <ThreadView key={t.key} as="li" target={target} readOnly comments={t.items} resolved={t.resolved} scope={scope} />;
          })}
        </ul>
      )}
    </section>
  );
}

/** The threads list: the side panel's (members), or a share link's read-only comments (`readOnly`). */
export function ThreadList(props: ({ readOnly?: false } & PanelListProps) | { readOnly: true; scope: SharedScope }) {
  if (props.readOnly) return <SharedThreadList scope={props.scope} />;
  return <PanelThreadList {...props} />;
}
