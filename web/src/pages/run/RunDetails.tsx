// The run page's Details (docs/specs/18 §2.1, "Details"): the facts that used to crowd the page, as the side
// panel's sections (spec 14 §5.5) on a members' page and as closed disclosures under the aside on a share link.
// Pure: it takes the run and what the page decided (the findings' veil, the tags, the callbacks).
import type { ReactNode } from "react";
import type { Factor, Finding, RunDetail } from "../../api";
import { CopyButton } from "../../components/CopyButton";
import { HealthBadge, HealthIcon } from "../../components/Health";
import { Facts } from "../../components/panel/Details";
import { ScopedLink } from "../../components/ScopedLink";
import { DisplayText } from "../../components/ui";
import { adapterBadges } from "../../lib/adapters";
import { formatBytes, formatDate, plural, pretty } from "../../lib/format";
import { ciLabel } from "../../lib/github";
import { flagInfo, LEVEL_LABEL, levelCountsText, orderFlags, severityLevel } from "../../lib/health";
import { provenance } from "../../lib/provenance";
import type { DetailsSection } from "../../lib/sidePanel";
import { breakable } from "../../lib/wrap";

/** Which factors the run's variants vary and where each came from (`RunDetail.factors`): the grid's axes say
 * what they found, never a guess left unsaid. */
export function FactorNote({ factors }: { factors: Factor[] }) {
  const fallback = factors.length === 1 && factors[0]!.key === "variant";
  return (
    <p className="small muted grid-factors">
      {fallback ? "No factors found: " : `${factors.length === 1 ? "Factor" : "Factors"} found: `}
      {factors.map((f, i) => (
        <span key={f.key}>
          {i ? " · " : null}
          <strong className="mono">{f.label}</strong> ({f.values.map((v) => v.label).join(", ")}) from {f.source}
        </span>
      ))}
    </p>
  );
}

/** The indexes of the findings the aside shows: the first two with a title or a body (one with neither is
 * JSON, shown in Details only). */
export function asideFindings(findings: readonly Finding[]): number[] {
  return findings.flatMap((f, i) => (f.title || f.body ? [i] : [])).slice(0, 2);
}

/** One finding as its file wrote it: the title in serif (somebody wrote it), the body under it. */
export function FindingText({ finding, id, clamp }: { finding: Finding; id?: string; clamp?: ReactNode }) {
  return (
    <div className="finding" id={id}>
      {finding.title ? <p className="finding-title serif"><DisplayText text={finding.title} /></p> : null}
      {finding.body ? <p className="finding-body">{finding.body}</p> : null}
      {!finding.title && !finding.body ? <pre className="code small">{pretty(finding)}</pre> : null}
      {clamp}
    </div>
  );
}

/** The parse warnings, as the parser wrote them. */
function WarningsBody({ warnings }: { warnings: string[] }) {
  return (
    <>
      <p className="small run-warnings-lead">Some events were skipped or could not be attributed; branch and authorship display may be incomplete.</p>
      <ul className="small run-warnings-list">
        {warnings.map((w, i) => (
          <li key={i} className="mono">
            {w}
          </li>
        ))}
      </ul>
    </>
  );
}

function HealthBody({ run, rulesHref }: { run: RunDetail; rulesHref: string | null }) {
  const health = run.health!;
  const flags = orderFlags(health.flags, health.severity);
  const warning = health.warnings ? health.severity.parse_warning : undefined;
  const ignored = Object.entries(health.ignored ?? {}).filter(([, n]) => n > 0);
  return (
    <>
      <p className="run-details-level">
        <HealthBadge level={health.level} /> <span className="small num">{levelCountsText(health.samples)}</span>
      </p>
      {flags.length || warning ? (
        <ul className="flag-list flag-list-compact" aria-label="Health flags">
          {flags.map(([name, count]) => {
            const info = flagInfo(name);
            const level = severityLevel(health.severity[name]);
            return (
              <li key={name} className={`flag-row flag-${level}`}>
                <span className="flag-what" title={info.hint}>
                  <HealthIcon level={level} />
                  <span className="flag-label">{info.label}</span>
                  <span className={`flag-severity health-count-${level}`}>{level}</span>
                </span>
                <span className="flag-count num">{plural(count, "sample")}</span>
              </li>
            );
          })}
          {warning ? (
            <li className={`flag-row flag-${severityLevel(warning)}`}>
              <span className="flag-what">
                <HealthIcon level={severityLevel(warning)} />
                <span className="flag-label">parse warnings</span>
                <span className={`flag-severity health-count-${severityLevel(warning)}`}>{LEVEL_LABEL[severityLevel(warning)]}</span>
              </span>
              <span className="flag-count num">{plural(health.warnings, "warning")}</span>
            </li>
          ) : null}
        </ul>
      ) : null}
      {ignored.length ? <p className="muted small health-ignored">Ignored by rules: {ignored.map(([name, n]) => `${flagInfo(name).label} (${plural(n, "sample")})`).join(", ")}</p> : null}
      {rulesHref ? (
        <p className="small run-details-link">
          <ScopedLink to={rulesHref}>Health rules</ScopedLink>
        </p>
      ) : null}
    </>
  );
}

function FindingsBody({ findings, veil }: { findings: Finding[]; veil: ReactNode | null }) {
  if (veil) return <>{veil}</>;
  // the aside's two findings keep their ids there; every other one is reached here
  const aside = asideFindings(findings);
  return (
    <div className="run-details-findings">
      {findings.map((f, i) => (
        <FindingText key={i} finding={f} id={aside.includes(i) ? undefined : `finding-${i}`} />
      ))}
    </div>
  );
}

function MetaBody({ run, tags, onManifest }: { run: RunDetail; tags: ReactNode | null; onManifest: (() => void) | null }) {
  const facts = new Map(provenance(run.manifest));
  const frameworks = adapterBadges(run.adapters)
    .filter((b) => b.name !== "agents")
    .map((b) => b.label);
  const via = ciLabel(run.source);
  const rows: [string, ReactNode][] = [
    [
      "Slug",
      <span key="slug" className="run-details-slug">
        <span className="mono">{run.slug}</span>
        <CopyButton text={run.slug} label="Copy" context="the run's slug" />
      </span>,
    ],
    ...(run.uploader ? [["Uploaded by", run.uploader] as [string, ReactNode]] : []),
    ["Via", via && run.source?.via === "ci" && run.source.url ? <a href={run.source.url} target="_blank" rel="noopener noreferrer">{via}</a> : (via ?? "CLI")],
    ["Uploaded", <span title={run.created_at}>{formatDate(run.created_at)}</span>],
    ["Size", <span className="num">{formatBytes(run.bytes)}</span>],
    ...(frameworks.length ? [["Frameworks", frameworks.join(" + ")] as [string, ReactNode]] : []),
    ...(run.layout ? [["Layout", run.layout] as [string, ReactNode]] : []),
    ...[...facts].map(([label, value]): [string, ReactNode] => [label, breakable(value)]),
    ...(tags ? [["Tags", tags] as [string, ReactNode]] : []),
  ];
  return (
    <>
      <Facts rows={rows} />
      {onManifest ? (
        <p className="small run-details-link">
          <button type="button" className="link-button" onClick={onManifest}>
            Show the upload manifest
          </button>
        </p>
      ) : null}
    </>
  );
}

export interface RunDetailsInput {
  run: RunDetail;
  /** The Findings section's veil (spec 17's `Veil`) while the viewer reviews the run's study blind; `wait` leaves
   * the section out while that is unknown. */
  findings: "open" | "wait" | ReactNode;
  /** The Health rules page (members); null on a share link. */
  rulesHref: string | null;
  /** The run's tags as removable chips, or `None`; null where tags are not shown (share links). */
  tags: ReactNode | null;
  /** Opens the upload manifest; null without one. */
  onManifest: (() => void) | null;
  /** The sections start closed (a share link's inline disclosures). */
  closed?: boolean;
}

/**
 * The run's Details sections, in order, each with its id (`openPanel("details", id)` opens it): `run-health`
 * Health, `run-warnings` Parse warnings, `run-findings` Findings, `run-meta` Run, `run-factors` Factors. A
 * section the run has nothing for is left out.
 */
export function runDetails({ run, findings, rulesHref, tags, onManifest, closed = false }: RunDetailsInput): DetailsSection[] {
  const open = closed ? false : undefined;
  const sections: DetailsSection[] = [];
  if (run.health && run.status === "ready") sections.push({ id: "run-health", title: "Health", open, body: <HealthBody run={run} rulesHref={rulesHref} /> });
  if (run.warnings?.length) sections.push({ id: "run-warnings", title: "Parse warnings", open, body: <WarningsBody warnings={run.warnings} /> });
  if (findings !== "wait" && (findings !== "open" || run.findings?.length)) {
    sections.push({ id: "run-findings", title: "Findings", open, body: <FindingsBody findings={run.findings ?? []} veil={findings === "open" ? null : findings} /> });
  }
  sections.push({ id: "run-meta", title: "Run", open, body: <MetaBody run={run} tags={tags} onManifest={onManifest} /> });
  if (run.factors?.length) sections.push({ id: "run-factors", title: "Factors", open, body: <FactorNote factors={run.factors} /> });
  return sections;
}
