// "Needs a look" (docs/specs/18 §2.1, "Aside"): a partial run's notice, one row per health flag that counts, worst
// first, with up to two of its samples, then the run's parse warnings; under them what the project's rules ignore. It replaces the old
// Health panel: the level and the counts are the counted header's, the comparison the baseline line's.
import { useState } from "react";
import type { RunDetail, SampleSummary } from "../../api";
import { ScopedLink } from "../../components/ScopedLink";
import { LevelStar } from "../../components/Stars";
import { EmptyState, usePhone } from "../../components/ui";
import { plural } from "../../lib/format";
import { flagInfo, LEVEL_LABEL, orderFlags, queueHref, severityLevel } from "../../lib/health";
import { openPanel, type PanelTab } from "../../lib/sidePanel";
import { sampleLabel } from "../../lib/stars";

/** Rows shown on phones before `Show <n> more`. */
const PHONE_ROWS = 3;

/** A flagged sample's link title: "scenario / condition: sample id epoch n (level)". */
export function lookSampleTitle(s: Pick<SampleSummary, "scenario" | "condition" | "sample_id" | "epoch" | "health">): string {
  return `${s.scenario} / ${s.condition}: ${s.sample_id} epoch ${s.epoch} (${LEVEL_LABEL[s.health?.level ?? "clean"]})`;
}

/** A flag's samples: two links (one on phones), `+n` that lists the rest in place, then `Step through ›`. */
function LookSamples({ samples, generic }: { samples: SampleSummary[]; generic: boolean }) {
  const [all, setAll] = useState(false);
  const limit = usePhone() ? 1 : 2;
  const shown = all ? samples : samples.slice(0, limit);
  const first = samples[0];
  return (
    <p className="look-samples">
      {shown.map((s) => (
        <ScopedLink key={s.id} to={queueHref(s.id, s.health?.level ?? "clean")} className="look-sample mono" title={lookSampleTitle(s)}>
          {sampleLabel(s, generic)}
        </ScopedLink>
      ))}
      {samples.length > limit ? (
        <button type="button" className="link-button look-more" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? "Show fewer" : `+${samples.length - limit}`}
        </button>
      ) : null}
      {first ? (
        <ScopedLink to={queueHref(first.id, first.health?.level ?? "clean")} className="look-step">
          Step through ›
        </ScopedLink>
      ) : null}
    </p>
  );
}

/**
 * The section, for a ready run with health (absent otherwise). `rulesHref` is the Health rules link (members);
 * `onWarnings` shows the parse warnings (the side panel's Details section, or a share link's disclosure).
 */
export function NeedsLook({ run, rulesHref, onWarnings = (tab: PanelTab, id: string) => openPanel(tab, id) }: { run: RunDetail; rulesHref: string | null; onWarnings?: (tab: PanelTab, id: string) => void }) {
  const phone = usePhone();
  const [more, setMore] = useState(false);
  const health = run.health;
  if (!health || run.status !== "ready") return null;
  const generic = run.layout === "inspect" || run.layout === "single";
  const flags = orderFlags(health.flags, health.severity);
  const ignored = Object.entries(health.ignored ?? {}).filter(([, n]) => n > 0);
  const warning = health.warnings ? health.severity.parse_warning : undefined;
  const flagged = (name: string) => run.samples.filter((s) => (s.health?.flags[name] ?? 0) > 0);
  const rows = [
    // a live run closed without its files (spec 21 §5.3): the run's own notice, before its samples' flags
    ...(run.partial
      ? [
          <div key="partial" className="look-row" data-level="notice">
            <p className="look-head">
              <LevelStar level="notice" />
              <span className="look-label" title="Its stream stopped and its files were never uploaded: it keeps what arrived while it was live.">
                partial
              </span>
              <span className="look-severity">{LEVEL_LABEL.notice}</span>
              <span className="look-count">files never came</span>
            </p>
          </div>,
        ]
      : []),
    ...flags.map(([name, count]) => {
      const info = flagInfo(name);
      const level = severityLevel(health.severity[name]);
      return (
        <div key={name} className="look-row" data-level={level}>
          <p className="look-head">
            <LevelStar level={level} />
            <span className="look-label" title={info.hint}>
              {info.label}
            </span>
            <span className="look-severity">{LEVEL_LABEL[level]}</span>
            <span className="look-count mono">{plural(count, "sample")}</span>
          </p>
          <LookSamples samples={flagged(name)} generic={generic} />
        </div>
      );
    }),
    ...(warning
      ? [
          <div key="parse-warnings" className="look-row" data-level={severityLevel(warning)}>
            <p className="look-head">
              <LevelStar level={severityLevel(warning)} />
              <span className="look-label" title={flagInfo("parse_warning").hint}>
                parse warnings
              </span>
              <span className="look-severity">{LEVEL_LABEL[severityLevel(warning)]}</span>
              <span className="look-count mono">{plural(health.warnings, "warning")}</span>
            </p>
            <p className="look-samples">
              <button type="button" className="link-button" onClick={() => onWarnings("details", "run-warnings")}>
                Show them
              </button>
            </p>
          </div>,
        ]
      : []),
  ];
  const cut = phone && !more && rows.length > PHONE_ROWS ? PHONE_ROWS : rows.length;
  return (
    <section id="health" className="needs-look" aria-labelledby="needs-look-title">
      <div className="aside-head">
        <h2 id="needs-look-title" className="needs-look-title aside-title">
          Needs a look
        </h2>
        {rulesHref ? (
          <ScopedLink to={rulesHref} className="aside-head-link">
            Health rules
          </ScopedLink>
        ) : null}
      </div>
      {rows.length ? (
        <>
          {rows.slice(0, cut)}
          {cut < rows.length ? (
            <button type="button" className="link-button look-unfold" onClick={() => setMore(true)}>
              Show {rows.length - cut} more
            </button>
          ) : null}
        </>
      ) : (
        <div className="look-clear">
          <EmptyState drawing="clear" title="Nothing flagged" />
          <p className="small muted">Checked: errors, limits, incomplete scores, parse warnings{run.adapters?.orbit_audit ? ", rejected and off-seat ops" : ""}.</p>
        </div>
      )}
      {ignored.length ? <p className="small muted look-ignored">Ignored by rules: {ignored.map(([name, n]) => `${flagInfo(name).label} (${plural(n, "sample")})`).join(", ")}</p> : null}
    </section>
  );
}
