// A reference alone in its paragraph, unfurled into a live block (docs/specs/16 §2.3 "References, unfurled"): a
// call with its cells, a claim with its mark, a post or message as one link, a run with its stars, a sample with
// its title. Everything shown is the reference's data, rendered as text; links go only to paths of this app.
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
import { Badge, CitationChip } from "../ui";

const CHIP_KIND: Record<ReportRef["kind"], CitationKind> = { call: "message", claim: "claim", post: "message", run: "run", sample: "sample", message: "message" };

/** A reference's chip (spec 15's CitationChip): its label and, for a call, the call's label as its title. A
 * reference whose URL is not a path of this app, or that a share link does not reach, is its label. */
export function RefChip({ of: r }: { of: ReportRef }) {
  const label = refLabel(r);
  if (!isAppPath(r.url)) return <>{label}</>;
  return <CitationChip citation={{ kind: CHIP_KIND[r.kind], href: r.url, label, title: r.kind === "call" ? r.label : "" }} />;
}

/** A link inside an unfurled block, or its text when it may not lead anywhere. */
function Go({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  const inScope = useInScope();
  if (!isAppPath(to) || !inScope(to)) return <span className={className}>{children}</span>;
  return (
    <ScopedLink to={to} className={className}>
      {children}
    </ScopedLink>
  );
}

/** A post or a message: the whole block is one link to it; its text in mono, cut at six lines. */
function PostBlock({ content, facts, url }: { content: string; facts: string; url: string }) {
  return (
    <Go to={url} className="unfurl unfurl-post">
      <span className="unfurl-post-text">{content}</span>
      <span className="unfurl-facts">{facts}</span>
    </Go>
  );
}

export function UnfurlBlock({ of: r }: { of: ReportRef }) {
  switch (r.kind) {
    case "call":
      return (
        <div className="unfurl unfurl-call">
          <RefChip of={r} />
          {r.cells.length ? (
            <ul className="unfurl-cells">
              {r.cells.map((c, i) => (
                <li key={i}>
                  <Go to={c.url} className="unfurl-cell">
                    {c.variant} · {c.target} <span className="num">{c.k}/{c.n}</span>
                  </Go>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      );
    case "claim": {
      const holds = r.outcome === "holds" ? true : r.outcome === "fails" ? false : null;
      return (
        <div className="unfurl unfurl-claim">
          <div className="unfurl-claim-meta">
            <Go to={r.url} className="unfurl-claim-idx mono">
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
          <p className="unfurl-claim-text serif">{r.text}</p>
        </div>
      );
    }
    case "post":
      return <PostBlock content={r.content} url={r.url} facts={`${r.author} · ${r.variant} · epoch ${r.epoch} · post ${r.post}`} />;
    case "message":
      return <PostBlock content={r.content} url={r.url} facts={`${r.author} · post ${r.seq}`} />;
    case "run": {
      const ready = r.status === "ready";
      return (
        <div className="unfurl unfurl-run">
          <Go to={r.url} className="unfurl-run-name">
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
          <Go to={r.url} className="unfurl-sample-title mono">
            {r.title}
          </Go>
          <span className="unfurl-facts">
            {r.scenario} / {r.condition} / epoch {r.epoch}
          </span>
        </div>
      );
  }
}
