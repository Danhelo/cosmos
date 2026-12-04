import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, ApiError, type AskContextType, type ProjectAgent } from "../../api";
import { useAsync, useCurrentProject, useMe } from "../../hooks";
import { defaultAskAgent, rememberAskAgent } from "../../lib/agents";
import { useLiveStream, useStream } from "../../lib/liveStream";
import { hasRole, roleIn } from "../../lib/projects";
import { openPanel, takeAsk, usePanelState, type AskContext, type PendingAsk, type ThreadTarget } from "../../lib/sidePanel";
import { answerIds, OPEN_MENTION, threadKey } from "../../lib/threads";
import { HighlightDialog, type HighlightDraft } from "../Highlights";
import { AgentTurn, firstMessageCitation } from "../threads/AgentTurn";
import { CommentItem, keepEscape } from "../threads/CommentItem";
import { askDestination, Composer, type ComposerDestination } from "../threads/Composer";
import { setDraft } from "../threads/store";
import { Button, ButtonLink, Callout, EmptyState, Icon, Menu, Popover, Skeleton, useConfirm, useToast, type MenuEntry } from "../ui";
import { AgentPicker, type AskAgent } from "./AgentPicker";
import { askHighlight, contextKey, earlierAsks, earlierLabel, heldAsk, linkedAsk, loadedFor, moveChoices, openingAsk, rememberAsk, rememberedAsk, sentHere, type Shown } from "./ask";
import { MoveDialog } from "./MoveDialog";

const WAIT = "Wait for the answer, or stop it";

/** Switched on, and the viewer's question would wake it (its owner's `who_can_mention`): the agents the picker offers. */
const switchedOn = (a: ProjectAgent) => a.status !== "disabled" && a.activity !== "off" && a.can_mention !== false;

/** The earlier conversations here, as the More menu's second level; its first item takes focus. */
function EarlierMenu({ items, onClose, onOpen }: { items: { id: number; label: string }[]; onClose: () => void; onOpen: (id: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={ref}>
      <Menu label="Earlier on this page" onClose={onClose} items={items.map((a) => ({ label: a.label, onSelect: () => onOpen(a.id) }))} />
    </div>
  );
}

/** "More": "Earlier on this page (<n>)", whose conversations replace the menu's items, and "Delete conversation…". */
function MoreMenu({ close, earlier, onOpen, onDelete }: { close: () => void; earlier: { id: number; label: string }[]; onOpen: (id: number) => void; onDelete: () => void }) {
  const [level, setLevel] = useState<"top" | "earlier">("top");
  const staying = useRef(false);
  if (level === "earlier") return <EarlierMenu items={earlier} onClose={close} onOpen={onOpen} />;
  const items: MenuEntry[] = [
    ...(earlier.length
      ? [
          {
            label: `Earlier on this page (${earlier.length})`,
            onSelect: () => {
              staying.current = true;
              // after the click has run its course: the popover reads a click on an item no longer drawn as outside
              setTimeout(() => setLevel("earlier"), 0);
            },
          },
        ]
      : []),
    { label: "Delete conversation…", icon: "trash", danger: true, onSelect: onDelete },
  ];
  return (
    <Menu
      label="More"
      items={items}
      onClose={() => {
        if (staying.current) staying.current = false;
        else close();
      }}
    />
  );
}

/**
 * The side panel's Ask tab (docs/specs/15 §2.10): a private conversation with one project agent about the page
 * (`context`). The head names the agent and who runs it; the conversation is the viewer's questions and the
 * agent's turns; once there is an answer, "Move to a thread" (into one of `targets`), "New conversation" and
 * More. A question from the palette (`openPanel("ask", undefined, {ask})`) starts a new conversation, sent at
 * once when it asks to be. Nothing here is listed, counted or streamed to anyone but the asker.
 */
export function AskTab({ context, targets }: { context: AskContext; targets?: ThreadTarget[] }) {
  const me = useMe();
  const toast = useToast();
  const confirm = useConfirm();
  const current = useCurrentProject().slug;
  const project = current ?? (context.type === "project" ? context.id : undefined);
  const key = contextKey(project ?? "", context);
  const [params, setParams] = useSearchParams();
  const linked = linkedAsk(params.get("ask"));

  const agents = useAsync(
    () => (project ? api.agents(project) : Promise.resolve({ items: [] as ProjectAgent[] })).then((r) => ({ key: project ?? "", items: r.items })),
    [project],
  );
  // this project's agents (not the last project's, which a load keeps until the next one answers): the head
  // names who runs the agent, and a question goes to the agent it names
  const team = loadedFor(agents.data, project ?? "");
  const asks = useAsync(
    () => (project ? api.asks({ project, context_type: context.type as AskContextType, context_id: context.id }) : Promise.resolve({ items: [] })).then((r) => ({ key, items: r.items })),
    [project, key],
  );
  // the conversations here (not the last context's, which a load keeps until the next one answers)
  const here = loadedFor(asks.data, key);

  // what the tab shows: the conversation the URL names, else the one shown last here, else the newest one here
  const [chosen, setChosen] = useState<{ key: string; shown: Shown } | null>(() => (linked ? { key, shown: { ask: linked } } : null));
  const remembered = chosen?.key === key ? chosen.shown : rememberedAsk(key);
  const shown: Shown | undefined = remembered !== undefined ? remembered : here ? openingAsk(undefined, here) : undefined;
  const show = (next: Shown) => {
    rememberAsk(key, next);
    setChosen({ key, shown: next });
    if (params.has("ask") && (next === null || String(next.ask) !== params.get("ask"))) {
      setParams(
        (p) => {
          p.delete("ask");
          return p;
        },
        { replace: true },
      );
    }
  };
  useEffect(() => {
    if (!linked) return;
    rememberAsk(key, { ask: linked });
    setChosen({ key, shown: { ask: linked } });
  }, [linked, key]);

  const id = shown ? shown.ask : null;
  const convo = useAsync(() => (id !== null ? api.ask(id) : Promise.resolve(null)), [id]);
  const data = convo.data && id !== null && convo.data.ask.id === id ? convo.data : undefined;
  // a conversation held while its asker reviews its study blind: no conversation shown, and its stream not heard
  const held = heldAsk(convo.error);
  const heard = held ? null : id;
  useLiveStream(heard !== null ? { ask: heard } : null);
  useStream(heard !== null ? `ask:${heard}` : null, convo.reload, 300);

  // a conversation that is gone (deleted elsewhere, or a link to someone else's): the empty tab
  const gone = convo.error instanceof ApiError && convo.error.status === 404;
  useEffect(() => {
    if (gone) show(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- show is a new function each render; this runs when the conversation goes
  }, [gone]);

  // a conversation moved since its link was made: its thread now
  const moved = data?.ask.moved;
  useEffect(() => {
    if (!moved) return;
    show(null);
    openPanel("threads", threadKey(moved));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- show and openPanel are read when the conversation moves, not watched
  }, [moved]);

  // the agent of a new conversation: the one the viewer picked here, else the project's default
  const [picked, setPicked] = useState<string | null>(null);
  const on = useMemo(() => (team ?? []).filter(switchedOn), [team]);
  const fresh = project ? (on.find((a) => a.handle === picked) ?? defaultAskAgent(project, on)) : null;

  // a question from the palette: a new conversation with it, sent at once when it says so
  const { ask: offered } = usePanelState();
  const [pending, setPending] = useState<(PendingAsk & { key: string }) | null>(null);
  useEffect(() => {
    const taken = takeAsk();
    if (!taken) return;
    setPicked(null);
    show(null);
    setPending({ ...taken, key });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per question the palette offers; key and show are read then
  }, [offered]);

  const [sendError, setSendError] = useState<string>();
  const newKey = `ask:new:${key}`;
  const created = (made: { ask: { id: number; agent: { handle: string } } }) => {
    if (project) rememberAskAgent(project, made.ask.agent.handle);
    show({ ask: made.ask.id });
    asks.reload();
  };
  const newDestination: ComposerDestination | null = project && fresh ? askDestination({ project, context, agent: fresh.handle, onCreated: created }) : null;
  useEffect(() => {
    if (!pending) return;
    const asked = pending.key === key;
    if (asked && !team) return;
    setPending(null);
    // not sent: the unsent text of the page it was asked on, which may no longer be the one shown
    const draftKey = `ask:new:${pending.key}`;
    if (!newDestination || !sentHere(pending, key)) {
      setDraft(draftKey, pending.text);
      return;
    }
    setSendError(undefined);
    newDestination.send(pending.text).catch((e: unknown) => {
      setDraft(draftKey, pending.text);
      setSendError(e instanceof Error ? e.message : String(e));
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- newDestination is rebuilt every render; it is read when a pending question is handled
  }, [pending, team, key]);

  const [moving, setMoving] = useState(false);
  const [highlight, setHighlight] = useState<HighlightDraft | null>(null);

  const pick = (handle: string) => {
    if (project) rememberAskAgent(project, handle);
    setPicked(handle);
    if (data && data.ask.agent.handle !== handle) show(null);
  };
  const remove = async () => {
    if (id === null) return;
    if (!(await confirm({ title: "Delete this conversation?", body: "It cannot be brought back.", confirmLabel: "Delete" }))) return;
    try {
      await api.deleteAsk(id);
      show(null);
      asks.reload();
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : String(e), tone: "danger" });
    }
  };

  if (!project) return null;
  if (agents.error) return <LoadError onRetry={agents.reload} />;
  if (!team) return <Skeleton rows={2} label="Loading the conversation" />;
  if (!team.length)
    return (
      <div className="ask-tab">
        <EmptyState drawing="first" title="No agents in this project" action={hasRole(roleIn(me, project), "uploader") ? <ButtonLink to={`/p/${encodeURIComponent(project)}/agents/new`}>Add an agent</ButtonLink> : undefined} />
      </div>
    );

  const head = (agent: AskAgent) => <AgentPicker agent={agent} agents={on} onPick={pick} />;
  const freshAgent: AskAgent | null = fresh ? { handle: fresh.handle, runner: fresh.runner, owner: fresh.owner?.login ?? null } : null;

  if (shown === undefined) return <Skeleton rows={2} label="Loading the conversation" />;
  if (!on.length && shown === null)
    return (
      <div className="ask-tab">
        <EmptyState drawing="away" title="Every agent is switched off" />
      </div>
    );

  if (shown === null || held) {
    return (
      <div className="ask-tab">
        {freshAgent ? head(freshAgent) : null}
        <EmptyState drawing="first" title={`Ask about ${context.label}`} />
        {sendError ? (
          <p className="ask-error error-text" role="alert">
            {sendError}
          </p>
        ) : null}
        {newDestination ? (
          <div className="ask-compose">
            <Composer key={newKey} destination={{ ...newDestination, label: `Ask about ${context.label}` }} draftKey={newKey} autoFocus onSent={() => setSendError(undefined)} />
          </div>
        ) : null}
      </div>
    );
  }

  if (convo.error && !gone)
    return (
      <div className="ask-tab">
        <LoadError onRetry={convo.reload} />
      </div>
    );
  if (!data)
    return (
      <div className="ask-tab">
        {freshAgent ? head(freshAgent) : null}
        <Skeleton rows={2} label="Loading the conversation" />
      </div>
    );

  const items = [...data.comments].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
  const answers = answerIds(items);
  const byId = new Map(items.map((c) => [c.id, c]));
  const states = items.flatMap((c) => c.mention_states ?? []);
  const open = states.some((s) => OPEN_MENTION.includes(s.status));
  const answered = states.some((s) => s.answer_id !== null);
  const agent = data.ask.agent;
  const earlier = earlierAsks(here ?? [], data.ask.id).map((a) => ({ id: a.id, label: earlierLabel(a) }));
  // a conversation opened by its link on another page is still about its own context
  const movable = moveChoices(targets, data.ask.context).choices.length > 0;
  const followUp: ComposerDestination = {
    ...askDestination({ id: data.ask.id }),
    label: `Ask about ${data.ask.context.label}`,
    disabled: agent.deleted ? `@${agent.handle} was deleted` : open ? WAIT : undefined,
  };

  return (
    <div className="ask-tab">
      {head({ handle: agent.handle, runner: agent.runner, owner: agent.owner })}
      <div className="ask-conversation">
        {items
          .filter((c) => !answers.has(c.id))
          .map((c) => (
            <div key={c.id} className="thread-item">
              <CommentItem comment={c} project={project} menu="ask" onChanged={convo.reload} />
              {(c.mention_states ?? []).map((m) => {
                const answer = m.answer_id !== null ? byId.get(m.answer_id) : undefined;
                const draft = answer ? askHighlight(data.ask.context, firstMessageCitation(answer.body)) : null;
                return <AgentTurn key={m.id} state={m} answer={answer} project={project} onChanged={convo.reload} onHighlight={draft ? () => setHighlight(draft) : undefined} />;
              })}
            </div>
          ))}
      </div>
      {answered ? (
        <div className="ask-actions">
          <Button variant="secondary" size="sm" disabled={!movable} keepFocus title={movable ? undefined : "Open a run, sample or study to move this into its thread"} onClick={() => setMoving(true)}>
            Move to a thread
          </Button>
          <button type="button" className="thread-button" onClick={() => show(null)}>
            New conversation
          </button>
          <span className="ask-more" onKeyDown={keepEscape}>
            <Popover label={<Icon name="more" />} ariaLabel="More" title="More" className="overflow-menu" panelClassName="overflow-menu-panel" menu>
              {(close) => (
                <MoreMenu
                  close={close}
                  earlier={earlier}
                  onOpen={(ask) => show({ ask })}
                  onDelete={() => void remove()}
                />
              )}
            </Popover>
          </span>
        </div>
      ) : null}
      <div className="ask-compose">
        <Composer key={`ask:${data.ask.id}`} destination={followUp} draftKey={`ask:${data.ask.id}`} onSent={convo.reload} />
      </div>
      {moving ? (
        <MoveDialog
          ask={data.ask.id}
          handle={agent.handle}
          context={data.ask.context}
          targets={targets}
          onClose={() => setMoving(false)}
          onMoved={(target) => {
            setMoving(false);
            show(null);
            asks.reload();
            openPanel("threads", threadKey(target));
          }}
        />
      ) : null}
      {highlight ? (
        <HighlightDialog
          project={project}
          draft={highlight}
          onClose={() => setHighlight(null)}
          onSaved={() => {
            setHighlight(null);
            toast({ message: "Saved", tone: "ok" });
          }}
        />
      ) : null}
    </div>
  );
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <Callout tone="danger" role="alert" title="Couldn't load this conversation." className="ask-load-error">
      <Button size="sm" onClick={onRetry}>
        Try again
      </Button>
    </Callout>
  );
}
