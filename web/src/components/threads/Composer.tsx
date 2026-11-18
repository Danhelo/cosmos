import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type SyntheticEvent } from "react";
import { api, type AskContextType, type AskConversation, type Comment, type Mentionable } from "../../api";
import { mentionLimitText } from "../../lib/agents";
import { applyMention, filterMentionables, mentionQuery, type MentionQuery } from "../../lib/mentions";
import type { AskContext, ThreadTarget } from "../../lib/sidePanel";
import { chord } from "../../lib/palette";
import { Avatar, Button, cx, Icon, Kbd } from "../ui";
import { getDraft, setDraft, useDrafts } from "./store";

/**
 * Where a composer sends (docs/specs/15 §2.8): today a thread or an ask; a later feature adds its own kind
 * (the brief's "To the auditor") without changing the composer. `@` only ever completes people and project
 * agents, and only where `mentions` is true.
 */
export interface ComposerDestination {
  kind: string;
  /** The textarea's label (visually hidden). */
  label: string;
  placeholder: string;
  /** `@` completion of people and agents (true for "thread" only). */
  mentions: boolean;
  /** The project whose people and agents `@` offers. */
  project?: string;
  /** A class for the box; none here (a later destination brings its own). */
  frame?: string;
  /** Set while this destination takes nothing: the send button is disabled and carries it as its title. */
  disabled?: string;
  /** Rejects with the API error; the text stays. */
  send(body: string): Promise<void>;
}

/** A thread's composer: a reply, or the first comment of a thread that does not exist yet. */
export function threadDestination(target: ThreadTarget, isNew: boolean, project?: string): ComposerDestination {
  return {
    kind: "thread",
    label: isNew ? `New thread on ${target.label}` : "Reply in this thread",
    placeholder: "Reply, or @ an agent",
    mentions: true,
    project,
    async send(body) {
      await api.addComment({ target_type: target.target_type as Comment["target_type"], target_id: target.target_id, body });
    },
  };
}

/** An ask's composer (spec 15's Ask tab): a follow-up in a conversation, or the question that starts one. */
export function askDestination(ask: { id: number } | { project: string; context: AskContext; agent: string; onCreated?: (c: AskConversation) => void }): ComposerDestination {
  const label = "id" in ask ? "Ask a follow-up" : `Ask about ${ask.context.label}`;
  return {
    kind: "ask",
    label,
    placeholder: "Type a question",
    mentions: false,
    async send(body) {
      if ("id" in ask) {
        await api.askFollowUp(ask.id, body);
        return;
      }
      const made = await api.createAsk({
        project: ask.project,
        agent: ask.agent,
        context_type: ask.context.type as AskContextType,
        context_id: ask.context.id,
        context_url: ask.context.url,
        body,
      });
      ask.onCreated?.(made);
    },
  };
}

// ------------------------------------------------------------------ @ completion (moved from Comments.tsx)

const mentionables = new Map<string, Promise<Mentionable[]>>();

/** Who `@` offers in the project's composers (fetched once per project and page load). */
function useMentionables(project: string | undefined, wanted: boolean): Mentionable[] | undefined {
  const [items, setItems] = useState<Mentionable[]>();
  useEffect(() => {
    if (!project || !wanted || items) return;
    let live = true;
    let pending = mentionables.get(project);
    if (!pending) {
      pending = api.mentionables(project).then((r) => r.items);
      pending.catch(() => mentionables.delete(project));
      mentionables.set(project, pending);
    }
    pending.then(
      (found) => live && setItems(found),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [project, wanted, items]);
  return items;
}

function MentionOption({ item }: { item: Mentionable }) {
  const limit = item.kind === "agent" ? mentionLimitText(item) : null;
  return (
    <>
      {item.kind === "agent" ? <Avatar kind="agent" handle={item.handle} src={item.avatar_url} away={item.status !== "online"} /> : <Avatar kind="user" login={item.handle} src={item.avatar_url} />}
      <span className="mention-option-text">
        <span className="mention-option-main">
          <span className="mention-option-handle">@{item.handle}</span>
          {item.name && item.name !== item.handle ? <span className="muted"> {item.name}</span> : null}
        </span>
        {item.kind === "agent" ? (
          <span className="mention-option-meta small muted">
            <span className={`agent-status agent-status-${item.status === "disabled" ? "disabled" : item.status === "online" ? "online" : "offline"}`}>
              <span className="status-dot" aria-hidden="true" />
            </span>
            {item.status} · {item.model_label ? `${item.model_label} · ` : ""}run by {item.owner}
            {limit ? ` · ${limit}` : ""}
          </span>
        ) : null}
      </span>
      {item.kind === "agent" ? <span className="badge badge-outline badge-agent">agent</span> : null}
    </>
  );
}

/** The textarea grows with its text: `field-sizing: content` where the browser has it, else `rows`. */
const MAX_ROWS = 12;
/** The room the `@` list wants under the box (its max-height and gap). */
const LIST_ROOM = 272;

/**
 * The box people write in (§2.8): one line at rest, growing with its text; ⌘/Ctrl+Enter sends, Enter is a new
 * line; `@` completes people and agents where the destination allows it. Unsent text is kept per `draftKey`
 * while the page lives. Escape in a box that holds text is the composer's (it closes the `@` list, else does
 * nothing); in an empty one it is the panel's. `initial` and `submitLabel` make it an editor ("Save",
 * "Cancel"); `onCancel` adds Cancel.
 */
export function Composer({
  destination,
  autoFocus = false,
  onSent,
  draftKey,
  onCancel,
  initial,
  submitLabel,
}: {
  destination: ComposerDestination;
  autoFocus?: boolean;
  onSent?: () => void;
  draftKey: string;
  onCancel?: () => void;
  /** An edit: the text to start from (not kept as a draft). */
  initial?: string;
  /** An edit's text button in place of the send arrow ("Save"). */
  submitLabel?: string;
}) {
  const id = useId();
  const listId = `${id}-mentions`;
  const hintId = `${id}-hint`;
  useDrafts();
  const editing = initial !== undefined;
  const [edited, setEdited] = useState(initial ?? "");
  const body = editing ? edited : getDraft(draftKey);
  const setBody = (text: string) => (editing ? setEdited(text) : setDraft(draftKey, text));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // an error is about what was sent: it goes once the text or the destination changes
  useEffect(() => setError(undefined), [draftKey, destination.kind, destination.label]);
  // the hint shows while focus is anywhere in the composer; its row also stays while a draft is there: a press
  // on Send blurs the textarea first (a phone's tap focuses no button), and the row must not move Send before
  // the click lands
  const [focused, setFocused] = useState(false);
  const foot = focused || body !== "";
  const [query, setQuery] = useState<MentionQuery | null>(null);
  const [active, setActive] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const people = useMentionables(destination.project, destination.mentions && query !== null);
  const options = destination.mentions && query && people ? filterMentionables(people, query.query) : [];
  const open = options.length > 0;
  const chosen = Math.min(active, Math.max(options.length - 1, 0));
  // the list opens above the box when there is more room there (a reply box at the panel's bottom)
  const boxRef = useRef<HTMLDivElement>(null);
  const [above, setAbove] = useState(false);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!open || !box) return;
    const rect = box.getBoundingClientRect();
    const scroller = box.closest(".side-panel-body")?.getBoundingClientRect();
    const top = Math.max(scroller?.top ?? 0, 0);
    const bottom = Math.min(scroller?.bottom ?? window.innerHeight, window.innerHeight);
    setAbove(bottom - rect.bottom < LIST_ROOM && rect.top - top > bottom - rect.bottom);
  }, [open]);

  useEffect(() => {
    const el = area.current;
    if (!autoFocus || !el) return;
    el.focus({ preventScroll: true });
    if (editing) el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus, editing]);

  const look = (el: HTMLTextAreaElement) => {
    if (!destination.mentions) return;
    const found = el.selectionStart === el.selectionEnd ? mentionQuery(el.value, el.selectionStart) : null;
    setQuery((before) => (before?.start === found?.start && before?.query === found?.query ? before : found));
    if (found?.query !== query?.query) setActive(0);
  };

  // where the caret goes once a picked mention is in the box: placed before the next key press
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (caret.current === null || !el) return;
    el.focus();
    el.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [body]);

  const pick = (item: Mentionable) => {
    if (!query) return;
    const next = applyMention(body, query, item.handle);
    caret.current = next.caret;
    setBody(next.text);
    setError(undefined);
    setQuery(null);
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = body.trim();
    if (!text || busy || destination.disabled) return;
    setBusy(true);
    setError(undefined);
    try {
      await destination.send(text);
      if (!editing) setDraft(draftKey, "");
      setQuery(null);
      onSent?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActive((chosen + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
        return;
      }
      if ((event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        pick(options[chosen]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setQuery(null);
        return;
      }
    }
    if (event.key === "Escape" && body !== "") {
      // the composer's: the panel stays open
      event.preventDefault();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  };
  const onCaret = (event: SyntheticEvent<HTMLTextAreaElement>) => look(event.currentTarget);
  const rows = Math.min(MAX_ROWS, Math.max(1, body.split("\n").length));
  const combobox = destination.mentions;

  return (
    <form
      className={cx("composer", editing && "is-editing")}
      onSubmit={submit}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <div ref={boxRef} className={cx("composer-box", destination.frame)}>
        <label htmlFor={id} className="sr-only">
          {destination.label}
        </label>
        <textarea
          id={id}
          ref={area}
          rows={rows}
          placeholder={destination.placeholder}
          value={body}
          data-panel-autofocus={autoFocus ? "" : undefined}
          aria-describedby={focused ? hintId : undefined}
          onChange={(e) => {
            setBody(e.target.value);
            setError(undefined);
            look(e.target);
          }}
          onKeyDown={onKeyDown}
          onKeyUp={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") onCaret(e);
          }}
          onClick={onCaret}
          onBlur={() => setQuery(null)}
          role={combobox ? "combobox" : undefined}
          aria-autocomplete={combobox ? "list" : undefined}
          aria-expanded={combobox ? open : undefined}
          aria-controls={combobox && open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${chosen}` : undefined}
        />
        {submitLabel ? null : (
          <button type="submit" className="composer-send" aria-label="Send" title={destination.disabled} disabled={busy || !body.trim() || !!destination.disabled}>
            <Icon name="arrow-up" />
          </button>
        )}
        {open ? (
          <ul id={listId} role="listbox" className={cx("mention-list", above && "is-above")} aria-label="People and agents">
            {options.map((item, i) => (
              <li
                key={`${item.kind}-${item.handle}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === chosen}
                className={cx("mention-option", i === chosen && "active")}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(item);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <MentionOption item={item} />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {error ? (
        <p className="composer-error error-text" role="alert">
          {error}
        </p>
      ) : null}
      {foot || onCancel || submitLabel ? (
        <div className="composer-foot">
          <span id={hintId} className={cx("composer-hint", !focused && "is-idle")}>
            {foot ? (
              <>
                Markdown · <Kbd>{chord("↵")}</Kbd> to send
              </>
            ) : null}
          </span>
          {onCancel ? (
            <Button variant="ghost" size="sm" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
          {submitLabel ? (
            <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!body.trim() || !!destination.disabled} title={destination.disabled}>
              {submitLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
