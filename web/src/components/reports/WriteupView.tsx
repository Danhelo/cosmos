// The write-up page's article (docs/specs/16 §2.3): any Markdown document cosmos serves (the study's write-up,
// an uploaded `.md`, a page) as a page with a byline, the harness's facts in place of its own part, each block
// beside its margin of checks, and the threads on blocks that a newer version no longer has. Blocks are selected
// by a click, by `#b-{anchor}` in the address or with `j` and `k`; the selected block's `Comment` and `Copy link`
// controls sit at the top of its margin. The article carries `data-reading`: the sky stays still beside it.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import type { Block, PageDoc, ReportAuthor, ReportDoc } from "../../api";
import { useShare } from "../../hooks";
import { usePaletteActions, type PaletteAction } from "../../lib/palette";
import { checksLine } from "../../lib/reports";
import type { OutlineEntry } from "../../lib/outline";
import { scrollRestoring } from "../../lib/scrollMemory";
import { blockNotes, docBase, hasMargin, hashBlock, shownBlocks, stepBlock, withoutChecks } from "../../lib/writeup";
import { copyFailed, copyText } from "../CopyButton";
import { PrintedTime } from "../Print";
import { useShortcuts } from "../Shortcuts";
import { openThread } from "../threads/store";
import { Avatar, Badge, Callout, cx, DisplayText, Icon, Markdown, useToast } from "../ui";
import { DocOutline } from "./DocOutline";
import { MarginNotes } from "./MarginNotes";
import { ReportBlock, type BlockContext } from "./ReportBlock";

/** At most this many blocks come from the server (a 1 MB file). */
const MAX_BLOCKS = 5000;

// ------------------------------------------------------------------ the selected block

/** The one landing of a row (`#b-` arrival, `j` and `k`, the outline): its top a third of the way down, with an
 * instant scroll; `ifHidden` only when it is off screen; `focus` without scrolling again. */
export function landRow(id: string, { focus = false, ifHidden = false }: { focus?: boolean; ifHidden?: boolean } = {}): void {
  const row = document.getElementById(`b-${id}`);
  if (!row) return;
  if (focus) row.focus({ preventScroll: true });
  const box = row.getBoundingClientRect();
  if (ifHidden && box.top >= 0 && box.bottom <= window.innerHeight) return;
  window.scrollTo({ top: Math.max(0, box.top + window.scrollY - window.innerHeight / 3) });
}

export interface BlockSelection {
  selected: string | null;
  /** Selects a block (null: none) and writes `#b-{anchor}` with replaceState, without scrolling. */
  select: (id: string | null) => void;
  /** A number that changes each time `Comment` asks for the selected block's reply box. */
  compose: number;
  /** Selects the block and asks for its reply box. */
  comment: (id: string) => void;
}

/** The address with `#b-{anchor}` (or none), as a link to copy. */
export function blockLink(id: string | null): string {
  const { origin, pathname, search } = window.location;
  return `${origin}${pathname}${search}${id ? `#b-${encodeURIComponent(id)}` : ""}`;
}

/** The selected block lives in the address's hash (`#b-{anchor}`); a link that changes it selects that block. */
export function useBlockSelection(): BlockSelection & { fromAddress: string | null } {
  const { hash } = useLocation();
  const fromAddress = hashBlock(hash);
  const [selected, setSelected] = useState<string | null>(fromAddress);
  const [compose, setCompose] = useState(0);
  useEffect(() => setSelected(fromAddress), [fromAddress]);
  const select = useCallback((id: string | null) => {
    setSelected(id);
    try {
      // the router keeps its own state in history.state: keep it
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, "", `${pathname}${search}${id ? `#b-${encodeURIComponent(id)}` : ""}`);
    } catch {
      // the address keeps its old hash
    }
  }, []);
  const comment = useCallback(
    (id: string) => {
      select(id);
      setCompose((n) => n + 1);
    },
    [select],
  );
  return { selected, select, compose, comment, fromAddress };
}

// ------------------------------------------------------------------ the byline

/** The auditor's mark: `L2` on the auditor's colours. */
function AuditorMark() {
  return (
    <span className="writeup-auditor-mark" aria-hidden="true">
      L2
    </span>
  );
}

function PageAuthor({ author }: { author: ReportAuthor }) {
  if (author.kind === "agent") {
    return (
      <>
        <Avatar kind="agent" handle={author.handle} name={author.display_name} />
        <span>
          Written by <span className="writeup-byline-who writeup-byline-agent">{author.display_name}</span>
        </span>
        <Badge variant="outline" size="sm">
          agent
        </Badge>
        {author.owner ? <span>run by {author.owner}</span> : null}
      </>
    );
  }
  const login = author.kind === "user" || author.kind === "uploader" ? (author.login ?? "a former member") : "the auditor";
  return (
    <>
      <Avatar kind="user" login={login} src={author.kind === "user" ? author.avatar_url : null} />
      <span>
        Written by <span className="writeup-byline-who">{login}</span>
      </span>
    </>
  );
}

/** The byline row: who wrote it, where it is, when; a draft's badge; on the right, what cosmos checked. */
function Byline({ doc, page }: { doc: ReportDoc; page?: Pick<PageDoc, "edited_by" | "version" | "updated_at" | "created_at"> }) {
  const checks = checksLine(doc);
  const auditor = doc.author.kind === "auditor" || doc.author.kind === "harness";
  const path = "path" in doc.source ? doc.source.path : null;
  let who: ReactNode;
  if (page) {
    const edited = page.edited_by ? (
      <>
        {" "}
        · edited by {page.edited_by.login} <PrintedTime at={page.updated_at} />
      </>
    ) : page.version > 1 ? (
      <>
        {" "}
        · edited <PrintedTime at={page.updated_at} />
      </>
    ) : null;
    who = (
      <>
        <PageAuthor author={doc.author} />
        <span>
          · page · <PrintedTime at={page.created_at} />
          {edited}
        </span>
      </>
    );
  } else if (auditor) {
    who = (
      <>
        <AuditorMark />
        <span>
          <span className="writeup-byline-who">Written by the auditor</span> · {path} · <PrintedTime at={doc.created_at} />
        </span>
        {doc.final === false ? (
          <Badge tone="notice" variant="outline" size="sm">
            Draft
          </Badge>
        ) : null}
      </>
    );
  } else {
    const login = doc.author.kind === "uploader" || doc.author.kind === "user" ? doc.author.login : null;
    who = (
      <span>
        {login ? `Uploaded by ${login}` : "Uploaded"} · {path} · <PrintedTime at={doc.created_at} />
      </span>
    );
  }
  return (
    <div className="writeup-byline">
      {who}
      {checks ? <span className="writeup-checks num">{checks}</span> : null}
    </div>
  );
}

/** The audit's question, from the brief, as its own section above the facts: its paragraphs and lists kept. */
function AuditQuestion({ question }: { question: string }) {
  return (
    <section className="writeup-question" aria-labelledby="writeup-question-label">
      <p id="writeup-question-label" className="writeup-facts-head writeup-facts-label">
        Question
      </p>
      <Markdown text={question} />
    </section>
  );
}

/** The harness's facts, in place of its own part of writeup.md: sans, never serif (the harness is not a person). */
function AuditFacts({ facts }: { facts: NonNullable<ReportDoc["facts"]> }) {
  if (!facts.length) return null;
  return (
    <section className="writeup-facts" aria-labelledby="writeup-facts-label">
      <p className="writeup-facts-head">
        <span id="writeup-facts-label" className="writeup-facts-label">
          Audit facts
        </span>
        <span>from the audit harness</span>
      </p>
      <div className="table-wrap">
        <table className="table writeup-facts-table">
          <tbody>
            {facts.map((f, i) => (
              <tr key={i}>
                <th scope="row">{f.name}</th>
                <td>{f.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ a block's row

/** `Copy link to this block`: an icon button whose icon shows a check for a moment. */
function CopyBlockLink({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="writeup-control writeup-control-icon"
      aria-label="Copy link to this block"
      title="Copy link to this block"
      onClick={async () => {
        const link = blockLink(id);
        if (!(await copyText(link))) {
          toast(copyFailed(link));
          return;
        }
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1500);
      }}
    >
      <Icon name={copied ? "check" : "link"} size={14} />
    </button>
  );
}

/** The selected (or pointed-at) block's two controls, at the top of its margin. */
export function BlockControls({ id, canComment, onComment }: { id: string; canComment: boolean; onComment: () => void }) {
  return (
    <div className="writeup-controls">
      {canComment ? (
        <button type="button" className="writeup-control" onClick={onComment}>
          <Icon name="comment" size={14} />
          Comment
        </button>
      ) : null}
      <CopyBlockLink id={id} />
    </div>
  );
}

export const INTERACTIVE = "a, button, summary, input, textarea, select, label, [role='button']";

// ------------------------------------------------------------------ the article

export interface WriteupViewProps {
  doc: ReportDoc;
  selection: BlockSelection & { fromAddress: string | null };
  /** People who may comment (members): `Comment` and `c`. */
  canComment: boolean;
  /** Where `Comment` goes when the rail is not showing: the side panel's thread (spec 14's openPanel). */
  onCommentAway?: (id: string) => void;
  /** Where a margin note's thread line goes when the rail is not showing: the side panel's thread, to read. */
  onThreadAway?: (id: string) => void;
  /** Whether the rail shows the selected block's thread here. */
  railShowing: boolean;
  /** A page's edit facts, for its byline. */
  page?: Pick<PageDoc, "edited_by" | "version" | "updated_at" | "created_at">;
  /** Blocks to show instead of the document's own (the image view's one block). */
  blocks?: Block[];
  /** Hides the byline row (the image view has its own). */
  bare?: boolean;
  /** The document's outline, drawn as a fold at the top where the rail does not hold it. */
  outline?: OutlineEntry[];
  className?: string;
}

export function WriteupView({ doc, selection, canComment, onCommentAway, onThreadAway, railShowing, page, blocks: given, bare = false, outline, className }: WriteupViewProps) {
  // while runs of the study still parse, no margin note compares the text with the logs
  const blocks = useMemo(() => {
    const shown = given ?? shownBlocks(doc);
    return doc.pending > 0 ? withoutChecks(shown) : shown;
  }, [given, doc]);
  const ids = useMemo(() => blocks.map((b) => b.id), [blocks]);
  const margin = useMemo(() => hasMargin(blocks), [blocks]);
  const ctx = useMemo<BlockContext>(() => ({ refs: doc.refs, base: docBase(doc) }), [doc]);
  const article = useRef<HTMLElement>(null);
  const { selected, select, comment } = selection;

  const commentOn = useCallback(
    (id: string) => {
      if (!canComment) return;
      if (railShowing || !onCommentAway) comment(id);
      else {
        select(id);
        onCommentAway(id);
      }
    },
    [canComment, railShowing, onCommentAway, comment, select],
  );

  // `#b-{anchor}` on arrival (or a link to another block of this page): that block, a third of the way down
  const fromAddress = selection.fromAddress;
  useLayoutEffect(() => {
    if (fromAddress && !scrollRestoring()) landRow(fromAddress);
  }, [fromAddress, ids]);

  const move = (delta: 1 | -1) => {
    const active = document.activeElement;
    if (active && active !== document.body && !article.current?.contains(active)) return;
    const next = stepBlock(ids, selected, delta);
    if (!next) return;
    select(next);
    landRow(next, { focus: true, ifHidden: true });
  };
  useShortcuts({
    "message.next": () => move(1),
    "message.prev": () => move(-1),
    ...(canComment
      ? {
          comment: () => {
            if (selected) commentOn(selected);
          },
        }
      : {}),
  });

  const palette: PaletteAction[] = selected
    ? [
        ...(canComment ? [{ id: "report.block.comment", label: "Comment on this block", icon: "comment" as const, run: () => commentOn(selected) }] : []),
        {
          id: "report.block.link",
          label: "Copy link to this block",
          icon: "link" as const,
          run: () => {
            void copyText(blockLink(selected));
          },
        },
      ]
    : [];
  usePaletteActions(palette);

  const onRowClick = (id: string) => (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest(INTERACTIVE)) return;
    // a selection of text is a reading gesture, not a click on the block
    if (window.getSelection()?.toString()) return;
    select(id);
  };

  return (
    <article ref={article} className={cx("writeup prose prose-lg", !margin && "writeup-no-margin", className)} data-reading="">
      {bare ? null : <Byline doc={doc} page={page} />}
      {bare || !doc.question ? null : <AuditQuestion question={doc.question} />}
      {bare || !doc.facts ? null : <AuditFacts facts={doc.facts} />}
      {doc.warnings.length ? (
        <p className="writeup-warnings">
          {doc.warnings.map((w, i) => (
            <span key={i}>{w}</span>
          ))}
        </p>
      ) : null}
      {outline?.length && !bare ? <DocOutline entries={outline} rows={ids} fold /> : null}
      {doc.total_blocks > doc.blocks.length && doc.blocks.length >= MAX_BLOCKS ? (
        <Callout tone="notice" className="writeup-cut">
          First {MAX_BLOCKS.toLocaleString("en-US")} of {doc.total_blocks.toLocaleString("en-US")} blocks shown
        </Callout>
      ) : null}
      {blocks.map((b) => {
        const isSelected = b.id === selected;
        const notes = margin ? blockNotes(b).length > 0 : false;
        return (
          <div key={b.id} id={`b-${b.id}`} tabIndex={-1} className={cx("writeup-row", `writeup-row-${b.kind}`, isSelected && "writeup-selected", notes && "has-notes")} onClick={onRowClick(b.id)}>
            <div className="writeup-block">
              <ReportBlock block={b} ctx={ctx} />
            </div>
            <div className={cx("writeup-margin", b.kind === "figure" && "writeup-margin-figure")}>
              <BlockControls id={b.id} canComment={canComment} onComment={() => commentOn(b.id)} />
              <MarginNotes
                block={b}
                onSelect={() => {
                  select(b.id);
                  if (!railShowing && onThreadAway) onThreadAway(b.id);
                }}
              />
            </div>
          </div>
        );
      })}
      {doc.orphans.length ? (
        <section className="orphan-threads" aria-labelledby="orphan-threads-label">
          <h2 id="orphan-threads-label" className="orphan-threads-label">
            Threads on removed blocks
          </h2>
          <ul>
            {doc.orphans.map((o) => (
              <li key={o.comment_target_id} className="orphan-thread">
                <blockquote className={o.kind === "heading" ? "serif" : undefined}>{o.kind === "heading" ? <DisplayText text={o.excerpt} /> : o.excerpt}</blockquote>
                <OrphanLink targetId={o.comment_target_id} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

/** An orphan's thread: it opens in the side panel's Threads tab (a share link has no panel: its excerpt only). */
function OrphanLink({ targetId }: { targetId: string }) {
  const share = useShare();
  if (share) return null;
  return (
    <button type="button" className="orphan-thread-link" onClick={() => openThread({ target_type: "block", target_id: targetId })}>
      Open the thread
    </button>
  );
}
