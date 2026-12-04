// Highlights in the UI (docs/specs/08-researcher-ux.md "Highlights board"): tag chips and the tag box, the
// highlight card the board and the transcript's side column share, and the dialog that saves or edits one.
// Quotes, notes and tags are user text: rendered as text only.
import { Fragment, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, type Highlight, type HighlightCreate, type ProjectTag, type TagColor } from "../api";
import { useAsync, useMe } from "../hooks";
import { parseAuthor, type AgentMark } from "../lib/authors";
import { formatDate, timeAgo } from "../lib/format";
import { chord } from "../lib/palette";
import { canEditHighlight, highlightHref, MAX_NOTE, MAX_TAGS, normalizeTag, placeLabel, seqLabel, tagColor, tagSuggestions } from "../lib/highlights";
import { useCloseThen } from "./closing";
import { errorMessage } from "./Forms";
import { AuthorChip } from "./MessageCard";
import { Badge, Button, Dialog, focusAfterRemoval, Kbd, useConfirm, useToast } from "./ui";

/** A marker pen: the highlight icon wherever highlights are offered. */
export function HighlighterIcon({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" className="highlighter-icon">
      <path d="M9.6 2.6l3.8 3.8-5.9 5.9H3.7v-3.8z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M2 14.2h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M7.4 4.8l3.8 3.8" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function TagChip({ tag, color = "gray", count, onRemove, title }: { tag: string; color?: TagColor; count?: number; onRemove?: () => void; title?: string }) {
  return (
    <span className={`tag-chip tag-${color}`} title={title}>
      <span className="tag-dot" aria-hidden="true" />
      <span className="tag-name">{tag}</span>
      {count !== undefined ? <span className="tag-count">{count}</span> : null}
      {onRemove ? (
        <button type="button" className="tag-remove" onClick={onRemove} aria-label={`Remove tag ${tag}`}>
          ×
        </button>
      ) : null}
    </span>
  );
}

export function TagList({ tags, vocabulary }: { tags: readonly string[]; vocabulary?: readonly ProjectTag[] }) {
  if (!tags.length) return null;
  return (
    <span className="tag-list">
      {tags.map((tag) => {
        const entry = vocabulary?.find((t) => t.tag === tag);
        return <TagChip key={tag} tag={tag} color={tagColor(tag, vocabulary)} title={entry?.description || undefined} />;
      })}
    </span>
  );
}

const tagCache = new Map<string, Promise<ProjectTag[]>>();

/** The project's tags (its vocabulary, then the other tags in use), fetched once per page load. */
export function useProjectTags(project: string | undefined, fresh = 0) {
  return useAsync(() => {
    if (!project) return Promise.resolve<ProjectTag[]>([]);
    if (fresh || !tagCache.has(project)) {
      tagCache.set(
        project,
        api.projectTags(project).then(
          (r) => r.items,
          (e: unknown) => {
            tagCache.delete(project);
            throw e;
          },
        ),
      );
    }
    return tagCache.get(project)!;
  }, [project, fresh], { keepPrevious: true });
}

/** Forget the cached tags of a project (after its vocabulary or a highlight's tags changed). */
export function forgetProjectTags(project: string): void {
  tagCache.delete(project);
}

/** Tags as chips with a box to add more: Enter, comma or space adds what is typed; suggestions come from the project. */
export function TagInput({ value, onChange, vocabulary, id }: { value: string[]; onChange: (tags: string[]) => void; vocabulary: readonly ProjectTag[]; id?: string }) {
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string>();
  /** The suggestion picked with the arrow keys; -1 while typing. */
  const [active, setActive] = useState(-1);
  const listId = useId();
  const suggestions = tagSuggestions(vocabulary, typed, value, 6);
  const full = value.length >= MAX_TAGS;
  /** Add a typed or picked tag; false when it is not one (the box then says why). */
  const add = (raw: string): boolean => {
    if (!raw.trim()) return true;
    const tag = normalizeTag(raw);
    if (tag === null) {
      setProblem(`“${raw.trim()}” is not a tag: lower-case letters, digits, - _ . : (up to 40)`);
      return false;
    }
    setProblem(undefined);
    setTyped("");
    setActive(-1);
    if (!value.includes(tag) && !full) onChange([...value, tag]);
    return true;
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step && suggestions.length) {
      event.preventDefault();
      setActive((a) => (a + step + suggestions.length + (a < 0 && step < 0 ? 1 : 0)) % suggestions.length);
    } else if (event.key === "Enter" || event.key === "," || event.key === " " || event.key === "Tab") {
      const pick = active >= 0 && suggestions[active] ? suggestions[active]!.tag : typed;
      if (!pick.trim()) return; // Enter with nothing typed submits the form; Tab moves on
      event.preventDefault();
      // the tag is in (`onChange` ran) before Ctrl/Cmd+Enter reaches the form, which then saves with it;
      // one that is not a tag stops there, so nothing is saved without what was typed
      if (!add(pick)) event.stopPropagation();
    } else if (event.key === "Escape" && active >= 0) {
      event.preventDefault();
      setActive(-1);
    } else if (event.key === "Backspace" && !typed && value.length) {
      onChange(value.slice(0, -1));
    }
  };
  return (
    <div className="tag-input-wrap">
      <div className="tag-input" onClick={(e) => (e.currentTarget.querySelector("input") as HTMLInputElement | null)?.focus()}>
        {value.map((tag) => (
          <TagChip key={tag} tag={tag} color={tagColor(tag, vocabulary)} onRemove={() => onChange(value.filter((t) => t !== tag))} />
        ))}
        <input
          id={id}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setActive(-1);
            setProblem(undefined);
          }}
          onKeyDown={onKey}
          onBlur={() => typed.trim() && add(typed)}
          placeholder={full ? `${MAX_TAGS} tags at most` : value.length ? "Add a tag" : "auditor-leak, realism-break…"}
          disabled={full}
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 && suggestions[active] ? `${listId}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {problem ? (
        <p className="field-error" role="alert">
          {problem}
        </p>
      ) : null}
      <ul className="tag-suggestions" id={listId} role="listbox" aria-label="Tag suggestions">
        {suggestions.map((t, i) => (
          <li key={t.tag} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
            <button type="button" tabIndex={-1} className={i === active ? "active" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => add(t.tag)} title={t.description || undefined}>
              {/* the count inside its chip, so each number reads with its own tag */}
              <TagChip tag={t.tag} color={t.color} count={t.count || undefined} title={t.count ? `${t.tag}: used ${t.count} ${t.count === 1 ? "time" : "times"}` : undefined} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Avatar({ login, url }: { login: string; url: string | null }) {
  return url ? <img src={url} alt="" width={18} height={18} className="hl-avatar" /> : <span className="avatar-fallback hl-avatar" aria-hidden="true">{login.slice(0, 1).toUpperCase()}</span>;
}

export interface HighlightCardProps {
  item: Highlight;
  vocabulary?: readonly ProjectTag[];
  /** Board cards name the run and link the message; transcript cards jump within the page. */
  onOpen?: (h: Highlight) => void;
  onEdit?: (h: Highlight) => void;
  onChanged?: () => void;
  compact?: boolean;
  /** Extra line under the quote (e.g. where the board card comes from). */
  context?: ReactNode;
  /** Who wrote the quoted message, for its author chip: the board gives `message_author`, the transcript its own
   * message with the agent's mark. */
  quoteBy?: { author: string; mark?: AgentMark | null };
  /** The board's tag group the card is shown in: its other tags read "also under …". */
  groupTag?: string;
}

/** One highlight: the quote, its tags and note, who saved it, and a link to the exact message. */
export function HighlightCard({ item, vocabulary, onOpen, onEdit, onChanged, compact, context, quoteBy, groupTag }: HighlightCardProps) {
  const me = useMe();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const canEdit = canEditHighlight(me, item);
  const confirm = useConfirm();
  const toast = useToast();
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      onChanged?.();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const card = useRef<HTMLElement>(null);
  const remove = async () => {
    const ok = await confirm({ title: "Delete this highlight?", body: "It leaves the board and the exports.", confirmLabel: "Delete" });
    if (!ok) return;
    // the card and its Delete go: the keyboard moves to the next card (or the one before, or the page's heading)
    const here = card.current;
    const next = (here?.nextElementSibling ?? here?.previousElementSibling) as HTMLElement | null;
    await act(async () => {
      await api.deleteHighlight(item.id);
      toast("Highlight deleted");
    });
    focusAfterRemoval(next?.matches(".hl-card") ? next : (here?.closest("main")?.querySelector<HTMLElement>("h1") ?? null));
  };
  const place = placeLabel(item);
  const color = item.tags.length ? tagColor(item.tags[0]!, vocabulary) : "gray";
  const href = highlightHref(item);
  const waiting = !item.confirmed && !item.rejected;
  // in a tag's group the group names that tag: the card names the others it is also filed under
  const others = groupTag !== undefined ? item.tags.filter((t) => t !== groupTag) : item.tags;
  return (
    <article ref={card} className={`hl-card tag-${color}${item.confirmed ? "" : " hl-proposal"}${compact ? " hl-card-compact" : ""}`} aria-label={`Highlight on ${place}`}>
      {/* the quote after a rail in its first tag's colour, under who wrote the message (a compact card draws
          the rail in that author's colour) */}
      <div className={`hl-quote-box${quoteBy ? ` hl-quote-${parseAuthor(quoteBy.author).tone}${quoteBy.mark ? ` agent-hue-${quoteBy.mark.hue}` : ""}` : ""}`}>
        {quoteBy ? (
          <div className="hl-quote-by">
            <AuthorChip author={quoteBy.author} mark={quoteBy.mark} />
          </div>
        ) : null}
        <blockquote className="hl-quote">{item.quote || <span className="muted">(no quote)</span>}</blockquote>
      </div>
      {/* the agent's note right under the quote, never collapsed: it is what a person checks the quote against */}
      {item.note ? <p className="hl-note">{item.note}</p> : null}
      {context}
      {others.length || !item.confirmed ? (
        <div className="hl-tags">
          {item.rejected ? (
            <Badge tone="danger" variant="outline" size="sm" glyph="x" className="hl-proposed" title={item.rejected_by ? `${item.rejected_by} said this proposal is not right; it stays on record` : "Marked not right; it stays on record"}>
              not right
            </Badge>
          ) : !item.confirmed ? (
            <Badge variant="outline" size="sm" glyph="clock" className="hl-proposed" title="Proposed by an agent or an MCP client: it counts on the board once a person confirms it">
              waiting for confirmation
            </Badge>
          ) : null}
          {groupTag !== undefined && others.length ? <span className="small muted hl-also">also under</span> : null}
          <TagList tags={others} vocabulary={vocabulary} />
        </div>
      ) : null}
      <footer className="hl-foot small">
        <span className="hl-by">
          {item.author.kind === "agent" ? <span className="badge badge-outline agent-badge">agent</span> : <Avatar login={item.author.login} url={item.author.avatar_url} />}
          <strong>{item.author.login}</strong>
          {item.via ? <span className="muted"> via {item.via}</span> : null}
          <time className="muted" dateTime={item.created_at} title={formatDate(item.created_at)}>
            {" · "}
            {timeAgo(item.created_at)}
          </time>
        </span>
        {onOpen ? (
          <a
            href={href}
            className="mono hl-place"
            onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onOpen(item);
            }}
            title="Go to this message"
          >
            {item.branch_key} {item.seq_to !== item.seq_from ? `#${item.seq_from}–${item.seq_to}` : `#${item.seq_from}`}
          </a>
        ) : (
          // the cell, then the branch and its messages as one unit: a narrow card wraps between the two, never
          // leaving "#2–3" alone on a line away from its branch
          <span className="mono small muted hl-where">
            {item.scenario} / {item.condition} / epoch {item.epoch} ·{" "}
            <span className="nowrap">
              {item.branch_key} {seqLabel(item)}
            </span>
          </span>
        )}
      </footer>
      {canEdit || waiting || !onOpen ? (
        <div className="hl-actions">
          {/* the board's way to the message: its range selected in the transcript */}
          {!onOpen ? (
            <Link to={href} className="hl-place hl-open" title={`Open ${place} in its transcript`} aria-label={`Open in transcript: ${place}`}>
              Open in transcript
            </Link>
          ) : null}
          {waiting && me ? (
            // the two answers to a proposal: the same kind and size, side by side (40 px on phones); quiet text
            // buttons on a compact card
            <div className="hl-decide" role="group" aria-label="Is this proposal right?">
              <Button variant={compact ? "ghost" : "secondary"} size="sm" disabled={busy} onClick={() => act(() => api.confirmHighlight(item.id))} title="It counts on the board once confirmed" aria-label={`Confirm the highlight on ${place}`}>
                Confirm
              </Button>
              <Button variant={compact ? "ghost" : "secondary"} size="sm" disabled={busy} onClick={() => act(() => api.rejectHighlight(item.id))} title="It leaves the waiting list and stays on record" aria-label={`Not right: the highlight on ${place}`}>
                Not right
              </Button>
            </div>
          ) : null}
          {canEdit && onEdit ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onEdit(item)} aria-label={`Edit the highlight on ${place}`}>
              Edit
            </Button>
          ) : null}
          {canEdit ? (
            <Button size="sm" variant="danger-ghost" disabled={busy} onClick={remove} aria-label={`Delete the highlight on ${place}`}>
              Delete
            </Button>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p className="error-text small" role="alert">
          {error}
        </p>
      ) : null}
    </article>
  );
}

export type HighlightDraft = Omit<HighlightCreate, "tags" | "note"> & { place: string };

/** What the API takes from a draft: everything but `place`, which only the dialog shows. */
function createBody({ sample_id, branch_key, seq_from, seq_to, quote, quote_start, quote_end }: HighlightDraft): HighlightCreate {
  return { sample_id, branch_key, seq_from, seq_to, quote, quote_start, quote_end };
}

/** Where a highlight is ("release_team / l1 / epoch 1 · branch-1 #3"): each part kept whole, so a line wraps
 * between the parts and never inside an identifier such as branch-1. */
function PlaceLabel({ place }: { place: string }) {
  const parts = place.split(" · ").map((part) => part.split(" / "));
  return (
    <span className="mono hl-place">
      {parts.map((group, i) => (
        <Fragment key={i}>
          {i ? " · " : null}
          {group.map((part, k) => (
            <Fragment key={k}>
              {k ? " / " : null}
              <span className="hl-place-part">{part}</span>
            </Fragment>
          ))}
        </Fragment>
      ))}
    </span>
  );
}

/**
 * The modal that saves a new highlight (`draft`) or edits one (`editing`). Ctrl/Cmd+Enter saves, Escape
 * closes; focus goes back where it was.
 */
export function HighlightDialog({ project, draft, editing, onClose, onSaved }: { project: string; draft?: HighlightDraft; editing?: Highlight; onClose: () => void; onSaved: (h: Highlight) => void }) {
  const formId = useId();
  const tagsId = useId();
  const noteId = useId();
  const tags = useProjectTags(project);
  // closed first, so focus goes back to what opened it; then saved or cancelled, which unmounts it
  const done = useCloseThen<Highlight | null>((saved) => (saved ? onSaved(saved) : onClose()));
  const [chosen, setChosenState] = useState<string[]>(editing?.tags ?? []);
  // what `save` sends: a tag added by the same key press that saves (Ctrl/Cmd+Enter) is in it before re-render
  const chosenNow = useRef(chosen);
  const setChosen = (next: string[]) => {
    chosenNow.current = next;
    setChosenState(next);
  };
  const [note, setNote] = useState(editing?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // after the dialog has opened (and focused its first control): start in the tags
  useEffect(() => {
    document.getElementById(tagsId)?.focus();
  }, [tagsId]);
  const quote = editing?.quote ?? draft?.quote ?? "";
  const place = editing ? placeLabel(editing) : (draft?.place ?? "");
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const tagged = chosenNow.current;
      const saved = editing ? await api.patchHighlight(editing.id, { tags: tagged, note: note.trim() }) : await api.createHighlight({ ...createBody(draft!), tags: tagged, note: note.trim() });
      forgetProjectTags(project);
      done.close(saved);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={done.open}
      onClose={() => done.close(null)}
      title={editing ? "Edit highlight" : "New highlight"}
      subtitle={<PlaceLabel place={place} />}
      icon="highlighter"
      className="hl-dialog"
      hint={
        <span className="hide-sm">
          <Kbd>{chord("Enter")}</Kbd> to save
        </span>
      }
      footer={
        <>
          <Button variant="ghost" onClick={() => done.close(null)}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={busy}>
            {editing ? "Save changes" : "Save highlight"}
          </Button>
        </>
      }
    >
      <form id={formId} className="hl-dialog-body" onSubmit={save} onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && void save()}>
        <blockquote className="hl-quote hl-dialog-quote">{quote || <span className="muted">The start of the message is quoted.</span>}</blockquote>
        <label className="form-label" htmlFor={tagsId}>
          Tags
        </label>
        <TagInput id={tagsId} value={chosen} onChange={setChosen} vocabulary={tags.data ?? []} />
        <label className="form-label" htmlFor={noteId}>
          Note
        </label>
        <textarea id={noteId} rows={3} maxLength={MAX_NOTE} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why it matters, what to check next…" />
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
