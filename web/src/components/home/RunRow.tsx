import { Fragment } from "react";
import { Link } from "react-router-dom";
import type { ProjectHome } from "../../api";
import { formatDate, timeAgo } from "../../lib/format";
import { runNote } from "../../lib/home";
import { liveStrip } from "../../lib/liveRun";
import { StarStrip } from "../Stars";
import { Badge } from "../ui";

/**
 * One of Home's latest runs (docs/specs/14 §2.8): its samples as a star strip, the name, the "new" badge, who
 * uploaded it and when, and one note under the name (the status word, else the worst level, then rejected ops).
 * A run without samples yet draws what the runs list draws: not-started stars while parsing, else a dash.
 * On phones the strip and the time share the first line, and the name and note the second.
 */
export function RunRow({ run }: { run: ProjectHome["runs"][number] }) {
  const name = run.name ?? run.slug;
  const note = runNote(run);
  // a live run (spec 21): finished samples dim, running in aurora (not heard from, once stalled, dim), not
  // started as rings
  const live = run.status === "running" ? liveStrip(run) : null;
  return (
    <li>
      <Link to={`/runs/${encodeURIComponent(run.slug)}`} className="home-run">
        <span className="home-run-strip">
          {live ? (
            <StarStrip counts={null} max={24} finished={live.none} quiet={live.quiet} running={live.running} pending={live.pending} />
          ) : (
            <StarStrip counts={run.status === "ready" && run.samples ? run.health?.samples : null} level={run.health?.level} max={24} pending={run.status === "parsing" && !run.stalled ? run.samples : 0} />
          )}
        </span>
        <span className="home-run-main">
          <span className="home-run-title">
            <span className="home-run-name mono" title={name}>
              {name}
            </span>
            {run.new ? (
              <Badge variant="outline" size="sm" className="home-new">
                new
              </Badge>
            ) : null}
          </span>
          <span className="home-run-note small" data-empty={note.length ? undefined : ""}>
            {note.map((part, i) => (
              <Fragment key={i}>
                {i ? <span className="muted"> · </span> : null}
                <span data-tone={part.tone}>{part.text}</span>
              </Fragment>
            ))}
            <span className="row-marks" />
          </span>
        </span>
        <span className="home-run-when small muted" title={formatDate(run.created_at)}>
          {run.uploader ? <span className="home-run-who">{run.uploader} · </span> : null}
          {timeAgo(run.created_at)}
        </span>
      </Link>
    </li>
  );
}
