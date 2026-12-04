import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { api, type ThreadSummary } from "../../api";
import { useLiveStream } from "../../lib/liveStream";
import { setTabCount, type PanelScope, type ThreadTarget, type TranscriptFacts } from "../../lib/sidePanel";
import { anchorLabel, asTarget, liveScopes, parseThreadKey, samplePlace, scopeQuery, threadKey } from "../../lib/threads";
import { Button, Menu, Popover } from "../ui";
import { keepEscape } from "./CommentItem";
import { openThread } from "./store";
import { ThreadList, useListProject } from "./ThreadList";
import { ThreadView } from "./ThreadView";

/** Whether the app has rendered a Threads tab before: a thread named in the URL of a fresh page load does not
 * take focus from the page; one opened afterwards does. */
let booted = false;

/** "New thread": one target opens its thread at once; several open a menu ("On this sample", "On <branch>"). */
function NewThread({ targets }: { targets: ThreadTarget[] }) {
  const start = (t: ThreadTarget) => openThread({ target_type: t.target_type, target_id: t.target_id, compose: true });
  const choices = targets.filter((t) => t.target_type !== "block" && t.target_type !== "message" && t.target_type !== "range");
  if (!choices.length) return null;
  if (choices.length === 1)
    return (
      <Button variant="secondary" size="sm" className="thread-new" onClick={() => start(choices[0]!)}>
        New thread
      </Button>
    );
  const label = (t: ThreadTarget) => (t.target_type === "sample" ? "On this sample" : t.target_type === "branch" ? `On ${samplePlace(t)?.branch ?? t.label}` : `On ${t.label}`);
  return (
    <span onKeyDown={keepEscape}>
      <Popover label="New thread" className="thread-new" menu>
        {(close) => <Menu label="New thread" onClose={close} items={choices.map((t) => ({ label: label(t), onSelect: () => start(t) }))} />}
      </Popover>
    </span>
  );
}

/**
 * The side panel's Threads tab (docs/specs/15 §2.1 to §2.4): the list of the page's threads, or one thread when
 * the URL names it (`?panel=threads&thread=<key>`). "All threads" goes back to the list, with focus on the row
 * of the thread that was open. It keeps the tab's count of open threads and asks for live updates on the scope.
 */
export function ThreadsTab({ scope, targets, lead, after, transcript }: { scope: PanelScope; targets?: ThreadTarget[]; lead?: ReactNode; after?: ReactNode; transcript?: TranscriptFacts }) {
  const [params, setParams] = useSearchParams();
  const key = params.get("thread");
  const ref = parseThreadKey(key);
  const [rows, setRows] = useState<Map<string, ThreadSummary>>(new Map());
  const [version, setVersion] = useState(0);
  const [back, setBack] = useState<string | null>(null);
  const [takeFocus] = useState(() => booted || !key);
  const opened = useRef(takeFocus);
  useEffect(() => {
    booted = true;
  }, []);
  // a thread opened after the first render always takes focus
  const firstKey = useRef(key);
  if (key !== firstKey.current) opened.current = true;

  // the project's stream too, for threads that begin (the list follows it)
  const home = useListProject(scope, [...rows.values()]);
  useLiveStream(home ? { ...liveScopes(scope), project: home } : liveScopes(scope));
  useEffect(() => () => setTabCount("threads", null), []);
  const onCount = useCallback((n: number | null) => setTabCount("threads", n), []);
  // while one thread is open the list is not drawn: the tab's count comes from a count of its own
  const scoped = JSON.stringify(scopeQuery(scope));
  useEffect(() => {
    if (!key) return;
    let live = true;
    const query = JSON.parse(scoped) as ReturnType<typeof scopeQuery>;
    api.threads("project" in query ? { ...query, status: "open", limit: 1 } : { ...query, status: "all" }).then(
      (r) => live && setTabCount("threads", r.counts.open),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [key, scoped, version]);

  // the open thread's row, for its label, state and link (the list's rows, else one fetch)
  const known = key ? rows.get(key) : undefined;
  const [fetched, setFetched] = useState<ThreadSummary | null>(null);
  useEffect(() => {
    setFetched(null);
    if (!ref || known) return;
    let live = true;
    api.threads({ target_type: ref.target_type, target_id: ref.target_id, status: "all" }).then(
      (r) => live && setFetched(r.items[0] ?? null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names the thread (ref); a thread already known is not fetched again when it changes
  }, [key, version]);
  const summary = known ?? (fetched && threadKey(fetched) === key ? fetched : undefined);

  const open = (target: ThreadTarget) => {
    setParams(
      (p) => {
        p.set("panel", "threads");
        p.set("thread", threadKey(target));
        p.delete("comment");
        return p;
      },
      { replace: false },
    );
  };
  const toList = () => {
    setBack(key);
    setParams(
      (p) => {
        p.delete("thread");
        p.delete("comment");
        return p;
      },
      { replace: false },
    );
  };

  const remember = useCallback((items: ThreadSummary[]) => setRows(new Map(items.map((t) => [threadKey(t), t]))), []);

  if (ref) {
    const given = targets?.find((t) => t.target_type === ref.target_type && t.target_id === ref.target_id);
    const label = anchorLabel({ ...ref, label: summary?.label ?? given?.label, anchor: summary?.anchor }, { scope, transcript });
    return (
      <div className="threads-tab">
        <ThreadView
          key={key}
          target={asTarget(ref, label)}
          summary={summary}
          scope={scope}
          transcript={transcript}
          onBack={toList}
          takeFocus={opened.current}
          onChanged={() => setVersion((v) => v + 1)}
        />
      </div>
    );
  }

  const branch = targets?.find((t) => t.target_type === "branch");
  return (
    <div className="threads-tab">
      {lead}
      {targets?.length ? (
        <div className="threads-tab-head">
          <NewThread targets={targets} />
        </div>
      ) : null}
      <ThreadList scope={scope} branch={branch ? samplePlace(branch)?.branch ?? null : null} transcript={transcript} after={after} onOpen={open} onCount={onCount} onRows={remember} focusKey={back} version={version} />
    </div>
  );
}
