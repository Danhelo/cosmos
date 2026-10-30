import { useState } from "react";
import { Link } from "react-router-dom";
import type { HealthLevel, RunDetail, SampleSummary } from "../../api";
import { HealthBadge, HealthBar, HealthIcon, revealOnPage } from "../../components/Health";
import { ScopedLink } from "../../components/ScopedLink";
import { useShare } from "../../hooks";
import { plural } from "../../lib/format";
import { flagInfo, LEVELS, orderFlags, severityLevel } from "../../lib/health";

/** Sample chips shown per flag before “N more”. */
const SHOWN = 6;

/** A sample in a few words: its cell and epoch, or (Inspect runs) its id. */
export function sampleLabel(s: SampleSummary, generic: boolean): string {
  return generic ? `${s.sample_id}${s.epoch > 1 ? ` · e${s.epoch}` : ""}` : `${s.scenario} / ${s.condition} · e${s.epoch}`;
}

function FlagSamples({ samples, generic }: { samples: SampleSummary[]; generic: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? samples : samples.slice(0, SHOWN);
  return (
    <span className="flag-samples">
      {shown.map((s) => (
        <ScopedLink key={s.id} to={`/samples/${s.id}`} className={`flag-sample health-${s.health?.level ?? "clean"}`} title={`${s.scenario} / ${s.condition}: ${s.sample_id} epoch ${s.epoch}`}>
          {sampleLabel(s, generic)}
        </ScopedLink>
      ))}
      {samples.length > SHOWN ? (
        <button type="button" className="link-button small" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? "fewer" : `${samples.length - SHOWN} more`}
        </button>
      ) : null}
    </span>
  );
}

/**
 * The run's health: its level, how many samples are at each level, and every flag that counts with the
 * samples that raised it (run-level parse warnings link to the warnings above). A shared page shows the
 * same without the comparison and the rules: the baseline is another run, which the link does not reach.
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
    <section className={`panel health-panel health-panel-${health.level}`} aria-labelledby="health-heading">
      <div className="health-head">
        <div className="health-head-main">
          <h2 id="health-heading" className="health-title">
            Health <HealthBadge level={health.level} large />
          </h2>
          <p className="health-line">
            <strong>{plural(total, "sample")}</strong>
            {LEVELS.map((level) => (
              <span key={level} className={`health-line-part ${health.samples[level] ? `health-count-${level}` : "muted"}`}>
                {health.samples[level]} {level}
              </span>
            ))}
          </p>
          <HealthBar counts={health.samples} wide />
        </div>
        {shared ? null : (
          <div className="health-actions">
            <Link className="btn btn-small" to={compareHref}>
              Compare with baseline
            </Link>
            <Link className="btn btn-ghost btn-small" to={rulesHref}>
              Rules
            </Link>
          </div>
        )}
      </div>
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
                <span className="flag-count">{plural(count, "sample")}</span>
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
                <a href="#run-warnings" onClick={(e) => revealOnPage(e, "run-warnings")}>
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

/** The grid filter: every sample, or one level. */
export function HealthFilter({ value, counts, onChange }: { value: HealthLevel | null; counts: Record<HealthLevel, number>; onChange: (level: HealthLevel | null) => void }) {
  return (
    <span className="segmented health-filter" role="group" aria-label="Show samples">
      <button type="button" className={value === null ? "active" : ""} aria-pressed={value === null} onClick={() => onChange(null)}>
        All
      </button>
      {LEVELS.map((level) => (
        <button key={level} type="button" className={value === level ? "active" : ""} aria-pressed={value === level} onClick={() => onChange(value === level ? null : level)} disabled={!counts[level] && value !== level}>
          <HealthIcon level={level} />
          <span className="seg-word">{level}</span>
          <span className="seg-count">{counts[level]}</span>
        </button>
      ))}
    </span>
  );
}
