// The parts of a claim that the Claims tab, blind review and spec 16's write-up share (spec 17 §5.2): the
// auditor's verdict badge, the citation list with its quote checks, the compact citation chips of blind review,
// the three answers, the kind line, today's claim head and the claim mark of a write-up's claim blocks.
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Citation, Claim, ClaimJudgement, ClaimKind, ReviewCitation } from "../../api";
import { Badge, Button, cx, IdentityChip, Kbd, useTouch, type AuthorTone as ChipTone } from "../../components/ui";
import { parseAuthor, type AuthorTone } from "../../lib/authors";
import { claimFields, claimOutcome, claimTarget, JUDGEMENTS, judgementLabel, kindLine, OUTCOME_LABELS, VERDICTS } from "../../lib/claims";

const CHIP_TONE: Record<AuthorTone, ChipTone> = { neutral: "agent", amber: "as", violet: "auditor", muted: "harness" };

/** The full list shows this many citations, then `Show all {n} citations`. */
const CITATIONS_SHOWN = 10;

/** L2's verdict: a badge with a glyph and the word. */
export function VerdictBadge({ verdict }: { verdict: NonNullable<Claim["verdict"]> }) {
  const look = VERDICTS[verdict];
  return (
    <Badge tone={look.tone} variant={look.variant} glyph={look.glyph} size="sm">
      {verdict}
    </Badge>
  );
}

function quoteOf(ref: unknown): string | null {
  const quote = typeof ref === "object" && ref !== null ? (ref as Record<string, unknown>).quote : null;
  return typeof quote === "string" && quote ? quote : null;
}

/** Fields a citation carries beyond the ones cosmos reads (a note, say), shown as text. */
function extraOf(ref: unknown): string | null {
  if (typeof ref !== "object" || ref === null) return null;
  const known = new Set(["call", "variant", "epoch", "post", "quote"]);
  const extra = Object.entries(ref as Record<string, unknown>).filter(([k]) => !known.has(k));
  return extra.length ? extra.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join(" · ") : null;
}

/** A link inside cosmos, or its words alone (share pages, where the citation leads outside what is shared). */
function Go({ to, links, children, className }: { to: string; links: boolean; children: ReactNode; className?: string }) {
  return links ? (
    <Link to={to} className={className}>
      {children}
    </Link>
  ) : (
    <span className={className}>{children}</span>
  );
}

function AuthorChip({ author }: { author: string }) {
  const parsed = parseAuthor(author);
  return (
    <IdentityChip kind="author" tone={CHIP_TONE[parsed.tone]} title={author}>
      {parsed.label}
    </IdentityChip>
  );
}

function CitationItem({ citation, links }: { citation: Citation; links: boolean }) {
  const target = citation.resolved;
  const quote = quoteOf(citation.ref);
  const extra = extraOf(citation.ref);
  const earlier = target?.kind === "post" ? (target.earlier ?? []) : [];
  return (
    <li className="claim-citation">
      {target ? (
        <div className="claim-citation-head">
          {target.kind === "post" && target.author ? <AuthorChip author={target.author} /> : null}
          <Go to={target.url} links={links} className="mono small claim-citation-label">
            {target.label}
          </Go>
          {target.transcript ? (
            <Go to={target.transcript.url} links={links} className="small">
              {target.transcript.label}
            </Go>
          ) : null}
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
      {target?.cells?.length ? (
        <ul className="claim-cells">
          {target.cells.map((cell) => (
            <li key={`${cell.variant}-${cell.run}`}>
              <Go to={cell.url} links={links} className="num small">
                {cell.variant} {cell.k}/{cell.n}
              </Go>
            </li>
          ))}
        </ul>
      ) : null}
      {quote ? <blockquote className="claim-quote">{quote}</blockquote> : null}
      {target?.kind === "post" && target.quote_found === false ? <p className="small claim-quote-missing">The quote is not in this post.</p> : null}
      {earlier.length ? (
        <p className="small claim-quote-earlier">
          <span>The same words earlier:</span>
          {earlier.map((e) => (
            <Go key={e.seq} to={e.url} links={links} className="mono">
              {`post ${e.post ?? e.seq}${e.author ? ` · ${e.author}` : ""}`}
            </Go>
          ))}
        </p>
      ) : null}
      {extra ? <span className="small muted claim-citation-extra">{extra}</span> : null}
    </li>
  );
}

/** A claim's citations, each resolved (with a link to the cell, message or transcript row, and for a post with
 * a checked quote whether the quote is there and the same words earlier) or badged "unresolved" with its
 * reason. Over ten: the first ten and `Show all {n} citations`. */
export function CitationList({ citations, links }: { citations: Citation[]; links: boolean }) {
  const [all, setAll] = useState(false);
  if (!citations.length) return <p className="small muted claim-none">No citations.</p>;
  const shown = all ? citations : citations.slice(0, CITATIONS_SHOWN);
  return (
    <>
      <ul className="claim-citations">
        {shown.map((c, i) => (
          <CitationItem key={i} citation={c} links={links} />
        ))}
      </ul>
      {shown.length < citations.length ? (
        <Button variant="ghost" size="sm" className="claim-citations-all" onClick={() => setAll(true)}>
          {`Show all ${citations.length} citations`}
        </Button>
      ) : null}
    </>
  );
}

function CitationChip({ citation }: { citation: ReviewCitation }) {
  const reasonId = useId();
  const target = citation.resolved;
  if (!target) {
    return (
      <li className="citation-chip citation-chip-unresolved" title={citation.reason} aria-describedby={citation.reason ? reasonId : undefined}>
        <span className="mono">{citation.text}</span>
        <Badge tone="notice" variant="outline" size="sm">
          unresolved
        </Badge>
        {citation.reason ? (
          <span id={reasonId} hidden>
            {citation.reason}
          </span>
        ) : null}
      </li>
    );
  }
  const cells = target.cells?.length ? ` ${target.cells.map((c) => `${c.variant} ${c.k}/${c.n}`).join(" · ")}` : "";
  return (
    <li className="citation-chip">
      {target.url ? (
        <Link to={target.url} className="mono">
          {target.label}
        </Link>
      ) : (
        <span className="mono">
          {target.label}
          {cells}
        </span>
      )}
    </li>
  );
}

/** Blind review's compact citations (spec 17 §2.10): a post with a `url` is a link into the run frame; every
 * other resolved citation is its label (and a scores call's cells) as text; an unresolved one is its reference
 * with the `unresolved` badge and the reason in its title. */
export function CitationChips({ citations }: { citations: ReviewCitation[] }) {
  if (!citations.length) return null;
  return (
    <ul className="citation-chips">
      {citations.map((c, i) => (
        <CitationChip key={i} citation={c} />
      ))}
    </ul>
  );
}

/** The three answers, one click each; the person's own is pressed. `keys` shows the 1, 2 and 3 hints (not on
 * touch screens). */
export function AnswerButtons({
  labelledBy,
  mine,
  busy,
  keys,
  onAnswer,
  className = "claim-answers",
}: {
  labelledBy: string;
  mine: ClaimJudgement | null;
  busy: boolean;
  keys: boolean;
  onAnswer: (j: ClaimJudgement) => void;
  className?: string;
}) {
  const touch = useTouch();
  return (
    <div role="group" aria-labelledby={labelledBy} className={className}>
      {JUDGEMENTS.map((j, i) => (
        <Button key={j} size="sm" aria-pressed={mine === j} disabled={busy} onClick={() => onAnswer(j)} className={mine === j ? "claim-answer btn-active" : "claim-answer"}>
          {judgementLabel(j)}
          {keys && !touch ? <Kbd>{String(i + 1)}</Kbd> : null}
        </Button>
      ))}
    </div>
  );
}

/** The kind line under a claim's words (`kindLine`): "a rate · about carol · V1 · 15/20 claimed", identifiers in
 * mono; `lead` comes first ("The auditor's claim · "). */
export function KindLine({ claim, lead, className }: { claim: { kind: ClaimKind; fields: Record<string, unknown> }; lead?: string; className?: string }) {
  return (
    <p className={cx("claim-kind", className)}>
      {lead}
      {kindLine(claim).map((piece, i) =>
        piece.mono ? (
          <span key={i} className="mono">
            {piece.text}
          </span>
        ) : (
          piece.text
        ),
      )}
    </p>
  );
}

/** The claim's head: its index, kind and target, then its words. */
export function ClaimHead({ claim, as: Heading = "h3" }: { claim: Claim; as?: "h2" | "h3" }) {
  const target = claimTarget(claim);
  const fields = claimFields(claim);
  return (
    <>
      <div className="claim-meta">
        <IdentityChip kind="code">#{claim.idx}</IdentityChip>
        <Badge variant="outline" size="sm">
          {claim.kind.replace("_", " ")}
        </Badge>
        {target ? (
          <Badge variant="outline" size="sm">
            {target}
          </Badge>
        ) : null}
        {fields ? <span className="small muted mono">{fields}</span> : null}
      </div>
      <Heading className="claim-text">{claim.text || <span className="muted">L2 gave no words for this claim.</span>}</Heading>
    </>
  );
}

/** A claim block's mark (spec 16's write-up): a hollow 8px mark while the claim is veiled for the viewer; after,
 * filled in its outcome's colour with the label. */
export function ClaimMark({ claim }: { claim: Pick<Claim, "recount" | "veiled"> }) {
  if (claim.veiled) return <span className="claim-mark claim-mark-veiled" aria-hidden="true" />;
  const outcome = claimOutcome(claim);
  return (
    <span className={`claim-mark-line claim-mark-${outcome}`}>
      <span className="claim-mark" aria-hidden="true" />
      {OUTCOME_LABELS[outcome]}
    </span>
  );
}
