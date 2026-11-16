// Blind review's evidence, shaped by the claim (spec 17 §2.10): the runs of each side as dots (`runs`), the
// quoted posts in their transcript context with earlier posts by another author (`quote`), or the citations
// alone (`citations`). Nothing here shows a verdict, a recount outcome, a p value or anyone's answer. Post text is
// uploaded text: it renders as React text, split at the server's marks.
import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { EvidencePost, EvidenceRun, QuoteEvidence, ReviewCitation, ReviewClaim, RunsEvidence } from "../../api";
import { AuthorChip } from "../../components/MessageCard";
import { Badge, Button, cx } from "../../components/ui";
import { dotFacts, dotLabel, legend, markedPieces, rowCount } from "../../lib/review";
import { CitationChips } from "./ClaimParts";

/** More than this many earlier posts: the first ones and `and {n} more`. */
const EARLIER_SHOWN = 10;

const framePath = (slug: string, sample: number, idx: number) => `/studies/${encodeURIComponent(slug)}/review/samples/${sample}?claim=${idx}`;

/** The evidence of one claim, in the shape the server chose. */
export function Evidence({ slug, claim }: { slug: string; claim: ReviewClaim }) {
  const evidence = claim.evidence;
  if (evidence.shape === "runs") return <RunsPanel slug={slug} idx={claim.idx} evidence={evidence} citations={claim.citations} />;
  if (evidence.shape === "quote") return <QuotePanels slug={slug} idx={claim.idx} evidence={evidence} citations={claim.citations} />;
  return <CitationsPanel citations={claim.citations} />;
}

/** `What the auditor cited` and the compact chips, under a panel's hairline. */
function CitedFooter({ citations }: { citations: ReviewCitation[] }) {
  if (!citations.length) return null;
  return (
    <div className="evidence-cited">
      <span className="evidence-cited-label">What the auditor cited</span>
      <CitationChips citations={citations} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- runs

function RunsPanel({ slug, idx, evidence, citations }: { slug: string; idx: number; evidence: RunsEvidence; citations: ReviewCitation[] }) {
  const [facts, setFacts] = useState("");
  return (
    <section className="review-evidence evidence-runs" aria-label="The runs behind this claim">
      <div className="evidence-head">
        <span className="evidence-title">The runs, one dot each</span>
        <span className="evidence-legend">
          {legend(evidence).map((piece, i) =>
            piece.mono ? (
              <span key={i} className="mono">
                {piece.text}
              </span>
            ) : (
              piece.text
            ),
          )}
        </span>
      </div>
      <div className="evidence-rows">
        {evidence.sides.map((side, i) => (
          <DotRow key={`${i}-${side.variant}`} slug={slug} idx={idx} side={side} second={i === 1} measure={evidence.measure} onFacts={setFacts} />
        ))}
      </div>
      <p className="evidence-facts mono" aria-live="off">
        {facts}
      </p>
      <CitedFooter citations={citations} />
    </section>
  );
}

/** One side's runs: the variant, its dots (one tab stop; arrows, Home and End move along the row) and its count,
 * whose pieces stand on lines of their own on wide screens, where the `·` between them is not shown (it stays in
 * the text). */
function DotRow({ slug, idx, side, second, measure, onFacts }: { slug: string; idx: number; side: RunsEvidence["sides"][number]; second: boolean; measure: string; onFacts: (text: string) => void }) {
  const [active, setActive] = useState(0);
  const dots = useRef<(HTMLAnchorElement | null)[]>([]);
  const move = (event: KeyboardEvent<HTMLAnchorElement>, at: number) => {
    const last = side.runs.length - 1;
    const to = event.key === "ArrowRight" ? Math.min(at + 1, last) : event.key === "ArrowLeft" ? Math.max(at - 1, 0) : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (to === null) return;
    event.preventDefault();
    setActive(to);
    dots.current[to]?.focus();
  };
  const show = (run: EvidenceRun) => onFacts(dotFacts(side.variant, measure, run));
  return (
    <div className={cx("evidence-row", second && "evidence-row-b")}>
      <span className="evidence-variant mono" title={side.variant}>
        {side.variant}
      </span>
      <span className="evidence-dots">
        {side.runs.map((run, i) => (
          <Link
            key={`${run.run.slug}-${run.sample}-${run.epoch}-${i}`}
            ref={(el) => {
              dots.current[i] = el;
            }}
            to={framePath(slug, run.sample, idx)}
            className={cx("evidence-dot", run.hit === true && "evidence-dot-hit", run.value === null && "evidence-dot-none")}
            aria-label={dotLabel(side.variant, run)}
            tabIndex={i === Math.min(active, side.runs.length - 1) ? 0 : -1}
            onKeyDown={(e) => move(e, i)}
            onFocus={() => {
              setActive(i);
              show(run);
            }}
            onBlur={() => onFacts("")}
            onMouseEnter={() => show(run)}
            onMouseLeave={() => onFacts("")}
          />
        ))}
      </span>
      <span className="evidence-count num mono">
        {rowCount(side.runs)
          .split(" · ")
          .map((part, i, parts) => (
            <Fragment key={i}>
              {i ? " " : null}
              <span className="evidence-count-part">
                {part}
                {i < parts.length - 1 ? <span className="evidence-count-sep"> ·</span> : null}
              </span>
            </Fragment>
          ))}
      </span>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- quote

/** A post's text, the quoted words in `mark`, with `…` where the server cut it. */
function PostText({ post }: { post: Pick<EvidencePost, "content" | "marks" | "cut"> }) {
  return (
    <>
      {post.cut[0] ? "…" : null}
      {markedPieces(post.content, post.marks).map((piece, i) => (piece.marked ? <mark key={i}>{piece.text}</mark> : piece.text))}
      {post.cut[1] ? "…" : null}
    </>
  );
}

/** Text clamped to a few lines, with `More` when it is longer. */
function Clamped({ lines, className, children }: { lines: 2 | 4; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [open, children]);
  return (
    <>
      <p ref={ref} className={cx("quote-text", !open && `quote-clamp-${lines}`, className)}>
        {children}
      </p>
      {long && !open ? (
        <Button variant="ghost" size="sm" className="quote-more" onClick={() => setOpen(true)}>
          More
        </Button>
      ) : null}
    </>
  );
}

function PostHead({ post }: { post: Pick<EvidencePost, "author" | "post" | "seq" | "channel"> }) {
  return (
    <span className="quote-post-head">
      {post.author ? <AuthorChip author={post.author} /> : null}
      <span className="mono">post {post.post ?? post.seq}</span>
      {post.channel ? <span className="mono">#{post.channel}</span> : null}
    </span>
  );
}

function QuoteCard({ slug, idx, item, citations }: { slug: string; idx: number; item: QuoteEvidence["posts"][number]; citations: ReviewCitation[] }) {
  const url = citations[item.citation]?.resolved?.url ?? `${framePath(slug, item.sample, idx)}&branch=${encodeURIComponent(item.branch)}&kind=channel#msg-${item.seq}`;
  const before = item.context.filter((p) => p.seq < item.seq);
  const after = item.context.filter((p) => p.seq > item.seq);
  const earlier = item.earlier.slice(0, EARLIER_SHOWN);
  return (
    <article className="quote-card">
      <div className="quote-card-head">
        <span className="mono">
          post {item.post} · {item.variant} · epoch {item.epoch}
        </span>
        <Link to={url}>Open in the run</Link>
      </div>
      <ol className="quote-context">
        {before.map((p) => (
          <ContextPost key={p.seq} post={p} />
        ))}
        <li className="quote-post quote-post-cited">
          <PostHead post={item} />
          <Clamped lines={4}>
            <PostText post={item} />
          </Clamped>
        </li>
        {after.map((p) => (
          <ContextPost key={p.seq} post={p} />
        ))}
      </ol>
      {item.quote_found ? null : <p className="quote-missing">The quote is not in this post.</p>}
      {item.earlier.length ? (
        <div className="quote-earlier">
          <p className="quote-earlier-title">The same words earlier in this run</p>
          <ul className="quote-earlier-list">
            {earlier.map((p) => (
              <li key={p.seq} className="quote-post">
                <span className="quote-post-head">
                  {p.author ? <AuthorChip author={p.author} /> : null}
                  <Link to={p.url} className="mono">
                    post {p.post ?? p.seq}
                  </Link>
                  {p.channel ? <span className="mono">#{p.channel}</span> : null}
                </span>
                <Clamped lines={2}>
                  <PostText post={p} />
                </Clamped>
              </li>
            ))}
          </ul>
          {item.earlier.length > EARLIER_SHOWN ? <p className="quote-earlier-more">and {item.earlier.length - EARLIER_SHOWN} more</p> : null}
        </div>
      ) : (
        <p className="quote-earlier-none">No earlier post by another author has these words.</p>
      )}
    </article>
  );
}

function ContextPost({ post }: { post: EvidencePost }) {
  return (
    <li className="quote-post">
      <PostHead post={post} />
      <Clamped lines={4}>
        <PostText post={post} />
      </Clamped>
    </li>
  );
}

function QuotePanels({ slug, idx, evidence, citations }: { slug: string; idx: number; evidence: QuoteEvidence; citations: ReviewCitation[] }) {
  const carded = new Set(evidence.posts.map((p) => p.citation));
  const rest = citations.filter((_, i) => !carded.has(i));
  return (
    <section className="review-evidence evidence-quote" aria-label="The quoted posts">
      {evidence.posts.map((item) => (
        <QuoteCard key={`${item.citation}-${item.seq}`} slug={slug} idx={idx} item={item} citations={citations} />
      ))}
      <CitedFooter citations={rest} />
    </section>
  );
}

// ------------------------------------------------------------------------------------------------- citations

/** One citation of the full list: a post's author and its label as a link into the run frame; a call or a
 * scores cell as text (with its cells); an unresolved one as its reference with the badge and the reason. */
function CitationItem({ citation }: { citation: ReviewCitation }) {
  const target = citation.resolved;
  const quote = "quote" in citation.ref && citation.ref.quote ? citation.ref.quote : null;
  return (
    <li className="claim-citation">
      {target ? (
        <div className="claim-citation-head">
          {target.kind === "post" && target.author ? <AuthorChip author={target.author} /> : null}
          {target.url ? (
            <Link to={target.url} className="mono small claim-citation-label">
              {target.label}
            </Link>
          ) : (
            <span className="mono small claim-citation-label">{target.label}</span>
          )}
          {target.cells?.length ? <span className="num small">{target.cells.map((c) => `${c.variant} ${c.k}/${c.n}`).join(" · ")}</span> : null}
        </div>
      ) : (
        <div className="claim-citation-head">
          <span className="mono small">{citation.text}</span>
          <Badge tone="notice" variant="outline" size="sm">
            unresolved
          </Badge>
          {citation.reason ? <span className="small muted">{citation.reason}</span> : null}
        </div>
      )}
      {quote ? <blockquote className="claim-quote">{quote}</blockquote> : null}
      {target?.kind === "post" && target.quote_found === false ? <p className="small claim-quote-missing">The quote is not in this post.</p> : null}
    </li>
  );
}

function CitationsPanel({ citations }: { citations: ReviewCitation[] }) {
  return (
    <section className="review-evidence evidence-citations" aria-labelledby="evidence-citations-title">
      <h2 id="evidence-citations-title" className="evidence-title">
        What the auditor cited
      </h2>
      {citations.length ? (
        <ul className="claim-citations">
          {citations.map((c, i) => (
            <CitationItem key={i} citation={c} />
          ))}
        </ul>
      ) : (
        <p className="small muted claim-none">No citations.</p>
      )}
    </section>
  );
}
