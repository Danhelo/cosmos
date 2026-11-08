import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ScopedLink, useAppHref } from "../../components/ScopedLink";
import { ShareButton } from "../../components/ShareButton";
import { allMessages, api, MESSAGE_PAGE, type BranchEvents, type Highlight, type Intervention, type Message, type MessageKind, type Page, type SampleDetail } from "../../api";
import { BranchStatus, Counts, branchStatusLabel } from "../../components/Badges";
import { AgentDot } from "../../components/AgentDot";
import { CopyButton, copyText } from "../../components/CopyButton";
import { AuditorTurnCard, InterventionCard, QuietTurns, type OpFork, type OpTarget } from "../../components/EventCards";
import { HealthIcon } from "../../components/Health";
import { HighlightDialog, useProjectTags, type HighlightDraft } from "../../components/Highlights";
import { MessageCard } from "../../components/MessageCard";
import { AddTag, TargetTags, useTags } from "../../components/Tags";
import { useShortcutHelp, useShortcuts } from "../../components/Shortcuts";
import { Empty, ErrorBox, Loading } from "../../components/States";
import { Button, COLUMNS_QUERY, FilterChip, Icon, Kbd, Popover, Segmented, Sheet, useMediaQuery, usePhone, useToast, type SegmentedOption } from "../../components/ui";
import { useAsync, useMe, useReader, useShare } from "../../hooks";
import { hasChannelPosts, isAudited, pickView, transcriptViews, type TranscriptView } from "../../lib/adapters";
import { authorMarks, parseAuthor, rosterMarks, type AgentMark } from "../../lib/authors";
import { branchThreads, threadCount, type Thread } from "../../lib/comments";
import { rollbackRevision, targetMessageId } from "../../lib/events";
import { plural } from "../../lib/format";
import { flagInfo, orderFlags } from "../../lib/health";
import { marksBySeq, quoteMarks, selectionDraft, seqLabel, shownInTranscript, type QuoteMark, type SelectionDraft } from "../../lib/highlights";
import { growRange, HIGHLIGHT_EVENT, neighbour, step, type HighlightRequest } from "../../lib/keys";
import { branchHref, rangeHref } from "../../lib/links";
import { byTarget, targetKey } from "../../lib/tags";
import { extendRange, inRange, isSpan, parseRangeHash, rangeHash, rangeLabel, seqsInRange, type MessageRange } from "../../lib/ranges";
import { collapseQuiet, foldScaffolding, interleave, messageForRevision, parseMessageHash, repeatedPrompts, type TranscriptItem } from "../../lib/revisions";
import { defaultBranch } from "../../lib/tree";
import { CommentPanel, MessageCommentButton } from "./CommentPanel";
import { HighlightMargin, HighlightsBlock, MessageHighlightButton, readSelection, SelectionHighlighter, toDialogDraft } from "./Highlights";
import { useRail, type RailTab } from "./rail";
import { DetailsPanel, SideRail, StatusDot, type BranchFacts } from "./SideRail";
import { useStickyTop } from "./stickyTop";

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
  /** The message's tags, under its header. */
  tagsFor?: (message: Message) => ReactNode;
  /** The messages a share link's range outlines. */
  inShared?: (seq: number) => boolean;
  /** The range a shared link shows: outlined, with the selection's band in the gutter. */
  shared?: MessageRange | null;
  /** Highlighted quotes in a message's text, and its margin mark. */
  marksFor?: (message: Message) => QuoteMark[] | undefined;
  marginFor?: (message: Message) => ReactNode;
  /** The author's agent mark (multi-agent samples only). */
  markFor?: (author: string) => AgentMark | null;
  /** Prompts that repeat an earlier one: seq -> the earlier seq. */
  repeats?: Map<number, number>;
}

function VirtualTranscript({ items, highlightSeq, range, cursor, scrollKey, focusSeq, onFocused, permalink, onAnchor, seat, opContext, noteFor, actionsFor, tagsFor, inShared, shared, marksFor, marginFor, markFor, repeats }: ListProps) {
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
      // an event's card, or a message's folded ops (their toggle, so Enter opens them)
      const row = listRef.current?.querySelector<HTMLElement>(`[data-key="${cursor}"]`);
      (row?.querySelector<HTMLElement>(".msg-prov-toggle") ?? row)?.focus({ preventScroll: true });
    }, 120);
    return () => clearTimeout(t);
  }, [cursor, items, virtualizer]);

  // A range is one band from its first to its last message, events between them included; the range a
  // shared link shows has the same band when nothing else is selected.
  const span = isSpan(range) ? range : null;
  const banded = span ?? shared ?? null;
  const band = useMemo(() => {
    if (!banded) return null;
    const inside = (it: TranscriptItem) => it.type === "message" && inRange(banded, it.message.seq);
    const first = items.findIndex(inside);
    if (first < 0) return null;
    let last = first;
    items.forEach((it, i) => {
      if (inside(it)) last = i;
    });
    return { first, last };
  }, [items, banded]);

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
                tags={tagsFor?.(item.message)}
                marks={marksFor?.(item.message)}
                margin={marginFor?.(item.message)}
                mark={markFor?.(item.message.author)}
                provenance={item.provenance}
                seat={seat}
                repeatOf={repeats?.get(item.message.seq)}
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
 * it), a highlight of it and a share link for it (members who may), and a way out. */
function RangeBar({ range, shown, comments, link, onComment, onHighlight, share, onClear }: { range: MessageRange; shown: number; comments: number; link: () => string; onComment?: () => void; onHighlight?: () => void; share?: ReactNode; onClear: () => void }) {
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
        <Button size="sm" icon="comment" onClick={onComment}>
          {comments ? `Comments (${comments})` : "Comment"}
        </Button>
      ) : null}
      {onHighlight ? (
        <Button size="sm" icon="highlighter" className="range-highlight" onClick={onHighlight}>
          Highlight
        </Button>
      ) : null}
      {share}
      <Button size="sm" variant="ghost" onClick={onClear} aria-label="Clear the selection" title="Clear the selection (Esc)">
        Clear
      </Button>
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

type ViewMode = "channel" | "chat" | "agent";

/** The View control: Orbit's channel posts, the model chat, or one agent's own conversation (its agent then
 * picked with the chips under the toolbar). Short labels on phones. */
function ViewPicker({ modes, value, narrow, onChange }: { modes: ViewMode[]; value: ViewMode; narrow: boolean; onChange: (mode: ViewMode) => void }) {
  const LABELS: Record<ViewMode, [string, string, string]> = {
    channel: ["Channel posts", "Channel", "What the agents posted to each other (Orbit's channels)"],
    chat: ["Model chat", "Chat", "The model-visible chat of the adopted branch"],
    agent: ["One agent", "Agent", "One agent's own conversation"],
  };
  const options: SegmentedOption<ViewMode>[] = modes.map((m) => ({ value: m, label: LABELS[m][narrow ? 1 : 0], title: LABELS[m][2] }));
  return (
    <div className="agent-picker view-picker">
      <span className="field-label hide-sm" aria-hidden="true">
        View
      </span>
      <Segmented options={options} value={value} onChange={onChange} label="View" />
    </div>
  );
}

/** Whose conversation the One agent view shows: a chip per agent (its status dot, a star on the answer), or a
 * select above seven agents. */
function AgentChips({ views, current, onPick, markOf }: { views: TranscriptView[]; current: TranscriptView | null; onPick: (view: TranscriptView) => void; markOf: (name: string | null) => AgentMark | null }) {
  const agents = views.filter((v) => v.kind === "agent");
  if (agents.length > MAX_PILLS) {
    return (
      <div className="agent-chips">
        <label className="field">
          <span className="field-label">Agent</span>
          <select value={current?.id ?? agents[0]!.id} onChange={(e) => onPick(agents.find((v) => v.id === e.target.value)!)}>
            {agents.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
                {v.answer ? " ★ answer" : ""}
                {v.status ? ` · ${v.status}` : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
    );
  }
  return (
    <div className="agent-chips" role="group" aria-label="Agent">
      <span className="field-label" aria-hidden="true">
        Agent
      </span>
      {agents.map((v) => (
        <FilterChip key={v.id} active={current?.id === v.id} className="agent-pill" onClick={() => onPick(v)} title={`${v.label}'s own conversation${v.status ? ` (${v.status})` : ""}`}>
          <AgentDot mark={markOf(v.agent)} />
          <span className="mono">{v.label}</span>
          <StatusDot status={v.status} />
          <AnswerMark view={v} />
        </FilterChip>
      ))}
    </div>
  );
}

/** Phones: one line of health over the transcript when the sample is not clean (the outcome strip leaves its
 * health out there); it opens the Details tab at the health. */
function HealthBanner({ sample, onOpen }: { sample: SampleDetail; onOpen: (tab: RailTab, target?: string) => void }) {
  const health = sample.health;
  if (!health || health.level === "clean") return null;
  const flags = orderFlags(health.flags, health.severity);
  // the sample's error callout above already says the one thing this line would
  if (sample.error && flags.length === 1 && flags[0]![0] === "error") return null;
  return (
    <div className="rail-bar rail-banner">
      <button type="button" className={`health-banner health-banner-${health.level}`} aria-haspopup="dialog" onClick={() => onOpen("details", "sample-health")} title="Show the sample's health">
        <HealthIcon level={health.level} size={14} />
        <span className="health-banner-text">
          <strong>{health.level}</strong>
          {flags.length ? (
            <>
              {": "}
              {flags.map(([name, count]) => `${flagInfo(name).label}${count > 1 ? ` ×${count}` : ""}`).join(", ")}
            </>
          ) : null}
        </span>
      </button>
    </div>
  );
}

/** Below 1100px the rail's two tabs open in a sheet: Notes (n) and Details, at the toolbar's end on narrow
 * windows, and on phones in a bar that stays at the bottom of the screen, under the thumb. */
function RailButtons({ notes, onOpen, dock }: { notes: number | null; onOpen: (tab: RailTab, target?: string) => void; dock: boolean }) {
  return (
    <div className={`rail-bar${dock ? " rail-dock" : ""}`} role={dock ? "group" : undefined} aria-label={dock ? "Notes and details" : undefined}>
      {notes !== null ? (
        <Button size="sm" icon="comment" className="rail-open" aria-haspopup="dialog" onClick={() => onOpen("notes")}>
          {notes ? `Notes (${notes})` : "Notes"}
        </Button>
      ) : null}
      <Button size="sm" className="rail-open" aria-haspopup="dialog" onClick={() => onOpen("details")}>
        Details
      </Button>
    </div>
  );
}

/** A judge audit's blind frame (`pages/JudgeAuditItemPage.tsx`): the transcript alone, with `aside` (the
 * question) where the rail would be. No comments, highlights, Details, health, sharing or links by sample id. */
export interface BlindFrame {
  aside: ReactNode;
}

export function TranscriptTab({ sample, blind }: { sample: SampleDetail; blind?: BlindFrame }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  // On a shared page: read through the link, comments read-only (and only when the link includes them).
  const share = useShare();
  const reader = useReader();
  const appHref = useAppHref();
  const writes = !share && !blind;
  const showComments = !blind && (!share || share.info.include_comments);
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
    // the ops and seat turns that wrote a message fold onto it; quiet wakes into one row
    return collapseQuiet(foldScaffolding(interleave(messages.items, showReplayed ? events.interventions : ownOps, events.auditor_turns)));
  }, [messages, events, ownOps, showEvents, showReplayed]);
  const repeats = useMemo(() => repeatedPrompts(messages?.items ?? []), [messages]);
  // Agent hues where several agents talk (roster order); the auditor and the harness have none.
  const markFor = useMemo(() => authorMarks(sample.agents), [sample.agents]);
  const markOf = useMemo(() => rosterMarks(sample.agents), [sample.agents]);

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
  // in a blind frame the page's own link: the sample's would name it
  const linkTo = useCallback(
    (r: MessageRange) => (blind ? `${window.location.href.split("#")[0]}${rangeHash(r)}` : `${window.location.origin}${appHref(rangeHref(sample.id, branchKey, kind, r, agent))}`),
    [branchKey, kind, agent, sample.id, appHref, blind],
  );
  const branchTo = useCallback((key: string) => (blind ? `?${new URLSearchParams({ branch: key }).toString()}` : branchHref(sample.id, key)), [blind, sample.id]);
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
          .map((b) => ({ key: b.key, href: branchTo(b.key), forkRevision: b.fork_revision }));
      }
      return { target, forks };
    },
    [bySource, children, onAnchor, branchTo],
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
          <ScopedLink to={branchTo(parent)} className="mono">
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
    [parent, forkRevision, replayedOps, branchTo, setParam, showReplayed],
  );

  // Comments: the sample's own, its branches' and their messages' in one request. Wide screens show the
  // side rail (Notes | Details) beside the transcript; narrower ones open the same rail as a sheet.
  const wide = useMediaQuery(COLUMNS_QUERY);
  const narrow = usePhone();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [railTab, setRailTab] = useState<RailTab>("notes");
  // the sheet's comment panel mounts on opening: it focuses the thread a card asked for then
  const [sheetFocus, setSheetFocus] = useState(false);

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
  const showSheet = useCallback((tab: RailTab, focusThread = false) => {
    setRailTab(tab);
    setSheetFocus(focusThread);
    setSheetOpen(true);
  }, []);
  const hideSheet = useCallback(() => setSheetOpen(false), []);
  useEffect(() => {
    if (wide) setSheetOpen(false);
  }, [wide]);
  // A link in the sheet that goes somewhere in the sample (an op's moment, another branch) changes the URL:
  // the sheet closes, so the moment is not left behind it.
  const where = `${location.search}${location.hash}`;
  const lastWhere = useRef(where);
  useEffect(() => {
    if (lastWhere.current === where) return;
    lastWhere.current = where;
    setSheetOpen(false);
  }, [where]);
  const showThread = useCallback(
    (thread: Thread) => {
      setOpened({ branch: branchKey, thread });
      setFocusToken((t) => t + 1);
      setRailTab("notes");
      if (!wide) showSheet("notes", true);
    },
    [branchKey, wide, showSheet],
  );
  // The outcome strip asks for a rail tab (and an element in it): show it, in the sheet on narrow screens.
  const railAsk = useRail();
  const railTarget = useRef<string | null>(null);
  const showRail = useCallback(
    (tab: RailTab, target?: string) => {
      railTarget.current = target ?? null;
      if (wide) setRailTab(tab);
      else showSheet(tab);
    },
    [wide, showSheet],
  );
  useEffect(() => {
    const request = railAsk.request;
    if (!request) return;
    railAsk.done(request.seq);
    showRail(request.tab, request.target);
  }, [railAsk, showRail]);
  useEffect(() => {
    const target = railTarget.current;
    if (!target) return;
    railTarget.current = null;
    // after the tab (or the sheet) has drawn it
    const t = setTimeout(() => document.getElementById(target)?.scrollIntoView({ block: "nearest" }), 60);
    return () => clearTimeout(t);
  });
  const openMessageThread = useCallback((seq: number) => showThread({ type: "message", seq }), [showThread]);
  const bySeq = useMemo(() => new Map((messages?.items ?? []).map((m) => [m.seq, m])), [messages]);

  // Highlights: every one of the sample (proposals too), marked on the messages of this view. A shared
  // page has none: share links never carry highlights, and nobody there can make one.
  // A proposal marked not right shows only to whoever can edit it (its author, its agent's owner, an admin).
  const me = useMe();
  const highlights = useAsync(
    async () => {
      if (!writes) return { items: [] as Highlight[], total: 0 };
      const page = await api.highlights({ sample: sample.id, confirmed: "any", limit: 500 });
      return { ...page, items: shownInTranscript(page.items, me) };
    },
    [sample.id, writes, me],
  );
  const tags = useProjectTags(writes ? sample.project : undefined, highlights.data?.total);
  // the tags on this sample's messages (and its branches), in one request; beside each message's comment marker
  const messageTags = useTags(writes && sample.project ? { sample: sample.id } : null);
  const tagsOn = useMemo(() => byTarget(messageTags.data ?? []), [messageTags.data]);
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
  // where a highlight or a share link is, in words: release_team / l1 / epoch 1 · branch-1
  const samplePlace = `${sample.scenario} / ${sample.condition} / epoch ${sample.epoch}`;
  const place = useCallback(
    (d: Pick<SelectionDraft, "seqFrom" | "seqTo">) => `${samplePlace} · ${branchKey} ${seqLabel({ seq_from: d.seqFrom, seq_to: d.seqTo })}`,
    [samplePlace, branchKey],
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
      const target = `${sample.id}:${branchKey}:${message.seq}`;
      return (
        <>
          <MessageHighlightButton seq={message.seq} count={marks.get(message.seq)?.length ?? 0} onHighlight={highlightMessage} />
          {comment}
          {sample.project ? <AddTag project={sample.project} targetType="message" targetId={target} label={`message #${message.seq}`} /> : null}
        </>
      );
    },
    [threads, openMessageThread, showComments, writes, marks, highlightMessage, sample.id, sample.project, branchKey],
  );
  const tagsFor = useCallback(
    (message: Message) => {
      const target = `${sample.id}:${branchKey}:${message.seq}`;
      const on = tagsOn.get(targetKey("message", target));
      if (!writes || !sample.project || !on?.length) return null;
      return <TargetTags project={sample.project} targetType="message" targetId={target} tags={on} vocabulary={tags.data} label={`message #${message.seq}`} add={false} className="msg-tags" />;
    },
    [writes, sample.id, sample.project, branchKey, tagsOn, tags.data],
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
  const toast = useToast();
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
  // the auditor's events: their cards and quiet rows, and the messages its ops are folded onto
  const moveEvent = (delta: 1 | -1) => {
    const i = step(
      items.map((it) => it.type !== "message" || Boolean(it.provenance)),
      position(),
      delta,
    );
    if (i !== null) setCursor(items[i]!.key);
  };
  // Shift+J / Shift+K: the range grows (or shrinks) a message at its far end, the anchor staying put
  const growTo = (delta: 1 | -1) => {
    const seqs = items.flatMap((it) => (it.type === "message" ? [it.message.seq] : []));
    const next = growRange(seqs, range, anchorSeq.current, delta);
    if (!next || !range) return;
    if (anchorSeq.current === null || !inRange(range, anchorSeq.current)) anchorSeq.current = delta > 0 ? range.from : range.to;
    navigate({ search: location.search, hash: rangeHash(next) }, { replace: true });
    // the end that moved stays on screen
    const end = next.from === anchorSeq.current ? next.to : next.from;
    window.setTimeout(() => document.getElementById(`msg-${end}`)?.scrollIntoView({ block: "nearest" }), 60);
  };
  // y: the focused message's link, the selected range's, else the page's
  const copyLink = () => {
    const text = span ? linkTo(span) : highlightSeq !== null ? permalink(highlightSeq) : window.location.href.split("#")[0]!;
    void copyText(text).then((ok) => toast(ok ? (span ? `Link to ${rangeLabel(span)} copied` : highlightSeq !== null ? `Link to #${highlightSeq} copied` : "Link copied") : "Couldn't copy the link"));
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
      "range.next": () => growTo(1),
      "range.prev": () => growTo(-1),
      ...(range ? { "range.clear": () => navigate({ search: location.search, hash: "" }, { replace: true }) } : {}),
      "copy.link": copyLink,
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
  const commentPanel = (inSheet: boolean) => (
    <CommentPanel
      id="transcript-comments"
      sampleId={sample.id}
      branchKey={branchKey}
      state={comments}
      threads={threads}
      open={openThread}
      onOpen={setOpenThread}
      focusToken={focusToken}
      focusOnMount={inSheet && sheetFocus}
      messages={bySeq}
      kind={kind}
      loaded={Boolean(loaded)}
      transcriptSize={transcriptSize}
      agent={agent}
      onJump={jumpTo}
      drafts={drafts}
      onDraft={setDraft}
      inSheet={inSheet}
      readOnly={!writes}
      project={writes ? sample.project : undefined}
    />
  );
  const highlightsCount = writes ? (highlights.data?.items ?? []).filter((h) => h.branch_key === branchKey).length : 0;
  // Notes: the comments (when the page shows them) and the highlights (members only); none on a shared page
  // whose link leaves comments out.
  const notes = (inSheet: boolean) =>
    showComments || writes ? (
      <div className="rail-notes">
        {showComments ? commentPanel(inSheet) : null}
        {writes ? (
          <HighlightsBlock
            project={sample.project}
            items={highlights.data?.items}
            error={highlights.error}
            branchKey={branchKey}
            kind={kind}
            agent={agent}
            vocabulary={tags.data}
            onJump={(h) => void jumpTo(h.seq_from, h.seq_to)}
            onEdit={(h) => setDialog({ editing: h })}
            onChanged={highlights.reload}
            quoteBy={(h) => {
              // the loaded message, else the label the highlight keeps (its message is on another page)
              const author = bySeq.get(h.seq_from)?.author || h.message_author;
              return author ? { author, mark: markFor(author) } : undefined;
            }}
          />
        ) : null}
      </div>
    ) : null;
  const notesCount = showComments || writes ? commentCount + highlightsCount : null;
  const applied = ownOps.filter((i) => i.outcome === "applied").length;
  const rejected = ownOps.length - applied;
  // the branch being read, in Details: phones leave the branch strip's counts out
  const branchFacts: BranchFacts | null = branch
    ? {
        key: branch.key,
        status: sample.branches.length > 1 ? branch.status : null,
        messages: loaded ? loaded.messages.total : null,
        agent,
        ops: loaded && audited && !agent ? { applied, rejected } : null,
        auditorTurns: loaded && audited && !agent ? events.auditor_turns.length : null,
        ended: branch.reason ?? null,
      }
    : null;
  const rail = (inSheet: boolean) => (
    <SideRail
      id={inSheet ? "sample-sheet" : "sample-rail"}
      tab={railTab}
      onTab={setRailTab}
      notes={notes(inSheet)}
      notesCount={notesCount ?? undefined}
      details={
        <DetailsPanel
          sample={sample}
          seat={seat}
          legendSource={messages?.items ?? []}
          wide={!inSheet}
          branchFacts={branchFacts}
          onAgent={views.length ? (name) => (hideSheet(), openAgent(name)) : undefined}
          onLeave={inSheet ? hideSheet : undefined}
        />
      }
    />
  );

  // The sticky toolbar's height, for what sits under it (the range bar, a message scrolled to): it wraps on
  // narrower windows, and a toolbar with no controls stays in place on phones (nothing under it then).
  const layoutRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  // the modes of the View control: Orbit's channel posts, the model chat, one agent's own conversation
  const modes: ViewMode[] = views.length ? [...(channels ? (["channel"] as const) : []), "chat", "agent"] : channels ? ["channel", "chat"] : [];
  // A plain transcript (one branch, one view, no auditor): no controls, so the toolbar carries its count.
  const plain = sample.branches.length < 2 && !modes.length && !(kind !== "agent" && audited);
  // What sticks under the page's top: the top bar where it stays on screen (--reading-top: its height, or 0
  // where it scrolls away), then the toolbar (--toolbar-h: 0 where it scrolls away).
  useStickyTop(layoutRef, toolbarRef, [plain, narrow]);

  const pickMode = (mode: ViewMode) => {
    // the view showing already: nothing to do (One agent keeps its agent)
    if (mode === kind) return;
    if (mode !== "agent") return setParam({ kind: mode, agent: null });
    const agents = views.filter((v) => v.kind === "agent");
    const first = agents.find((v) => v.answer) ?? agents[0];
    if (first) pickAgentView(first);
  };
  const toggles =
    kind !== "agent" && audited ? (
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
    ) : null;

  // the branch's size, and on an audited branch its own ops and the auditor's turns
  const counts = !loaded ? null : agent ? (
    <>
      {plural(loaded.messages.total, "message")} in <span className="mono">{agent}</span>&apos;s own conversation
    </>
  ) : !audited ? (
    plural(loaded.messages.total, "message")
  ) : (
    <>
      {plural(loaded.messages.total, "message")} · ops <Counts applied={applied} rejected={rejected} /> · {plural(events.auditor_turns.length, "auditor turn")}
      {replayedOps ? (
        <>
          {" · "}
          <button type="button" className="link-button" aria-pressed={showReplayed} onClick={() => setParam({ replayed: showReplayed ? null : "1" }, { keepHash: true })}>
            {showReplayed ? `hide ${plural(replayedOps, "replayed op")}` : `+${plural(replayedOps, "replayed op")} hidden (show)`}
          </button>
        </>
      ) : null}
    </>
  );
  const shareBranch = !share && sample.project && sample.branches.length > 1;
  // The strip under the toolbar: where the branch forked, why it ended, a shared range, its child branches, its
  // counts (in the toolbar when that has nothing else; left out on phones, where Details has them) and Share
  // branch. With one branch and nothing of that to say, there is no strip.
  const strip = Boolean(branch) && (sample.branches.length > 1 || Boolean(branch?.reason) || Boolean(sharedRange) || (!narrow && !plain));

  return (
    <div className="transcript-layout" ref={layoutRef}>
      <div className="transcript-main" ref={transcriptRef}>
        <div className={`transcript-toolbar${plain ? " transcript-toolbar-plain" : ""}`} role="group" aria-label="Transcript options" ref={toolbarRef}>
          {sample.branches.length > 1 ? (
            <label className="toolbar-branch">
              <select value={branchKey} onChange={(e) => setParam({ branch: e.target.value })} aria-label="Branch">
                {sample.branches.map((b) => (
                  <option key={b.key} value={b.key}>
                    {narrow ? b.key : `${b.key} · ${branchStatusLabel(b.status)}`}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {modes.length ? <ViewPicker modes={modes} value={kind} narrow={narrow} onChange={pickMode} /> : null}
          {toggles ? (
            narrow ? (
              <Popover label={<Icon name="filter" size={14} />} ariaLabel="Transcript options" title="Auditor events and replayed ops" className="toolbar-options" panelClassName="toolbar-options-panel">
                {() => <div className="toolbar-options-body">{toggles}</div>}
              </Popover>
            ) : (
              <span className="toolbar-toggles">{toggles}</span>
            )
          ) : null}
          {plain && counts ? <span className="toolbar-count">{counts}</span> : null}
          {!narrow ? (
            <button type="button" className="keys-hint" onClick={openHelp} title="Keyboard shortcuts: j / k messages, Shift+J / K a range, 1–5 the tabs">
              <Kbd>?</Kbd> Keys
            </button>
          ) : null}
          {/* narrow windows: the rail's sheet at the toolbar's end (phones: the bar at the bottom) */}
          {!wide && !narrow && !blind ? <RailButtons notes={notesCount} onOpen={showRail} dock={false} /> : null}
        </div>
        {narrow && !blind ? <HealthBanner sample={sample} onOpen={showRail} /> : null}
        {kind === "agent" && views.length ? <AgentChips views={views} current={currentView} onPick={pickAgentView} markOf={markOf} /> : null}
        {branch && strip ? (
          <div className="branch-strip">
            {narrow && sample.branches.length > 1 ? <BranchStatus status={branch.status} /> : null}
            {parent ? (
              <span className="branch-fork" title={branch.fork_reason || undefined}>
                forked from{" "}
                <ScopedLink to={branchTo(parent)} className="mono">
                  {parent}
                </ScopedLink>{" "}
                at r{branch.fork_revision ?? "?"}
                {branch.fork_reason ? <span className="muted">: {branch.fork_reason}</span> : null}
              </span>
            ) : sample.branches.length > 1 ? (
              <span className="branch-fork muted">root branch</span>
            ) : null}
            {branch.reason ? <span className="muted branch-ended">ended: {branch.reason}</span> : null}
            {sharedRange ? (
              <span className="badge range-badge" title="The messages this link was shared for are outlined">
                shared #{sharedRange.from}–#{sharedRange.to}
              </span>
            ) : null}
            {children.map((child) => (
              <span key={child.key} className="nowrap branch-child">
                <Icon name="git-branch" size={14} />{" "}
                <ScopedLink to={branchTo(child.key)} className="mono">
                  {child.key}
                </ScopedLink>{" "}
                <span className="muted">forked at r{child.fork_revision ?? "?"}</span>
              </span>
            ))}
            <span className="push" />
            {counts && !plain ? <span className="muted branch-counts">{counts}</span> : null}
            {shareBranch ? <ShareButton project={sample.project!} targetType="branch" targetId={`${sample.id}:${branch.key}`} rangeOf={{ sampleId: sample.id, branch: branch.key }} place={`${samplePlace} · ${branch.key}`} label="Share branch" /> : null}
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
                onHighlight={writes ? () => highlightMessage(span.from, span.to) : undefined}
                share={
                  writes && sample.project ? (
                    <ShareButton
                      project={sample.project}
                      targetType="range"
                      targetId={`${sample.id}:${branchKey}:${span.from}-${span.to}`}
                      range={{ ...span, branch: branchKey }}
                      place={`${samplePlace} · ${branchKey}`}
                      label="Share…"
                      className="range-share"
                    />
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
              tagsFor={tagsFor}
              inShared={sharedRange ? inShared : undefined}
              shared={sharedRange}
              marksFor={marksFor}
              marginFor={marginFor}
              markFor={markFor}
              repeats={repeats}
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
        {narrow && !blind ? <RailButtons notes={notesCount} onOpen={showRail} dock /> : null}
      </div>
      {wide ? (
        <aside className={blind ? "transcript-side blind-side" : "transcript-side sample-rail"} aria-label={blind ? "The question" : "Notes and details"}>
          {blind ? blind.aside : rail(false)}
        </aside>
      ) : null}
      {dialog && sample.project && writes ? <HighlightDialog project={sample.project} draft={dialog.draft} editing={dialog.editing} onClose={() => setDialog(null)} onSaved={savedHighlight} /> : null}
      {!wide && !blind ? (
        <Sheet open={sheetOpen} onClose={hideSheet} title="Notes and details" className="comment-sheet sample-sheet">
          {rail(true)}
        </Sheet>
      ) : null}
    </div>
  );
}
