import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, type Comment } from "../../api";
import { useMe } from "../../hooks";
import { formatDate, timeAgo } from "../../lib/format";
import type { Citation } from "../../lib/markdown";
import { authorName, canChangeComment } from "../../lib/threads";
import { copyFailed, copyText } from "../CopyButton";
import { Avatar, Markdown, OverflowMenu, useConfirm, useToast, type MenuEntry } from "../ui";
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

/**
 * A long comment cut at a line with no fade (§2.4 item 4): taller than 24 rendered lines (an agent's answer:
 * 40), it shows that many and "Show all"; "Show less" folds it again.
 */
export function Fold({ lines, children }: { lines: 24 | 40; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [all, setAll] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || all) return;
    setLong(el.scrollHeight > el.clientHeight + 1);
  });
  return (
    <>
      <div ref={box} className={long && all ? "comment-fold" : `comment-fold is-cut lines-${lines}`}>
        {children}
      </div>
      {long ? (
        <button type="button" className="thread-button comment-fold-toggle" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show all"}
        </button>
      ) : null}
    </>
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
 * A person's comment (docs/specs/15 §2.4): avatar, login, time, "(edited)", "via <app>"; "in reply to <name>"
 * when it answers a comment that is not directly above; the body as Markdown; and a "More" menu (Copy link,
 * Edit and Delete… for whoever may change it; "Copy text" only in an ask). An agent's comment outside a turn
 * has the agent tile.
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
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const name = authorName(comment.author);
  const agent = comment.author.kind === "agent" ? comment.author : null;
  const mayChange = !readOnly && menu === "thread" && canChangeComment(me, comment, project);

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
  const items: MenuEntry[] =
    menu === "ask"
      ? [{ label: "Copy text", icon: "copy", onSelect: () => void copy(comment.body) }]
      : [
          ...(link ? [{ label: "Copy link", icon: "link" as const, onSelect: () => void copy(link) }] : []),
          ...(mayChange
            ? [
                { label: "Edit", onSelect: () => setEditing(true) },
                { label: "Delete…", icon: "trash" as const, danger: true, onSelect: () => void remove() },
              ]
            : []),
        ];

  return (
    <article className={agent ? "comment comment-agent" : "comment"} id={`comment-${comment.id}`} tabIndex={-1} aria-label={`${name}'s comment`}>
      {readOnly ? null : <span className="comment-avatar">{agent ? <Avatar kind="agent" handle={agent.handle} name={name} src={agent.avatar_url} size={28} /> : <Avatar kind="user" login={comment.author.login} src={comment.author.avatar_url} size={28} />}</span>}
      <div className="comment-main">
        <div className="comment-head">
          <strong className="comment-author" title={agent ? `@${agent.handle}` : undefined}>
            {name}
          </strong>
          <When at={comment.created_at} />
          {comment.edited_at ? <span className="comment-edited">(edited)</span> : null}
          {comment.via && comment.via !== "cosmos" && !agent ? <span className="comment-via">via {comment.via}</span> : null}
          {readOnly || !items.length ? null : (
            <span className="comment-more-wrap" onKeyDown={keepEscape}>
              <OverflowMenu items={items} label={`More actions on ${name}'s comment`} className="comment-more" />
            </span>
          )}
        </div>
        {replyTo ? <p className="comment-meta">in reply to {replyTo}</p> : null}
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
