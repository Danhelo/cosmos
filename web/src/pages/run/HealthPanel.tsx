import { useState } from "react";
import type { RunDetail, SampleSummary } from "../../api";
import { HealthBadge, HealthBar, HealthIcon, revealOnPage } from "../../components/Health";
import { ScopedLink } from "../../components/ScopedLink";
import { ButtonLink, PHONE_QUERY, useMediaQuery } from "../../components/ui";
import { useShare } from "../../hooks";
import { plural } from "../../lib/format";
import { flagInfo, LEVELS, orderFlags, queueHref, severityLevel } from "../../lib/health";

/** Sample chips shown per flag before “N more” (fewer on phones, where each takes a line). */
const SHOWN = 6;
const SHOWN_PHONE = 2;

/** A sample in a few words: its cell and epoch, or (Inspect runs) its id. */
export function sampleLabel(s: SampleSummary, generic: boolean): string {
  return generic ? `${s.sample_id}${s.epoch > 1 ? ` · e${s.epoch}` : ""}` : `${s.scenario} / ${s.condition} · e${s.epoch}`;
}

/** The samples that raised a flag, each opening in its level's queue (the sample page steps through it). */
function FlagSamples({ samples, generic }: { samples: SampleSummary[]; generic: boolean }) {
  const [all, setAll] = useState(false);
  const limit = useMediaQuery(PHONE_QUERY) ? SHOWN_PHONE : SHOWN;
  const shown = all ? samples : samples.slice(0, limit);
  return (
    <span className="flag-samples">
      {shown.map((s) => {
        const level = s.health?.level ?? "clean";
        return (
          <ScopedLink key={s.id} to={queueHref(s.id, level)} className={`flag-sample health-${level}`} title={`${s.scenario} / ${s.condition}: ${s.sample_id} epoch ${s.epoch} (${level})`}>
            {sampleLabel(s, generic)}
          </ScopedLink>
        );
      })}
      {samples.length > limit ? (
        <button type="button" className="link-button small flag-more" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? "fewer" : `${samples.length - limit} more`}
        </button>
      ) : null}
    </span>
  );
}

/**
 * The run's health: its level, how many samples are at each level (a bar across the panel), and every flag
 * that counts with the samples that raised it (run-level parse warnings link to the warnings above). A shared
 * page shows the same without the comparison and the rules: the baseline is another run, which the link does
 * not reach.
 */
export function HealthPanel({ run, compareHref, rulesHref }: { run: RunDetail; compareHref: string; rulesHref: string }) {
  const shared = useShare() !== null;
  const health = run.health;
  if (!health || run.status !== "ready") return null;
  const generic = run.layout === "inspect" || run.layout === "single";
  const flags = orderFlags(health.flags, health.severity);
  const ignored = Object.entries(health.ignored ?? {}).filter(([, n]) => n > 0);
  const warningSeverity = health.warnings ? health.severity.parse_warning : undefined;
  const total = health.samples.clean + health.samples.notice + health.samples.dirty;
  const flagged = (name: string) => run.samples.filter((s) => (s.health?.flags[name] ?? 0) > 0);
  const clean = !flags.length && !warningSeverity;
  return (
    <section id="health" className={`panel health-panel health-panel-${health.level}`} aria-labelledby="health-heading">
      <div className="health-head">
        <h2 id="health-heading" className="health-title">
          Health <HealthBadge level={health.level} large />
        </h2>
        <p className="health-line num">
          <span className="health-total">{plural(total, "sample")}</span>
          {LEVELS.map((level) => (
            <span key={level} className={`health-line-part ${health.samples[level] ? `health-count-${level}` : "health-count-zero"}`}>
              {health.samples[level]} {level}
            </span>
          ))}
        </p>
        {shared ? null : (
          <div className="health-actions">
            <ButtonLink size="sm" to={compareHref}>
              Compare with baseline
            </ButtonLink>
            <ButtonLink size="sm" variant="ghost" to={rulesHref}>
              Rules
            </ButtonLink>
          </div>
        )}
      </div>
      <HealthBar counts={health.samples} wide />
      {clean ? (
        <p className="health-allclear small">
          <HealthIcon level="clean" /> No health flags: no errors, limits, incomplete scores or parse warnings
          {run.adapters?.orbit_audit ? ", and no rejected or off-seat ops" : ""}.
        </p>
      ) : (
        <ul className="flag-list" aria-label="Health flags">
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
                <FlagSamples samples={flagged(name)} generic={generic} />
              </li>
            );
          })}
          {warningSeverity ? (
            <li className={`flag-row flag-${severityLevel(warningSeverity)}`}>
              <span className="flag-what" title="Warnings the parser could not attribute to one sample">
                <HealthIcon level={severityLevel(warningSeverity)} />
                <span className="flag-label">parse warnings</span>
                <span className={`flag-severity health-count-${severityLevel(warningSeverity)}`}>{severityLevel(warningSeverity)}</span>
              </span>
              <span className="flag-count">run level</span>
              <span className="flag-samples">
                <a href="#run-warnings" className="flag-sample" onClick={(e) => revealOnPage(e, "run-warnings")}>
                  {plural(health.warnings, "warning")}
                </a>
              </span>
            </li>
          ) : null}
        </ul>
      )}
      {ignored.length ? (
        <p className="muted small health-ignored">
          Ignored by the project's rules: {ignored.map(([name, n]) => `${flagInfo(name).label} (${plural(n, "sample")})`).join(", ")}.
        </p>
      ) : null}
    </section>
  );
}
