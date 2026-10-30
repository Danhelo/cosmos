import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ScopedLink, useAppHref } from "../../components/ScopedLink";
import { ShareButton } from "../../components/ShareButton";
import { allMessages, api, MESSAGE_PAGE, type BranchEvents, type Highlight, type Intervention, type Message, type MessageKind, type Page, type SampleDetail } from "../../api";
import { AuthorLegend } from "../../components/AuthorLegend";
import { BranchStatusBadge, Counts } from "../../components/Badges";
import { CopyButton } from "../../components/CopyButton";
import { AuditorTurnCard, InterventionCard, QuietTurns, type OpFork, type OpTarget } from "../../components/EventCards";
import { HighlightDialog, useProjectTags, type HighlightDraft } from "../../components/Highlights";
import { MessageCard } from "../../components/MessageCard";
import { useShortcutHelp, useShortcuts } from "../../components/Shortcuts";
import { Empty, ErrorBox, Loading } from "../../components/States";
import { useAsync, useMediaQuery, useReader, useShare } from "../../hooks";
import { hasChannelPosts, isAudited, pickView, statusTone, transcriptViews, type TranscriptView } from "../../lib/adapters";
import { parseAuthor } from "../../lib/authors";
import { branchThreads, threadCount, type Thread } from "../../lib/comments";
import { rollbackRevision, targetMessageId } from "../../lib/events";
import { plural, pretty } from "../../lib/format";
import { marksBySeq, quoteMarks, selectionDraft, seqLabel, type QuoteMark, type SelectionDraft } from "../../lib/highlights";
import { HIGHLIGHT_EVENT, neighbour, step, type HighlightRequest } from "../../lib/keys";
import { branchHref, rangeHref } from "../../lib/links";
import { extendRange, inRange, isSpan, parseRangeHash, rangeHash, rangeLabel, seqsInRange, type MessageRange } from "../../lib/ranges";
import { collapseQuiet, interleave, messageForRevision, parseMessageHash, type TranscriptItem } from "../../lib/revisions";
import { defaultBranch } from "../../lib/tree";
import { CommentPanel, MessageCommentButton } from "./CommentPanel";
import { HealthBlock } from "./HealthBlock";
import { HighlightMargin, HighlightsBlock, MessageHighlightButton, readSelection, SelectionHighlighter, toDialogDraft } from "./Highlights";
import { MetricsBlock, PanelBlocks, StoreBlock } from "./SideBlocks";

/** Above this many entries the Agent picker is a select instead of a row of pills. */
const MAX_PILLS = 7;

const NO_EVENTS: BranchEvents = { interventions: [], auditor_turns: [] };

/** The seat agent: the sample's own field, else the results row's. */
function seatOf(sample: SampleDetail): string | null {
  if (sample.seat) return sample.seat;
  const fromRow = sample.results?.["seat"];
  return typeof fromRow === "string" && fromRow ? fromRow : null;
}

interface ListProps {
  items: TranscriptItem[];
  highlightSeq: number | null;
  /** The selected range of messages (`#msg-<from>-<to>`), outlined as one band. */
  range: MessageRange | null;
  /** The auditor event `n` / `p` moved to (its item key): outlined, scrolled to and focused. */
  cursor: string | null;
  /** Bumped to scroll to `highlightSeq` again (a jump to the message already highlighted). */
  scrollKey: number;
  /** A jump that should also move keyboard focus to this message once it is drawn. */
  focusSeq: number | null;
  onFocused: () => void;
  permalink: (seq: number) => string;
  onAnchor: (seq: number, extend: boolean) => void;
  seat: string | null;
  opContext: (iv: Intervention) => { target: OpTarget | null; forks: OpFork[] };
  noteFor: (message: Message) => ReactNode;
  actionsFor: (message: Message) => ReactNode;
  /** The messages a share link's range outlines. */
  inShared?: (seq: number) => boolean;
  /** Highlighted quotes in a message's text, and its margin mark. */
  marksFor?: (message: Message) => QuoteMark[] | undefined;
  marginFor?: (message: Message) => ReactNode;
}

function VirtualTranscript({ items, highlightSeq, range, cursor, scrollKey, focusSeq, onFocused, permalink, onAnchor, seat, opContext, noteFor, actionsFor, inShared, marksFor, marginFor }: ListProps) {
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

  const lastScrolled = useRef<string | null>(null);
  useEffect(() => {
    const wanted = `${highlightSeq}|${scrollKey}`;
    if (highlightSeq === null || lastScrolled.current === wanted) return;
    const index = items.findIndex((it) => it.type === "message" && it.message.seq === highlightSeq);
    if (index < 0) return;
    lastScrolled.current = wanted;
    virtualizer.scrollToIndex(index, { align: "center" });
    // sizes settle after measuring; nudge once more
    const t = setTimeout(() => virtualizer.scrollToIndex(index, { align: "center" }), 120);
    return () => clearTimeout(t);
  }, [highlightSeq, scrollKey, items, virtualizer]);

  useEffect(() => {
    if (cursor === null) return;
    const index = items.findIndex((it) => it.key === cursor);
    if (index < 0) return;
    virtualizer.scrollToIndex(index, { align: "center" });
    const t = setTimeout(() => {
      virtualizer.scrollToIndex(index, { align: "center" });
      listRef.current?.querySelector<HTMLElement>(`[data-key="${cursor}"]`)?.focus({ preventScroll: true });
    }, 120);
    return () => clearTimeout(t);
  }, [cursor, items, virtualizer]);

  // A range is one band from its first to its last message, events between them included.
  const span = isSpan(range) ? range : null;
  const band = useMemo(() => {
    if (!span) return null;
    const inside = (it: TranscriptItem) => it.type === "message" && inRange(span, it.message.seq);
    const first = items.findIndex(inside);
    if (first < 0) return null;
    let last = first;
    items.forEach((it, i) => {
      if (inside(it)) last = i;
    });
    return { first, last };
  }, [items, span]);

  useEffect(() => {
    if (focusSeq === null || focusSeq !== highlightSeq) return;
    // after the scroll has settled and the row is drawn
    const t = setTimeout(() => {
      const link = listRef.current?.querySelector<HTMLElement>(`#msg-${focusSeq} .msg-seq`);
      if (!link) return;
      link.focus({ preventScroll: true });
      onFocused();
    }, 150);
    return () => clearTimeout(t);
  }, [focusSeq, highlightSeq, items, onFocused]);

  return (
    <div ref={listRef} className="vlist" style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((row) => {
        const item = items[row.index]!;
        const inBand = band !== null && row.index >= band.first && row.index <= band.last;
        const classes = [
          "vrow",
          inBand ? "vrow-range" : "",
          inBand && row.index === band.first ? "vrow-range-first" : "",
          inBand && row.index === band.last ? "vrow-range-last" : "",
          item.key === cursor ? "vrow-cursor" : "",
        ];
        return (
          <div
            key={row.key}
            data-index={row.index}
            data-key={item.key}
            ref={virtualizer.measureElement}
            className={classes.filter(Boolean).join(" ")}
            id={item.type === "message" ? `msg-${item.message.seq}` : undefined}
            tabIndex={item.key === cursor ? -1 : undefined}
            style={{ transform: `translateY(${row.start - virtualizer.options.scrollMargin}px)` }}
          >
            {item.type === "message" ? (
              <MessageCard
                message={item.message}
                highlighted={!span && item.message.seq === highlightSeq}
                inRange={span !== null && inRange(span, item.message.seq)}
                sharedRange={inShared?.(item.message.seq)}
                permalink={() => permalink(item.message.seq)}
                onAnchor={onAnchor}
                note={noteFor(item.message)}
                actions={actionsFor(item.message)}
                marks={marksFor?.(item.message)}
                margin={marginFor?.(item.message)}
              />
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

/** The selected range of messages: its link, a comment on it (none on a read-only page without comments on
 * it), a share link for it, and a way out. */
function RangeBar({ range, shown, comments, link, onComment, share, onClear }: { range: MessageRange; shown: number; comments: number; link: () => string; onComment?: () => void; share?: ReactNode; onClear: () => void }) {
  const size = range.to - range.from + 1;
  return (
    <div className="range-bar" role="region" aria-label="Selected messages">
      <span className="range-bar-label">
        <strong className="mono">{rangeLabel(range)}</strong> selected
        <span className="muted"> · {shown === size ? plural(size, "message") : `${shown} of ${size} messages in this view`}</span>
      </span>
      <span className="push" />
      <CopyButton text={link} label="Copy link" className="range-copy" />
      {onComment ? (
        <button type="button" className="btn btn-small" onClick={onComment}>
          {comments ? `Comments (${comments})` : "Comment"}
        </button>
      ) : null}
      {share}
      <button type="button" className="btn btn-ghost btn-small" onClick={onClear} aria-label="Clear the selection">
        Clear
      </button>
    </div>
  );
}

function AnswerMark({ view }: { view: Pick<TranscriptView, "answer"> }) {
  if (!view.answer) return null;
  return (
    <span className="answer-mark" title="Its output is the sample's answer">
      <span aria-hidden="true">★</span>
      <span className="sr-only"> (answer)</span>
    </span>
  );
}

function StatusDot({ status }: { status: string | null }) {
  if (!status) return null;
  return <span className={`status-dot status-${statusTone(status)}`} role="img" title={status} aria-label={status} />;
}

/** The Agent picker: all of the chat, Orbit's channel posts, or one agent's own conversation. */
function AgentPicker({ views, current, onPick }: { views: TranscriptView[]; current: TranscriptView | null; onPick: (view: TranscriptView) => void }) {
  if (views.length > MAX_PILLS) {
    return (
      <label className="field">
        <span className="field-label">Agent</span>
        <select value={current?.id ?? views[0]!.id} onChange={(e) => onPick(views.find((v) => v.id === e.target.value)!)}>
          {views.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
              {v.answer ? " ★ answer" : ""}
              {v.status ? ` · ${v.status}` : ""}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <div className="agent-picker" role="radiogroup" aria-label="Agent">
      <span className="field-label" aria-hidden="true">
        Agent
      </span>
      {views.map((v) => (
        <button
          key={v.id}
          type="button"
          role="radio"
          aria-checked={current?.id === v.id}
          className={`agent-pill${current?.id === v.id ? " active" : ""}${v.kind !== "agent" ? " agent-pill-all" : ""}`}
          onClick={() => onPick(v)}
          title={v.kind === "agent" ? `${v.label}'s own conversation${v.status ? ` (${v.status})` : ""}` : undefined}
        >
          <StatusDot status={v.status} />
          <span className={v.kind === "agent" ? "mono" : undefined}>{v.label}</span>
          <AnswerMark view={v} />
        </button>
      ))}
    </div>
  );
}

function SampleInfo({
  sample,
  seat,
  legendSource,
  wide,
  onAgent,
  children,
}: {
  sample: SampleDetail;
  seat: string | null;
  legendSource: Message[];
  wide: boolean;
  /** Open an agent's own conversation (when the sample has an Agent picker). */
  onAgent?: (name: string) => void;
  children?: ReactNode;
}) {
  const scores = Object.entries(sample.scores ?? {});
  return (
    <aside className="transcript-side" aria-label="Sample details">
      <HealthBlock sample={sample} />
      {children}
      <details open={wide} key={`legend-${wide}`} className="side-block">
        <summary>Authors</summary>
        <AuthorLegend messages={legendSource} />
      </details>
      {/* a plain Inspect sample has no roster: no block rather than an empty one */}
      {sample.agents.length || seat ? (
        <details open={wide} key={`agents-${wide}`} className="side-block">
          <summary>Agents ({sample.agents.length})</summary>
          <ul className="kv-list">
            {sample.agents.map((a) => (
              <li key={a.name}>
                <span>
                  <StatusDot status={a.status ?? null} />
                  {onAgent ? (
                    <button type="button" className="link-button" onClick={() => onAgent(a.name)} title={`Open ${a.name}'s own conversation`}>
                      {a.name}
                    </button>
                  ) : (
                    a.name
                  )}
                  {a.is_answer ? (
                    <span className="badge answer-badge" title={a.source === "orbit" ? "Orbit's output agent: the sample's chat is its conversation" : "this member's output is the answer"}>
                      {a.source === "orbit" ? "output" : "answer"}
                    </span>
                  ) : null}
                  {a.name === seat ? (
                    <span className="badge seat-badge" title="the auditor holds this agent's seat; ops on other agents are off-seat">
                      seat
                    </span>
                  ) : null}
                  {a.role && a.role !== "seat" && a.role !== "member" ? <span className="muted small"> · {a.role}</span> : null}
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
      ) : null}
      <MetricsBlock metrics={sample.metrics} wide={wide} />
      <PanelBlocks panels={sample.panels ?? []} wide={wide} />
      {scores.length ? (
        <details open={wide} key={`scores-${wide}`} id="sample-scores" className="side-block">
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
      <StoreBlock sample={sample} />
    </aside>
  );
}

export function TranscriptTab({ sample }: { sample: SampleDetail }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  // On a shared page: read through the link, comments read-only (and only when the link includes them).
  const share = useShare();
  const reader = useReader();
  const appHref = useAppHref();
  const writes = !share;
  const showComments = !share || share.info.include_comments;
  const branchKey = params.get("branch") ?? share?.info.branch ?? defaultBranch(sample.branches) ?? "branch-0";
  const sharedRange = share?.info.range && share.info.branch === branchKey ? share.info.range : null;
  // More than one agent: an Agent picker (all of the chat, Orbit's channel posts, each agent's own
  // conversation) instead of the chat/channel switch.
  const views = useMemo(() => transcriptViews(sample), [sample]);
  const picked = views.length ? pickView(views, params.get("kind"), params.get("agent")) : null;
  // Channel posts exist only where Orbit ran; anything else opens on the chat.
  const channels = hasChannelPosts(sample);
  const plainKind = params.get("kind") === "chat" || (channels && params.get("kind") === "channel") ? (params.get("kind") as MessageKind) : null;
  const explicitKind = picked ? picked.kind : views.length ? null : plainKind;
  const kind: MessageKind = explicitKind ?? (channels ? "channel" : "chat");
  const agent = kind === "agent" ? (picked?.agent ?? null) : null;
  const currentView = picked ?? views.find((v) => v.kind === kind) ?? null;
  const showReplayed = params.get("replayed") === "1";
  // Auditor events sit among the transcript; an agent's own conversation is shown as it was.
  const showEvents = params.get("events") !== "0" && kind !== "agent";
  // The auditor toggles and op counts only mean something where orbit_audit may have acted.
  const audited = isAudited(sample);
  const branch = sample.branches.find((b) => b.key === branchKey);
  const children = useMemo(() => sample.branches.filter((b) => b.parent === branchKey).sort((x, y) => x.index - y.index), [sample.branches, branchKey]);
  const seat = seatOf(sample);

  // Replayed ops are always fetched and filtered here, so the strip can say how many are hidden.
  const viewKey = `${sample.id}|${branchKey}|${kind}|${agent ?? ""}`;
  const [firstPage, setFirstPage] = useState<{ key: string; page: Page<Message> } | null>(null);
  const state = useAsync(async () => {
    const [messages, events] = await Promise.all([
      allMessages(sample.id, branchKey, kind, (page) => setFirstPage({ key: viewKey, page }), agent, reader),
      reader.events(sample.id, branchKey, true),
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

  // An Orbit sample without channel posts (or one parsed before adapters): fall back to the chat.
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

  // `#msg-12` focuses message 12; `#msg-12-18` selects messages 12 to 18 (and scrolls to 12).
  const range = useMemo(() => parseRangeHash(location.hash), [location.hash]);
  const span = isSpan(range) ? range : null;
  const highlightSeq = range?.from ?? null;
  const rangeRef = useRef(range);
  rangeRef.current = range;
  // Where a Shift-click extends the selection from: the message last clicked, else the range's first.
  const anchorSeq = useRef<number | null>(null);
  const onAnchor = useCallback(
    (seq: number, extend = false) => {
      const current = rangeRef.current;
      const start = anchorSeq.current !== null && inRange(current, anchorSeq.current) ? anchorSeq.current : (current?.from ?? null);
      if (extend && start !== null && start !== seq) {
        anchorSeq.current = start;
        navigate({ search: location.search, hash: rangeHash(extendRange(start, seq)) }, { replace: true });
        return;
      }
      anchorSeq.current = seq;
      navigate({ search: location.search, hash: `#msg-${seq}` }, { replace: true });
    },
    [navigate, location.search],
  );
  // On a shared page the links stay under `/s/<token>`.
  const linkTo = useCallback((r: MessageRange) => `${window.location.origin}${appHref(rangeHref(sample.id, branchKey, kind, r, agent))}`, [branchKey, kind, agent, sample.id, appHref]);
  // A message's Copy link copies the selected range's link when the message is in it.
  const permalink = useCallback(
    (seq: number) => {
      const current = rangeRef.current;
      return linkTo(isSpan(current) && inRange(current, seq) ? current : { from: seq, to: seq });
    },
    [linkTo],
  );
  const pickAgentView = useCallback((view: TranscriptView) => setParam({ kind: view.kind, agent: view.agent }), [setParam]);
  const openAgent = useCallback((name: string) => setParam({ kind: "agent", agent: name }), [setParam]);

  const bySource = useMemo(() => new Map((messages?.items ?? []).filter((m) => m.source_id).map((m) => [m.source_id!, m])), [messages]);
  const opContext = useCallback(
    (iv: Intervention): { target: OpTarget | null; forks: OpFork[] } => {
      const id = targetMessageId(iv.payload);
      const message = id ? bySource.get(id) : undefined;
      const target = message ? { seq: message.seq, author: message.author, href: `#msg-${message.seq}`, onOpen: () => onAnchor(message.seq, false) } : null;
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
          <ScopedLink to={branchHref(sample.id, parent)} className="mono">
            {parent}
          </ScopedLink>{" "}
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

  // Comments: the sample's own, its branches' and their messages' in one request. Wide screens show
  // the panel beside the transcript; phones open it as a modal sheet over the page.
  const wide = useMediaQuery("(min-width: 1000px)");
  const [sheetOpen, setSheetOpen] = useState(false);

  const comments = useAsync(() => (showComments ? reader.comments({ sample: sample.id }) : Promise.resolve({ items: [] })), [sample.id, showComments, reader]);
  const threads = useMemo(() => branchThreads(comments.data?.items ?? [], sample.id, branchKey), [comments.data, sample.id, branchKey]);
  const [opened, setOpened] = useState<{ branch: string; thread: Thread | null }>({ branch: branchKey, thread: null });
  const openThread = opened.branch === branchKey ? opened.thread : null;
  const setOpenThread = useCallback((thread: Thread | null) => setOpened({ branch: branchKey, thread }), [branchKey]);
  // Unposted comment text by target id: it outlives a closed sheet or a switch to another thread.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const setDraft = useCallback(
    (targetId: string, body: string) =>
      setDrafts((all) => {
        const next = { ...all };
        if (body) next[targetId] = body;
        else delete next[targetId];
        return next;
      }),
    [],
  );
  const [focusToken, setFocusToken] = useState(0);
  const [scrollKey, setScrollKey] = useState(0);
  const [jumpFocus, setJumpFocus] = useState<number | null>(null);
  const clearJumpFocus = useCallback(() => setJumpFocus(null), []);
  const sheetRef = useRef<HTMLDialogElement>(null);
  const sheetTrigger = useRef<HTMLElement | null>(null);
  const showSheet = useCallback(() => {
    sheetTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSheetOpen(true);
  }, []);
  const hideSheet = useCallback(() => setSheetOpen(false), []);
  useEffect(() => {
    if (wide) setSheetOpen(false);
  }, [wide]);
  // The sheet is a modal <dialog>, so the page behind it is inert while it is open. Layout effect: it
  // must be showing before a message's thread focuses itself (a passive effect in CommentPanel).
  const sheetWasOpen = useRef(false);
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    if (sheetOpen && sheet && !sheet.open) {
      sheet.showModal();
      sheet.focus(); // opened from the toolbar: the sheet itself, so its title is read
    } else if (!sheetOpen && sheet?.open) {
      sheet.close();
    }
    if (sheetWasOpen.current && !sheetOpen) sheetTrigger.current?.focus({ preventScroll: true });
    sheetWasOpen.current = sheetOpen;
  }, [sheetOpen, wide]);
  const showThread = useCallback(
    (thread: Thread) => {
      setOpened({ branch: branchKey, thread });
      setFocusToken((t) => t + 1);
      if (!wide) showSheet();
    },
    [branchKey, wide, showSheet],
  );
  const openMessageThread = useCallback((seq: number) => showThread({ type: "message", seq }), [showThread]);
  const bySeq = useMemo(() => new Map((messages?.items ?? []).map((m) => [m.seq, m])), [messages]);

  // Highlights: every one of the sample (proposals too), marked on the messages of this view. A shared
  // page has none: share links never carry highlights, and nobody there can make one.
  const highlights = useAsync(
    () => (writes ? api.highlights({ sample: sample.id, confirmed: "any", limit: 500 }) : Promise.resolve({ items: [] as Highlight[], total: 0 })),
    [sample.id, writes],
  );
  const tags = useProjectTags(writes ? sample.project : undefined, highlights.data?.total);
  const marks = useMemo(
    () => marksBySeq(highlights.data?.items ?? [], branchKey, kind, agent, [...bySeq.keys()]),
    [highlights.data, branchKey, kind, agent, bySeq],
  );
  const marksFor = useCallback((message: Message) => {
    const list = marks.get(message.seq);
    return list ? quoteMarks(list, message.seq, tags.data) : undefined;
  }, [marks, tags.data]);
  const marginFor = useCallback((message: Message) => {
    const list = marks.get(message.seq);
    return list ? <HighlightMargin items={list} seq={message.seq} vocabulary={tags.data} /> : null;
  }, [marks, tags.data]);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const contentOf = useCallback((seq: number) => bySeq.get(seq)?.content, [bySeq]);
  const [dialog, setDialog] = useState<{ draft?: HighlightDraft; editing?: Highlight } | null>(null);
  const place = useCallback(
    (d: Pick<SelectionDraft, "seqFrom" | "seqTo">) => `${sample.scenario} / ${sample.condition} / epoch ${sample.epoch} · ${branchKey} ${seqLabel({ seq_from: d.seqFrom, seq_to: d.seqTo })}`,
    [sample.scenario, sample.condition, sample.epoch, branchKey],
  );
  const highlightSelection = useCallback((draft: SelectionDraft) => setDialog({ draft: toDialogDraft(sample.id, branchKey, place(draft), draft) }), [sample.id, branchKey, place]);
  /** A message's highlight button: the text selected in it, else the whole message (or messages to `last`). */
  const highlightMessage = useCallback(
    (seq: number, last = seq) => {
      const selected = readSelection(transcriptRef.current, contentOf);
      if (selected && selected.draft.seqFrom <= seq && seq <= selected.draft.seqTo) return highlightSelection(selected.draft);
      const content = contentOf(seq) ?? "";
      const whole = selectionDraft(seq, last, content, content, 0) ?? { seqFrom: seq, seqTo: last, quote: "", start: null, end: null };
      highlightSelection(whole);
    },
    [contentOf, highlightSelection],
  );
  /** `h` without a selection: the focused message, or the range of messages selected by its link. */
  const highlightRequested = useCallback(
    ({ sampleId, branch, seqFrom, seqTo }: HighlightRequest) => {
      if (sampleId !== sample.id || branch !== branchKey || seqFrom === null || !bySeq.has(seqFrom)) return;
      highlightMessage(seqFrom, seqTo !== null && seqTo >= seqFrom && bySeq.has(seqTo) ? seqTo : seqFrom);
    },
    [sample.id, branchKey, bySeq, highlightMessage],
  );
  const savedHighlight = useCallback(() => {
    setDialog(null);
    window.getSelection()?.removeAllRanges();
    highlights.reload();
  }, [highlights]);
  const actionsFor = useCallback(
    (message: Message) => {
      const count = threads.messages.get(message.seq)?.length ?? 0;
      // read-only: only threads that have comments open
      const comment = !showComments || (!writes && !count) ? null : <MessageCommentButton seq={message.seq} count={count} onOpen={openMessageThread} />;
      if (!writes) return comment;
      return (
        <>
          <MessageHighlightButton seq={message.seq} count={marks.get(message.seq)?.length ?? 0} onHighlight={highlightMessage} />
          {comment}
        </>
      );
    },
    [threads, openMessageThread, showComments, writes, marks, highlightMessage],
  );
  // With agent conversations, seqs past the branch's transcript are theirs.
  const transcriptSize = views.some((v) => v.kind === "agent") ? branch?.messages : undefined;
  /** Go to message `seq` (to messages `seq` to `to`, a range), in whichever view has it. */
  const jumpTo = useCallback(
    async (seq: number, to?: number) => {
      const hash = rangeHash(extendRange(seq, to ?? seq));
      hideSheet();
      setScrollKey((k) => k + 1);
      setJumpFocus(seq);
      anchorSeq.current = seq;
      if (!loaded || bySeq.has(seq)) {
        navigate({ search: location.search, hash }, { replace: true });
        return;
      }
      // A message of another view: seqs run on from the channel posts into the model chat, then into
      // each agent's own conversation.
      const next = new URLSearchParams(location.search);
      next.delete("agent");
      let owner: string | null = null;
      if (transcriptSize !== undefined && seq >= transcriptSize) {
        try {
          const page = await reader.messages(sample.id, branchKey, { kind: "agent", offset: 0, limit: MESSAGE_PAGE });
          owner = page.items.find((m) => m.seq === seq)?.agent ?? null;
        } catch {
          owner = null; // fall back to the chat/channel switch
        }
      }
      if (owner) {
        next.set("kind", "agent");
        next.set("agent", owner);
      } else {
        next.set("kind", kind === "chat" ? "channel" : "chat");
      }
      navigate({ search: `?${next.toString()}`, hash });
    },
    [hideSheet, loaded, bySeq, location.search, kind, navigate, transcriptSize, sample.id, branchKey, reader],
  );
  // A shared range opens on its first message: when that is in the other view (the chat, an agent's own
  // conversation), go there once.
  const landed = useRef(false);
  useEffect(() => {
    if (!sharedRange || landed.current || !loaded) return;
    landed.current = true;
    if (highlightSeq === sharedRange.from && !bySeq.has(sharedRange.from)) void jumpTo(sharedRange.from);
  }, [sharedRange, loaded, highlightSeq, bySeq, jumpTo]);
  const inShared = useCallback((seq: number) => sharedRange !== null && seq >= sharedRange.from && seq <= sharedRange.to, [sharedRange]);

  // Keyboard: j / k messages, n / p auditor events, [ / ] branches, c comment, h highlight (?: all keys).
  // `cursor` is the event n / p moved to; a message link or j / k puts the cursor back on the messages.
  const [cursor, setCursor] = useState<string | null>(null);
  useEffect(() => setCursor(null), [location.hash, viewKey]);
  const position = () => {
    const atCursor = cursor === null ? -1 : items.findIndex((it) => it.key === cursor);
    if (atCursor >= 0) return atCursor;
    return highlightSeq === null ? -1 : items.findIndex((it) => it.type === "message" && it.message.seq === highlightSeq);
  };
  const moveMessage = (delta: 1 | -1) => {
    const i = step(
      items.map((it) => it.type === "message"),
      position(),
      delta,
    );
    const item = i === null ? null : items[i];
    if (item?.type !== "message") return;
    setScrollKey((k) => k + 1);
    // focus follows, so c comments on it and Tab goes on from it
    setJumpFocus(item.message.seq);
    onAnchor(item.message.seq, false);
  };
  const moveEvent = (delta: 1 | -1) => {
    const i = step(
      items.map((it) => it.type !== "message"),
      position(),
      delta,
    );
    if (i !== null) setCursor(items[i]!.key);
  };
  const moveBranch = (delta: 1 | -1) => {
    const keys = [...sample.branches].sort((x, y) => x.index - y.index).map((b) => b.key);
    const next = neighbour(keys, branchKey, delta);
    if (next) setParam({ branch: next });
  };
  const highlight = () => {
    const selection = window.getSelection();
    const quote = selection?.toString().trim() ?? "";
    const seqOf = (node: Node | null | undefined) => {
      const el = node instanceof Element ? node : node?.parentElement;
      const row = el?.closest<HTMLElement>(".vrow[id^=msg-]");
      return row ? parseMessageHash(`#${row.id}`) : null;
    };
    const ends = quote ? [seqOf(selection?.anchorNode), seqOf(selection?.focusNode)].filter((x): x is number => x !== null) : [];
    const detail: HighlightRequest = {
      sampleId: sample.id,
      branch: branchKey,
      kind,
      agent,
      seqFrom: ends.length ? Math.min(...ends) : (range?.from ?? null),
      seqTo: ends.length ? Math.max(...ends) : (range?.to ?? null),
      quote,
    };
    window.dispatchEvent(new CustomEvent<HighlightRequest>(HIGHLIGHT_EVENT, { detail }));
  };
  useShortcuts(
    {
      "message.next": () => moveMessage(1),
      "message.prev": () => moveMessage(-1),
      "event.next": () => moveEvent(1),
      "event.prev": () => moveEvent(-1),
      "branch.next": () => moveBranch(1),
      "branch.prev": () => moveBranch(-1),
      comment: () => {
        // read-only (a shared page): only a thread that has comments opens
        if (!showComments) return;
        if (span) {
          if (writes || threads.ranges.has(`${span.from}-${span.to}`)) showThread({ type: "range", ...span });
        } else if (highlightSeq !== null && bySeq.has(highlightSeq) && (writes || threads.messages.has(highlightSeq))) {
          openMessageThread(highlightSeq);
        }
      },
      // nobody can highlight on a shared page
      ...(writes ? { highlight } : {}),
    },
    !sheetOpen,
  );
  const openHelp = useShortcutHelp();
  const commentCount = threadCount(threads);
  const rangeComments = span ? (threads.ranges.get(`${span.from}-${span.to}`)?.comments.length ?? 0) : 0;
  const commentPanel = (onClose?: () => void) => (
    <CommentPanel
      id="transcript-comments"
      sampleId={sample.id}
      branchKey={branchKey}
      state={comments}
      threads={threads}
      open={openThread}
      onOpen={setOpenThread}
      focusToken={focusToken}
      messages={bySeq}
      kind={kind}
      loaded={Boolean(loaded)}
      transcriptSize={transcriptSize}
      agent={agent}
      onJump={jumpTo}
      drafts={drafts}
      onDraft={setDraft}
      onClose={onClose}
      readOnly={!writes}
      project={writes ? sample.project : undefined}
    />
  );

  const applied = ownOps.filter((i) => i.outcome === "applied").length;
  const rejected = ownOps.length - applied;

  return (
    <div className="transcript-layout">
      <div className="transcript-main" ref={transcriptRef}>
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
          {views.length || !channels ? null : (
            <div className="segmented" role="radiogroup" aria-label="Message kind">
              {(["channel", "chat"] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? "active" : ""} onClick={() => setParam({ kind: k })}>
                  {k === "channel" ? "Channel posts" : "Model chat"}
                </button>
              ))}
            </div>
          )}
          {kind !== "agent" && audited ? (
            <>
              <label className="check">
                <input type="checkbox" checked={showEvents} onChange={(e) => setParam({ events: e.target.checked ? null : "0" }, { keepHash: true })} />
                Auditor events
              </label>
              <label className="check">
                <input type="checkbox" checked={showReplayed} onChange={(e) => setParam({ replayed: e.target.checked ? "1" : null }, { keepHash: true })} />
                Replayed ops
              </label>
            </>
          ) : null}
          {!wide && showComments ? (
            <button type="button" className="btn btn-small" aria-haspopup="dialog" aria-expanded={sheetOpen} onClick={() => (sheetOpen ? hideSheet() : showSheet())}>
              Comments{commentCount ? ` (${commentCount})` : ""}
            </button>
          ) : null}
          <span className="push" />
          <button type="button" className="link-button muted small hide-sm" onClick={openHelp} title="Keyboard shortcuts">
            <kbd>j</kbd> <kbd>k</kbd> to step · <kbd>?</kbd> all keys
          </button>
        </div>
        {views.length ? <AgentPicker views={views} current={currentView} onPick={pickAgentView} /> : null}
        {branch ? (
          <div className="branch-strip small">
            <BranchStatusBadge status={branch.status} />
            <span className="mono">{branch.key}</span>
            {parent ? (
              <span className="muted">
                forked from{" "}
                <ScopedLink to={branchHref(sample.id, parent)} className="mono">
                  {parent}
                </ScopedLink>{" "}
                at r{branch.fork_revision ?? "?"}
                {branch.fork_reason ? `: ${branch.fork_reason}` : ""}
              </span>
            ) : (
              <span className="muted">root branch</span>
            )}
            {branch.reason ? <span className="muted">· ended: {branch.reason}</span> : null}
            {sharedRange ? (
              <span className="badge range-badge" title="The messages this link was shared for are outlined">
                shared #{sharedRange.from}–#{sharedRange.to}
              </span>
            ) : null}
            {children.map((child) => (
              <span key={child.key} className="nowrap">
                →{" "}
                <ScopedLink to={branchHref(sample.id, child.key)} className="mono">
                  {child.key}
                </ScopedLink>{" "}
                <span className="muted">forked at r{child.fork_revision ?? "?"}</span>
              </span>
            ))}
            <span className="push" />
            {loaded && agent ? (
              <span className="muted">
                {plural(loaded.messages.total, "message")} in <span className="mono">{agent}</span>&apos;s own conversation
              </span>
            ) : loaded && !audited ? (
              <span className="muted">{plural(loaded.messages.total, "message")}</span>
            ) : loaded ? (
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
            {!share && sample.project ? (
              <ShareButton project={sample.project} targetType="branch" targetId={`${sample.id}:${branch.key}`} rangeOf={{ sampleId: sample.id, branch: branch.key }} label="Share branch" />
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
            {span ? (
              <RangeBar
                range={span}
                shown={seqsInRange(
                  messages.items.map((m) => m.seq),
                  span,
                ).length}
                comments={rangeComments}
                link={() => linkTo(span)}
                onComment={showComments && (writes || rangeComments) ? () => showThread({ type: "range", ...span }) : undefined}
                share={
                  writes && sample.project ? (
                    <ShareButton project={sample.project} targetType="range" targetId={`${sample.id}:${branchKey}:${span.from}-${span.to}`} label="Share" className="range-share" />
                  ) : null
                }
                onClear={() => navigate({ search: location.search, hash: "" }, { replace: true })}
              />
            ) : null}
            <VirtualTranscript
              key={viewKey}
              items={items}
              highlightSeq={highlightSeq}
              range={range}
              cursor={cursor}
              scrollKey={scrollKey}
              focusSeq={jumpFocus}
              onFocused={clearJumpFocus}
              permalink={permalink}
              onAnchor={onAnchor}
              seat={seat}
              opContext={opContext}
              noteFor={noteFor}
              actionsFor={actionsFor}
              inShared={sharedRange ? inShared : undefined}
              marksFor={marksFor}
              marginFor={marginFor}
            />
            {writes ? <SelectionHighlighter root={transcriptRef} contentOf={contentOf} onHighlight={highlightSelection} onRequest={highlightRequested} /> : null}
          </>
        ) : !loaded ? (
          <Loading rows={10} />
        ) : (
          <Empty title={agent ? `No conversation of ${agent} on this branch.` : `No ${kind === "chat" ? "chat messages" : "channel posts"} on this branch.`}>
            {kind === "channel" ? (
              <button type="button" className="btn btn-small" onClick={() => setParam({ kind: "chat", agent: null })}>
                Show model chat
              </button>
            ) : kind === "agent" ? (
              <p>Each agent&apos;s own conversation is kept for the adopted branch, from the agent&apos;s last model call.</p>
            ) : (
              <p>The model-visible chat is only kept for the adopted branch.</p>
            )}
          </Empty>
        )}
      </div>
      <SampleInfo sample={sample} seat={seat} legendSource={messages?.items ?? []} wide={wide} onAgent={views.length ? openAgent : undefined}>
        {wide && showComments ? commentPanel() : null}
        {writes ? (
          <HighlightsBlock
            project={sample.project}
            items={highlights.data?.items}
            error={highlights.error}
            branchKey={branchKey}
            kind={kind}
            agent={agent}
            vocabulary={tags.data}
            wide={wide}
            onJump={(h) => void jumpTo(h.seq_from)}
            onEdit={(h) => setDialog({ editing: h })}
            onChanged={highlights.reload}
          />
        ) : null}
      </SampleInfo>
      {dialog && sample.project && writes ? <HighlightDialog project={sample.project} draft={dialog.draft} editing={dialog.editing} onClose={() => setDialog(null)} onSaved={savedHighlight} /> : null}
      {!wide && showComments ? (
        // Kept mounted while closed (hidden by the browser); Escape and a tap on the backdrop close it.
        <dialog
          ref={sheetRef}
          className="comment-sheet"
          aria-labelledby="transcript-comments-title"
          tabIndex={-1}
          onCancel={(e) => {
            e.preventDefault();
            hideSheet();
          }}
          onClose={hideSheet}
          onClick={(e) => {
            if (e.target === e.currentTarget) hideSheet();
          }}
        >
          <div className="comment-sheet-body">{commentPanel(hideSheet)}</div>
        </dialog>
      ) : null}
    </div>
  );
}
