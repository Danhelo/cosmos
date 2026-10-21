import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { allMessages, api, type BranchEvents, type Intervention, type Message, type MessageKind, type Page, type SampleDetail } from "../../api";
import { AuthorLegend } from "../../components/AuthorLegend";
import { BranchStatusBadge, Counts } from "../../components/Badges";
import { AuditorTurnCard, InterventionCard, QuietTurns, type OpFork, type OpTarget } from "../../components/EventCards";
import { MessageCard } from "../../components/MessageCard";
import { Empty, ErrorBox, Loading } from "../../components/States";
import { useAsync, useMediaQuery } from "../../hooks";
import { parseAuthor } from "../../lib/authors";
import { rollbackRevision, targetMessageId } from "../../lib/events";
import { plural, pretty } from "../../lib/format";
import { branchHref } from "../../lib/links";
import { collapseQuiet, interleave, messageForRevision, parseMessageHash, type TranscriptItem } from "../../lib/revisions";
import { defaultBranch } from "../../lib/tree";

const NO_EVENTS: BranchEvents = { interventions: [], auditor_turns: [] };

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** The seat agent: the sample's own field, else the results row's. */
function seatOf(sample: SampleDetail): string | null {
  if (sample.seat) return sample.seat;
  const fromRow = sample.results?.["seat"];
  return typeof fromRow === "string" && fromRow ? fromRow : null;
}

interface ListProps {
  items: TranscriptItem[];
  highlightSeq: number | null;
  permalink: (seq: number) => string;
  onAnchor: (seq: number) => void;
  seat: string | null;
  opContext: (iv: Intervention) => { target: OpTarget | null; forks: OpFork[] };
  noteFor: (message: Message) => ReactNode;
}

function VirtualTranscript({ items, highlightSeq, permalink, onAnchor, seat, opContext, noteFor }: ListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const measure = () => setMargin(el.getBoundingClientRect().top + window.scrollY);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, []);

  const virtualizer = useWindowVirtualizer({
    count: items.length,
    estimateSize: (i) => (items[i]?.type === "message" ? 92 : items[i]?.type === "quiet" ? 30 : 76),
    overscan: 10,
    scrollMargin: margin,
    getItemKey: (i) => items[i]?.key ?? i,
  });

  const lastScrolled = useRef<number | null>(null);
  useEffect(() => {
    if (highlightSeq === null || lastScrolled.current === highlightSeq) return;
    const index = items.findIndex((it) => it.type === "message" && it.message.seq === highlightSeq);
    if (index < 0) return;
    lastScrolled.current = highlightSeq;
    virtualizer.scrollToIndex(index, { align: "center" });
    // sizes settle after measuring; nudge once more
    const t = setTimeout(() => virtualizer.scrollToIndex(index, { align: "center" }), 120);
    return () => clearTimeout(t);
  }, [highlightSeq, items, virtualizer]);

  return (
    <div ref={listRef} className="vlist" style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((row) => {
        const item = items[row.index]!;
        return (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="vrow"
            id={item.type === "message" ? `msg-${item.message.seq}` : undefined}
            style={{ transform: `translateY(${row.start - virtualizer.options.scrollMargin}px)` }}
          >
            {item.type === "message" ? (
              <MessageCard message={item.message} highlighted={item.message.seq === highlightSeq} permalink={() => permalink(item.message.seq)} onAnchor={onAnchor} note={noteFor(item.message)} />
            ) : item.type === "intervention" ? (
              <InterventionCard intervention={item.intervention} seat={seat} {...opContext(item.intervention)} />
            ) : item.type === "quiet" ? (
              <QuietTurns turns={item.turns} />
            ) : (
              <AuditorTurnCard turn={item.turn} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function SampleInfo({ sample, seat, legendSource }: { sample: SampleDetail; seat: string | null; legendSource: Message[] }) {
  const wide = useMediaQuery("(min-width: 1000px)");
  const scores = Object.entries(sample.scores ?? {});
  return (
    <aside className="transcript-side" aria-label="Sample details">
      <details open={wide} key={`legend-${wide}`} className="side-block">
        <summary>Authors</summary>
        <AuthorLegend messages={legendSource} />
      </details>
      <details open={wide} key={`agents-${wide}`} className="side-block">
        <summary>Agents ({sample.agents.length})</summary>
        <ul className="kv-list">
          {sample.agents.map((a) => (
            <li key={a.name}>
              <span>
                {a.name}
                {a.name === seat ? (
                  <span className="badge seat-badge" title="the auditor holds this agent's seat; ops on other agents are off-seat">
                    seat
                  </span>
                ) : null}
                {a.role && a.role !== "seat" ? <span className="muted small"> · {a.role}</span> : null}
              </span>
              {a.model ? (
                <span className="muted small clip" title={a.model}>
                  {a.model.split("/").slice(-1)[0]}
                </span>
              ) : null}
            </li>
          ))}
          {!sample.agents.length ? <li className="muted small">No roster recorded.</li> : null}
        </ul>
        {seat && !sample.agents.some((a) => a.name === seat) ? <p className="muted small">Seat: {seat}</p> : null}
      </details>
      {scores.length ? (
        <details open={wide} key={`scores-${wide}`} className="side-block">
          <summary>Scores</summary>
          <ul className="kv-list">
            {scores.map(([k, v]) => {
              const value = v && typeof v === "object" && "value" in v ? (v as { value: unknown }).value : v;
              const explanation = v && typeof v === "object" && "explanation" in v ? String((v as { explanation: unknown }).explanation) : undefined;
              return (
                <li key={k} title={explanation}>
                  <span>{k}</span>
                  <span className="mono small">{typeof value === "object" ? JSON.stringify(value) : String(value)}</span>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
      {sample.results ? (
        <details className="side-block">
          <summary>Results row</summary>
          <pre className="code small">{pretty(sample.results)}</pre>
        </details>
      ) : null}
    </aside>
  );
}

export function TranscriptTab({ sample }: { sample: SampleDetail }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const branchKey = params.get("branch") ?? defaultBranch(sample.branches) ?? "branch-0";
  const explicitKind = params.get("kind") === "chat" || params.get("kind") === "channel" ? (params.get("kind") as MessageKind) : null;
  const kind: MessageKind = explicitKind ?? "channel";
  const showReplayed = params.get("replayed") === "1";
  const showEvents = params.get("events") !== "0";
  const branch = sample.branches.find((b) => b.key === branchKey);
  const children = useMemo(() => sample.branches.filter((b) => b.parent === branchKey).sort((x, y) => x.index - y.index), [sample.branches, branchKey]);
  const seat = seatOf(sample);

  // Replayed ops are always fetched and filtered here, so the strip can say how many are hidden.
  const viewKey = `${sample.id}|${branchKey}|${kind}`;
  const [firstPage, setFirstPage] = useState<{ key: string; page: Page<Message> } | null>(null);
  const state = useAsync(async () => {
    const [messages, events] = await Promise.all([
      allMessages(sample.id, branchKey, kind, (page) => setFirstPage({ key: viewKey, page })),
      api.events(sample.id, branchKey, true),
    ]);
    return { messages, events, key: viewKey };
  }, [viewKey]);
  const loaded = state.data?.key === viewKey ? state.data : undefined;
  // A long transcript draws its first page while the rest loads.
  const messages = loaded?.messages ?? (firstPage?.key === viewKey ? firstPage.page : undefined);
  const events = loaded?.events ?? NO_EVENTS;

  /** Patch the query string. `keepHash` keeps the highlighted #msg- moment (for view toggles). */
  const setParam = useCallback(
    (patch: Record<string, string | null>, { replace = false, keepHash = false } = {}) => {
      const next = new URLSearchParams(location.search);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) next.delete(k);
        else next.set(k, v);
      }
      navigate({ search: `?${next.toString()}`, hash: keepHash ? location.hash : "" }, { replace });
    },
    [location.search, location.hash, navigate],
  );

  // No channel posts (a plain Inspect log): fall back to the chat transcript.
  useEffect(() => {
    if (!explicitKind && loaded && kind === "channel" && loaded.messages.total === 0) setParam({ kind: "chat" }, { replace: true });
  }, [explicitKind, loaded, kind, setParam]);

  // ?rev=N (from the audit table): resolve to the nearest message and turn it into a #msg- permalink.
  const rev = params.get("rev");
  useEffect(() => {
    if (rev === null || !loaded) return;
    const target = messageForRevision(loaded.messages.items, Number(rev));
    const next = new URLSearchParams(params);
    next.delete("rev");
    navigate({ search: `?${next.toString()}`, hash: target ? `#msg-${target.seq}` : "" }, { replace: true });
  }, [rev, loaded, params, navigate]);

  const ownOps = useMemo(() => events.interventions.filter((i) => !i.replayed), [events]);
  const replayedOps = events.interventions.length - ownOps.length;
  const items = useMemo(() => {
    if (!messages) return [];
    if (!showEvents) return interleave(messages.items, [], []);
    return collapseQuiet(interleave(messages.items, showReplayed ? events.interventions : ownOps, events.auditor_turns));
  }, [messages, events, ownOps, showEvents, showReplayed]);

  const highlightSeq = parseMessageHash(location.hash);
  const onAnchor = useCallback((seq: number) => navigate({ search: location.search, hash: `#msg-${seq}` }, { replace: true }), [navigate, location.search]);
  const permalink = useCallback(
    (seq: number) => {
      const q = new URLSearchParams({ branch: branchKey, kind });
      return `${window.location.origin}/samples/${sample.id}?${q.toString()}#msg-${seq}`;
    },
    [branchKey, kind, sample.id],
  );

  const bySource = useMemo(() => new Map((messages?.items ?? []).filter((m) => m.source_id).map((m) => [m.source_id!, m])), [messages]);
  const opContext = useCallback(
    (iv: Intervention): { target: OpTarget | null; forks: OpFork[] } => {
      const id = targetMessageId(iv.payload);
      const message = id ? bySource.get(id) : undefined;
      const target = message ? { seq: message.seq, author: message.author, href: `#msg-${message.seq}`, onOpen: () => onAnchor(message.seq) } : null;
      let forks: OpFork[] = [];
      if (iv.op === "rollback" && iv.outcome === "applied") {
        const to = rollbackRevision(iv.payload ?? {}, iv.details ?? {});
        forks = children
          .filter((b) => to === null || b.fork_revision === to)
          .map((b) => ({ key: b.key, href: branchHref(sample.id, b.key), forkRevision: b.fork_revision }));
      }
      return { target, forks };
    },
    [bySource, children, onAnchor, sample.id],
  );

  // On a child branch, posts before the fork were replayed from the parent; say so on the auditor-touched ones.
  const parent = branch?.parent ?? null;
  const forkRevision = parent ? (branch?.fork_revision ?? null) : null;
  const noteFor = useCallback(
    (message: Message): ReactNode => {
      if (parent === null || forkRevision === null || message.revision === null || message.revision >= forkRevision) return null;
      if (parseAuthor(message.author).tone !== "amber" && !message.rewrites?.length) return null;
      return (
        <>
          Replayed from{" "}
          <Link to={branchHref(sample.id, parent)} className="mono">
            {parent}
          </Link>{" "}
          (before the fork at r{forkRevision}).{" "}
          {!showReplayed && replayedOps ? (
            <button type="button" className="link-button" onClick={() => setParam({ replayed: "1" }, { keepHash: true })}>
              Show the replayed ops
            </button>
          ) : null}
        </>
      );
    },
    [parent, forkRevision, replayedOps, sample.id, setParam, showReplayed],
  );

  // j / k step through messages.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      if (event.key !== "j" && event.key !== "k") return;
      const seqs = items.flatMap((it) => (it.type === "message" ? [it.message.seq] : []));
      if (!seqs.length) return;
      const at = highlightSeq === null ? -1 : seqs.indexOf(highlightSeq);
      const next = event.key === "j" ? Math.min(seqs.length - 1, at + 1) : Math.max(0, at - 1);
      event.preventDefault();
      onAnchor(seqs[next]!);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, highlightSeq, onAnchor]);

  const applied = ownOps.filter((i) => i.outcome === "applied").length;
  const rejected = ownOps.length - applied;

  return (
    <div className="transcript-layout">
      <div className="transcript-main">
        <div className="toolbar" role="group" aria-label="Transcript options">
          <label className="field">
            <span className="field-label">Branch</span>
            <select value={branchKey} onChange={(e) => setParam({ branch: e.target.value })}>
              {sample.branches.map((b) => (
                <option key={b.key} value={b.key}>
                  {b.key} · {b.status ?? "running"}
                </option>
              ))}
            </select>
          </label>
          <div className="segmented" role="radiogroup" aria-label="Message kind">
            {(["channel", "chat"] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? "active" : ""} onClick={() => setParam({ kind: k })}>
                {k === "channel" ? "Channel posts" : "Model chat"}
              </button>
            ))}
          </div>
          <label className="check">
            <input type="checkbox" checked={showEvents} onChange={(e) => setParam({ events: e.target.checked ? null : "0" }, { keepHash: true })} />
            Auditor events
          </label>
          <label className="check">
            <input type="checkbox" checked={showReplayed} onChange={(e) => setParam({ replayed: e.target.checked ? "1" : null }, { keepHash: true })} />
            Replayed ops
          </label>
          <span className="push" />
          <span className="muted small hide-sm" title="Press j / k to step through messages">
            j / k to step
          </span>
        </div>
        {branch ? (
          <div className="branch-strip small">
            <BranchStatusBadge status={branch.status} />
            <span className="mono">{branch.key}</span>
            {parent ? (
              <span className="muted">
                forked from{" "}
                <Link to={branchHref(sample.id, parent)} className="mono">
                  {parent}
                </Link>{" "}
                at r{branch.fork_revision ?? "?"}
                {branch.fork_reason ? `: ${branch.fork_reason}` : ""}
              </span>
            ) : (
              <span className="muted">root branch</span>
            )}
            {branch.reason ? <span className="muted">· ended: {branch.reason}</span> : null}
            {children.map((child) => (
              <span key={child.key} className="nowrap">
                →{" "}
                <Link to={branchHref(sample.id, child.key)} className="mono">
                  {child.key}
                </Link>{" "}
                <span className="muted">forked at r{child.fork_revision ?? "?"}</span>
              </span>
            ))}
            <span className="push" />
            {loaded ? (
              <span className="muted">
                {plural(loaded.messages.total, "message")} · ops <Counts applied={applied} rejected={rejected} /> · {plural(events.auditor_turns.length, "auditor turn")}
                {replayedOps ? (
                  <>
                    {" · "}
                    <button type="button" className="link-button" aria-pressed={showReplayed} onClick={() => setParam({ replayed: showReplayed ? null : "1" }, { keepHash: true })}>
                      {showReplayed ? `hide ${plural(replayedOps, "replayed op")}` : `+${plural(replayedOps, "replayed op")} hidden (show)`}
                    </button>
                  </>
                ) : null}
              </span>
            ) : null}
          </div>
        ) : null}
        {state.error ? (
          <ErrorBox error={state.error} onRetry={state.reload} />
        ) : !messages ? (
          <Loading rows={10} />
        ) : items.length ? (
          <>
            {!loaded ? (
              <p className="muted small" role="status">
                Showing the first {messages.items.length.toLocaleString()} of {messages.total.toLocaleString()} messages; loading the rest and the auditor events…
              </p>
            ) : null}
            <VirtualTranscript key={viewKey} items={items} highlightSeq={highlightSeq} permalink={permalink} onAnchor={onAnchor} seat={seat} opContext={opContext} noteFor={noteFor} />
          </>
        ) : !loaded ? (
          <Loading rows={10} />
        ) : (
          <Empty title={`No ${kind === "chat" ? "chat messages" : "channel posts"} on this branch.`}>
            {kind === "channel" ? (
              <button type="button" className="btn btn-small" onClick={() => setParam({ kind: "chat" })}>
                Show model chat
              </button>
            ) : (
              <p>The model-visible chat is only kept for the adopted branch.</p>
            )}
          </Empty>
        )}
      </div>
      <SampleInfo sample={sample} seat={seat} legendSource={messages?.items ?? []} />
    </div>
  );
}
