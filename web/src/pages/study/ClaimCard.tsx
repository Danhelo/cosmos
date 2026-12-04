// The open claim on the study page's Claims tab (spec 17 §2.2): its words and kind line, three cells side by side
// (the auditor, the recount, people), every citation, and the member's own answer. One card is open at a time;
// its head button folds it back to its row. 1, 2 and 3 answer while focus is inside the card. Once the member
// has seen the study, `Comment on this claim` opens the claim's thread in the side panel.
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, type Claim, type ClaimJudgement } from "../../api";
import { openThread } from "../../components/threads/store";
import { Button, DisplayText } from "../../components/ui";
import { judgementForKey, judgementLabel, peopleLine } from "../../lib/claims";
import { formatP } from "../../lib/results";
import { AnswerButtons, CitationList, KindLine, VerdictBadge } from "./ClaimParts";
import { Term } from "../../components/Term";

/** Where the probe's adopting answer came from, as the recount cell says it. */
const ADOPTED: Record<string, string> = { manifest: "(answer from the manifest)", transcript: "(answer from the auditor's transcript)" };

/** The Results cell of the `scores` call the recount read, for one variant: the counts link there. */
function cellUrl(claim: Claim, variant: string | undefined): string | null {
  const call = claim.recount?.call;
  if (call == null || !variant) return null;
  for (const c of claim.citations) {
    const ref = c.ref as { call?: unknown } | null;
    if (!c.resolved?.cells || typeof ref !== "object" || ref === null || ref.call !== call) continue;
    const cell = c.resolved.cells.find((x) => x.variant === variant);
    if (cell) return cell.url;
  }
  return null;
}

/** k/n, a link to its Results cell when there is one (not on share links). */
function Counted({ to, children }: { to: string | null; children: ReactNode }) {
  return to ? <Link to={to}>{children}</Link> : <>{children}</>;
}

function Cell({ label, differs = false, children }: { label: ReactNode; differs?: boolean; children: ReactNode }) {
  return (
    <div className={differs ? "claim-cell claim-cell-differs" : "claim-cell"}>
      <span className="claim-cell-label">{label}</span>
      {children}
    </div>
  );
}

/** The auditor's reasons as written, one line each, folded to four lines with More / Less. */
function Reasons({ reasons }: { reasons: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [reasons, open]);
  if (!reasons.length) return null;
  return (
    <>
      <div ref={ref} className={open ? "claim-cell-reasons" : "claim-cell-reasons claim-cell-reasons-folded"}>
        {reasons.map((r, i) => (
          <p key={i}>{r}</p>
        ))}
      </div>
      {long || open ? (
        <button type="button" className="link-button claim-cell-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Less" : "More"}
        </button>
      ) : null}
    </>
  );
}

function AuditorCell({ claim }: { claim: Claim }) {
  const f = claim.fields;
  const rate = claim.kind === "rate" && typeof f.k === "number" && typeof f.n === "number";
  return (
    <Cell label="The auditor">
      {rate ? (
        <>
          <span className="claim-cell-main num">
            {f.k as number}/{f.n as number}
          </span>
          {claim.verdict ? (
            <span className="claim-cell-line">
              marked <VerdictBadge verdict={claim.verdict} define />
            </span>
          ) : null}
        </>
      ) : claim.verdict ? (
        <span className="claim-cell-main">
          <VerdictBadge verdict={claim.verdict} define />
        </span>
      ) : null}
      <Reasons reasons={claim.reasons ?? []} />
    </Cell>
  );
}

function RecountCell({ claim, links }: { claim: Claim; links: boolean }) {
  const r = claim.recount;
  const counted = r && !r.reason && ((r.a && r.b) || (r.k !== undefined && r.n !== undefined));
  if (!r || !counted) {
    const why = claim.kind === "existence" || claim.kind === "other" ? `${claim.kind} claims are not counted` : r?.reason || null;
    return (
      <Cell label={<Term id="recount">The recount</Term>}>
        <span className="claim-cell-main">Not recounted</span>
        {why ? <span className="claim-cell-line">{why}</span> : null}
      </Cell>
    );
  }
  const url = (variant: string | undefined) => (links ? cellUrl(claim, variant) : null);
  const incomplete = r.a && r.b ? r.a.incomplete + r.b.incomplete : (r.incomplete ?? 0);
  const facts = [
    r.holds === true ? "holds" : r.holds === false ? "doesn't hold" : null,
    r.a && r.b && typeof r.p === "number" ? `Fisher p ${formatP(r.p)}` : null,
    claim.kind === "no_difference" ? "needs ≥ 0.05" : null,
    incomplete > 0 ? `${incomplete} without a value` : null,
  ].filter((x): x is string => x !== null);
  const adopted = r.adopted_from ? ADOPTED[r.adopted_from] : undefined;
  return (
    <Cell label={<Term id="recount">The recount</Term>} differs={r.agrees === false}>
      <span className="claim-cell-main num">
        {r.a && r.b ? (
          <>
            <Counted to={url(r.a.variant)}>
              <span className="mono">{r.a.variant}</span> {r.a.k}/{r.a.n}
            </Counted>
            {" against "}
            <Counted to={url(r.b.variant)}>
              <span className="mono">{r.b.variant}</span> {r.b.k}/{r.b.n}
            </Counted>
          </>
        ) : (
          <Counted to={url(r.variant ?? (typeof claim.fields.variant === "string" ? claim.fields.variant : undefined))}>
            {r.k}/{r.n}
          </Counted>
        )}
      </span>
      {facts.length ? <span className="claim-cell-line num">{facts.join(" · ")}</span> : null}
      {r.measure ? (
        <span className="claim-cell-line claim-cell-muted">
          <span className="mono">{r.measure}</span> counted as <span className="mono">{r.count_as ?? "–"}</span>
          {adopted ? ` ${adopted}` : null}
        </span>
      ) : null}
    </Cell>
  );
}

function PeopleCell({ claim }: { claim: Claim }) {
  const people = peopleLine(claim.people);
  return (
    <Cell label="People">
      <span className="claim-cell-main num">{people ?? "No answers yet"}</span>
      <span className="claim-cell-line">{claim.mine ? `You: ${judgementLabel(claim.mine.judgement)}` : "You have not answered"}</span>
    </Cell>
  );
}

/** Whether a key press comes from a field (a key typed there answers nothing). */
function inField(target: EventTarget): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable);
}

/** The open claim. `share`: read-only (no answers, citations as text, no people). `comment`: offers the claim's
 * thread (the member has seen the study, so the side panel is not held). */
export function ClaimCard({ claim, slug, share, comment, onChange, onFold }: { claim: Claim; slug: string; share: boolean; comment: boolean; onChange: (c: Claim) => void; onFold: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = `claim-${claim.idx}`;
  const answer = async (judgement: ClaimJudgement) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      onChange(await api.reviewClaim(slug, claim.idx, { judgement, blind: false, ...(claim.mine ? { revision_of: claim.mine.first } : {}) }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (share || e.metaKey || e.ctrlKey || e.altKey || inField(e.target)) return;
    const judgement = judgementForKey(e.key);
    if (!judgement) return;
    e.preventDefault();
    void answer(judgement);
  };
  return (
    <article className="claim-card" id={id} onKeyDown={onKeyDown}>
      <div className="claim-card-head">
        <h3 className="claim-card-title">
          <button type="button" id={`${id}-head`} className="claim-card-fold" aria-expanded="true" aria-controls={`${id}-body`} onClick={onFold}>
            <span className="claim-idx mono">#{claim.idx}</span>
            <span className={claim.text ? "claim-words" : "claim-words claim-words-empty"}>{claim.text ? <DisplayText text={claim.text} /> : "The auditor gave no words for this claim."}</span>
          </button>
        </h3>
        <KindLine claim={claim} className="claim-card-kind" />
      </div>
      <div className="claim-card-body" id={`${id}-body`}>
        <div className={share ? "claim-card-cells claim-card-cells-two" : "claim-card-cells"}>
          <AuditorCell claim={claim} />
          <RecountCell claim={claim} links={!share} />
          {share ? null : <PeopleCell claim={claim} />}
        </div>
        <div className="claim-card-citations">
          <CitationList citations={claim.citations} links={!share} />
        </div>
        {share ? null : (
          <div className="claim-view">
            <span id={`${id}-view`} className="claim-view-label">
              Your view
            </span>
            <AnswerButtons labelledBy={`${id}-view`} mine={claim.mine?.judgement ?? null} busy={busy} keys onAnswer={(j) => void answer(j)} />
            {failed ? (
              <p role="alert" className="claim-error">
                Couldn't save your answer. Try again.
              </p>
            ) : null}
          </div>
        )}
        {comment && !share ? (
          <Button variant="ghost" size="sm" className="claim-comment" onClick={() => openThread({ target_type: "claim", target_id: `${slug}:${claim.idx}`, compose: true })}>
            Comment on this claim
          </Button>
        ) : null}
      </div>
    </article>
  );
}
