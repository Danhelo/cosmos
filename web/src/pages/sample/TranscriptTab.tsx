import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ScopedLink, useAppHref } from "../../components/ScopedLink";
import { ShareButton } from "../../components/ShareButton";
import { allMessages, api, MESSAGE_PAGE, type BranchEvents, type Comment, type CommentAuthor, type Highlight, type Intervention, type Message, type MessageKind, type Page, type SampleDetail, type SharedComments, type ThreadSummary } from "../../api";
import { Counts, StatusDot } from "../../components/Badges";
import { AgentDot } from "../../components/AgentDot";
import { CopyButton, copyText } from "../../components/CopyButton";
import { AuditorTurnCard, InterventionCard, QuietTurns, type OpFork, type OpTarget } from "../../components/EventCards";
import { HighlightDialog, useProjectTags, type HighlightDraft } from "../../components/Highlights";
import { MessageCard } from "../../components/MessageCard";
import { AddTag, TargetTags, useTags } from "../../components/Tags";
import { useShortcuts } from "../../components/Shortcuts";
import { ErrorBox } from "../../components/States";
import { sharedComments } from "../../components/threads/store";
import { Button, ColumnHandle, COLUMNS_QUERY, cx, EmptyState, FilterChip, Icon, Popover, Segmented, Sheet, Skeleton, useMediaQuery, usePhone, useToast, type SegmentedOption } from "../../components/ui";
import { useAsync, useMe, useReader, useShare } from "../../hooks";
import { hasChannelPosts, isAudited, pickView, transcriptViews, type TranscriptView } from "../../lib/adapters";
import { authorMarks, parseAuthor, rosterMarks, type AgentMark } from "../../lib/authors";
import { branchTarget, branchThreads, messageTarget, rangeTarget, sampleTarget, threadCount, threadTarget, type Thread } from "../../lib/comments";
import { sampleTitle } from "../../lib/compare";
import { rollbackRevision, targetMessageId } from "../../lib/events";
import { plural } from "../../lib/format";
import { marksBySeq, quoteMarks, selectionDraft, seqLabel, shownInTranscript, type QuoteMark, type SelectionDraft } from "../../lib/highlights";
import { growRange, HIGHLIGHT_EVENT, neighbour, step, type HighlightRequest } from "../../lib/keys";
import { chord } from "../../lib/palette";
import { branchHref, messageHref, rangeHref } from "../../lib/links";
import { useStream } from "../../lib/liveStream";
import { byTarget, targetKey } from "../../lib/tags";
import { callAnchor, callSeq, extendRange, inRange, isSpan, parseCallHash, parseRangeHash, rangeHash, rangeLabel, seqsInRange, type MessageRange } from "../../lib/ranges";
import { collapseQuiet, foldScaffolding, interleave, messageForRevision, parseMessageHash, repeatedPrompts, type TranscriptItem } from "../../lib/revisions";
import { registerReveal, scrollRestoring } from "../../lib/scrollMemory";
import { closePanel, panelView, subscribePanel, usePanel, type AskContext, type PanelRegistration, type ThreadTarget } from "../../lib/sidePanel";
import { authorName, threadKey } from "../../lib/threads";
import { defaultBranch } from "../../lib/tree";
import { BranchPath } from "./BranchPath";
import { HighlightMargin, MessageHighlightButton, readSelection, SelectionHighlighter, toDialogDraft } from "./Highlights";
import { useRail, type RailTab } from "./rail";
import { HighlightsHere, sampleDetails, seatOf, type BranchFacts } from "./SampleDetails";
import { useOpenSide, useSampleBarSlot } from "./side";
import { DetailsPanel, SharedNotes, SideRail } from "./SideRail";
import { useStickyTop } from "./stickyTop";
import { FindBar, useFindHighlights, useTranscriptFind } from "./TranscriptFind";
import { ThreadMarker } from "./ThreadMarker";

/** Above this many entries the Agent picker is a select instead of a row of pills. */
const MAX_PILLS = 7;

const NO_EVENTS: BranchEvents = { interventions: [], auditor_turns: [] };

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
  /** The controls before a message's Copy link (Highlight). */
  leadFor?: (message: Message) => ReactNode;
  /** The message's thread marker, under its text. */
  threadFor?: (message: Message) => ReactNode;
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
  /** The find box's current match: scrolled to (again on every step, `tick`) and its row outlined. */
  found?: { index: number; tick: number; key: string | null } | null;
}

function VirtualTranscript({ items, highlightSeq, range, cursor, scrollKey, focusSeq, onFocused, permalink, onAnchor, seat, opContext, noteFor, actionsFor, leadFor, threadFor, tagsFor, inShared, shared, marksFor, marginFor, markFor, repeats, found }: ListProps) {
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
    estimateSize: (i) => (items[i]?.type === "message" ? 112 : items[i]?.type === "quiet" ? 30 : 84),
    overscan: 10,
    scrollMargin: margin,
    getItemKey: (i) => items[i]?.key ?? i,
  });

  // Back to this transcript (components/ScrollMemory.tsx): a message far down is drawn so the window can return to it
  useEffect(
    () =>
      registerReveal("msg-", (id) => {
        const index = items.findIndex((it) => it.type === "message" && `msg-${it.message.seq}` === id);
        if (index >= 0) virtualizer.scrollToIndex(index, { align: "start" });
        return index >= 0;
      }),
    [items, virtualizer],
  );

  const lastScrolled = useRef<string | null>(null);
  useEffect(() => {
    const wanted = `${highlightSeq}|${scrollKey}`;
    if (highlightSeq === null || lastScrolled.current === wanted) return;
    const index = items.findIndex((it) => it.type === "message" && it.message.seq === highlightSeq);
    if (index < 0) return;
    lastScrolled.current = wanted;
    if (scrollRestoring()) return;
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

  // the find box's step: the match in the middle of the window (sizes settle after measuring; nudge once more)
  const foundIndex = found?.index ?? null;
  const foundTick = found?.tick ?? null;
  useEffect(() => {
    if (foundIndex === null || foundIndex >= items.length) return;
    virtualizer.scrollToIndex(foundIndex, { align: "center" });
    const t = setTimeout(() => virtualizer.scrollToIndex(foundIndex, { align: "center" }), 120);
    return () => clearTimeout(t);
    // a step to the same match again (one match, Enter) scrolls back to it: the tick is the request
    // eslint-disable-next-line react-hooks/exhaustive-deps -- items and the virtualizer are read when asked
  }, [foundIndex, foundTick]);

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
          inBand && !span ? "vrow-range-shared" : "",
          inBand && row.index === band.first ? "vrow-range-first" : "",
          inBand && row.index === band.last ? "vrow-range-last" : "",
          item.key === cursor ? "vrow-cursor" : "",
          found && item.key === found.key ? "vrow-find" : "",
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
                leadActions={leadFor?.(item.message)}
                thread={threadFor?.(item.message)}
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

/** What to read: Orbit's channel posts, the model chat, or one agent's own conversation (its agent then picked
 * with the chips under the bar). Short labels below 1100px. */
function ViewPicker({ modes, value, short, onChange }: { modes: ViewMode[]; value: ViewMode; short: boolean; onChange: (mode: ViewMode) => void }) {
  const LABELS: Record<ViewMode, [string, string, string]> = {
    channel: ["Channel", "Channel", "What the agents posted to each other (Orbit's channels)"],
    chat: ["Model chat", "Chat", "The model-visible chat of the adopted branch"],
    agent: ["One agent", "Agent", "One agent's own conversation"],
  };
  const options: SegmentedOption<ViewMode>[] = modes.map((m) => ({ value: m, label: LABELS[m][short ? 1 : 0], title: LABELS[m][2] }));
  return (
    <div className="agent-picker view-picker">
      <Segmented options={options} value={value} onChange={onChange} label="What to read" />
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

/** On a share link (where the rail is kept), below 1100px its two tabs open in
 * a sheet: Notes (n) and Details, at the bar's end on narrow windows, and on phones in a bar that stays at the
 * bottom of the screen, under the thumb. */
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

/** A blind frame (a judge audit's item, spec 17's run frame): the transcript alone, with `aside` (what the page
 * asks) beside it at 1100px and over, named by `label` ("The question" when the page gives none). No threads,
 * highlights, tags, Details, health, sharing or links by sample id. */
export interface BlindFrame {
  aside: ReactNode;
  label?: string;
}

/** The side panel's registration on the Transcript tab (spec 14's `usePanel`): the sample page's, and a study's
 * Transcript tab's while it is shown (the study's own comes back when it unmounts). */
function TranscriptPanel(props: PanelRegistration) {
  usePanel(props);
  return null;
}

/** Calls `onSignal` when one thread's stream moves (a reply, a resolve, an agent at work). */
function ThreadStream({ name, onSignal }: { name: string; onSignal: () => void }) {
  useStream(name, onSignal, 500);
  return null;
}

/**
 * The sample's threads for the message markers (`GET /api/threads?sample=<id>&status=all`), by thread key: read
 * once per sample and again when the sample's stream, a marked thread's stream or the Threads tab's count moves
 * (the viewer posted, resolved or reopened). Nothing while `enabled` is false.
 */
function useSampleThreads(sampleId: number, enabled: boolean): { byKey: Map<string, ThreadSummary>; streams: ReactNode } {
  const state = useAsync(() => (enabled ? api.threads({ sample: sampleId, status: "all" }) : Promise.resolve(null)), [sampleId, enabled]);
  const reload = state.reload;
  useStream(enabled ? `sample:${sampleId}` : null, reload, 500);
  const count = useSyncExternalStore(subscribePanel, () => panelView().count);
  const lastCount = useRef(count);
  useEffect(() => {
    if (lastCount.current === count) return;
    lastCount.current = count;
    if (enabled) reload();
  }, [count, enabled, reload]);
  const items = state.data?.items;
  const byKey = useMemo(() => new Map((items ?? []).map((t) => [threadKey(t), t])), [items]);
  const streams = enabled ? [...byKey.keys()].map((key) => <ThreadStream key={key} name={`thread:${key}`} onSignal={reload} />) : null;
  return { byKey, streams };
}

/** A share link's message thread as its marker reads it: its comments' authors (newest first, at most five, as
 * spec 15's summaries give them) and the thread's state the link sends. */
function sharedMarker(comments: Comment[] | undefined, states: SharedComments["threads"] | undefined, key: string): Pick<ThreadSummary, "status" | "comments" | "participants" | "live"> | undefined {
  if (!comments?.length) return undefined;
  const participants: CommentAuthor[] = [];
  for (const c of [...comments].reverse()) if (!participants.some((p) => authorName(p) === authorName(c.author))) participants.push(c.author);
  return { status: states?.find((t) => threadKey(t) === key)?.status ?? "open", comments: comments.length, participants: participants.slice(0, 5), live: [] };
}

/** The share link's thread Notes was last asked to show: a later ask drops an earlier one still waiting. */
let sharedFocus = 0;

/** A share link's thread in Notes: scrolled to, with focus on its heading, once spec 15's list has drawn it (it
 * loads the link's comments itself, so this waits for it, up to about five seconds). */
function focusSharedThread(key: string, ask = ++sharedFocus, tries = 80): void {
  window.setTimeout(() => {
    if (ask !== sharedFocus) return;
    const view = document.querySelector<HTMLElement>(`#transcript-comments [data-target="${CSS.escape(key)}"]`);
    if (!view) return void (tries > 1 && focusSharedThread(key, ask, tries - 1));
    view.scrollIntoView({ block: "nearest" });
    view.querySelector<HTMLElement>(".thread-view-title")?.focus({ preventScroll: true });
  }, 60);
}

/**
 * `revision`: asked for again when it changes (a live sample's "Show them", or its final transcript replacing the
 * provisional one), keeping what is drawn, and so the reader's place, until the new messages are in. `anchors`
 * false: a provisional sample (spec 21 §5.4), whose messages take no thread, tag or highlight until its run's files
 * are uploaded, so none is offered.
 */
export function TranscriptTab({ sample, blind, revision = 0, anchors = true }: { sample: SampleDetail; blind?: BlindFrame; revision?: number; anchors?: boolean }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  // On a shared page: read through the link, comments read-only (and only when the link includes them).
  const share = useShare();
  const reader = useReader();
  const appHref = useAppHref();
  // Where the threads and Details go: spec 14's side panel for members (the sample page, a study's Transcript
  // tab); the rail on a share link, where there is no panel; nothing in a blind frame.
  const mode: "blind" | "share" | "panel" = blind ? "blind" : share ? "share" : "panel";
  const panel = mode === "panel";
  // highlights, message tags and message or range threads anchor on messages: a provisional sample takes none
  const writes = panel;
  const anchorWrites = writes && anchors;
  // a share link's threads (read only), in the rail
  const showComments = mode === "share" && Boolean(share?.info.include_comments);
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
  // a view left (another branch, kind or agent, another page) stops its downloads, and shows none of its data; a
  // new `revision` of the same view keeps what is drawn until the new messages are in
  const state = useAsync(
    async (signal) => {
      const [messages, events] = await Promise.all([
        allMessages(sample.id, branchKey, kind, (page) => setFirstPage({ key: viewKey, page }), agent, reader, signal),
        reader.events(sample.id, branchKey, true, signal),
      ]);
      return { messages, events, key: viewKey };
    },
    [viewKey, reader, revision],
    { keepPrevious: true },
  );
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

  // A share link's comments: the sample's own, its branches' and their messages' in one request, for the markers
  // and the Notes count (spec 15's read-only list in Notes reads them itself). Wide screens show the rail (Notes |
  // Details) beside the transcript; narrower ones open the same rail as a sheet. For members the threads are the
  // side panel's, and the markers read the sample's threads.
  const wide = useMediaQuery(COLUMNS_QUERY);
  const narrow = usePhone();
  const openSide = useOpenSide();
  const sampleThreads = useSampleThreads(sample.id, panel);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [railTab, setRailTab] = useState<RailTab>("notes");

  const token = share?.token;
  const comments = useAsync(
    (): Promise<SharedComments> => (showComments && token ? sharedComments(token, { sample: sample.id }) : Promise.resolve({ items: [], threads: [] })),
    [sample.id, showComments, token],
  );
  const threads = useMemo(() => branchThreads(comments.data?.items ?? [], sample.id, branchKey), [comments.data, sample.id, branchKey]);
  const [scrollKey, setScrollKey] = useState(0);
  const [jumpFocus, setJumpFocus] = useState<number | null>(null);
  const clearJumpFocus = useCallback(() => setJumpFocus(null), []);
  const showSheet = useCallback((tab: RailTab) => {
    setRailTab(tab);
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
      const key = threadKey(threadTarget(thread, sample.id, branchKey));
      if (panel) return openSide("threads", key);
      // a share link: the thread in the rail's Notes (in the sheet on narrow screens), once its list has drawn it
      setRailTab("notes");
      if (!wide) showSheet("notes");
      focusSharedThread(key);
    },
    [panel, openSide, sample.id, branchKey, wide, showSheet],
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
  /** A message's thread key (the panel's `thread`, spec 15's `data-target`). */
  const messageKey = useCallback((seq: number) => threadKey({ target_type: "message", target_id: messageTarget(sample.id, branchKey, seq) }), [sample.id, branchKey]);
  // Highlight first, before Copy link; then Comment (no thread yet on the sample page: the marker is the comment
  // control once there is one) and Tag
  const leadFor = useCallback(
    (message: Message) => (anchorWrites ? <MessageHighlightButton seq={message.seq} count={marks.get(message.seq)?.length ?? 0} onHighlight={highlightMessage} /> : null),
    [anchorWrites, marks, highlightMessage],
  );
  const actionsFor = useCallback(
    (message: Message) => {
      const target = messageTarget(sample.id, branchKey, message.seq);
      const tag = anchorWrites && sample.project ? <AddTag project={sample.project} targetType="message" targetId={target} label={`message #${message.seq}`} /> : null;
      if (panel) {
        const comment = !anchors || sampleThreads.byKey.has(messageKey(message.seq)) ? null : (
          <button type="button" className="btn btn-ghost btn-small msg-comment" onClick={() => openMessageThread(message.seq)} aria-label={`Comment on message #${message.seq}`} title="Comment">
            <Icon name="comment" size={14} />
          </button>
        );
        return (
          <>
            {comment}
            {tag}
          </>
        );
      }
      return tag;
    },
    [panel, anchors, sampleThreads.byKey, messageKey, openMessageThread, anchorWrites, sample.id, sample.project, branchKey],
  );
  const threadFor = useCallback(
    (message: Message) => {
      const summary = panel ? sampleThreads.byKey.get(messageKey(message.seq)) : sharedMarker(threads.messages.get(message.seq), comments.data?.threads, messageKey(message.seq));
      return summary ? <ThreadMarker summary={summary} onOpen={() => openMessageThread(message.seq)} /> : null;
    },
    [panel, sampleThreads.byKey, messageKey, openMessageThread, threads, comments.data],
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
  // `#call-<id>` (a tool call's Copy link): go to the message that makes the call, then bring the call itself
  // into view. jumpTo turns the hash into `#msg-<seq>`, so the scroll is not cancelled when the hash changes.
  const callId = useMemo(() => parseCallHash(location.hash), [location.hash]);
  useEffect(() => {
    if (callId === null || !loaded) return;
    const seq = callSeq(loaded.messages.items, callId);
    if (seq === null) return;
    void jumpTo(seq);
    window.setTimeout(() => document.getElementById(callAnchor(callId))?.scrollIntoView({ block: "center" }), 120);
  }, [callId, loaded, jumpTo]);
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
        // read-only (a shared page): only a thread that has comments opens; a provisional sample takes none
        if ((!showComments && !panel) || !anchors) return;
        if (span) {
          if (panel || threads.ranges.has(`${span.from}-${span.to}`)) showThread({ type: "range", ...span });
        } else if (highlightSeq !== null && bySeq.has(highlightSeq) && (panel || threads.messages.has(highlightSeq))) {
          openMessageThread(highlightSeq);
        }
      },
      // nobody can highlight on a shared page
      ...(anchorWrites ? { highlight } : {}),
    },
    !sheetOpen,
  );
  const commentCount = threadCount(threads);
  const rangeKey = span ? threadKey({ target_type: "range", target_id: rangeTarget(sample.id, branchKey, span) }) : null;
  const rangeComments = !span ? 0 : panel ? (sampleThreads.byKey.get(rangeKey!)?.comments ?? 0) : (threads.ranges.get(`${span.from}-${span.to}`)?.comments.length ?? 0);
  const quoteBy = useCallback(
    (h: Highlight) => {
      // the loaded message, else the label the highlight keeps (its message is on another page)
      const author = bySeq.get(h.seq_from)?.author || h.message_author;
      return author ? { author, mark: markFor(author) } : undefined;
    },
    [bySeq, markFor],
  );
  const highlightsProps = {
    project: sample.project,
    items: highlights.data?.items,
    error: highlights.error,
    branchKey,
    kind,
    agent,
    vocabulary: tags.data,
    onEdit: (h: Highlight) => setDialog({ editing: h }),
    onChanged: highlights.reload,
    quoteBy,
  };
  // Notes, on a share link: its threads, when the link includes them; none when it leaves comments out.
  const notes = () =>
    showComments ? (
      <div className="rail-notes">
        <SharedNotes sampleId={sample.id} />
      </div>
    ) : null;
  const notesCount = showComments ? commentCount : null;
  const applied = ownOps.filter((i) => i.outcome === "applied").length;
  const rejected = ownOps.length - applied;
  // the branch being read, in Details: phones leave the branch facts out
  const severalBranches = sample.branches.length > 1;
  const total = loaded ? loaded.messages.total : null;
  const turns = loaded && audited && !agent ? events.auditor_turns.length : null;
  const showOps = Boolean(loaded && audited && !agent);
  const branchFacts = useMemo(
    (): BranchFacts | null =>
      branch
        ? {
            key: branch.key,
            status: severalBranches ? branch.status : null,
            messages: total,
            agent,
            ops: showOps ? { applied, rejected } : null,
            auditorTurns: turns,
            ended: branch.reason ?? null,
          }
        : null,
    [branch, severalBranches, total, agent, showOps, applied, rejected, turns],
  );
  const onAgent = views.length ? (name: string) => (hideSheet(), openAgent(name)) : undefined;
  const rail = (inSheet: boolean) => (
    <SideRail
      id={inSheet ? "sample-sheet" : "sample-rail"}
      tab={railTab}
      onTab={setRailTab}
      notes={notes()}
      notesCount={notesCount ?? undefined}
      details={<DetailsPanel sample={sample} seat={seat} legendSource={messages?.items ?? []} branchFacts={branchFacts} onAgent={onAgent} onLeave={inSheet ? hideSheet : undefined} tab="transcript" />}
    />
  );

  // What the bar's height leaves for what sits under it (the range bar, a message scrolled to): the sample bar
  // holds the view controls on the sample page; a blind frame and a transcript elsewhere keep their own toolbar.
  const layoutRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const slot = useSampleBarSlot();
  // the modes of What to read: Orbit's channel posts, the model chat, one agent's own conversation
  const modes: ViewMode[] = views.length ? [...(channels ? (["channel"] as const) : []), "chat", "agent"] : channels ? ["channel", "chat"] : [];
  // A plain transcript (one branch, one view, no auditor): no controls, so the toolbar carries its count.
  const plain = sample.branches.length < 2 && !modes.length && !(kind !== "agent" && audited);
  useStickyTop(layoutRef, toolbarRef, [plain, narrow, slot]);

  // Find in this transcript: every loaded message of the view, from where the reader is
  const readerAt = useMemo(() => (highlightSeq === null ? 0 : Math.max(0, items.findIndex((it) => it.type === "message" && it.message.seq === highlightSeq))), [items, highlightSeq]);
  const find = useTranscriptFind(items, layoutRef, readerAt, viewKey);
  useFindHighlights(transcriptRef, find.query, find.currentKey, find.open);
  const findOpener = useRef<HTMLButtonElement>(null);
  const found = useMemo(() => (find.target ? { ...find.target, key: find.currentKey } : null), [find.target, find.currentKey]);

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
      <span className="num">{loaded.messages.total.toLocaleString()}</span> {loaded.messages.total === 1 ? "message" : "messages"} in <span className="mono">{agent}</span>&apos;s own conversation
    </>
  ) : !audited ? (
    <>
      <span className="num">{loaded.messages.total.toLocaleString()}</span> {loaded.messages.total === 1 ? "message" : "messages"}
    </>
  ) : (
    <>
      <span className="num">{loaded.messages.total.toLocaleString()}</span> {loaded.messages.total === 1 ? "message" : "messages"} · ops <Counts applied={applied} rejected={rejected} /> · <span className="num">{events.auditor_turns.length}</span>{" "}
      {events.auditor_turns.length === 1 ? "auditor turn" : "auditor turns"}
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
  // the branch path: with several branches, an end reason or a shared range; a lone audited branch keeps its
  // counts there (phones leave them to Details)
  const facts = narrow || plain ? null : counts;
  const showPath = Boolean(branch) && (sample.branches.length > 1 || Boolean(branch?.reason) || Boolean(sharedRange) || Boolean(facts));
  // the rail on a share link, else the blind frame's aside, at 1100px and over
  const keepsRail = mode === "share";
  const aside = !wide ? null : blind ? (
    <aside className="transcript-side blind-side" aria-label={blind.label ?? "The question"}>
      {blind.aside}
    </aside>
  ) : keepsRail ? (
    <aside id="sample-rail-column" className="transcript-side sample-rail" aria-label="Notes and details">
      <ColumnHandle kind="notes" controls="sample-rail-column" />
      {rail(false)}
    </aside>
  ) : null;

  // The side panel on the sample page: what the Ask tab asks about (the selected range, else the message a link
  // landed on, else the branch, else the sample), the threads one may start here, the full Details, Highlights
  // here under the thread list, and the transcript for spec 15's anchors and jumps.
  const focusedMessage = !span && highlightSeq !== null ? bySeq.get(highlightSeq) : undefined;
  const several = sample.branches.length > 1;
  const panelContext = useMemo((): AskContext => {
    const id = sample.id;
    if (span) return { type: "range", id: rangeTarget(id, branchKey, span), url: rangeHref(id, branchKey, kind, span, agent), label: rangeLabel(span) };
    if (focusedMessage) return { type: "message", id: messageTarget(id, branchKey, focusedMessage.seq), url: messageHref(id, branchKey, kind, focusedMessage.seq, agent), label: `#${focusedMessage.seq} · ${parseAuthor(focusedMessage.author).label}` };
    if (several) return { type: "branch", id: branchTarget(id, branchKey), url: branchHref(id, branchKey), label: branchKey };
    return { type: "sample", id: sampleTarget(id), url: `/samples/${id}`, label: sampleTitle(sample) };
  }, [sample, branchKey, kind, agent, span, focusedMessage, several]);
  const panelTargets = useMemo((): ThreadTarget[] => {
    const id = sample.id;
    return [
      ...(span ? [{ target_type: "range", target_id: rangeTarget(id, branchKey, span), label: rangeLabel(span) }] : []),
      ...(focusedMessage ? [{ target_type: "message", target_id: messageTarget(id, branchKey, focusedMessage.seq), label: `#${focusedMessage.seq}` }] : []),
      ...(several ? [{ target_type: "branch", target_id: branchTarget(id, branchKey), label: branchKey }] : []),
      { target_type: "sample", target_id: sampleTarget(id), label: "this sample" },
    ];
  }, [sample.id, branchKey, span, focusedMessage, several]);
  const legendSource = messages?.items;
  const panelDetails = useMemo(
    () =>
      sampleDetails({
        sample,
        seat,
        legendSource: legendSource ?? [],
        branchFacts,
        onAgent: views.length ? (name) => (narrow && closePanel(), openAgent(name)) : undefined,
        onLeave: narrow ? closePanel : undefined,
        tab: "transcript",
      }),
    [sample, seat, legendSource, branchFacts, views, narrow, openAgent],
  );
  const highlightsHere = useMemo(
    () => (writes ? <HighlightsHere {...highlightsProps} bare onJump={(h) => (narrow && closePanel(), void jumpTo(h.seq_from, h.seq_to))} /> : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the block's props are rebuilt every render: these are what they read
    [writes, highlights.data, highlights.error, branchKey, kind, agent, tags.data, quoteBy, narrow, jumpTo],
  );
  const panelTranscript = useMemo(
    () => ({ messages: bySeq, kind, loaded: Boolean(loaded), transcriptSize, agent, anchors, onJump: (seq: number, to?: number) => void jumpTo(seq, to) }),
    [bySeq, kind, loaded, transcriptSize, agent, anchors, jumpTo],
  );

  const toolbar = (
    <div className={cx("transcript-toolbar", plain && "transcript-toolbar-plain", slot && "transcript-toolbar-slotted")} role="group" aria-label="Transcript options" ref={toolbarRef}>
      {modes.length ? <ViewPicker modes={modes} value={kind} short={!wide} onChange={pickMode} /> : null}
      {toggles ? (
        <Popover label={<Icon name="filter" size={14} />} ariaLabel="View options" title="View options" className="toolbar-options" panelClassName="toolbar-options-panel">
          {() => <div className="toolbar-options-body">{toggles}</div>}
        </Popover>
      ) : null}
      {plain && counts ? <span className="toolbar-count">{counts}</span> : null}
      <Button
        ref={findOpener}
        size="sm"
        variant="ghost"
        icon="search"
        iconOnly
        aria-label="Find in this transcript"
        title={`Find in this transcript (${chord("F")})`}
        aria-pressed={find.open}
        className="transcript-find-open"
        onClick={() => (find.open ? find.close() : find.show())}
      />
      {/* a share link's rail, on narrow windows: its sheet at the bar's end (phones: the bar at the bottom) */}
      {keepsRail && !wide && !narrow ? <RailButtons notes={notesCount} onOpen={showRail} dock={false} /> : null}
    </div>
  );

  const rangeBar = span && messages ? (
    <RangeBar
      range={span}
      shown={seqsInRange(
        messages.items.map((m) => m.seq),
        span,
      ).length}
      comments={rangeComments}
      link={() => linkTo(span)}
      onComment={anchors && (panel || (showComments && rangeComments)) ? () => showThread({ type: "range", ...span }) : undefined}
      onHighlight={anchorWrites ? () => highlightMessage(span.from, span.to) : undefined}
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
  ) : null;

  return (
    <div className={cx("transcript-layout", !aside && "transcript-solo")} ref={layoutRef} data-reading={blind ? "" : undefined}>
      {panel ? <TranscriptPanel kind="sample" scope={{ sample: sample.id }} context={panelContext} targets={panelTargets} details={panelDetails} threadsAfter={highlightsHere} transcript={panelTranscript} /> : null}
      {sampleThreads.streams}
      <div className="transcript-main" ref={transcriptRef}>
        {slot ? createPortal(toolbar, slot) : toolbar}
        {kind === "agent" && views.length ? <AgentChips views={views} current={currentView} onPick={pickAgentView} markOf={markOf} /> : null}
        {branch && showPath ? (
          <BranchPath branches={sample.branches} branch={branch} branchTo={branchTo} branchesHref={blind || !several ? undefined : `/samples/${sample.id}?tab=branches`} sharedRange={sharedRange} facts={facts} />
        ) : null}
        {state.error ? (
          <ErrorBox error={state.error} onRetry={state.reload} />
        ) : !messages ? (
          <Skeleton variant="transcript" rows={6} label="Loading the transcript" />
        ) : items.length ? (
          <>
            {!loaded ? (
              <p className="transcript-loading" role="status">
                Showing the first {messages.items.length.toLocaleString()} of {messages.total.toLocaleString()} messages; loading the rest and the auditor events…
              </p>
            ) : null}
            {find.open ? (
              <div className="transcript-bars">
                <FindBar find={find} onClosed={() => findOpener.current?.focus({ preventScroll: true })} />
                {rangeBar}
              </div>
            ) : (
              rangeBar
            )}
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
              leadFor={leadFor}
              threadFor={threadFor}
              tagsFor={tagsFor}
              inShared={sharedRange ? inShared : undefined}
              shared={sharedRange}
              marksFor={marksFor}
              marginFor={marginFor}
              markFor={markFor}
              repeats={repeats}
              found={find.open ? found : null}
            />
            {anchorWrites ? <SelectionHighlighter root={transcriptRef} contentOf={contentOf} onHighlight={highlightSelection} onRequest={highlightRequested} /> : null}
          </>
        ) : !loaded ? (
          <Skeleton variant="transcript" rows={6} label="Loading the transcript" />
        ) : (
          <EmptyState
            drawing="nomatch"
            title="No messages of this kind"
            action={
              kind === "channel" ? (
                <Button size="sm" onClick={() => setParam({ kind: "chat", agent: null })}>
                  Show model chat
                </Button>
              ) : undefined
            }
          >
            {agent ? (
              <>
                <p>No conversation of {agent} on this branch.</p>
                <p>Each agent&apos;s own conversation is kept for the adopted branch, from the agent&apos;s last model call.</p>
              </>
            ) : kind === "chat" ? (
              <>
                <p>No chat messages on this branch.</p>
                <p>The model-visible chat is only kept for the adopted branch.</p>
              </>
            ) : (
              <p>No channel posts on this branch.</p>
            )}
          </EmptyState>
        )}
        {keepsRail && narrow ? <RailButtons notes={notesCount} onOpen={showRail} dock /> : null}
      </div>
      {aside}
      {dialog && sample.project && writes ? <HighlightDialog project={sample.project} draft={dialog.draft} editing={dialog.editing} onClose={() => setDialog(null)} onSaved={savedHighlight} /> : null}
      {keepsRail && !wide ? (
        <Sheet open={sheetOpen} onClose={hideSheet} title="Notes and details" className="comment-sheet sample-sheet">
          {rail(true)}
        </Sheet>
      ) : null}
    </div>
  );
}
