// A reference alone in its paragraph, unfurled into a live block (docs/specs/16 §2.3 "References, unfurled"): a
// call with its cells, a claim with its mark, a post or message as one link, a run with its stars, a sample with
// its title. Everything shown is the reference's data, rendered as text; links go only to paths of this app. The
// same block, in `card` mode, is a reference chip's evidence peek: no links, six cells at most, type at card scale.
import type { ReactNode } from "react";
import type { Claim, HealthLevel, ReportRef, RunStatus } from "../../api";
import { ClaimMark } from "../../pages/study/ClaimParts";
import { levelCountsText } from "../../lib/health";
import { plural } from "../../lib/format";
import type { CitationKind } from "../../lib/markdown";
import { isAppPath, refLabel } from "../../lib/writeup";
import { RunStatusBadge } from "../Badges";
import { ScopedLink, useInScope } from "../ScopedLink";
import { StarStrip } from "../Stars";
import { Badge, CitationChip, DisplayText } from "../ui";

const CHIP_KIND: Record<ReportRef["kind"], CitationKind> = { call: "message", claim: "claim", post: "message", run: "run", sample: "sample", message: "message" };

/** A call's cells shown in its peek card; the rest are counted. */
const CARD_CELLS = 6;

/** A reference's chip (spec 15's CitationChip): its label and, for a call, the call's label as its title. A
 * reference whose URL is not a path of this app, or that a share link does not reach, is its label. With `peek`
 * the chip shows the reference unfurled as its evidence peek (and, the card saying it, no title). */
export function RefChip({ of: r, peek = false }: { of: ReportRef; peek?: boolean }) {
  const label = refLabel(r);
  if (!isAppPath(r.url)) return <>{label}</>;
  return <CitationChip citation={{ kind: CHIP_KIND[r.kind], href: r.url, label, title: r.kind === "call" ? r.label : "" }} peek={peek ? () => <UnfurlBlock of={r} card /> : undefined} />;
}

/** A link inside an unfurled block, or its text when it may not lead anywhere (and always in a card). */
function Go({ to, className, card = false, children }: { to: string; className?: string; card?: boolean; children: ReactNode }) {
  const inScope = useInScope();
  if (card || !isAppPath(to) || !inScope(to)) return <span className={className}>{children}</span>;
  return (
    <ScopedLink to={to} className={className}>
      {children}
    </ScopedLink>
  );
}

/** A post or a message: the whole block is one link to it; its text in mono, cut at six lines. */
function PostBlock({ content, facts, url, card }: { content: string; facts: string; url: string; card: boolean }) {
  return (
    <Go to={url} className="unfurl unfurl-post" card={card}>
      <span className="unfurl-post-text">{content}</span>
      <span className="unfurl-facts">{facts}</span>
    </Go>
  );
}

export function UnfurlBlock({ of: r, card = false }: { of: ReportRef; card?: boolean }) {
  switch (r.kind) {
    case "call": {
      const cells = card ? r.cells.slice(0, CARD_CELLS) : r.cells;
      const more = r.cells.length - cells.length;
      return (
        <div className="unfurl unfurl-call">
          {card ? <span className="unfurl-call-label">{r.label}</span> : <RefChip of={r} />}
          {cells.length ? (
            <ul className="unfurl-cells">
              {cells.map((c, i) => (
                <li key={i}>
                  <Go to={c.url} className="unfurl-cell" card={card}>
                    {c.variant} · {c.target} <span className="num">{c.k}/{c.n}</span>
                  </Go>
                </li>
              ))}
            </ul>
          ) : null}
          {more > 0 ? <span className="unfurl-facts">and {more} more</span> : null}
        </div>
      );
    }
    case "claim": {
      const holds = r.outcome === "holds" ? true : r.outcome === "fails" ? false : null;
      return (
        <div className="unfurl unfurl-claim">
          <div className="unfurl-claim-meta">
            <Go to={r.url} className="unfurl-claim-idx mono" card={card}>
              claim {r.idx}
            </Go>
            <Badge variant="outline" size="sm">
              {r.claim_kind.replace("_", " ")}
            </Badge>
            {r.target ? (
              <Badge variant="outline" size="sm">
                {r.target}
              </Badge>
            ) : null}
            <ClaimMark claim={{ recount: { holds } as Claim["recount"], veiled: false }} />
          </div>
          <p className={card ? "unfurl-claim-text unfurl-claim-text-card" : "unfurl-claim-text serif"}><DisplayText text={r.text} /></p>
        </div>
      );
    }
    case "post":
      return <PostBlock content={r.content} url={r.url} facts={`${r.author} · ${r.variant} · epoch ${r.epoch} · post ${r.post}`} card={card} />;
    case "message":
      return <PostBlock content={r.content} url={r.url} facts={`${r.author} · post ${r.seq}`} card={card} />;
    case "run": {
      const ready = r.status === "ready";
      return (
        <div className="unfurl unfurl-run">
          <Go to={r.url} className="unfurl-run-name" card={card}>
            {r.name || <span className="mono">{r.slug}</span>}
          </Go>
          <span className="unfurl-run-facts">
            {ready ? <StarStrip counts={r.samples ? r.health?.samples : null} level={(r.health?.level ?? null) as HealthLevel | null} /> : <RunStatusBadge status={r.status as RunStatus} />}
            <span className="num">{ready && r.health ? levelCountsText(r.health.samples) : plural(r.samples, "sample")}</span>
          </span>
        </div>
      );
    }
    case "sample":
      return (
        <div className="unfurl unfurl-sample">
          <Go to={r.url} className="unfurl-sample-title mono" card={card}>
            {r.title}
          </Go>
          <span className="unfurl-facts">
            {r.scenario} / {r.condition} / epoch {r.epoch}
          </span>
        </div>
      );
  }
}
