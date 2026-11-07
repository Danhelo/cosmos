// The study page's Claims tab (spec 12 §12.2, Flow A of docs/specs/12-l2-review-ux.md) and the parts blind review
// shares with it: a claim's citations, L2's verdict badge, the three answers and the reviewer accuracy panel.
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ApiError, api, type Citation, type Claim, type ClaimAccuracy, type ClaimJudgement, type StudyDetail } from "../../api";
import { Badge, Button, Callout, DisclosureIcon, EmptyState, IdentityChip, Kbd, Panel, useTouch, type AuthorTone as ChipTone } from "../../components/ui";
import { parseAuthor, type AuthorTone } from "../../lib/authors";
import { accuracyLines, claimFields, claimSections, claimTarget, JUDGEMENTS, judgementLabel, peopleLine, recountLine, recountVerdict, SECTION_TITLES, VERDICTS } from "../../lib/claims";
import { plural } from "../../lib/format";

const CHIP_TONE: Record<AuthorTone, ChipTone> = { neutral: "agent", amber: "as", violet: "auditor", muted: "harness" };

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

function CitationItem({ citation, links }: { citation: Citation; links: boolean }) {
  const target = citation.resolved;
  const quote = quoteOf(citation.ref);
  const extra = extraOf(citation.ref);
  return (
    <li className="claim-citation">
      {target ? (
        <div className="claim-citation-head">
          {target.kind === "post" && target.author ? (
            <IdentityChip kind="author" tone={CHIP_TONE[parseAuthor(target.author).tone]} title={target.author}>
              {parseAuthor(target.author).label}
            </IdentityChip>
          ) : null}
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
      {extra ? <span className="small muted claim-citation-extra">{extra}</span> : null}
    </li>
  );
}

/** A claim's citations, each resolved (with a link to the cell, message or transcript row) or badged "unresolved"
 * with its reason. */
export function CitationList({ citations, links }: { citations: Citation[]; links: boolean }) {
  if (!citations.length) return <p className="small muted claim-none">No citations.</p>;
  return (
    <ul className="claim-citations">
      {citations.map((c, i) => (
        <CitationItem key={i} citation={c} links={links} />
      ))}
    </ul>
  );
}

/** The three answers, one click each; the person's own is pressed. `keys` shows the 1, 2 and 3 hints. */
export function AnswerButtons({ labelledBy, mine, busy, keys, onAnswer }: { labelledBy: string; mine: ClaimJudgement | null; busy: boolean; keys: boolean; onAnswer: (j: ClaimJudgement) => void }) {
  const touch = useTouch();
  return (
    <div role="group" aria-labelledby={labelledBy} className="claim-answers">
      {JUDGEMENTS.map((j, i) => (
        <Button key={j} size="sm" aria-pressed={mine === j} disabled={busy} onClick={() => onAnswer(j)} className={mine === j ? "claim-answer btn-active" : "claim-answer"}>
          {judgementLabel(j)}
          {keys && !touch ? <Kbd>{String(i + 1)}</Kbd> : null}
        </Button>
      ))}
    </div>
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

function ClaimRow({ claim, slug, open, answerable, links, onChange }: { claim: Claim; slug: string; open: boolean; answerable: boolean; links: boolean; onChange: (c: Claim) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const counted = recountLine(claim);
  const people = peopleLine(claim.people);
  const answer = async (judgement: ClaimJudgement) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await api.reviewClaim(slug, claim.idx, { judgement, blind: false, ...(claim.mine ? { revision_of: claim.mine.first } : {}) }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save your answer. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const viewId = `claim-${claim.idx}-view`;
  return (
    <li className="claim-row" id={`claim-${claim.idx}`}>
      <ClaimHead claim={claim} />
      <dl className="claim-facts">
        <div>
          <dt>L2</dt>
          <dd>{claim.verdict ? <VerdictBadge verdict={claim.verdict} /> : null}</dd>
        </div>
        <div>
          <dt>cosmos</dt>
          <dd>
            <span>{recountVerdict(claim)}</span>
            {counted ? <span className="num small">{counted}</span> : null}
          </dd>
        </div>
        {claim.people ? (
          <div>
            <dt>People</dt>
            <dd className={people ? undefined : "muted"}>{people ?? "No answers yet"}</dd>
          </div>
        ) : null}
      </dl>
      {claim.reasons?.length ? (
        <ul className="claim-reasons small muted">
          {claim.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      ) : null}
      <details className="claim-details" open={open}>
        <summary>
          <DisclosureIcon />
          {plural(claim.citations.length, "citation")}
        </summary>
        <CitationList citations={claim.citations} links={links} />
      </details>
      {answerable ? (
        <div className="claim-view">
          <span id={viewId} className="small muted">
            Your view
          </span>
          <AnswerButtons labelledBy={viewId} mine={claim.mine?.judgement ?? null} busy={busy} keys={false} onAnswer={answer} />
          {error ? (
            <p role="alert" className="small claim-error">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** The panel of q₀, q₁ and the time per claim; the caller renders nothing until there is data. */
export function ReviewerAccuracy({ accuracy }: { accuracy: ClaimAccuracy }) {
  return (
    <Panel title="Reviewer accuracy" titleId="study-accuracy-title" className="study-accuracy">
      <ul className="study-accuracy-lines">
        {accuracyLines(accuracy).map((line) => (
          <li key={line.text}>
            <span className="num">{line.text}</span>
            {line.small ? (
              <Badge tone="notice" size="sm">
                small n
              </Badge>
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** The Claims tab: disagreements first, then claims with no recount, then agreements; the accuracy panel beside them
 * once it has data. `share`: read-only (no answers, no links out of what is shared). */
export function ClaimsTab({ study, claims, accuracy, share, onChange }: { study: StudyDetail; claims: Claim[]; accuracy: ClaimAccuracy | null; share: boolean; onChange: (c: Claim) => void }) {
  const warning = study.warnings.claims;
  const rows = study.row_warnings?.claims ?? [];
  const sections = claimSections(claims);
  return (
    <div className={accuracy ? "study-claims has-aside" : "study-claims"}>
      <div className="study-claims-main">
        {warning ? (
          <Callout tone={warning.startsWith("study/") ? "danger" : "notice"} role={warning.startsWith("study/") ? "alert" : "status"} title={warning.startsWith("study/") ? "The claims could not be read" : undefined} className="study-callout">
            <span className={warning.startsWith("study/") ? "mono small" : undefined}>{warning}</span>
          </Callout>
        ) : null}
        {rows.length ? (
          <Callout tone="notice" role="status" title="Some claims were read with problems" className="study-callout">
            <ul className="study-row-warnings">
              {rows.map((w, i) => (
                <li key={i} className="mono small">
                  {w}
                </li>
              ))}
            </ul>
          </Callout>
        ) : null}
        {!claims.length && !warning ? <EmptyState icon="info" title="L2 made no claims in this audit." /> : null}
        {sections.map((section) => (
          <Panel key={section.key} flush title={`${SECTION_TITLES[section.key]} (${section.items.length})`} titleId={`claims-${section.key}`}>
            <ol className="claim-list">
              {section.items.map((claim) => (
                <ClaimRow key={claim.idx} claim={claim} slug={study.slug} open={section.key === "disagree"} answerable={!share} links={!share} onChange={onChange} />
              ))}
            </ol>
          </Panel>
        ))}
      </div>
      {accuracy ? (
        <aside className="study-claims-aside" aria-labelledby="study-accuracy-title">
          <ReviewerAccuracy accuracy={accuracy} />
        </aside>
      ) : null}
    </div>
  );
}
