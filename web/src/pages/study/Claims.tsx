// The study page's Claims tab (spec 17 §2.2, §2.3). By default (`seen`): the claims grouped by what the recount
// found, disagreements first in each group, one claim open at a time, and the aside. While the member reviews the
// study blind: the veil, then every claim in index order, an unanswered one a link back to blind review.
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type { Claim, ClaimAccuracy, StudyDetail } from "../../api";
import { useBlindClick } from "../../components/BlindReview";
import { Veil } from "../../components/Veil";
import { blindReviewPath } from "../../lib/blind";
import { Callout, DisplayText, EmptyState } from "../../components/ui";
import { judgementLabel, outcomeGroups, OUTCOME_TITLES, rowNote } from "../../lib/claims";
import { scrollRestoring } from "../../lib/scrollMemory";
import { ClaimCard } from "./ClaimCard";
import { KindLine } from "./ClaimParts";
import { StudyAside, type AuditResults } from "./StudyAside";

/** The claim the URL names (`?claim=` or `#claim-<idx>`), if any. */
function namedClaim(params: URLSearchParams, hash: string): number | null {
  const raw = params.get("claim") ?? /^#claim-(\d+)$/.exec(hash)?.[1] ?? null;
  const idx = raw === null ? NaN : Number(raw);
  return Number.isInteger(idx) ? idx : null;
}

/** A folded claim: its number, its words and a note at the right; a button that opens it in place. */
function ClaimRow({ claim, note, kind, onOpen }: { claim: Claim; note: string | null; kind: boolean; onOpen: () => void }) {
  return (
    <button type="button" id={`claim-row-${claim.idx}`} className="claim-row" aria-expanded="false" aria-controls={`claim-${claim.idx}`} onClick={onOpen}>
      <span className="claim-idx mono">#{claim.idx}</span>
      <span className="claim-row-text">
        <span className={claim.text ? "claim-words" : "claim-words claim-words-empty"}>{claim.text ? <DisplayText text={claim.text} /> : "The auditor gave no words for this claim."}</span>
        {kind ? <KindLine claim={claim} className="claim-row-kind" /> : null}
      </span>
      {note ? <span className="claim-row-note">{note}</span> : null}
    </button>
  );
}

/** A claim the member has not answered while reviewing blind: a link to answer it blind. */
function BlindRow({ claim, slug }: { claim: Claim; slug: string }) {
  const start = useBlindClick(slug, claim.idx);
  return (
    <Link to={blindReviewPath(slug, claim.idx)} className="claim-row" aria-label={`Answer claim ${claim.idx} blind`} onClick={start}>
      <span className="claim-idx mono">#{claim.idx}</span>
      <span className="claim-row-text">
        <span className={claim.text ? "claim-words" : "claim-words claim-words-empty"}>{claim.text ? <DisplayText text={claim.text} /> : "The auditor gave no words for this claim."}</span>
        <KindLine claim={claim} className="claim-row-kind" />
      </span>
    </Link>
  );
}

function Warnings({ study }: { study: StudyDetail }) {
  const warning = study.warnings.claims;
  const rows = study.row_warnings?.claims ?? [];
  const file = warning?.startsWith("study/") ?? false;
  return (
    <>
      {warning ? (
        <Callout tone={file ? "danger" : "notice"} role={file ? "alert" : "status"} title={file ? "The claims could not be read" : undefined} className="study-callout">
          <span className={file ? "mono small" : undefined}>{warning}</span>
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
    </>
  );
}

/** The Claims tab. `seen`: the conclusions show (false only while the member reviews blind; always true on a share
 * link); `share`: read-only. */
export function ClaimsTab({
  study,
  claims,
  seen,
  share,
  accuracy,
  audits,
  onChange,
  onShown,
  onOpen,
}: {
  study: StudyDetail;
  claims: Claim[];
  seen: boolean;
  share: boolean;
  accuracy: ClaimAccuracy | null;
  audits: AuditResults;
  onChange: (c: Claim) => void;
  onShown: () => void;
  /** The open claim, for the side panel's targets; null when none is open or the tab is left. */
  onOpen: (idx: number | null) => void;
}) {
  const [params, setParams] = useSearchParams();
  const { hash } = useLocation();
  const named = namedClaim(params, hash);
  // folded by the member: no claim is open until one is chosen
  const [folded, setFolded] = useState(false);
  // the holds group's fold as the member set it; null: folded unless the open claim is in it
  const [showHolds, setShowHolds] = useState<boolean | null>(null);
  const focus = useRef<string | null>(null);
  const groups = seen ? outcomeGroups(claims) : [];
  const exists = (idx: number | null) => idx !== null && claims.some((c) => c.idx === idx && !c.veiled);
  const open = exists(named) ? named : folded || !seen ? null : (groups[0]?.items[0]?.idx ?? null);
  const inHolds = (idx: number | null) => groups.some((g) => g.key === "holds" && g.items.some((c) => c.idx === idx));
  const holdsOpen = showHolds ?? inHolds(open);
  useEffect(() => onOpen(open), [open, onOpen]);
  useEffect(() => () => onOpen(null), [onOpen]);

  useEffect(() => {
    if (!focus.current) return;
    document.getElementById(focus.current)?.focus();
    focus.current = null;
  });
  // a link to one claim scrolls it into view once
  const scrolled = useRef(false);
  useEffect(() => {
    if (scrolled.current || named === null || open !== named) return;
    scrolled.current = true;
    if (!scrollRestoring()) document.getElementById(`claim-${named}`)?.scrollIntoView({ block: "start" });
  }, [named, open]);

  const setClaim = (idx: number | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (idx === null) next.delete("claim");
        else next.set("claim", String(idx));
        return next;
      },
      { replace: true },
    );
  const openClaim = (idx: number) => {
    setFolded(false);
    if (inHolds(idx)) setShowHolds(true);
    focus.current = `claim-${idx}-head`;
    setClaim(idx);
  };
  const fold = (idx: number) => {
    setFolded(true);
    // the row the focus goes back to stays in view
    if (inHolds(idx)) setShowHolds(true);
    focus.current = `claim-row-${idx}`;
    setClaim(null); // drops a `#claim-<idx>` too
  };

  const item = (claim: Claim, note: string | null, kind: boolean) => (
    <li key={claim.idx}>
      {claim.idx === open ? (
        <ClaimCard claim={claim} slug={study.slug} share={share} comment={seen} onChange={onChange} onFold={() => fold(claim.idx)} />
      ) : (
        <ClaimRow claim={claim} note={note} kind={kind} onOpen={() => openClaim(claim.idx)} />
      )}
    </li>
  );

  const main = seen ? (
    <>
      <Warnings study={study} />
      {!claims.length && !study.warnings.claims ? <EmptyState drawing="first" title="No claims in this audit" /> : null}
      {groups.map((group) => {
        const titleId = `claims-group-${group.key}`;
        const title = `${OUTCOME_TITLES[group.key]} · ${group.items.length}`;
        const foldable = group.key === "holds";
        const shown = !foldable || holdsOpen;
        return (
          <section key={group.key} className={`claims-group claims-group-${group.key}`} aria-labelledby={titleId}>
            {foldable ? (
              <div className={shown ? "claims-group-head" : "claims-group-head claims-group-head-folded"}>
                <h2 id={titleId} className="claims-group-title num">
                  {title}
                </h2>
                <button type="button" className="link-button claims-group-toggle" aria-expanded={shown} aria-controls={`${titleId}-list`} onClick={() => setShowHolds(!shown)}>
                  {shown ? "Hide" : "Show"}
                </button>
              </div>
            ) : (
              <h2 id={titleId} className="claims-group-title num">
                {title}
              </h2>
            )}
            {shown ? (
              <ol className="claim-list" id={`${titleId}-list`}>
                {group.items.map((claim) => item(claim, rowNote(claim), false))}
              </ol>
            ) : null}
          </section>
        );
      })}
    </>
  ) : (
    <>
      <Veil study={study.slug} label="Hidden until you answer: the auditor's verdicts, the recount, teammates' answers." button="Show the verdicts" onShown={onShown} />
      <ol className="claim-list">
        {[...claims]
          .sort((a, b) => a.idx - b.idx)
          .map((claim) =>
            claim.veiled ? (
              <li key={claim.idx}>
                <BlindRow claim={claim} slug={study.slug} />
              </li>
            ) : (
              item(claim, claim.mine ? `You: ${judgementLabel(claim.mine.judgement)}` : null, true)
            ),
          )}
      </ol>
    </>
  );

  return (
    <div className="study-claims">
      <div className="study-claims-main">{main}</div>
      <StudyAside study={study} seen={seen} share={share} accuracy={accuracy} audits={audits} />
    </div>
  );
}
