import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, type Comment } from "../../api";
import { useMe } from "../../hooks";
import { formatDate, timeAgo } from "../../lib/format";
import type { Citation } from "../../lib/markdown";
import { turnWhere } from "../../lib/agents";
import { authorName, canChangeComment } from "../../lib/threads";
import { copyFailed, copyText } from "../CopyButton";
import { Avatar, Icon, Markdown, OverflowMenu, useConfirm, useToast, type MenuEntry } from "../ui";
import { Composer } from "./Composer";

/** Escape inside an open menu closes the menu only, not the side panel around it (the panel closes on any
 * Escape it receives that nothing handled). */
export function keepEscape(e: KeyboardEvent): void {
  if (e.key === "Escape" && e.target instanceof Element && e.target.closest("details[open]")) e.preventDefault();
}

/** A comment's time: relative, the full date in its title. */
export function When({ at }: { at: string }) {
  return (
    <time className="comment-time" dateTime={at} title={formatDate(at)}>
      {timeAgo(at)}
    </time>
  );
}

/** Whether the viewer asked for less motion (a fold's scroll back is then a jump). */
const still = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A long comment cut at a line (§2.4 item 4): taller than 24 rendered lines (an agent's answer: 40), it shows
 * that many, the last lines fading out, and "Show more" under it; "Show less", at the same place under the
 * whole text, folds it again and, when the text's top has scrolled out of view, brings it back.
 */
export function Fold({ lines, children }: { lines: 24 | 40; children: ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [all, setAll] = useState(false);
  const folded = useRef(false);
  // measured after every render (the text or the width may have changed); setLong bails out on the same value
  // eslint-disable-next-line react-hooks/exhaustive-deps -- no deps on purpose, see above
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || all) return;
    setLong(el.scrollHeight > el.clientHeight + 1);
  });
  // after "Show less": the text's top back in view, when it went above the scroller's top
  useLayoutEffect(() => {
    if (all || !folded.current) return;
    folded.current = false;
    const el = wrap.current;
    if (!el) return;
    const scroller = el.closest(".side-panel-body, .sheet-body");
    const top = scroller ? scroller.getBoundingClientRect().top : 0;
    if (el.getBoundingClientRect().top < top) el.scrollIntoView({ block: "start", behavior: still() ? "auto" : "smooth" });
  }, [all]);
  const cut = !all || !long;
  return (
    <div ref={wrap} className="comment-fold-wrap">
      <div ref={box} className={cut ? `comment-fold is-cut lines-${lines}${long ? " is-long" : ""}` : "comment-fold"}>
        {children}
      </div>
      {long ? (
        <button
          type="button"
          className="thread-button comment-fold-toggle"
          aria-expanded={all}
          onClick={() => {
            folded.current = all;
            setAll(!all);
          }}
        >
          {all ? "Show less" : "Show more"}
          <Icon name="chevron-down" size={14} />
        </button>
      ) : null}
    </div>
  );
}

/** cosmos's own comment (auto-triage): one muted mark line, no body. */
export function SystemMark({ comment }: { comment: Comment }) {
  const agent = comment.mentions?.find((m) => m.kind === "agent");
  return (
    <p className="thread-mark thread-mark-system">
      Run ready
      {agent ? (
        <>
          {" · "}
          <span className="mention-chip mention-agent">@{agent.handle}</span>
        </>
      ) : null}
      {" · auto-triage · "}
      <When at={comment.created_at} />
    </p>
  );
}

/**
 * What a comment's "More" menu does, shared by a comment and an agent's turn: copy a text with a toast, and
 * "Delete…" behind the confirm ("Delete this comment?").
 */
export function useCommentActions(comment: Pick<Comment, "id">, onChanged: () => void, onDeleted?: (id: number) => void) {
  const toast = useToast();
  const confirm = useConfirm();
  const copy = async (text: string) => {
    if (await copyText(text)) toast("Copied");
    else toast(copyFailed(text));
  };
  const remove = async () => {
    if (!(await confirm({ title: "Delete this comment?", confirmLabel: "Delete", danger: true }))) return;
    try {
      await api.deleteComment(comment.id);
      onDeleted?.(comment.id);
      onChanged();
    } catch (e) {
      toast({ message: e instanceof Error ? e.message : String(e), tone: "danger" });
    }
  };
  const deleteEntry: MenuEntry = { label: "Delete…", icon: "trash", danger: true, onSelect: () => void remove() };
  return { copy, deleteEntry };
}

/** A comment's "More" menu (⋯); nothing when it has no items. */
export function CommentMore({ items, name }: { items: MenuEntry[]; name: string }) {
  if (!items.length) return null;
  return (
    <span className="comment-more-wrap" onKeyDown={keepEscape}>
      <OverflowMenu items={items} label={`More actions on ${name}'s comment`} className="comment-more" />
    </span>
  );
}

/**
 * A person's comment (docs/specs/15 §2.4): avatar, login, time, "(edited)", "via <app>"; "in reply to <name>"
 * when it answers a comment that is not directly above; the body as Markdown; and a "More" menu (Copy link,
 * Edit and Delete… for whoever may change it; "Copy text" only in an ask). An agent's comment outside a turn
 * has the agent tile, the `agent` badge and the turn head's line: @handle, model, who runs it, "via <app>".
 */
export function CommentItem({
  comment,
  replyTo,
  project,
  readOnly = false,
  menu = "thread",
  link,
  onChanged,
  onDeleted,
  onCitation,
}: {
  comment: Comment;
  /** The name of the comment it answers, when that one is not directly above. */
  replyTo?: string;
  project: string | undefined;
  readOnly?: boolean;
  /** An ask's question has "Copy text" only. */
  menu?: "thread" | "ask";
  /** The comment's own link (Copy link). */
  link?: string;
  onChanged: () => void;
  onDeleted?: (id: number) => void;
  onCitation?: (c: Citation) => boolean;
}) {
  const me = useMe();
  const [editing, setEditing] = useState(false);
  const name = authorName(comment.author);
  const agent = comment.author.kind === "agent" ? comment.author : null;
  const mayChange = !readOnly && menu === "thread" && canChangeComment(me, comment, project);
  const actions = useCommentActions(comment, onChanged, onDeleted);
  const items: MenuEntry[] =
    menu === "ask"
      ? [{ label: "Copy text", icon: "copy", onSelect: () => void actions.copy(comment.body) }]
      : [
          ...(link ? [{ label: "Copy link", icon: "link" as const, onSelect: () => void actions.copy(link) }] : []),
          ...(mayChange ? [{ label: "Edit", onSelect: () => setEditing(true) }, actions.deleteEntry] : []),
        ];
  const via = comment.via && comment.via !== "cosmos" ? <span className="comment-via">via {comment.via}</span> : null;
  // an agent's comment outside a turn keeps the turn head's facts on a second line, which takes "via": the
  // handle people type (when the name differs), its model and who runs it
  const meta = [
    agent && agent.display_name && agent.display_name !== agent.handle ? `@${agent.handle}` : "",
    agent ? turnWhere(agent, null, me?.login) : "",
    replyTo ? `in reply to ${replyTo}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <article className={agent ? "comment comment-agent" : "comment"} id={`comment-${comment.id}`} tabIndex={-1} aria-label={`${name}'s comment`}>
      {readOnly ? null : <span className="comment-avatar">{agent ? <Avatar kind="agent" handle={agent.handle} name={name} src={agent.avatar_url} size={28} /> : <Avatar kind="user" login={comment.author.login} src={comment.author.avatar_url} size={28} />}</span>}
      <div className="comment-main">
        <div className="comment-head">
          <strong className="comment-author" title={agent ? `@${agent.handle}` : undefined}>
            {name}
          </strong>
          {agent ? <span className="badge-agent">agent</span> : null}
          <When at={comment.created_at} />
          {comment.edited_at ? <span className="comment-edited">(edited)</span> : null}
          {agent ? null : via}
          {readOnly ? null : <CommentMore items={items} name={name} />}
        </div>
        {meta ? (
          <p className="comment-meta">
            {meta}
            {agent && via ? <> {via}</> : null}
          </p>
        ) : null}
        {editing ? (
          <Composer
            destination={{
              kind: "edit",
              label: "Edit comment",
              placeholder: "",
              mentions: true,
              project,
              send: async (body) => {
                await api.editComment(comment.id, body);
              },
            }}
            draftKey={`edit:${comment.id}`}
            initial={comment.body}
            submitLabel="Save"
            autoFocus
            onCancel={() => setEditing(false)}
            onSent={() => {
              setEditing(false);
              onChanged();
            }}
          />
        ) : (
          <Fold lines={24}>
            <Markdown text={comment.body} mentions={comment.mentions} onCitation={onCitation} />
          </Fold>
        )}
      </div>
    </article>
  );
}
